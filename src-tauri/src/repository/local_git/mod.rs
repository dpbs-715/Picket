//! Branch and worktree management, including guarded updates after an authorized submission.

mod fast_forward;
mod fetch;
mod merge;
mod merge_safety;
#[cfg(test)]
mod tests;
pub(crate) mod types;
mod worktrees;

use super::{
    Registration, RepositoryStore, Result,
    branches::BranchState,
    parse,
    runner::{GitOutput, GitReader},
};
use crate::{
    bounded_cache::BoundedMap,
    error::{AppError, AppErrorCode},
    i18n::{
        self, LanguageKind,
        repository::local_git::{Text, message},
    },
    repo_lock::RepoWriteKind,
};
pub(crate) use fast_forward::{FastForwardError, UpstreamUpdate};
use std::{
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use types::{
    BranchTip, LocalBranchStart, LocalGitOperation, LocalGitOutcome, LocalGitReply, LocalGitRequest,
};

#[cfg(test)]
tokio::task_local! {
    pub(crate) static AFTER_FAST_FORWARD: Box<dyn Fn() -> Result<()> + Send + Sync>;
}

const CHECKOUT_HOOKS: &[&str] = &[
    "reference-transaction",
    "post-checkout",
    "post-index-change",
];
const REF_HOOKS: &[&str] = &["reference-transaction"];

pub(super) struct LocalGitState {
    parents: Mutex<BoundedMap<String, worktrees::SelectedParent>>,
    merges: Mutex<BoundedMap<String, merge::MergeRecord>>,
}

impl Default for LocalGitState {
    fn default() -> Self {
        Self {
            parents: Mutex::new(BoundedMap::with_capacity(32)),
            merges: Mutex::new(BoundedMap::with_capacity(64)),
        }
    }
}

#[derive(Clone, Copy)]
enum BranchRef {
    Local,
    Remote,
}

struct Operation<'a> {
    store: &'a RepositoryStore,
    request_id: &'a str,
    target: &'a super::types::ReadTarget,
    locale: LanguageKind,
    reader: GitReader,
    registered: Arc<Registration>,
    root: PathBuf,
    before: BranchState,
}

impl RepositoryStore {
    pub(crate) async fn apply_local_git(
        &self,
        request: LocalGitRequest,
        check_busy: impl FnOnce(Option<&str>) -> std::result::Result<(), AppError> + Send,
    ) -> std::result::Result<LocalGitReply, AppError> {
        let locale = request.locale;
        let git_error = |detail| AppError::git(AppErrorCode::GitFailed, detail);
        super::validate_request_id_with_locale(&request.request_id, locale).map_err(git_error)?;
        let _lease = self.inner.write_coordinator.try_acquire(
            &request.target.repository_id,
            RepoWriteKind::LocalGit,
            locale,
        )?;
        let _gate = self
            .repository_gate(&request.target.repository_id)
            .map_err(git_error)?
            .lock_owned()
            .await;
        let _write = self.track_write();
        let removed = match &request.operation {
            LocalGitOperation::RemoveWorktree { worktree_id, .. } => Some(worktree_id.as_str()),
            _ => None,
        };
        check_busy(removed)?;
        if !self
            .inner
            .branch_requests
            .lock()
            .map_err(|_| AppError::internal("Branch request registry is unavailable"))?
            .insert(request.request_id.clone())
        {
            return Err(git_error(
                i18n::repository::branch_duplicate_request_error(locale).into(),
            ));
        }
        let (registered, root) = self
            .registered_worktree_root(&request.target, locale)
            .await
            .map_err(git_error)?;
        if registered.metadata_id_for(&request.target.worktree_id)
            != Some(request.git_metadata_id.as_str())
        {
            return Err(git_error(
                i18n::repository::repo_identity_changed_error(locale).into(),
            ));
        }
        let before = self.branch_state(&root, locale).await?;
        if registered.branch_tokens.get(&request.target.worktree_id) != Some(&request.branch_token)
            || before.token().map_err(git_error)? != request.branch_token
        {
            return Err(git_error(
                i18n::repository::branch_token_stale_error(locale).into(),
            ));
        }
        let operation = Operation {
            store: self,
            request_id: &request.request_id,
            target: &request.target,
            locale,
            reader: self.inner.reader.with_locale(locale),
            registered,
            root,
            before,
        };
        let (read_root, outcome) = operation
            .execute(&request.operation)
            .await
            .map_err(git_error)?;
        let snapshot = self
            .read_repository_locked(&read_root, locale)
            .await
            .map_err(|_| git_error(message(locale, Text::ReadBackFailed).into()))?;
        if removed.is_some_and(|id| snapshot.worktrees.iter().any(|tree| tree.worktree_id == id)) {
            return Err(git_error(message(locale, Text::ReadBackFailed).into()));
        }
        Ok(LocalGitReply {
            protocol_version: 1,
            kind: "localGit",
            removed_worktree_id: removed.map(str::to_owned),
            request_id: request.request_id,
            target: request.target,
            outcome,
            snapshot,
        })
    }
}

