use super::inspect::{
    capture_path_preflight_snapshot, inspect_index_stage_entry, run_git_bytes, sanitize_slug,
    sha256_hex,
};
use super::{TransferConflict, reuse::check_parents, transfer::TransferBase};
use crate::{
    actions::session_store::{
        SubmitPathPreflightSnapshot, SubmitWorktreeEntryState, utc_timestamp_compact,
    },
    repository::types::Change,
};
use serde::Serialize;
use std::{fs, os::unix::fs::PermissionsExt, path::Path};

pub(crate) fn isolated_submit_dir(storage_dir: &Path, repository_id: &str) -> std::path::PathBuf {
    storage_dir
        .join("submit-worktrees")
        .join(sanitize_slug(repository_id))
}

pub(super) enum TransferPayload {
    File { mode: u32, bytes: Vec<u8> },
    Symlink { target: String },
    Absent,
}

impl TransferPayload {
    pub(super) fn to_state(&self) -> SubmitWorktreeEntryState {
        match self {
            Self::File { mode, bytes } => SubmitWorktreeEntryState::File {
                mode: if *mode & 0o111 != 0 { 0o755 } else { 0o644 },
                sha256: sha256_hex(bytes),
            },
            Self::Symlink { target } => SubmitWorktreeEntryState::Symlink {
                target: target.clone(),
            },
            Self::Absent => SubmitWorktreeEntryState::Absent,
        }
    }
}

async fn write_entry_into_worktree(
    dst_root: &Path,
    rel_path: &str,
    entry: &TransferPayload,
) -> Result<(), String> {
    check_parents(dst_root, rel_path)?;
    let dst = dst_root.join(rel_path);
    match entry {
        TransferPayload::Absent => {
            if let Ok(meta) = fs::symlink_metadata(&dst) {
                if meta.file_type().is_dir() {
                    return Err(format!("Cannot delete directory at `{rel_path}`"));
                }
                fs::remove_file(&dst)
                    .map_err(|err| format!("Failed to remove `{rel_path}` in worktree: {err}"))?;
            }
        }
        TransferPayload::File { mode, bytes } => {
            if let Some(parent) = dst.parent() {
                fs::create_dir_all(parent).map_err(|err| {
                    format!("Failed to create parent dirs for `{rel_path}`: {err}")
                })?;
            }
            if let Ok(meta) = fs::symlink_metadata(&dst)
                && meta.file_type().is_symlink()
            {
                fs::remove_file(&dst)
                    .map_err(|err| format!("Failed to replace symlink `{rel_path}`: {err}"))?;
            }
            fs::write(&dst, bytes)
                .map_err(|err| format!("Failed to write `{rel_path}` into worktree: {err}"))?;
            let unix_mode = if *mode & 0o111 != 0 { 0o755 } else { 0o644 };
            fs::set_permissions(&dst, fs::Permissions::from_mode(unix_mode))
                .map_err(|err| format!("Failed to set mode on `{rel_path}`: {err}"))?;
        }
        TransferPayload::Symlink { target } => {
            if let Some(parent) = dst.parent() {
                fs::create_dir_all(parent).map_err(|err| {
                    format!("Failed to create parent dirs for `{rel_path}`: {err}")
                })?;
            }
            if fs::symlink_metadata(&dst).is_ok() {
                fs::remove_file(&dst)
                    .map_err(|err| format!("Failed to replace `{rel_path}` with symlink: {err}"))?;
            }
            std::os::unix::fs::symlink(target, &dst)
                .map_err(|err| format!("Failed to create symlink `{rel_path}`: {err}"))?;
        }
    }
    Ok(())
}

