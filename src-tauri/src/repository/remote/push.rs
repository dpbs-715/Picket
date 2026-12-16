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
    /// A push with no pre-existing tracking target. Only an explicit remote
    /// can upload here; an upstream added after preflight is not a fallback.
    Untracked(Option<&'a str>),
    Tracked(&'a BoundRemotePush),
    Selected(&'a BoundRemotePush),
    Bound {
        approval: &'a BoundRemotePush,
        create_address: Option<&'a str>,
    },
}

impl RepositoryStore {
    /// Fast-forward-only branch push (`R02`, `R05`). Never uses `--force` or `--force-with-lease`.
    /// Keep the original destination with the result for a later Agent handoff,
    /// even if Git fails before it can return a push outcome.
    pub(crate) async fn push_branch(
        &self,
        target: &ReadTarget,
        set_upstream_remote: Option<&str>,
        locale: LanguageKind,
    ) -> (Option<BoundRemotePush>, Result<PushOutcome>) {
        let tracked = if set_upstream_remote.is_none() {
            match self.prepare_tracked_push(target, locale).await {
                Ok(binding) => binding,
                Err(reason) => return (None, Err(reason)),
            }
        } else {
            None
        };
        let destination = tracked.as_ref().map_or(
            PushDestination::Untracked(set_upstream_remote),
            PushDestination::Tracked,
        );
        let outcome = self.push_to(target, destination, locale).await;
        (tracked, outcome)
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

        let chosen_remote = match destination {
            PushDestination::Untracked(Some(remote)) => remote,
            PushDestination::Untracked(None) => {
                if self
                    .branch_upstream_spec(&root, &parsed.branch)
                    .await?
                    .is_some()
                {
                    return Err(i18n::repository::remote_retry_destination_changed(locale).into());
                }
                let remotes = self.list_remotes_unlocked(&root).await?;
                let snapshot = self.read_repository_locked(&root, locale).await?;
                return Ok(PushOutcome::MissingUpstream { remotes, snapshot });
            }
            PushDestination::Tracked(choice) | PushDestination::Selected(choice) => {
                if matches!(destination, PushDestination::Tracked(_))
                    != choice.upstream_branch.is_some()
                {
                    return Err(i18n::repository::remote_retry_destination_changed(locale).into());
                }
                if parsed.branch != choice.branch || parsed.head.as_ref() != Some(&choice.head) {
                    return Err(i18n::repository::remote_push_scope_changed(locale).into());
                }
                return self
                    .push_configured_locked(&root, target, choice, locale)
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
        let refspec = format!("refs/heads/{0}:refs/heads/{0}", parsed.branch);
        let args = [
            "push",
            "--porcelain",
            "--recurse-submodules=no",
            "--set-upstream",
            "--",
            chosen_remote,
            &refspec,
        ];
        let push_out = reader.remote(&root, &args).await?;
        let remote_display = format!("{chosen_remote}/{}", parsed.branch);
        let non_fast_forward = is_non_fast_forward(&push_out);
        if push_out.success || non_fast_forward {
            self.mark_remote_verified(&target.repository_id, chosen_remote);
        } else {
            self.clear_remote_verified(&target.repository_id, chosen_remote);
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
