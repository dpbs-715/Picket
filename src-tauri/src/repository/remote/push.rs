use super::{
    BoundRemotePush, PushOutcome,
    helpers::{format_git_error, validate_remote_name},
};
use crate::{
    i18n::{self, LanguageKind},
    repository::{RepositoryStore, Result, parse, runner::GitOutput, types::ReadTarget},
};

#[derive(Clone, Copy)]
pub(crate) enum PushDestination<'a> {
    Existing(Option<&'a str>),
    Retry {
        branch: &'a str,
        head: &'a str,
    },
    Selected(&'a BoundRemotePush),
    Bound {
        approval: &'a BoundRemotePush,
        create_address: Option<&'a str>,
    },
}

impl RepositoryStore {
    /// Fast-forward-only branch push (`R02`, `R05`). Never uses `--force` or `--force-with-lease`.
    pub async fn push_branch(
        &self,
        target: &ReadTarget,
        set_upstream_remote: Option<&str>,
        locale: LanguageKind,
    ) -> Result<PushOutcome> {
        self.push_to(
            target,
            PushDestination::Existing(set_upstream_remote),
            locale,
        )
        .await
    }

    pub(crate) async fn push_to(
        &self,
        target: &ReadTarget,
        destination: PushDestination<'_>,
        locale: LanguageKind,
    ) -> Result<PushOutcome> {
        self.inner
            .write_coordinator
            .ensure_not_draining(locale)
            .map_err(|err| err.message)?;
        let _guard = self
            .lock_open_repository(&target.repository_id, locale)
            .await?;
        let (registered, root) = self.registered_worktree_root(target, locale).await?;
        let _write_guard = self.track_write();
        let reader = self.inner.reader.with_locale(locale);

        if self.rebase_in_progress(&root).await? {
            return Err(
                "Current branch still has an unfinished rebase; finish resolving conflicts before pushing"
                    .into(),
            );
        }
        if let Some(marker) = self.other_git_op_in_progress(&root).await? {
            return Err(format!(
                "Unfinished Git operation ({marker}) in progress; paused push"
            ));
        }
        if !self.list_unmerged_files(&root).await?.is_empty() {
            return Err(
                "Working tree has unresolved conflicted files; resolve conflicts before pushing"
                    .into(),
            );
        }

        let status_bytes = reader
            .bytes(
                &root,
                &[
                    "status",
                    "--porcelain=v2",
                    "--branch",
                    "-z",
                    "--untracked-files=all",
                ],
            )
            .await?;
        let parsed = parse::status_with_locale(&status_bytes, locale)?;
        if parsed.branch == "(detached)" {
            return Err(
                "Currently on detached HEAD and cannot push directly; switch to a local branch first"
                    .into(),
            );
        }
        if parsed.head.is_none() {
            return Err("Current branch has no commits to push yet".into());
        }

        let set_upstream_remote = match destination {
            PushDestination::Existing(remote) => remote,
            PushDestination::Retry { branch, head } => {
                if parsed.branch != branch || parsed.head.as_deref() != Some(head) {
                    return Err(i18n::repository::remote_push_scope_changed(locale).into());
                }
                None
            }
            PushDestination::Selected(choice) => {
                if parsed.branch != choice.branch || parsed.head.as_ref() != Some(&choice.head) {
                    return Err(i18n::repository::remote_push_scope_changed(locale).into());
                }
                return self
                    .push_selected_upstream_locked(&root, target, choice, locale)
                    .await;
            }
            PushDestination::Bound {
                approval,
                create_address,
            } => {
                if parsed.branch != approval.branch
                    || parsed.head.as_deref() != Some(approval.head.as_str())
                {
                    return Err(i18n::repository::remote_push_scope_changed(locale).into());
                }
                return self
                    .push_first_destination_locked(
                        &registered,
                        &root,
                        target,
                        approval,
                        create_address,
                        locale,
                    )
                    .await;
            }
        };
        let (remote_name, remote_branch, set_u) = if let Some(chosen_remote) = set_upstream_remote {
            validate_remote_name(chosen_remote)?;
            if !self
                .list_remotes_unlocked(&root)
                .await?
                .iter()
                .any(|r| r == chosen_remote)
            {
                return Err(format!(
                    "Remote \"{chosen_remote}\" does not exist in this repository"
                ));
            }
            (chosen_remote.to_owned(), parsed.branch.clone(), true)
        } else if let Some(spec) = self.branch_upstream_spec(&root, &parsed.branch).await? {
            validate_remote_name(&spec.remote)?;
            (spec.remote, spec.remote_branch, false)
        } else {
            let remotes = self.list_remotes_unlocked(&root).await?;
            let snapshot = self.read_repository_locked(&root, locale).await?;
            return Ok(PushOutcome::MissingUpstream { remotes, snapshot });
        };

        let mut args = vec!["push", "--porcelain", "--recurse-submodules=no"];
        if set_u {
            args.push("--set-upstream");
        }
        let refspec = format!("refs/heads/{}:refs/heads/{remote_branch}", parsed.branch);
        args.extend(["--", &remote_name, &refspec]);
        let push_out = reader.remote(&root, &args).await?;
        let remote_display = format!("{remote_name}/{remote_branch}");
        let non_fast_forward = is_non_fast_forward(&push_out);
        if push_out.success || non_fast_forward {
            self.mark_remote_verified(&target.repository_id, &remote_name);
        } else {
            self.clear_remote_verified(&target.repository_id, &remote_name);
        }
        let snapshot = self.read_repository_locked(&root, locale).await?;
        if push_out.success {
            Ok(PushOutcome::Pushed {
                remote_branch: remote_display,
                snapshot: Some(snapshot),
            })
        } else {
            Ok(PushOutcome::Failed {
                remote_branch: remote_display,
                non_fast_forward,
                reason: format_git_error(&push_out),
                snapshot,
            })
        }
    }
}

pub(super) fn is_non_fast_forward(output: &GitOutput) -> bool {
    let full_lower = format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stderr),
        String::from_utf8_lossy(&output.bytes)
    )
    .to_ascii_lowercase();
    full_lower.contains("non-fast-forward")
        || full_lower.contains("fetch first")
        || full_lower.contains("remote contains work that you do not")
        || full_lower.contains("[rejected]") && full_lower.contains("behind")
}
