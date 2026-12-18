//! A reviewed branch may already be checked out. Never force-remove or reset that checkout.
use super::{
    create::{TransferPayload, extract_transfer_payload},
    inspect::{
        capture_path_preflight_snapshot, ensure_no_git_operation, inspect_index_stage_entry,
        inspect_worktree_entry, run_git_bytes, validate_repo_relative_path,
    },
    parse_worktree_list,
};
use crate::{
    actions::session_store::{
        SubmitPathPreflightSnapshot, SubmitReviewBase, SubmitWorktreeEntryState as Entry,
    },
    repository::types::Change,
};
use std::{fs, io::Write, os::unix::fs::PermissionsExt, path::Path};
use tempfile::NamedTempFile;

pub(crate) struct ReviewTransfer {
    pub snapshots: Vec<SubmitPathPreflightSnapshot>,
    files: Vec<Vec<u8>>,
}

fn check_parents(root: &Path, path: &str) -> Result<(), String> {
    validate_repo_relative_path(path)?;
    let mut parent = root.to_path_buf();
    for component in Path::new(path).parent().unwrap().components() {
        parent.push(component);
        match fs::symlink_metadata(&parent) {
            Ok(meta) if meta.is_dir() => (),
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => break,
            _ => return Err(format!("Unsafe parent directory for review file `{path}`.")),
        }
    }
    Ok(())
}

fn matches_index(entry: &Entry, index: Option<(String, String, String)>) -> bool {
    match (entry, index) {
        (Entry::Absent, None) => true,
        (Entry::File { mode, sha256 }, Some((index_mode, _, hash))) => {
            sha256 == &hash && format!("100{mode:o}") == index_mode
        }
        _ => false,
    }
}

pub(crate) async fn verify_review_sources(
    root: &Path,
    snapshots: &[SubmitPathPreflightSnapshot],
) -> Result<(), String> {
    for snap in snapshots {
        let path = &snap.path;
        check_parents(root, path)?;
        let matches = if snap.range_kind == "unstaged" {
            inspect_worktree_entry(root, path).await? == snap.submitted_state
        } else {
            matches_index(
                &snap.submitted_state,
                inspect_index_stage_entry(root, path).await?,
            )
        };
        if !matches {
            return Err(format!(
                "Review source `{path}` changed after transfer. Recheck the selected files."
            ));
        }
    }
    Ok(())
}

impl ReviewTransfer {
    pub async fn prepare(root: &Path, selected: &[Change]) -> Result<Self, String> {
        let mut snapshots = Vec::new();
        let mut files = Vec::new();
        for change in selected {
            let path = &change.path;
            check_parents(root, path)?;
            if change.previous_path.is_some() || change.submodule == Some(true) {
                return Err(format!(
                    "Cannot transfer a rename or submodule `{path}` as a review fix."
                ));
            }
            let payload = extract_transfer_payload(root, change).await?;
            let state = payload.to_state();
            let TransferPayload::File { bytes, .. } = payload else {
                return Err(format!("Review fixes require regular files: `{path}`."));
            };
            let snapshot =
                capture_path_preflight_snapshot(root, path, None, &change.range.kind, state)
                    .await?;
            files.push(bytes);
            snapshots.push(snapshot);
        }
        Ok(Self { snapshots, files })
    }

