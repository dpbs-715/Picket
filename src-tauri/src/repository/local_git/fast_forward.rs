//! Update an already checked-out branch under the caller's repository write lease.
//! Unlike Pull & Rebase, this never moves drafts aside or replays commits.
use super::{BranchRef, BranchTip, GitReader, Operation};
use crate::{
    i18n::{
        LanguageKind,
        repository::local_git::{Text, message},
    },
    repository::{RepositoryStore, Result, runner::GitExecError, types::ReadTarget},
};
use FastForwardError::{Failed, Skipped, Unverified};

pub(crate) struct UpstreamUpdate<'a> {
    pub request_id: &'a str,
    pub target: &'a ReadTarget,
    pub metadata_id: &'a str,
    pub branch: &'a str,
    pub head: &'a str,
    pub remote: &'a str,
    pub address_hash: Option<&'a str>,
    pub required_commits: Vec<&'a str>,
}

/// Describes the checked-out branch, not the tracking refs refreshed by fetch.
#[derive(Debug)]
pub(crate) enum FastForwardError {
    Skipped(String),
    Failed(String),
    Unverified { target: String, reason: String },
}

type UpdateResult<T> = std::result::Result<T, FastForwardError>;

impl RepositoryStore {
    pub(crate) async fn fast_forward_upstream<F>(
        &self,
        update: UpstreamUpdate<'_>,
        locale: LanguageKind,
        still_active: impl Fn() -> bool + Send + Sync,
        checkpoint: impl FnOnce(String) -> F + Send,
    ) -> UpdateResult<String>
    where
        F: Future<Output = Result<()>> + Send,
    {
        let _gate = self
            .repository_gate(&update.target.repository_id)
            .map_err(Failed)?
            .lock_owned()
            .await;
        let _write = self.track_write();
        let ready = || {
            self.inner
                .write_coordinator
                .ensure_not_draining(locale)
                .map_err(|err| Skipped(err.message))?;
            if !still_active() {
                return Err(Skipped(message(locale, Text::BranchMoved).into()));
            }
            Ok(())
        };
        ready()?;
        let (registered, root) = self
            .registered_worktree_root(update.target, locale)
            .await
            .map_err(Failed)?;
        self.ensure_branch_base_write_allowed(&root, locale)
            .await
            .map_err(Skipped)?;
        let before = self
            .branch_state(&root, locale)
            .await
            .map_err(|err| Failed(err.to_string()))?;
        if registered.metadata_id_for(&update.target.worktree_id) != Some(update.metadata_id)
            || before.branch != update.branch
            || before.head.as_deref() != Some(update.head)
            || update.required_commits.is_empty()
        {
            return Err(Skipped(message(locale, Text::BranchMoved).into()));
        }
        let kept = self
            .resolve_keep_set_for_common(&registered.common_dir)
            .map_err(Failed)?;
        if before.working.iter().any(|(path, _)| !kept.contains(path))
            || !before.working_gitlinks.is_empty()
        {
            return Err(Skipped(message(locale, Text::UnsubmittedChanges).into()));
        }
        let mut op = Operation {
            store: self,
            request_id: update.request_id,
            target: update.target,
            locale,
            reader: self.inner.reader.with_locale(locale),
            registered,
            root,
            before,
        };
        op.verify_upstream(&update).await?;
        ready()?;
        op.fetch_remote(update.remote, super::fetch::Scope::Branch(update.branch))
            .await
            .map_err(Failed)?;
        // Fetch changes the porcelain ahead/behind counters, never the checkout itself.
        let after_fetch = self
            .branch_state(&op.root, locale)
            .await
            .map_err(|err| Failed(err.to_string()))?;
        if after_fetch.branch != update.branch
            || after_fetch.head != op.before.head
            || !op.before.preserves_changes(&after_fetch)
        {
            return Err(Skipped(message(locale, Text::BranchMoved).into()));
        }
        op.before = after_fetch;
        op.verify_upstream(&update).await?;
        let name = format!("{}/{}", update.remote, update.branch);
        let head = op
            .reader
            .text(
                &op.root,
                &[
                    "rev-parse",
                    "--verify",
                    &format!("refs/remotes/{name}^{{commit}}"),
                ],
            )
            .await
            .map_err(Failed)?;
        let tip = BranchTip { name, head };
        op.verify_ref_tip(&tip, BranchRef::Remote)
            .await
            .map_err(Skipped)?;
        for commit in &update.required_commits {
            if commit.len() != 40
                || !commit.bytes().all(|c| c.is_ascii_hexdigit())
                || !matches!(op.is_ancestor(commit, &tip.head).await, Ok(true))
            {
                return Err(Skipped(message(locale, Text::MissingCommits).into()));
            }
        }
        if tip.head == update.head {
            op.recheck().await.map_err(Skipped)?;
            return Ok(tip.head);
        }
        if !op
            .is_ancestor(update.head, &tip.head)
            .await
            .map_err(Failed)?
        {
            return Err(Skipped(message(locale, Text::NotFastForward).into()));
        }
        // Persist the exact candidate before the final checkout, ref and approval checks.
        ready()?;
        checkpoint(tip.head.clone()).await.map_err(Failed)?;
        let (writer, _) = op
            .prepare_merge(&tip, BranchRef::Remote, true)
            .await
            .map_err(Skipped)?;
        op.verify_upstream(&update).await?;
        ready()?;
        op.merge_upstream(&writer, update.head, tip.head).await
    }
}

