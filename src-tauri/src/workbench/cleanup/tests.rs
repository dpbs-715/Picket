use super::*;
use crate::{
    actions::session_store::ACTION_SESSIONS_FILE,
    repo_lock::{RepoWriteCoordinator, RepoWriteKind},
};
use serde_json::{Value, json};
use std::{fs, os::unix::fs::PermissionsExt};

fn row(id: &str, status: &str) -> Value {
    json!({"runId":id, "repositoryId":"repo", "worktreeId":"wt", "sessionId":"session",
        "profile":"customAction", "actionId":"review", "actionLabel":"Review", "status":status,
        "futureField":{"important":true}})
}

fn save(dir: &Path, rows: &[Value]) -> PathBuf {
    let path = dir.join(ACTION_SESSIONS_FILE);
    fs::write(
        &path,
        json!({"version":4,"sessions":rows, "extra":42}).to_string(),
    )
    .unwrap();
    path
}

#[tokio::test]
async fn only_completed_disposable_history_is_pruned_from_disk() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let mut keep: Vec<_> = [
        "running",
        "failed",
        "pushFailed",
        "interrupted",
        "cancelled",
        "needsDecision",
        "waitingManual",
        "conflict",
    ]
    .iter()
    .map(|status| row(status, status))
    .collect();
    let mut owned = row("submit", "done");
    owned["submitLedger"] = json!({"groups":[{"groupId":"g","worktreePath":"/isolated"}]});
    keep.push(owned);
    let mut previous = row("receipt", "done");
    previous["submitLedger"] = json!({"groups":[{"groupId":"g","worktreeRemoved":true}]});
    keep.push(previous);
    let mut uncertain = row("unknown", "done");
    uncertain["submitLedger"] = json!({"cleanup":{"branchUpdate":{"status":"unverified", "requestId":"r", "targetHead":"head"}}});
    keep.push(uncertain);
    let mut edits = row("edits", "done");
    edits["editedFileHashes"] = json!({"draft.txt":"checkpoint"});
    keep.push(edits);
    let mut retry = row("retry", "done");
    retry["canRetryRemaining"] = true.into();
    keep.push(retry);
    let mut rows = keep.clone();
    rows.push(row("finished", "done"));
    let path = save(root, &rows);
    let settings = root.join("workbench-state.json");
    fs::write(&settings, b"drafts").unwrap();
    let actions = CustomActionCoordinator::default();
    let before = fs::read(&path).unwrap();
    let mut request = preview(&actions, root, root.to_owned()).await;
    assert_eq!(request.history.as_ref().unwrap().count, 1);
    assert_eq!(fs::read(&path).unwrap(), before);
    request.temporary = None;
    let report = clean(&actions, root, root.to_owned(), request).await;
    assert!(!report.failed);
    assert_eq!(report.removed_run_ids, ["finished"]);
    assert_eq!(report.skipped, 0);
    assert_eq!(
        fs::metadata(&path).unwrap().permissions().mode() & 0o777,
        0o600
    );
    let after: Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(after, json!({"version":4,"sessions":keep,"extra":42}));
    assert_eq!(fs::read(&settings).unwrap(), b"drafts");
    assert_eq!(
        preview(&actions, root, root.to_owned())
            .await
            .history
            .unwrap()
            .count,
        0
    );
}

#[tokio::test]
async fn stale_preview_busy_repository_and_corruption_never_expand_a_cleanup() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let writes = RepoWriteCoordinator::default();
    let actions = CustomActionCoordinator::new(writes.clone(), Default::default());
    let path = save(root, &[row("old", "done")]);
    let first = preview(&actions, root, root.to_owned()).await;
    save(root, &[row("new", "done")]);
    let bytes = fs::read(&path).unwrap();
    let stale = clean(&actions, root, root.to_owned(), first).await;
    assert_eq!(stale.skipped, 1);
    assert!(stale.removed_run_ids.is_empty());
    let lease = writes
        .try_acquire_silent("repo", RepoWriteKind::CustomAction)
        .unwrap();
    let request = preview(&actions, root, root.to_owned()).await;
    let busy = clean(&actions, root, root.to_owned(), request).await;
    assert_eq!(busy.skipped, 1);
    assert!(busy.removed_run_ids.is_empty());
    assert_eq!(fs::read(&path).unwrap(), bytes);
    drop(lease);
    let request = preview(&actions, root, root.to_owned()).await;
    fs::write(&path, b"{bad data").unwrap();
    let result = clean(&actions, root, root.to_owned(), request).await;
    assert!(result.failed && result.removed_run_ids.is_empty());
    assert_eq!(result.skipped, 1);
    let preview = preview(&actions, root, root.to_owned()).await;
    assert!(preview.history.is_none() && preview.temporary.is_some());
    assert_eq!(fs::read(&path).unwrap(), b"{bad data");
    assert_eq!(fs::read_dir(root).unwrap().count(), 1);
}

#[tokio::test]
async fn temporary_only_rechecks_the_exact_set_and_does_not_read_or_migrate_history() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let actions = CustomActionCoordinator::default();
    let legacy = root.join("cpush-sessions.json");
    fs::write(&legacy, b"invalid legacy file").unwrap();
    let orphan = |name| {
        let path = root.join(name);
        fs::create_dir(&path).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
        let marker = path.join(".picket-scratch-v1.lock");
        fs::write(&marker, []).unwrap();
        fs::set_permissions(marker, fs::Permissions::from_mode(0o600)).unwrap();
        path
    };
    let old = orphan("picket-ide-older");
    let request = preview(&actions, root, root.to_owned()).await;
    assert!(request.history.is_none());
    assert_eq!(request.temporary.as_ref().unwrap().count, 1);
    let new = orphan("picket-shell-newer");
    let report = clean(&actions, root, root.to_owned(), request).await;
    assert_eq!(report.skipped, 1);
    assert!(old.exists() && new.exists());
    let request = preview(&actions, root, root.to_owned()).await;
    let report = clean(&actions, root, root.to_owned(), request).await;
    assert_eq!(report.temporary_removed, 2);
    assert!(!old.exists() && !new.exists());
    assert_eq!(fs::read(&legacy).unwrap(), b"invalid legacy file");
    assert_eq!(fs::read_dir(root).unwrap().count(), 1);
}
