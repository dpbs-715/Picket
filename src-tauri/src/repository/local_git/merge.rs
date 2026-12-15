use super::merge_safety::ignored_paths;
use super::types::{BranchTip, LocalGitOutcome, PendingLocalMerge};
use super::{BranchRef, Operation, reject_config, require_success, storage_error};
use crate::{
    i18n::{
        LanguageKind,
        repository::local_git::{Text, message},
    },
    repository::{
        RepositoryStore, Result, branches::BranchState, commit, hash, metadata::CheckoutMetadata,
        parse,
    },
};
use std::{collections::BTreeSet, fs, os::unix::fs::MetadataExt, path::Path};

const MERGE_HOOKS: &[&str] = &[
    "reference-transaction",
    "pre-merge-commit",
    "post-merge",
    "pre-commit",
    "prepare-commit-msg",
    "commit-msg",
    "post-commit",
    "post-index-change",
    "post-checkout",
];

#[derive(Clone)]
pub(super) struct MergeRecord {
    id: String,
    metadata_id: String,
    source: BranchTip,
    destination: String,
    original_head: String,
    marker_identity: String,
    paused_token: Option<String>,
    ignored_paths: Vec<u8>,
    affected_paths: BTreeSet<String>,
}

impl MergeRecord {
    fn matches(&self, meta: &CheckoutMetadata, state: &BranchState) -> bool {
        self.metadata_id == meta.id
            && self.destination == state.branch
            && state.head.as_deref() == Some(&self.original_head)
            && merge_marker(&meta.git_dir, &self.source.head).as_deref()
                == Some(&self.marker_identity)
    }

    fn can_continue(&self, state: &BranchState, locale: LanguageKind) -> bool {
        parse::status_with_locale(&state.status, locale).is_ok_and(|status| {
            status.entries.iter().all(|entry| {
                !entry.conflicted
                    && entry.xy.ends_with('.')
                    && entry.paths().all(|path| self.affected_paths.contains(path))
            })
        })
    }
}

fn merge_marker(git_dir: &Path, oid: &str) -> Option<String> {
    let path = git_dir.join("MERGE_HEAD");
    let stat = fs::symlink_metadata(&path).ok()?;
    if !stat.is_file()
        || stat.len() >= 128
        || fs::read_to_string(path).ok()?.trim_end_matches('\n') != oid
    {
        return None;
    }
    let identity = (
        stat.dev(),
        stat.ino(),
        stat.created().ok(),
        stat.modified().ok(),
    );
    serde_json::to_vec(&identity).ok().map(hash)
}

impl RepositoryStore {
    pub(in crate::repository) fn repository_merge_state(
        &self,
        id: &str,
        meta: &CheckoutMetadata,
        state: &BranchState,
        token: &str,
        locale: LanguageKind,
    ) -> (Option<bool>, Option<PendingLocalMerge>) {
        if fs::symlink_metadata(meta.git_dir.join("MERGE_HEAD")).is_err() {
            return (None, None);
        }
        let pending = self
            .inner
            .local_git
            .merges
            .lock()
            .ok()
            .and_then(|records| records.get(id).cloned())
            .filter(|record| record.matches(meta, state))
            .map(|record| PendingLocalMerge {
                can_continue: record.can_continue(state, locale),
                can_abort: record.paused_token.as_deref() == Some(token),
                id: record.id,
                source: record.source.name,
            });
        (Some(true), pending)
    }
}