    pub async fn apply(
        &self,
        original: &Path,
        target: &Path,
        base: &SubmitReviewBase,
    ) -> Result<String, String> {
        // Preflight the entire batch before the first write. On I/O failure, a retry can
        // recognize completed files by their exact submitted state, without deleting anything.
        let before = verify_review_worktree(original, target, base, &self.snapshots, true).await?;
        for ((snapshot, bytes), prior) in self.snapshots.iter().zip(&self.files).zip(before) {
            if prior == snapshot.submitted_state {
                continue;
            }
            let path = &snapshot.path;
            let Entry::File { mode, .. } = &snapshot.submitted_state else {
                return Err(format!("Missing review file `{path}`."));
            };
            let dst = target.join(path);
            let parent = dst.parent().unwrap();
            check_parents(target, path)?;
            fs::create_dir_all(parent).map_err(|err| err.to_string())?;
            let mut temp = NamedTempFile::new_in(parent).map_err(|err| err.to_string())?;
            temp.write_all(bytes).map_err(|err| err.to_string())?;
            temp.as_file()
                .set_permissions(fs::Permissions::from_mode(*mode))
                .map_err(|err| err.to_string())?;
            if inspect_worktree_entry(target, path).await? != prior {
                return Err(format!("Review file `{path}` changed during transfer."));
            }
            temp.persist(dst).map_err(|err| err.to_string())?;
        }
        let (ok, out, err) = run_git_bytes(target, &["status", "--short"], false, true).await?;
        if !ok {
            return Err(err);
        }
        Ok(String::from_utf8_lossy(&out).trim().to_owned())
    }
}

pub(crate) async fn verify_review_worktree(
    original: &Path,
    target: &Path,
    base: &SubmitReviewBase,
    snapshots: &[SubmitPathPreflightSnapshot],
    allow_clean_destinations: bool,
) -> Result<Vec<Entry>, String> {
    let entries = parse_worktree_list(original, &[]).await?;
    if !entries.iter().any(|entry| {
        Path::new(&entry.path) == target
            && !entry.is_original_checkout
            && !entry.locked
            && !entry.prunable
            && entry.branch.as_ref() == Some(&base.branch)
            && entry.head.as_ref() == Some(&base.head)
    }) {
        return Err("The isolated worktree is unavailable, locked, or no longer at the reviewed branch and HEAD.".into());
    }
    let common = async |root: &Path| {
        let (ok, out, err) = run_git_bytes(
            root,
            &[
                "rev-parse",
                "--path-format=absolute",
                "--git-common-dir",
                "--show-toplevel",
            ],
            false,
            true,
        )
        .await?;
        let text = std::str::from_utf8(&out).map_err(|_| "Invalid Git checkout path")?;
        let mut paths = text.lines();
        let dir = paths.next().ok_or("Missing Git common directory")?;
        if !ok || paths.next().map(Path::new) != Some(root) || paths.next().is_some() {
            return Err(format!("Cannot verify checkout root: {err}"));
        }
        Ok(dir.to_owned())
    };
    if common(original).await? != common(target).await? {
        return Err("The isolated worktree belongs to another repository.".into());
    }
    ensure_no_git_operation(target).await?;
    let (ok, out, err) = run_git_bytes(
        target,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
            "--ignored",
            "--ignore-submodules=none",
        ],
        false,
        true,
    )
    .await?;
    if !ok {
        return Err(format!("Cannot check isolated worktree: {err}"));
    }
    for record in out.split(|b| *b == 0).filter(|r| !r.is_empty()) {
        let path = record
            .get(3..)
            .and_then(|p| std::str::from_utf8(p).ok())
            .ok_or("Invalid worktree status")?;
        if !(record.starts_with(b" M ") || record.starts_with(b"?? "))
            || !snapshots.iter().any(|snap| snap.path == path)
        {
            return Err(format!(
                "The isolated worktree contains other pending changes at `{path}`; keep them in place."
            ));
        }
    }
    let mut before = Vec::new();
    for snap in snapshots {
        let path = &snap.path;
        check_parents(target, path)?;
        let current = inspect_worktree_entry(target, path).await?;
        let index = inspect_index_stage_entry(target, path).await?;
        let clean = matches_index(&current, index);
        if current != snap.submitted_state && !(allow_clean_destinations && clean) {
            return Err(format!(
                "Review file `{path}` differs from the authorized transfer; keep it in place."
            ));
        }
        before.push(current);
    }
    Ok(before)
}