impl Operation<'_> {
    // From dispatch onward every error is uncertain unless we can prove otherwise.
    async fn merge_upstream(
        &self,
        writer: &GitReader,
        original: &str,
        target: String,
    ) -> UpdateResult<String> {
        let unverified = |reason| Unverified {
            target: target.clone(),
            reason,
        };
        let output = writer
            .write_typed(
                &self.root,
                &[
                    "-c",
                    "submodule.recurse=false",
                    "merge",
                    "--ff-only",
                    "--no-edit",
                    "--no-stat",
                    "--no-autostash",
                    "--no-overwrite-ignore",
                    "--",
                    &target,
                ],
            )
            .await
            .map_err(|error| match error {
                GitExecError::SpawnFailed(reason) => Failed(reason),
                other => unverified(other.to_string()),
            })?;
        if !output.success {
            // An exit code alone is not proof that the checkout stayed untouched.
            if self.recheck().await.is_ok()
                && self.verify_completed_merge(original, true).await.is_ok()
            {
                return Err(Failed(message(self.locale(), Text::GitFailed).into()));
            }
            return Err(unverified(
                message(self.locale(), Text::ReadBackFailed).into(),
            ));
        }
        self.verify_fast_forward(&target)
            .await
            .map_err(unverified)?;
        Ok(target)
    }

    async fn verify_fast_forward(&self, head: &str) -> Result<()> {
        #[cfg(test)]
        super::AFTER_FAST_FORWARD
            .try_with(|f| f())
            .unwrap_or(Ok(()))?;
        self.verify_completed_merge(head, true).await?;
        let after = self
            .store
            .branch_state(&self.root, self.locale())
            .await
            .map_err(|err| err.to_string())?;
        if after.branch != self.before.branch
            || after.head.as_deref() != Some(head)
            || !self.before.preserves_changes(&after)
        {
            return Err(message(self.locale(), Text::ReadBackFailed).into());
        }
        Ok(())
    }

    async fn verify_upstream(&self, update: &UpstreamUpdate<'_>) -> UpdateResult<()> {
        let branch = &self.before.branch;
        let remote = update.remote;
        let invalid = || Skipped(message(self.locale(), Text::UpstreamChanged).into());
        let spec = self
            .store
            .branch_upstream_spec(&self.root, branch)
            .await
            .map_err(Failed)?
            .ok_or_else(invalid)?;
        if spec.remote != remote
            || spec.remote_branch != *branch
            || spec.tracking_ref != format!("refs/remotes/{remote}/{branch}")
            || update.address_hash.is_none()
            || self
                .store
                .remote_address_hash(self.target, remote, self.locale())
                .await
                .as_deref()
                != update.address_hash
        {
            return Err(invalid());
        }
        Ok(())
    }
}
