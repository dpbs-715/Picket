//! A shared path is one local draft, even when each published branch carries only part of it.
use super::{
    CleanupEvidence, SubmitGroupCheckpoint, SubmitPathPreflightSnapshot, SubmitWorktreeEntryState,
    VerifiedGroupProof, coverage::MergedTargetProof, run_git_bytes, verify_path_in_remote_tip,
    verify_snapshot_unchanged,
};
use crate::{actions::submit_worktree::inspect_index_stage_entry, i18n::actions::submit as copy};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

struct Contribution<'a> {
    group: usize,
    remote: Option<&'a str>,
    snapshot: &'a SubmitPathPreflightSnapshot,
}

#[derive(Default)]
pub(super) struct SharedPaths<'a> {
    owners: HashMap<&'a str, Vec<Contribution<'a>>>,
    rename_sources: HashSet<&'a str>,
}

impl<'a> SharedPaths<'a> {
    pub(super) fn collect(groups: &'a [SubmitGroupCheckpoint]) -> Self {
        let mut paths = Self::default();
        for (index, group) in groups.iter().enumerate() {
            for snapshot in &group.preflight_snapshots {
                if let Some(previous) = snapshot.previous_path.as_deref() {
                    paths.rename_sources.insert(previous);
                }
                paths
                    .owners
                    .entry(&snapshot.path)
                    .or_default()
                    .push(Contribution {
                        group: index,
                        remote: group.remote.as_deref(),
                        snapshot,
                    });
            }
        }
        paths.owners.retain(|_, owners| owners.len() > 1);
        paths
    }

    pub(super) fn contains(&self, path: &str) -> bool {
        self.owners.contains_key(path)
    }

    pub(super) async fn verify(
        &self,
        root: &Path,
        path: &str,
        targets: &[Option<MergedTargetProof>],
        proofs: &[VerifiedGroupProof],
        evidence: &CleanupEvidence,
    ) -> Result<SubmitPathPreflightSnapshot, String> {
        let ambiguous = copy::shared_draft_changed(evidence.locale);
        let unmerged = copy::shared_unverified(evidence.locale);
        let owners = self.owners.get(path).ok_or(ambiguous)?;
        if !evidence.unchanged_unstaged.contains(path) || self.rename_sources.contains(path) {
            return Err(ambiguous.into());
        }
        // The authorized version includes the original index OID and working file digest.
        // Only accept the original HEAD entry, never a group's temporary index as the baseline.
        let (mode, oid, digest) = inspect_index_stage_entry(root, path)
            .await?
            .ok_or(ambiguous)?;
        let first = &owners[0];
        let original = SubmitPathPreflightSnapshot {
            index_mode: Some(mode),
            index_oid: Some(oid),
            index_sha256: Some(digest),
            ..first.snapshot.clone()
        };
        if original.index_oid != original.head_oid
            || original.worktree_state != original.submitted_state
            || !matches!(
                original.worktree_state,
                SubmitWorktreeEntryState::File { .. }
            )
        {
            return Err(ambiguous.into());
        }
        verify_snapshot_unchanged(root, &original).await?;
        let tip = &targets[first.group].as_ref().ok_or(unmerged)?.tip_sha;
        for owner in owners {
            let snap = owner.snapshot;
            if snap.range_kind != "unstaged"
                || snap.previous_path.is_some()
                || snap.head_oid != original.head_oid
                || snap.index_mode != original.index_mode
                || snap.worktree_state != original.worktree_state
                || snap.submitted_state != original.submitted_state
            {
                return Err(ambiguous.into());
            }
            let merged = targets[owner.group].as_ref().ok_or(unmerged)?;
            if owner.remote != first.remote
                || &merged.tip_sha != tip
                || !proofs[owner.group].covers_submission(merged)
            {
                return Err(unmerged.into());
            }
            // Every group must carry a changed file. A transient staged slice must be
            // exactly the blob published by that group, not an unexplained index edit.
            let (ok, record, _) = run_git_bytes(
                root,
                &["ls-tree", "-z", &merged.submitted_sha, "--", path],
                false,
                true,
            )
            .await?;
            let blob = std::str::from_utf8(&record)
                .ok()
                .and_then(|line| line.split_once('\t'))
                .and_then(|(header, _)| header.split_once(" blob "))
                .map(|(_, oid)| oid);
            if !ok || blob.is_none() || blob == original.head_oid.as_deref() {
                return Err(unmerged.into());
            }
            if snap.index_oid != original.index_oid && snap.index_oid.as_deref() != blob {
                return Err(ambiguous.into());
            }
        }
        if !verify_path_in_remote_tip(root, tip, &original).await? {
            return Err(copy::shared_mismatch(evidence.locale).into());
        }
        Ok(original)
    }
}
