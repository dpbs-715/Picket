use super::*;
use crate::{
    actions::session_store,
    i18n::LanguageKind,
    repository::{
        RepositoryStore,
        smoke::{Fixture, git},
        types::{CommitSelection, ReadTarget, WorktreeSnapshot},
    },
};
use serde_json::json;

fn running(tree: &WorktreeSnapshot) -> StoredActionSession {
    serde_json::from_value(json!({
        "runId":"review-run", "repositoryId":tree.repository_id, "worktreeId":tree.worktree_id,
        "gitMetadataId":tree.git_metadata_id, "sessionId":"review-session", "frozenScopeVersion":tree.status_version,
        "actionId":"builtin:cpush", "actionLabel":"C-Push", "profile":"cpush", "branch":tree.branch,
        "initialHead":tree.head, "status":"running", "pushAuthorized":false,
    })).unwrap()
}

async fn restore(
    dir: &Path,
    repo: &RepositoryStore,
    target: &ReadTarget,
    session: StoredActionSession,
) -> ActionSessionSnapshot {
    session_store::upsert_session(dir, session).unwrap();
    let snap = repo.refresh(target).await.unwrap();
    CustomActionCoordinator::default()
        .restore_cpush(dir, repo, &[snap])
        .await
        .unwrap()
        .0
        .remove(0)
}

#[tokio::test]
async fn only_a_matching_completed_journal_can_advance_an_interrupted_step() {
    let fixture = Fixture::new().unwrap();
    let data = tempfile::tempdir().unwrap();
    let repo = RepositoryStore::default();
    let opened = repo.open(&fixture.root).await.unwrap();
    let tree = &opened.worktrees[0];
    let mut session = running(tree);
    let target = session.read_target();
    let selected = tree.files.iter().find(|f| f.path == "part.txt").unwrap();
    let selections = [CommitSelection {
        file_id: selected.id.clone(),
        commit_token: selected.commit_token.clone(),
    }];
    session.frozen_files = repo
        .extract_cpush_scope(&target, &selections, LanguageKind::En)
        .await
        .unwrap()
        .files;
    session.planned_groups.push(CPushCommitGroup {
        id: "g1".into(),
        message: "test: land first step".into(),
        file_ids: vec![selected.id.clone()],
        step_request_id: None,
    });
    let mut pending = None;
    let reply = CustomActionCoordinator::default()
        .execute_planned_groups(
            data.path(),
            &repo,
            "retry-attempt",
            &mut session,
            &mut |event| {
                if event.session.status == ActionSessionStatus::Running {
                    pending = session_store::load_all_sessions(data.path()).pop();
                }
                Ok(())
            },
        )
        .await
        .unwrap();
    let pending = pending.expect("plan saved before the very first write");
    assert_eq!(
        pending.planned_groups[0].step_request_id.as_deref(),
        Some("retry-attempt-s1")
    );
    assert!(pending.commits.is_empty());
    let head = git(&fixture.root, &["rev-parse", "HEAD"]).unwrap();
    let restored = restore(data.path(), &repo, &target, pending.clone()).await;
    assert_eq!(restored.commits, reply.session.commits);
    assert_eq!(restored.committed_file_ids, vec![selected.id.clone()]);
    assert!(!restored.can_retry_remaining);
    for id in [None, Some("no-such-record"), Some("../not-an-attempt")] {
        let mut missing = pending.clone();
        missing.planned_groups[0].step_request_id = id.map(str::to_owned);
        let unverified = restore(data.path(), &repo, &target, missing).await;
        assert!(unverified.commits.is_empty());
        assert!(!unverified.can_retry_remaining);
    }
    let mut wrong = pending.clone();
    wrong.planned_groups[0].file_ids = vec!["wrong-file".into()];
    assert!(
        restore(data.path(), &repo, &target, wrong)
            .await
            .commits
            .is_empty()
    );
    let record_path = fixture
        .root
        .join(".git/picket/commits/retry-attempt-s1.json");
    let original: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&record_path).unwrap()).unwrap();
    for (field, value) in [
        ("tree", json!("mismatch")),
        ("commit", json!(null)),
        ("parent", json!("wrong")),
    ] {
        let mut record = original.clone();
        record[field] = value;
        std::fs::write(&record_path, serde_json::to_vec(&record).unwrap()).unwrap();
        assert!(
            restore(data.path(), &repo, &target, pending.clone())
                .await
                .commits
                .is_empty()
        );
    }
    assert_eq!(git(&fixture.root, &["rev-parse", "HEAD"]).unwrap(), head);

    // The second planned file is still dirty; another client committed something else.
    let lock = tree
        .files
        .iter()
        .find(|f| f.path == "pnpm-lock.yaml")
        .unwrap();
    session.status = ActionSessionStatus::Running;
    session.push_authorized = true;
    session.planned_groups.push(CPushCommitGroup {
        id: "g2".into(),
        message: "chore: update lockfile".into(),
        file_ids: vec![lock.id.clone()],
        step_request_id: Some("retry-attempt-s2".into()),
    });
    std::fs::write(fixture.root.join("outside.txt"), "not in either group").unwrap();
    git(&fixture.root, &["add", "--", "outside.txt"]).unwrap();
    git(
        &fixture.root,
        &["commit", "-m", "test: unrelated outside change"],
    )
    .unwrap();
    let current = restore(data.path(), &repo, &target, session).await;
    assert_eq!(current.commits, reply.session.commits);
    assert_eq!(current.status, ActionSessionStatus::NeedsDecision);
    assert!(!current.can_retry_remaining);
    assert_eq!(
        current
            .message
            .unwrap()
            .options
            .unwrap()
            .iter()
            .map(|o| o.id.as_str())
            .collect::<Vec<_>>(),
        ["dismiss-session"]
    );
}