impl Operation<'_> {
    fn locale(&self) -> LanguageKind {
        self.locale
    }

    fn head(&self) -> Result<&str> {
        self.before
            .head
            .as_deref()
            .ok_or_else(|| i18n::repository::branch_unborn_head_error(self.locale()).into())
    }

    async fn execute(&self, operation: &LocalGitOperation) -> Result<(PathBuf, LocalGitOutcome)> {
        use LocalGitOperation::*;
        if !matches!(operation, ContinueMerge { .. } | AbortMerge { .. }) {
            self.store
                .ensure_branch_base_write_allowed(&self.root, self.locale())
                .await?;
        }
        let outcome = match operation {
            CreateBranch {
                name,
                start,
                checkout,
            } => self.create_branch(name, start, *checkout).await?,
            DeleteBranch { tip } => self.delete_branch(tip).await?,
            CreateWorktree {
                branch,
                parent_id,
                folder,
            } => return self.create_worktree(branch, parent_id, folder).await,
            RemoveWorktree {
                worktree_id,
                worktree_token,
                worktree_metadata_id,
            } => {
                return self
                    .remove_worktree(worktree_id, worktree_token, worktree_metadata_id)
                    .await;
            }
            MergeBranch { source } => self.merge_branch(source, BranchRef::Local).await?,
            MergeRemoteBranch { source } => self.merge_branch(source, BranchRef::Remote).await?,
            FetchRemote { remote } => self.fetch_remote(remote, fetch::Scope::Remote).await?,
            FetchUpstream { upstream } => self.fetch_upstream(upstream).await?,
            FetchBranchList { remote } => {
                self.fetch_remote(remote, fetch::Scope::BranchList).await?
            }
            ContinueMerge { merge_id } => self.finish_merge(merge_id, false).await?,
            AbortMerge { merge_id } => self.finish_merge(merge_id, true).await?,
        };
        Ok((self.root.clone(), outcome))
    }

    async fn recheck(&self) -> Result<()> {
        let (live, root) = self
            .store
            .registered_worktree_root(self.target, self.locale())
            .await?;
        if root != self.root
            || live.metadata_id_for(&self.target.worktree_id)
                != self.registered.metadata_id_for(&self.target.worktree_id)
        {
            return Err(i18n::repository::repo_identity_changed_error(self.locale()).into());
        }
        if self
            .store
            .branch_state(&self.root, self.locale())
            .await
            .map_err(|err| err.to_string())?
            .token()?
            != self.before.token()?
        {
            return Err(i18n::repository::branch_token_stale_error(self.locale()).into());
        }
        Ok(())
    }

    async fn verify_tip(&self, tip: &BranchTip) -> Result<()> {
        self.verify_ref_tip(tip, BranchRef::Local).await
    }

    async fn verify_ref_tip(&self, tip: &BranchTip, kind: BranchRef) -> Result<()> {
        let reference = match kind {
            BranchRef::Local => {
                self.store
                    .validate_branch_name(&self.root, &tip.name)
                    .await?;
                format!("refs/heads/{}", tip.name)
            }
            BranchRef::Remote => {
                let remotes = self.store.list_remotes_unlocked(&self.root).await?;
                let (remote, name) = super::branches::split_remote_branch(&tip.name, &remotes)
                    .filter(|(remote, _)| remotes.contains(remote))
                    .ok_or_else(|| message(self.locale(), Text::BranchMoved))?;
                self.store.validate_branch_name(&self.root, &name).await?;
                format!("refs/remotes/{remote}/{name}")
            }
        };
        let full = format!("{reference}^{{commit}}");
        let symbolic = self
            .reader
            .run(&self.root, &["symbolic-ref", "-q", &reference])
            .await?;
        if symbolic.code == Some(1)
            && self
                .reader
                .text(&self.root, &["rev-parse", "--verify", &full])
                .await
                .as_deref()
                == Ok(tip.head.as_str())
        {
            return Ok(());
        }
        Err(message(self.locale(), Text::BranchMoved).into())
    }

    async fn start_head<'a>(&'a self, start: &'a LocalBranchStart) -> Result<&'a str> {
        match start {
            LocalBranchStart::CurrentHead => self.head(),
            LocalBranchStart::Branch { tip } => {
                self.verify_tip(tip).await?;
                Ok(&tip.head)
            }
            LocalBranchStart::RemoteBranch { tip } => {
                self.verify_ref_tip(tip, BranchRef::Remote).await?;
                Ok(&tip.head)
            }
        }
    }

    async fn worktrees(&self) -> Result<Vec<parse::WorktreeEntry>> {
        parse::worktrees(
            &self
                .reader
                .bytes(&self.root, &["worktree", "list", "--porcelain", "-z"])
                .await?,
        )
    }

    async fn require_unoccupied(&self, name: &str) -> Result<()> {
        if self
            .worktrees()
            .await?
            .iter()
            .any(|entry| entry.branch == name)
        {
            return Err(message(self.locale(), Text::BranchOccupied).into());
        }
        Ok(())
    }

    async fn is_ancestor(&self, ancestor: &str, tip: &str) -> Result<bool> {
        match self
            .reader
            .run(&self.root, &["merge-base", "--is-ancestor", ancestor, tip])
            .await?
            .code
        {
            Some(0) => Ok(true),
            Some(1) => Ok(false),
            _ => Err(message(self.locale(), Text::GitFailed).into()),
        }
    }

    async fn create_branch(
        &self,
        name: &str,
        start: &LocalBranchStart,
        checkout: bool,
    ) -> Result<LocalGitOutcome> {
        let locale = self.locale();
        let head = self.start_head(start).await?;
        self.store.validate_branch_name(&self.root, name).await?;
        if checkout {
            reject_config(
                &self.reader,
                &self.root,
                r"^includeif\..*\.path$",
                locale,
                Text::CheckoutConfiguration,
            )
            .await?;
            self.store
                .ensure_branch_target_write_allowed(
                    &self.root,
                    &self.registered.common_dir,
                    self.head()?,
                    head,
                    &self.before,
                    locale,
                )
                .await?;
            self.store
                .ensure_git_hooks_allowed(&self.reader, &self.root, head, CHECKOUT_HOOKS, locale)
                .await?;
            let writer = self.reader.for_checkout(&self.root).await?;
            self.recheck().await?;
            self.start_head(start).await?;
            let result = writer
                .write(
                    &self.root,
                    &[
                        "switch",
                        "--no-guess",
                        "--no-overwrite-ignore",
                        "--no-recurse-submodules",
                        "--no-track",
                        "-c",
                        name,
                        head,
                    ],
                )
                .await?;
            require_success(result, locale)?;
            let after = self
                .store
                .branch_state(&self.root, locale)
                .await
                .map_err(|err| err.to_string())?;
            if after.branch != name
                || after.head.as_deref() != Some(head)
                || !self.before.preserves_changes(&after)
            {
                return Err(message(locale, Text::ReadBackFailed).into());
            }
        } else {
            self.store
                .ensure_git_hooks_allowed(&self.reader, &self.root, head, REF_HOOKS, locale)
                .await?;
            self.recheck().await?;
            self.start_head(start).await?;
            require_success(
                self.reader
                    .write(&self.root, &["branch", "--no-track", "--", name, head])
                    .await?,
                locale,
            )?;
            self.verify_tip(&BranchTip {
                name: name.into(),
                head: head.into(),
            })
            .await?;
        }
        Ok(LocalGitOutcome::Completed)
    }

    async fn delete_branch(&self, tip: &BranchTip) -> Result<LocalGitOutcome> {
        let locale = self.locale();
        self.verify_tip(tip).await?;
        self.require_unoccupied(&tip.name).await?;
        if self.before.branch == "(detached)" || !self.is_ancestor(&tip.head, self.head()?).await? {
            return Err(message(locale, Text::BranchNotMerged).into());
        }
        self.store
            .ensure_git_hooks_allowed(&self.reader, &self.root, self.head()?, REF_HOOKS, locale)
            .await?;
        self.recheck().await?;
        self.verify_tip(tip).await?;
        require_success(
            self.reader
                .write(&self.root, &["branch", "-d", "--", &tip.name])
                .await?,
            locale,
        )?;
        let reference = format!("refs/heads/{}", tip.name);
        let lookup = self
            .reader
            .run(&self.root, &["show-ref", "--verify", "--quiet", &reference])
            .await?;
        if lookup.code != Some(1) {
            return Err(message(locale, Text::ReadBackFailed).into());
        }
        Ok(LocalGitOutcome::Completed)
    }
}

fn require_success(output: GitOutput, locale: LanguageKind) -> Result<()> {
    if output.success {
        return Ok(());
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    let detail: String = stderr.trim().chars().take(1200).collect();
    Err(if detail.is_empty() {
        message(locale, Text::GitFailed).into()
    } else {
        format!("{}\n{detail}", message(locale, Text::GitFailed))
    })
}

fn storage_error() -> String {
    "Local Git operation registry is unavailable".into()
}

async fn reject_config(
    reader: &GitReader,
    root: &Path,
    pattern: &str,
    locale: LanguageKind,
    text: Text,
) -> Result<()> {
    // Use the writer's config view, so a read-side hook override cannot hide user settings.
    if reader
        .write(root, &["config", "--get-regexp", pattern])
        .await?
        .code
        != Some(1)
    {
        return Err(message(locale, text).into());
    }
    Ok(())
}
