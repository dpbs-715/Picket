//! Manual history pruning is not restoration: never migrate, truncate, repair or
//! rewrite the remaining sessions through a lossy runtime projection here.
use super::{
    schema::{ACTION_SESSIONS_VERSION, LEGACY_CPUSH_SESSIONS_FILE},
    sessions_file_path,
};
use crate::{
    actions::{
        lifecycle::SessionStep,
        types::{ActionSessionStatus, StoredActionSession},
    },
    storage::{self, cleanup::CleanupGroup},
};
use serde::Deserialize;
use serde_json::Value;
use std::{collections::HashSet, fs, os::unix::fs::MetadataExt, path::Path};

pub(in crate::actions) fn disposable(session: &StoredActionSession) -> bool {
    let ledger = &session.submit_ledger;
    session.status == ActionSessionStatus::Done
        && matches!(session.step, None | Some(SessionStep::Done(_)))
        && session.pending_call_id.is_none()
        && session.first_remote_push.is_none()
        && session.tracked_push.is_none()
        && !session.has_pending_cleanup()
        && !ledger.needs_duplicate_cleanup()
        && ledger.pending_local_cleanup.is_empty()
        && ledger.groups.iter().all(|group| group.worktree_removed)
        && ledger.cleanup.as_ref().is_none_or(|record| {
            record.retained_paths.is_empty()
                && record.sync.as_ref().is_none_or(|sync| !sync.is_warning())
        })
}

/// The caller holds the session file lock through eligibility, repository
/// reservation, atomic persistence and eviction of matching memory entries.
pub(in crate::actions) fn prune(
    dir: &Path,
    expected: Option<&CleanupGroup>,
    mut reserve: impl FnMut(&StoredActionSession) -> bool,
) -> Result<(CleanupGroup, Vec<String>), String> {
    let path = sessions_file_path(dir);
    let unavailable = || "Session history is unavailable".to_owned();
    if dir.is_symlink()
        || dir
            .join(LEGACY_CPUSH_SESSIONS_FILE)
            .try_exists()
            .map_err(|_| unavailable())?
    {
        return Err(unavailable());
    }
    match path.symlink_metadata() {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok((CleanupGroup::of::<Value>(&[])?, Vec::new()));
        }
        Ok(meta) if meta.is_file() && meta.nlink() == 1 => {}
        _ => return Err(unavailable()),
    }
    let mut document: Value = serde_json::from_slice(&fs::read(&path).map_err(|_| unavailable())?)
        .map_err(|_| unavailable())?;
    if document["version"] != ACTION_SESSIONS_VERSION {
        return Err(unavailable());
    }
    let rows = document["sessions"]
        .as_array_mut()
        .ok_or_else(unavailable)?;
    let mut ids = HashSet::new();
    let sessions: Vec<StoredActionSession> = rows
        .iter()
        .map(|row| {
            let session = StoredActionSession::deserialize(row).map_err(|_| unavailable())?;
            if session.run_id.trim().is_empty() || !ids.insert(session.run_id.clone()) {
                return Err(unavailable());
            }
            Ok(session)
        })
        .collect::<Result<_, String>>()?;
    // Submit recovery can borrow receipts from older runs in the same repository.
    let recovering: HashSet<_> = sessions
        .iter()
        .filter(|s| !disposable(s))
        .map(|s| &s.repository_id)
        .collect();
    let candidates: Vec<_> = sessions
        .iter()
        .zip(rows.iter())
        .filter(|(s, _)| {
            disposable(s)
                && ((s.submit_ledger.groups.is_empty() && s.edited_file_hashes.is_empty())
                    || !recovering.contains(&s.repository_id))
        })
        .collect();
    let group = CleanupGroup::of(&candidates.iter().map(|(_, row)| row).collect::<Vec<_>>())?;
    if expected != Some(&group) {
        return Ok((group, Vec::new()));
    }
    let removed: Vec<_> = candidates
        .into_iter()
        .filter(|(s, _)| reserve(s))
        .map(|(s, _)| s.run_id.clone())
        .collect();
    if !removed.is_empty() {
        rows.retain(|row| !removed.iter().any(|id| row["runId"] == *id));
        storage::write_json_atomic(dir, &path, &document, false)?;
    }
    Ok((group, removed))
}