impl Operation<'_> {
    pub(super) async fn prepare_merge(
        &self,
        source: &BranchTip,
        source_kind: BranchRef,
        fast_forward: bool,
    ) -> Result<(super::GitReader, Vec<u8>)> {
        let locale = self.locale();
        let head = self.head()?;
        self.ensure_merge_config().await?;
        self.store
            .ensure_branch_target_write_allowed(
                &self.root,
                &self.registered.common_dir,
                head,
                &source.head,
                &self.before,
                locale,
            )
            .await?;
        self.store
            .ensure_git_hooks_allowed(&self.reader, &self.root, &source.head, MERGE_HOOKS, locale)
            .await?;
        if !commit::hidden_index_flag_paths(&self.reader, &self.root, locale)
            .await?
            .is_empty()
        {
            return Err(message(locale, Text::CheckoutConfiguration).into());
        }
        let writer = self.reader.for_checkout(&self.root).await?;
        let ignored_before = self
            .protect_ignored_files(&writer, &source.head, fast_forward)
            .await?;
        self.store
            .ensure_branch_base_write_allowed(&self.root, locale)
            .await?;
        self.recheck().await?;
        self.verify_ref_tip(source, source_kind).await?;
        if ignored_paths(&self.reader, &self.root).await? != ignored_before {
            return Err(message(locale, Text::IgnoredPathsChanged).into());
        }
        Ok((writer, ignored_before))
    }

    pub(super) async fn merge_branch(
        &self,
        source: &BranchTip,
        source_kind: BranchRef,
    ) -> Result<LocalGitOutcome> {
        let locale = self.locale();
        let head = self.head()?;
        if self.before.branch == "(detached)"
            || !self.before.working.is_empty()
            || !self.before.working_gitlinks.is_empty()
        {
            return Err(message(locale, Text::MergeNeedsCleanBranch).into());
        }
        self.verify_ref_tip(source, source_kind).await?;
        if self.is_ancestor(&source.head, head).await? {
            self.recheck().await?;
            return Ok(LocalGitOutcome::AlreadyMerged);
        }
        let fast_forward = self.is_ancestor(head, &source.head).await?;
        let meta = self.store.checkout_metadata(&self.root, locale).await?;
        let title = format!(
            "Merge branch '{}' into '{}'",
            source.name, self.before.branch
        );
        let (writer, ignored_before) = self
            .prepare_merge(source, source_kind, fast_forward)
            .await?;
        let output = writer
            .write(
                &self.root,
                &[
                    "-c",
                    "rerere.enabled=false",
                    "-c",
                    "submodule.recurse=false",
                    "merge",
                    "-s",
                    "ort",
                    "--ff",
                    "--no-edit",
                    "--no-stat",
                    "--no-autostash",
                    "--no-overwrite-ignore",
                    "-m",
                    &title,
                    "--",
                    &source.head,
                ],
            )
            .await;
        // Git can return nonzero after writing MERGE_HEAD and the conflict stages. Do not retry.
        if !output.as_ref().is_ok_and(|output| output.success)
            && let Some(marker_identity) = merge_marker(&meta.git_dir, &source.head)
        {
            let paused = self
                .store
                .branch_state(&self.root, locale)
                .await
                .map_err(|err| err.to_string())?;
            if paused.branch == self.before.branch && paused.head.as_deref() == Some(head) {
                let status = parse::status_with_locale(&paused.status, locale)?;
                // The merge tree includes Git's conflict-marker files. If Git cannot prove these
                // bytes still match, a fingerprint taken now cannot authorize discarding them.
                let untouched = !fast_forward
                    && writer
                        .run(
                            &self.root,
                            &[
                                "diff",
                                "--no-ext-diff",
                                "--no-textconv",
                                "--quiet",
                                "AUTO_MERGE",
                                "--",
                            ],
                        )
                        .await
                        .is_ok_and(|out| out.success)
                    && !status.entries.iter().any(|entry| entry.xy == "??");
                let record = MergeRecord {
                    id: self.request_id.to_owned(),
                    metadata_id: meta.id,
                    source: source.clone(),
                    destination: self.before.branch.clone(),
                    original_head: head.into(),
                    marker_identity,
                    paused_token: if untouched {
                        Some(paused.token()?)
                    } else {
                        None
                    },
                    ignored_paths: ignored_before,
                    affected_paths: status
                        .entries
                        .iter()
                        .flat_map(|entry| entry.paths().map(str::to_owned))
                        .collect(),
                };
                self.store
                    .inner
                    .local_git
                    .merges
                    .lock()
                    .map_err(|_| storage_error())?
                    .insert(self.target.worktree_id.clone(), record);
                return Ok(LocalGitOutcome::MergePending);
            }
        }
        require_success(output?, locale)?;
        self.verify_completed_merge(&source.head, fast_forward)
            .await?;
        Ok(if fast_forward {
            LocalGitOutcome::FastForwarded
        } else {
            LocalGitOutcome::Merged
        })
    }

    pub(super) async fn finish_merge(
        &self,
        merge_id: &str,
        abort: bool,
    ) -> Result<LocalGitOutcome> {
        let locale = self.locale();
        let changed = || message(locale, Text::MergeChanged);
        let meta = self.store.checkout_metadata(&self.root, locale).await?;
        let record = self
            .store
            .inner
            .local_git
            .merges
            .lock()
            .map_err(|_| storage_error())?
            .get(&self.target.worktree_id)
            .cloned()
            .filter(|record| record.id == merge_id && record.matches(&meta, &self.before))
            .ok_or_else(changed)?;
        if abort
            && (record.paused_token.as_deref() != Some(self.before.token()?.as_str())
                || self
                    .reader
                    .text(&self.root, &["rev-parse", "--verify", "ORIG_HEAD"])
                    .await
                    .as_deref()
                    != Ok(record.original_head.as_str()))
        {
            return Err(message(locale, Text::AbortWouldDiscardEdits).into());
        }
        if !abort && !record.can_continue(&self.before, locale) {
            return Err(message(locale, Text::MergeNeedsStagedResolution).into());
        }
        for name in [
            "index.lock",
            "HEAD.lock",
            "MERGE_AUTOSTASH",
            "rebase-merge",
            "rebase-apply",
            "CHERRY_PICK_HEAD",
            "REVERT_HEAD",
            "sequencer",
            "BISECT_LOG",
        ] {
            if fs::symlink_metadata(meta.git_dir.join(name)).is_ok() {
                return Err(changed().into());
            }
        }
        self.ensure_merge_config().await?;
        self.store
            .ensure_git_hooks_allowed(&self.reader, &self.root, self.head()?, MERGE_HOOKS, locale)
            .await?;
        let writer = self.reader.for_checkout(&self.root).await?;
        self.recheck().await?;
        if !record.matches(&meta, &self.before) {
            return Err(changed().into());
        }
        if abort {
            if ignored_paths(&self.reader, &self.root).await? != record.ignored_paths {
                return Err(message(locale, Text::AbortWouldDiscardEdits).into());
            }
            require_success(
                writer
                    .write(
                        &self.root,
                        &["-c", "submodule.recurse=false", "merge", "--abort"],
                    )
                    .await?,
                locale,
            )?;
            let state = self
                .store
                .branch_state(&self.root, locale)
                .await
                .map_err(|err| err.to_string())?;
            if state.branch != record.destination
                || state.head.as_deref() != Some(&record.original_head)
                || !state.working.is_empty()
                || fs::symlink_metadata(meta.git_dir.join("MERGE_HEAD")).is_ok()
            {
                return Err(message(locale, Text::ReadBackFailed).into());
            }
            Ok(LocalGitOutcome::Completed)
        } else {
            require_success(
                writer
                    .write(
                        &self.root,
                        &["-c", "rerere.enabled=false", "commit", "--no-edit"],
                    )
                    .await?,
                locale,
            )?;
            self.verify_completed_merge(&record.source.head, false)
                .await?;
            Ok(LocalGitOutcome::Merged)
        }
    }

    async fn ensure_merge_config(&self) -> Result<()> {
        let locale = self.locale();
        reject_config(
            &self.reader,
            &self.root,
            r"^(core\.hookspath|includeif\..*\.path|merge\..*\.driver)$",
            locale,
            Text::MergeConfiguration,
        )
        .await?;
        let options = self
            .reader
            .run(
                &self.root,
                &[
                    "config",
                    "--get",
                    &format!("branch.{}.mergeOptions", self.before.branch),
                ],
            )
            .await?;
        if options.code != Some(1) {
            return Err(message(locale, Text::MergeConfiguration).into());
        }
        for key in ["commit.gpgSign", "merge.verifySignatures"] {
            let output = self
                .reader
                .run(&self.root, &["config", "--type=bool", "--get", key])
                .await?;
            if output.code != Some(1) && !(output.success && output.bytes == b"false\n") {
                return Err(message(locale, Text::MergeConfiguration).into());
            }
        }
        Ok(())
    }

    pub(super) async fn verify_completed_merge(
        &self,
        source: &str,
        fast_forward: bool,
    ) -> Result<()> {
        let bad = || message(self.locale(), Text::ReadBackFailed);
        let linked = self
            .reader
            .text(&self.root, &["symbolic-ref", "-q", "HEAD"])
            .await?;
        if linked != format!("refs/heads/{}", self.before.branch) {
            return Err(bad().into());
        }
        if fast_forward {
            if self
                .reader
                .text(&self.root, &["rev-parse", "--verify", "HEAD"])
                .await?
                != source
            {
                return Err(bad().into());
            }
        } else {
            let parents = self
                .reader
                .text(&self.root, &["log", "-1", "--format=%P", "HEAD"])
                .await?;
            if parents != format!("{} {source}", self.head()?) {
                return Err(bad().into());
            }
        }
        let meta = self
            .store
            .checkout_metadata(&self.root, self.locale())
            .await?;
        if fs::symlink_metadata(meta.git_dir.join("MERGE_HEAD")).is_ok() {
            return Err(bad().into());
        }
        Ok(())
    }
}