pub(super) async fn extract_transfer_payload(
    original_root: &Path,
    change: &Change,
) -> Result<TransferPayload, String> {
    let use_staged_index = matches!(change.range.kind.as_str(), "partial" | "staged");
    if use_staged_index {
        let index = inspect_index_stage_entry(original_root, &change.path).await?;
        let Some((mode, oid, _)) = index else {
            return Ok(TransferPayload::Absent);
        };
        let (ok, bytes, err) =
            run_git_bytes(original_root, &["cat-file", "blob", &oid], false, true).await?;
        if !ok {
            return Err(format!(
                "Failed to read staged blob {oid} for `{}`: {err}",
                change.path
            ));
        }
        if mode == "120000" {
            let target = String::from_utf8(bytes)
                .map_err(|_| format!("Non-UTF-8 staged symlink target for `{}`", change.path))?;
            return Ok(TransferPayload::Symlink { target });
        }
        let unix_mode = if mode == "100755" { 0o755 } else { 0o644 };
        return Ok(TransferPayload::File {
            mode: unix_mode,
            bytes,
        });
    }

    let full = original_root.join(&change.path);
    match fs::symlink_metadata(&full) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(TransferPayload::Absent),
        Err(err) => Err(format!("Failed to read `{}`: {err}", change.path)),
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                let target = fs::read_link(&full)
                    .map_err(|err| format!("Failed to read symlink `{}`: {err}", change.path))?;
                Ok(TransferPayload::Symlink {
                    target: target.to_string_lossy().into_owned(),
                })
            } else if meta.file_type().is_file() {
                let bytes = fs::read(&full)
                    .map_err(|err| format!("Failed to read `{}`: {err}", change.path))?;
                Ok(TransferPayload::File {
                    mode: meta.permissions().mode() & 0o777,
                    bytes,
                })
            } else {
                Err(format!(
                    "Unsupported filesystem entry type for `{}`",
                    change.path
                ))
            }
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedSubmitWorktree {
    pub group_id: String,
    pub worktree_path: String,
    pub branch: String,
    pub base_ref: String,
    pub base_sha: String,
    pub original_branch: String,
    pub original_head: String,
    pub transferred_paths: Vec<String>,
    pub diff_stat: String,
    pub preflight_snapshots: Vec<SubmitPathPreflightSnapshot>,
}

pub(crate) struct PreparedTransfer {
    group_id: String,
    branch: String,
    base_ref: String,
    reuse_existing_branch: bool,
    base_commit_spec: String,
    base_sha: String,
    original_head: String,
    original_branch: String,
    transfers: Vec<(String, Option<String>, TransferPayload)>,
    snapshots: Vec<SubmitPathPreflightSnapshot>,
    conflicts: Vec<TransferConflict>,
    waited: bool,
}

pub(crate) async fn prepare_transfer(
    original_root: &Path,
    group_id: &str,
    branch: &str,
    base_ref: &str,
    reuse_existing_branch: bool,
    selected_changes: &[Change],
) -> Result<PreparedTransfer, String> {
    let branch_trimmed = branch.trim();
    if branch_trimmed.is_empty()
        || matches!(branch_trimmed, "main" | "master" | "HEAD")
        || branch_trimmed.starts_with('-')
    {
        return Err(format!(
            "Invalid or protected submit development branch name: `{branch_trimmed}`"
        ));
    }
    let (ok_ref, _, err_ref) = run_git_bytes(
        original_root,
        &["check-ref-format", "--branch", branch_trimmed],
        false,
        true,
    )
    .await?;
    if !ok_ref {
        return Err(format!(
            "Invalid Git branch name `{branch_trimmed}`: {err_ref}"
        ));
    }

    let base_trimmed = base_ref.trim();
    if base_trimmed.is_empty() || base_trimmed.starts_with('-') {
        return Err(format!("Invalid base ref `{base_trimmed}`"));
    }
    let base_commit_spec = if reuse_existing_branch {
        format!("refs/heads/{branch_trimmed}^{{commit}}")
    } else {
        format!("{base_trimmed}^{{commit}}")
    };
    let (ok_base, base_out, err_base) = run_git_bytes(
        original_root,
        &["rev-parse", "--verify", &base_commit_spec],
        false,
        true,
    )
    .await?;
    if !ok_base {
        return Err(format!(
            "Base ref `{base_trimmed}` could not be resolved to a commit: {err_base}"
        ));
    }
    let base_sha = String::from_utf8_lossy(&base_out).trim().to_owned();

    let (ok_head, head_out, err_head) = run_git_bytes(
        original_root,
        &["rev-parse", "--verify", "HEAD"],
        false,
        true,
    )
    .await?;
    if !ok_head {
        return Err(format!(
            "Original checkout has no valid HEAD commit: {err_head}"
        ));
    }
    let original_head = String::from_utf8_lossy(&head_out).trim().to_owned();
    let (_, branch_out, _) = run_git_bytes(
        original_root,
        &["symbolic-ref", "--short", "-q", "HEAD"],
        false,
        true,
    )
    .await?;
    let original_branch = {
        let s = String::from_utf8_lossy(&branch_out).trim().to_owned();
        if s.is_empty() { "HEAD".into() } else { s }
    };

    // Extract payloads + preflight snapshots BEFORE touching the filesystem/worktree.
    let mut transfers: Vec<(String, Option<String>, TransferPayload)> = Vec::new();
    let mut preflight_snapshots: Vec<SubmitPathPreflightSnapshot> = Vec::new();
    let mut conflicts = Vec::new();
    for change in selected_changes {
        check_parents(original_root, &change.path)?;
        if let Some(ref prev) = change.previous_path {
            check_parents(original_root, prev)?;
        }
    }
    let base =
        TransferBase::inspect(original_root, &original_head, &base_sha, selected_changes).await?;
    for change in selected_changes {
        let mut payload = extract_transfer_payload(original_root, change).await?;
        let mut snap = capture_path_preflight_snapshot(
            original_root,
            &change.path,
            change.previous_path.clone(),
            &change.range.kind,
            payload.to_state(),
        )
        .await?;
        // Git normalizes regular file modes. Preserve the exact local mode for backup,
        // but compare only executable bits when validating the transfer payload.
        let same_payload = match (&snap.worktree_state, &snap.submitted_state) {
            (
                SubmitWorktreeEntryState::File {
                    mode: a,
                    sha256: local,
                },
                SubmitWorktreeEntryState::File {
                    mode: b,
                    sha256: sent,
                },
            ) => local == sent && (a & 0o111 != 0) == (b & 0o111 != 0),
            (local, sent) => local == sent,
        };
        if change.range.kind != "partial" && !same_payload {
            return Err(format!(
                "Selected file `{}` changed during transfer.",
                change.path
            ));
        }
        if let Some(conflict) = base.replay(original_root, &mut snap, &mut payload).await? {
            conflicts.push(conflict);
        }
        preflight_snapshots.push(snap);
        if let Some(ref prev) = change.previous_path {
            let prev_snap = capture_path_preflight_snapshot(
                original_root,
                prev,
                None,
                &change.range.kind,
                SubmitWorktreeEntryState::Absent,
            )
            .await?;
            preflight_snapshots.push(prev_snap);
        }
        transfers.push((change.path.clone(), change.previous_path.clone(), payload));
    }

    Ok(PreparedTransfer {
        group_id: group_id.into(),
        branch: branch_trimmed.into(),
        base_ref: base_trimmed.into(),
        reuse_existing_branch,
        base_commit_spec,
        base_sha,
        original_head,
        original_branch,
        transfers,
        snapshots: preflight_snapshots,
        waited: !conflicts.is_empty(),
        conflicts,
    })
}