#[tokio::test]
async fn a_failed_step_save_stops_writes_and_keeps_the_actual_commit_result() {
    let fixture = Fixture::new().unwrap();
    let data = tempfile::tempdir().unwrap();
    let repo = RepositoryStore::default();
    let opened = repo.open(&fixture.root).await.unwrap();
    let tree = &opened.worktrees[0];
    let mut session = running(tree);
    let selections: Vec<_> = tree
        .files
        .iter()
        .filter(|file| matches!(file.path.as_str(), "part.txt" | "pnpm-lock.yaml"))
        .map(|file| CommitSelection {
            file_id: file.id.clone(),
            commit_token: file.commit_token.clone(),
        })
        .collect();
    session.frozen_files = repo
        .extract_cpush_scope(&session.read_target(), &selections, LanguageKind::En)
        .await
        .unwrap()
        .files;
    session.planned_groups = selections
        .iter()
        .map(|file| CPushCommitGroup {
            id: file.file_id.clone(),
            message: "test: step".into(),
            file_ids: vec![file.file_id.clone()],
            step_request_id: None,
        })
        .collect();
    let storage = data.path().join("storage");
    let original = git(&fixture.root, &["rev-parse", "HEAD"]).unwrap();
    std::fs::write(&storage, "blocked").unwrap();
    let blocked = CustomActionCoordinator::default()
        .execute_planned_groups(
            &storage,
            &repo,
            "blocked",
            &mut session.clone(),
            &mut |_| panic!("no step before checkpoint"),
        )
        .await
        .unwrap();
    assert_eq!(blocked.session.status, ActionSessionStatus::Failed);
    assert!(blocked.session.commits.is_empty());
    assert_eq!(
        git(&fixture.root, &["rev-parse", "HEAD"]).unwrap(),
        original
    );
    std::fs::remove_file(&storage).unwrap();
    let backup = data.path().join("before-commit");
    let failed = CustomActionCoordinator::default()
        .execute_planned_groups(&storage, &repo, "landed", &mut session, &mut |_| {
            std::fs::rename(&storage, &backup).unwrap();
            std::fs::write(&storage, "blocked").unwrap();
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(failed.session.status, ActionSessionStatus::Failed);
    assert_eq!(failed.session.commits.len(), 1);
    let tip = String::from_utf8(git(&fixture.root, &["rev-parse", "HEAD"]).unwrap()).unwrap();
    assert_eq!(failed.session.commits[0].oid, tip.trim());
    let recovered = CustomActionCoordinator::default()
        .restore_cpush(&backup, &repo, &repo.cached_snapshots_in_order())
        .await
        .unwrap()
        .0;
    assert_eq!(recovered[0].commits, failed.session.commits);
    assert!(recovered[0].can_retry_remaining);
    assert_eq!(
        git(&fixture.root, &["rev-parse", "HEAD"]).unwrap(),
        tip.as_bytes()
    );
}

#[tokio::test]
async fn reconnect_preserves_a_live_question_and_does_not_rewrite_the_session_file() {
    let fixture = Fixture::new().unwrap();
    let data = tempfile::tempdir().unwrap();
    let repo = RepositoryStore::default();
    let snapshots = [repo.open(&fixture.root).await.unwrap()];
    let coordinator = CustomActionCoordinator::default();
    coordinator
        .restore_cpush(data.path(), &repo, &snapshots)
        .await
        .unwrap();
    let _active = coordinator.track_operation();
    let mut session = running(&snapshots[0].worktrees[0]);
    session.profile = ActionProfileKind::CustomAction;
    coordinator
        .persist_session(data.path(), &session)
        .await
        .unwrap();
    session.status = ActionSessionStatus::NeedsDecision;
    session.pending_call_id = Some("question-1".into());
    coordinator.save_session_in_memory(&session).unwrap();
    let (active, _) = coordinator
        .restore_cpush(data.path(), &repo, &snapshots)
        .await
        .unwrap();
    assert_eq!(active[0].pending_call_id.as_deref(), Some("question-1"));
    assert!(
        coordinator
            .has_active_session_for_repository(&session.repository_id)
            .unwrap()
    );
    assert_eq!(
        session_store::load_all_sessions(data.path())[0].status,
        ActionSessionStatus::Running
    );
    let (cold, _) = CustomActionCoordinator::default()
        .restore_cpush(data.path(), &repo, &snapshots)
        .await
        .unwrap();
    assert_eq!(cold[0].status, ActionSessionStatus::Interrupted);
}
