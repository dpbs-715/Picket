//! Update an already checked-out branch under the caller's repository write lease.
//! Unlike Pull & Rebase, this never moves drafts aside or replays commits.
use super::{BranchRef, BranchTip, Operation};
use crate::{
    i18n::{
        LanguageKind,
        repository::local_git::{Text, message},
    },
    repository::{RepositoryStore, Result, types::ReadTarget},
};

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

impl RepositoryStore {
    pub(crate) async fn fast_forward_upstream(
        &self,
        update: UpstreamUpdate<'_>,
        locale: LanguageKind,
        still_active: impl Fn() -> bool + Send + Sync,
    ) -> Result<String> {
        let _gate = self
            .repository_gate(&update.target.repository_id)?
            .lock_owned()
            .await;
        let _write = self.track_write();
        let ready = || {
            self.inner
                .write_coordinator
                .ensure_not_draining(locale)
                .map_err(|err| err.message)?;
            if !still_active() {
                return Err(message(locale, Text::BranchMoved).to_owned());
            }
            Ok(())
        };
        ready()?;
        let (registered, root) = self.registered_worktree_root(update.target, locale).await?;
        self.ensure_branch_base_write_allowed(&root, locale).await?;
        let before = self
            .branch_state(&root, locale)
            .await
            .map_err(|err| err.to_string())?;
        if registered.metadata_id_for(&update.target.worktree_id) != Some(update.metadata_id)
            || before.branch != update.branch
            || before.head.as_deref() != Some(update.head)
            || update.required_commits.is_empty()
        {
            return Err(message(locale, Text::BranchMoved).into());
        }
        let kept = self.resolve_keep_set_for_common(&registered.common_dir)?;
        if before.working.iter().any(|(path, _)| !kept.contains(path))
            || !before.working_gitlinks.is_empty()
        {
            return Err(message(locale, Text::UnsubmittedChanges).into());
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
        op.fetch_remote(update.remote, Some(update.branch)).await?;
        // Fetch changes the porcelain ahead/behind counters, never the checkout itself.
        let after_fetch = self
            .branch_state(&op.root, locale)
            .await
            .map_err(|err| err.to_string())?;
        if after_fetch.branch != update.branch
            || after_fetch.head != op.before.head
            || !op.before.preserves_changes(&after_fetch)
        {
            return Err(message(locale, Text::BranchMoved).into());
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
            .await?;
        let tip = BranchTip { name, head };
        op.verify_ref_tip(&tip, BranchRef::Remote).await?;
        for commit in &update.required_commits {
            if commit.len() != 40
                || !commit.bytes().all(|c| c.is_ascii_hexdigit())
                || !matches!(op.is_ancestor(commit, &tip.head).await, Ok(true))
            {
                return Err(message(locale, Text::MissingCommits).into());
            }
        }
        if tip.head == update.head {
            op.recheck().await?;
            return Ok(tip.head);
        }
        if !op.is_ancestor(update.head, &tip.head).await? {
            return Err(message(locale, Text::NotFastForward).into());
        }
        let (writer, _) = op.prepare_merge(&tip, BranchRef::Remote, true).await?;
        op.verify_upstream(&update).await?;
        ready()?;
        let output = writer
            .write(
                &op.root,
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
                    &tip.head,
                ],
            )
            .await?;
        if !output.success {
            return Err(message(locale, Text::GitFailed).into());
        }
        op.verify_completed_merge(&tip.head, true).await?;
        let after = self
            .branch_state(&op.root, locale)
            .await
            .map_err(|err| err.to_string())?;
        if after.branch != update.branch
            || after.head.as_ref() != Some(&tip.head)
            || !op.before.preserves_changes(&after)
        {
            return Err(message(locale, Text::ReadBackFailed).into());
        }
        Ok(tip.head)
    }
}

impl Operation<'_> {
    async fn verify_upstream(&self, update: &UpstreamUpdate<'_>) -> Result<()> {
        let branch = &self.before.branch;
        let remote = update.remote;
        let invalid = || message(self.locale(), Text::UpstreamChanged);
        let spec = self
            .store
            .branch_upstream_spec(&self.root, branch)
            .await?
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
            return Err(invalid().into());
        }
        Ok(())
    }
}