impl PreparedTransfer {
    pub(crate) fn conflicts(&self) -> &[TransferConflict] {
        &self.conflicts
    }

    pub(crate) fn resolution_base(
        &self,
    ) -> Option<crate::actions::session_store::SubmitReviewBase> {
        self.waited
            .then(|| crate::actions::session_store::SubmitReviewBase {
                branch: self.branch.clone(),
                head: self.base_sha.clone(),
            })
    }

    pub(crate) fn snapshots(&self) -> &[SubmitPathPreflightSnapshot] {
        &self.snapshots
    }

    pub(crate) fn resolve(&mut self, path: &str, blocks: &[&str]) -> Result<(), String> {
        let index = self
            .conflicts
            .iter()
            .position(|file| file.path == path)
            .ok_or("Not an unresolved file in the authorized batch.")?;
        let resolved = self.conflicts[index].combine(blocks)?;
        let (_, _, payload) = self
            .transfers
            .iter_mut()
            .find(|(p, _, _)| p == path)
            .ok_or("Missing transfer")?;
        let TransferPayload::File { bytes, .. } = payload else {
            return Err("Not a regular file".into());
        };
        *bytes = resolved;
        let snap = self
            .snapshots
            .iter_mut()
            .find(|s| s.path == path)
            .ok_or("Missing snapshot")?;
        snap.submitted_state = payload.to_state();
        self.conflicts.remove(index);
        Ok(())
    }

