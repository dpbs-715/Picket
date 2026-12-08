use std::{fs, path::Path};

use crate::actions::{
    session_store::{SubmitPathPreflightSnapshot, SubmitWorktreeEntryState},
    submit_worktree::{
        inspect_index_stage_entry, inspect_worktree_entry, run_git_bytes, sha256_hex,
    },
};

use super::coverage::MergedTargetProof;

pub(super) async fn verify_path_in_remote_tip(
    original_root: &Path,
    remote_tip_sha: &str,
    snap: &SubmitPathPreflightSnapshot,
) -> Result<bool, String> {
    let (ok_tree, tree_out, _) = run_git_bytes(
        original_root,
        &["ls-tree", "-z", remote_tip_sha, "--", &snap.path],
        false,
        true,
    )
    .await?;
    if !ok_tree {
        return Ok(false);
    }
    let record = tree_out.split(|b| *b == 0).find(|r| !r.is_empty());
    match (&snap.submitted_state, record) {
        (SubmitWorktreeEntryState::Absent, None) => Ok(true),
        (SubmitWorktreeEntryState::Absent, Some(_)) => Ok(false),
        (_, None) => Ok(false),
        (
            SubmitWorktreeEntryState::File {
                mode: expected_mode,
                sha256: expected_sha,
            },
            Some(rec),
        ) => {
            let Some(tab) = rec.iter().position(|b| *b == b'\t') else {
                return Ok(false);
            };
            let header = std::str::from_utf8(&rec[..tab]).unwrap_or("");
            let parts: Vec<&str> = header.split_whitespace().collect();
            if parts.len() != 3 || parts[1] != "blob" {
                return Ok(false);
            }
            let git_mode = parts[0];
            let expected_exec = (*expected_mode & 0o111) != 0;
            let actual_exec = git_mode == "100755";
            if (git_mode != "100644" && git_mode != "100755") || expected_exec != actual_exec {
                return Ok(false);
            }
            let oid = parts[2];
            let (ok_blob, bytes, _) =
                run_git_bytes(original_root, &["cat-file", "blob", oid], false, true).await?;
            Ok(ok_blob && sha256_hex(&bytes) == *expected_sha)
        }
        (
            SubmitWorktreeEntryState::Symlink {
                target: expected_target,
            },
            Some(rec),
        ) => {
            let Some(tab) = rec.iter().position(|b| *b == b'\t') else {
                return Ok(false);
            };
            let header = std::str::from_utf8(&rec[..tab]).unwrap_or("");
            let parts: Vec<&str> = header.split_whitespace().collect();
            if parts.len() != 3 || parts[0] != "120000" {
                return Ok(false);
            }
            let oid = parts[2];
            let (ok_blob, bytes, _) =
                run_git_bytes(original_root, &["cat-file", "blob", oid], false, true).await?;
            Ok(ok_blob && String::from_utf8_lossy(&bytes) == expected_target.as_str())
        }
    }
}

async fn verify_index_unchanged(
    root: &Path,
    snap: &SubmitPathPreflightSnapshot,
) -> Result<(), String> {
    let live_index = inspect_index_stage_entry(root, &snap.path).await?;
    let expected_index = match (&snap.index_mode, &snap.index_oid, &snap.index_sha256) {
        (Some(m), Some(o), Some(s)) => Some((m.clone(), o.clone(), s.clone())),
        _ => None,
    };
    if live_index != expected_index {
        return Err("Index entry changed after preflight snapshot.".into());
    }
    Ok(())
}

pub(super) async fn verify_snapshot_unchanged(
    root: &Path,
    snap: &SubmitPathPreflightSnapshot,
) -> Result<(), String> {
    verify_index_unchanged(root, snap).await?;
    if inspect_worktree_entry(root, &snap.path).await? != snap.worktree_state {
        return Err("Working-tree file changed after preflight snapshot.".into());
    }
    Ok(())
}

pub(super) fn can_recheck_action_edit(snap: &SubmitPathPreflightSnapshot) -> bool {
    snap.range_kind == "unstaged"
        && snap.previous_path.is_none()
        && matches!(snap.index_mode.as_deref(), Some("100644" | "100755"))
        && snap.index_oid.is_some()
        && snap.index_oid == snap.head_oid
        && snap.worktree_state == snap.submitted_state
        && matches!(snap.worktree_state, SubmitWorktreeEntryState::File { .. })
}

pub(super) async fn snapshot_for_cleanup(
    root: &Path,
    snap: &SubmitPathPreflightSnapshot,
    action_edit_hash: Option<&String>,
    merge: Option<&MergedTargetProof>,
) -> Result<SubmitPathPreflightSnapshot, String> {
    let action_edit_proof = action_edit_hash
        .zip(merge)
        .filter(|_| can_recheck_action_edit(snap));
    let Some((action_hash, merge)) = action_edit_proof else {
        verify_snapshot_unchanged(root, snap).await?;
        return Ok(snap.clone());
    };

    verify_index_unchanged(root, snap).await?;
    let canonical_root = fs::canonicalize(root).map_err(|err| err.to_string())?;
    let full_path = canonical_root.join(&snap.path);
    if fs::canonicalize(&full_path).ok().as_ref() != Some(&full_path) {
        return Err("Action-edited file is missing or no longer at its recorded path.".into());
    }
    let live = inspect_worktree_entry(root, &snap.path).await?;
    if live == snap.worktree_state {
        return Ok(snap.clone());
    }
    if !matches!(
        (&snap.worktree_state, &live),
        (SubmitWorktreeEntryState::File { mode: before, .. }, SubmitWorktreeEntryState::File { mode, sha256 })
            if mode == before && sha256 == action_hash
    ) {
        return Err("Working-tree file changed after the recorded action edit.".into());
    }

    // Reconcile only the bytes Picket recorded changing, not arbitrary later drafts.
    let verified = SubmitPathPreflightSnapshot {
        worktree_state: live.clone(),
        submitted_state: live,
        ..snap.clone()
    };
    if !verify_path_in_remote_tip(root, &merge.submitted_sha, &verified).await?
        || !verify_path_in_remote_tip(root, &merge.tip_sha, &verified).await?
    {
        return Err(
            "Action-edited content does not match the submitted commit and live merged target."
                .into(),
        );
    }
    Ok(verified)
}