    pub(crate) async fn create(
        self,
        storage_dir: &Path,
        repository_id: &str,
        original_root: &Path,
        verify: impl AsyncFnOnce(&[SubmitPathPreflightSnapshot]) -> Result<(), String>,
    ) -> Result<CreatedSubmitWorktree, String> {
        let Self {
            group_id,
            branch,
            base_ref,
            reuse_existing_branch,
            base_commit_spec,
            base_sha,
            original_head,
            original_branch,
            transfers,
            snapshots: preflight_snapshots,
            conflicts,
            waited,
        } = self;
        if let Some(file) = conflicts.first() {
            return Err(super::transfer::conflict(&file.path));
        }
        let branch_trimmed = branch.as_str();
        if waited {
            // A decision or an Agent turn must not retarget a transfer or consume a later edit.
            for (spec, expected) in [("HEAD", &original_head), (&base_commit_spec, &base_sha)] {
                let (ok, live, _) =
                    run_git_bytes(original_root, &["rev-parse", "--verify", spec], false, true)
                        .await?;
                if !ok || String::from_utf8_lossy(&live).trim() != *expected {
                    return Err(
                        "The submission base changed during conflict resolution. Inspect again."
                            .into(),
                    );
                }
            }
            for snap in &preflight_snapshots {
                check_parents(original_root, &snap.path)?;
                let live = capture_path_preflight_snapshot(
                    original_root,
                    &snap.path,
                    snap.previous_path.clone(),
                    &snap.range_kind,
                    snap.submitted_state.clone(),
                )
                .await?;
                if &live != snap {
                    return Err(format!(
                        "`{}` changed during conflict resolution. Inspect again.",
                        snap.path
                    ));
                }
            }
        }

        // Evaluate the source snapshots actually used for replay, not an earlier read of the paths.
        verify(&preflight_snapshots).await?;

        // Create dedicated isolated worktree directory under `<storage_dir>/submit-worktrees/<repo_id>`.
        let base_dir = isolated_submit_dir(storage_dir, repository_id);
        fs::create_dir_all(&base_dir)
            .map_err(|err| format!("Failed to create submit-worktrees directory: {err}"))?;
        let _ = fs::set_permissions(&base_dir, fs::Permissions::from_mode(0o700));
        let wt_name = format!(
            "{}-{}",
            utc_timestamp_compact(),
            sanitize_slug(branch_trimmed)
        );
        let mut wt_path = base_dir.join(&wt_name);
        let mut suffix = 1u32;
        while wt_path.exists() {
            wt_path = base_dir.join(format!("{wt_name}-{suffix}"));
            suffix += 1;
        }

        let wt_str = wt_path.to_string_lossy().into_owned();
        let (ok_add, _, err_add) = if reuse_existing_branch {
            run_git_bytes(
                original_root,
                &["worktree", "add", "--", &wt_str, branch_trimmed],
                false,
                true,
            )
            .await?
        } else {
            run_git_bytes(
                original_root,
                &[
                    "worktree",
                    "add",
                    "-b",
                    branch_trimmed,
                    "--",
                    &wt_str,
                    &base_sha,
                ],
                false,
                true,
            )
            .await?
        };
        if !ok_add {
            return Err(format!(
                "Failed to create isolated worktree for branch `{branch_trimmed}`: {err_add}"
            ));
        }

        // Apply exact scope transfers into the isolated worktree; roll back temp worktree on error.
        let apply_result: Result<(), String> = async {
            let (ok, actual, _) =
                run_git_bytes(&wt_path, &["rev-parse", "HEAD"], false, true).await?;
            if !ok || String::from_utf8_lossy(&actual).trim() != base_sha {
                return Err("The isolated worktree base changed before transfer.".into());
            }
            for (path, prev, payload) in &transfers {
                if let Some(prev_path) = prev {
                    write_entry_into_worktree(&wt_path, prev_path, &TransferPayload::Absent)
                        .await?;
                }
                write_entry_into_worktree(&wt_path, path, payload).await?;
            }
            Ok(())
        }
        .await;
        if let Err(err) = apply_result {
            let _ = run_git_bytes(
                original_root,
                &["worktree", "remove", "--force", "--", &wt_str],
                false,
                true,
            )
            .await;
            if !reuse_existing_branch {
                let _ = run_git_bytes(
                    original_root,
                    &["branch", "-D", "--", branch_trimmed],
                    false,
                    true,
                )
                .await;
            }
            return Err(err);
        }

        let (_, stat_out, _) = run_git_bytes(&wt_path, &["status", "--short"], false, true).await?;
        let diff_stat = String::from_utf8_lossy(&stat_out).trim().to_owned();
        let canonical_wt = fs::canonicalize(&wt_path).unwrap_or(wt_path);

        Ok(CreatedSubmitWorktree {
            group_id,
            worktree_path: canonical_wt.to_string_lossy().into_owned(),
            branch,
            base_ref,
            base_sha,
            original_branch,
            original_head,
            transferred_paths: preflight_snapshots.iter().map(|s| s.path.clone()).collect(),
            diff_stat,
            preflight_snapshots,
        })
    }
}
