use super::{
    WorkbenchPersistence,
    types::{PersistedWorktreeState, WorkbenchSaveRequest},
};
use crate::repository::{RepositoryStore, smoke::Fixture};
use std::{path::Path, time::Instant};

async fn register(storage: &Path, count: usize) -> (Vec<Fixture>, Vec<String>, String) {
    let mut fixtures = Vec::new();
    let store = RepositoryStore::default();
    let mut request: WorkbenchSaveRequest =
        serde_json::from_str(include_str!("../../../shared/fixtures/workbench-save.json")).unwrap();
    request.repository_settings.clear();
    request.worktrees.clear();
    request.navigation_usage.clear();
    let mut order = Vec::new();
    for i in 0..count {
        let fixture = Fixture::new().unwrap();
        let snapshot = store.open(&fixture.root).await.unwrap();
        request.active_worktree_id = Some(snapshot.worktrees[1].worktree_id.clone());
        order.push(snapshot.repository.id);
        for tree in snapshot.worktrees {
            request.worktrees.push(PersistedWorktreeState {
                repository_id: tree.repository_id,
                worktree_id: tree.worktree_id,
                prompt_text: format!("draft-{i}"),
                selected_ids: vec![],
                unselected_ids: vec!["not-selected".into()],
                scope_version: tree.status_version,
                run_discovery: None,
                tab: None,
            });
        }
        fixtures.push(fixture);
    }
    let active = request.active_worktree_id.clone().unwrap();
    assert!(
        WorkbenchPersistence::default()
            .save(storage, &store, request)
            .await
            .unwrap()
    );
    (fixtures, order, active)
}

#[tokio::test]
async fn deferred_scans_preserve_order_and_unsent_drafts_across_autosaves_and_reconnect() {
    let data = tempfile::tempdir().unwrap();
    let (_fixtures, order, active) = register(data.path(), 3).await;
    let service = WorkbenchPersistence::default();
    let store = RepositoryStore::default();
    let reply = service.restore(data.path(), &store).await.unwrap();
    assert_eq!(reply.repository_order, order);
    assert_eq!(reply.snapshots.len(), 1);
    assert_eq!(reply.snapshots[0].repository.id, order[2]);
    assert!(
        store
            .lock_open_repository(&order[0], reply.locale)
            .await
            .is_err()
    );
    let mut request: WorkbenchSaveRequest =
        serde_json::from_str(include_str!("../../../shared/fixtures/workbench-save.json")).unwrap();
    request.writer_id = reply.writer_id;
    request.active_worktree_id = Some(active.clone());
    request.worktrees = reply
        .worktrees
        .into_iter()
        .filter(|tree| tree.repository_id == order[2])
        .collect();
    request.worktrees[0].prompt_text = "typed while loading".into();
    request.repository_settings.clear();
    assert!(
        service
            .save(data.path(), &store, request.clone())
            .await
            .unwrap()
    );
    let reconnected = service.restore(data.path(), &store).await.unwrap();
    assert_eq!(reconnected.repository_order, order);
    assert_eq!(reconnected.worktrees.len(), 6);
    assert!(
        service
            .finish_restore(&store, reply.writer_id, reply.locale)
            .await
            .is_err()
    );
    let batch = service
        .finish_restore(&store, reconnected.writer_id, reply.locale)
        .await
        .unwrap();
    assert_eq!(
        batch
            .snapshots
            .iter()
            .map(|repo| &repo.repository.id)
            .collect::<Vec<_>>(),
        vec![&order[0], &order[1]]
    );
    // Rust has registered the background repositories, but the window hasn't received the reply yet.
    request.writer_id = reconnected.writer_id;
    assert!(service.save(data.path(), &store, request).await.unwrap());
    let final_state = service.restore(data.path(), &store).await.unwrap();
    assert!(final_state.repository_order.is_empty());
    assert_eq!(final_state.worktrees.len(), 6);
    assert!(
        final_state
            .worktrees
            .iter()
            .any(|tree| tree.prompt_text == "typed while loading")
    );
    assert_eq!(
        final_state
            .worktrees
            .iter()
            .filter(|tree| tree.prompt_text == "draft-0")
            .count(),
        2
    );
    assert_eq!(final_state.active_worktree_id, Some(active));
}

#[tokio::test]
async fn recovery_reads_live_git_for_unfinished_sessions_before_deferring_other_repositories() {
    use crate::{
        actions::{
            CustomActionCoordinator, session_store,
            types::{ActionSessionStatus, StoredActionSession},
        },
        models::store::ModelStore,
        repository::editor::EditorLauncher,
    };
    let data = tempfile::tempdir().unwrap();
    let (fixtures, order, _) = register(data.path(), 3).await;
    let seed = RepositoryStore::default()
        .open(&fixtures[0].root)
        .await
        .unwrap();
    let tree = &seed.worktrees[0];
    let interrupted: StoredActionSession = serde_json::from_value(serde_json::json!({
        "runId":"interrupted", "repositoryId":tree.repository_id, "worktreeId":tree.worktree_id,
        "gitMetadataId":tree.git_metadata_id, "actionId":"builtin:cpush", "actionLabel":"C-Push",
        "status":"running", "profile":"cpush", "initialHead":tree.head, "branch":tree.branch,
        "plannedGroups":[{"id":"g","fileIds":[tree.files[0].id],"message":"test: interrupted"}]
    }))
    .unwrap();
    session_store::upsert_session(data.path(), interrupted).unwrap();
    let service = WorkbenchPersistence::default();
    let store = RepositoryStore::default();
    let actions = CustomActionCoordinator::default();
    let app = super::WorkbenchBootstrap {
        persistence: &service,
        repositories: &store,
        actions: &actions,
    };
    let reply = app
        .connect(
            data.path(),
            &EditorLauncher::default(),
            &ModelStore::default(),
            |_| Ok(()),
        )
        .await
        .unwrap();
    assert_eq!(
        reply
            .snapshots
            .iter()
            .map(|repo| &repo.repository.id)
            .collect::<Vec<_>>(),
        vec![&order[0], &order[2]]
    );
    let sessions = reply.action_sessions.unwrap();
    assert_eq!(sessions[0].status, ActionSessionStatus::NeedsDecision);
    assert!(sessions[0].can_retry_remaining);
    assert!(
        actions
            .has_active_session_for_repository(&order[0])
            .unwrap()
    );
    assert_eq!(
        app.finish(reply.writer_id, reply.locale)
            .await
            .unwrap()
            .snapshots[0]
            .repository
            .id,
        order[1]
    );
}

#[tokio::test]
async fn a_removed_or_missing_saved_root_is_not_registered_by_a_late_restore() {
    let data = tempfile::tempdir().unwrap();
    let (mut fixtures, order, _) = register(data.path(), 3).await;
    let service = WorkbenchPersistence::default();
    let store = RepositoryStore::default();
    let initial = service.restore(data.path(), &store).await.unwrap();
    store.open(&fixtures[0].root).await.unwrap();
    service
        .remove_opened_repository(data.path(), &store, &order[0], initial.locale, || Ok(()))
        .await
        .unwrap();
    // Simulate a job already taken from the queue before removal.
    store
        .restore_reserved(&order[0], &fixtures[0].root, initial.locale)
        .await
        .unwrap();
    drop(fixtures.remove(1));
    let batch = service
        .finish_restore(&store, initial.writer_id, initial.locale)
        .await
        .unwrap();
    assert!(batch.warning.is_some());
    assert!(batch.snapshots.is_empty());
    assert_eq!(store.registered_roots().unwrap().len(), 1);
    assert_eq!(store.cached_snapshots_in_order()[0].repository.id, order[2]);
}

#[tokio::test]
#[ignore = "manual local Git timing, not a wall-clock acceptance threshold"]
async fn measure_workbench_restore_cost() {
    for count in [1, 4, 8] {
        let data = tempfile::tempdir().unwrap();
        let (_fixtures, order, active) = register(data.path(), count).await;
        let mut initial_ms = Vec::new();
        let mut total_ms = Vec::new();
        for _ in 0..3 {
            let service = WorkbenchPersistence::default();
            let store = RepositoryStore::default();
            let start = Instant::now();
            let reply = service.restore(data.path(), &store).await.unwrap();
            initial_ms.push(start.elapsed().as_millis());
            assert_eq!(reply.active_worktree_id.as_ref(), Some(&active));
            assert!(
                reply
                    .snapshots
                    .iter()
                    .flat_map(|repo| &repo.worktrees)
                    .any(|wt| wt.worktree_id == active)
            );
            let rest = service
                .finish_restore(&store, reply.writer_id, reply.locale)
                .await
                .unwrap();
            total_ms.push(start.elapsed().as_millis());
            assert_eq!(reply.snapshots.len(), 1);
            assert_eq!(rest.snapshots.len(), count - 1);
            assert_eq!(
                store
                    .registered_roots()
                    .unwrap()
                    .into_iter()
                    .map(|(id, _)| id)
                    .collect::<Vec<_>>(),
                order
            );
        }
        initial_ms.sort();
        total_ms.sort();
        eprintln!(
            "repos={count}, worktrees={}, initial_ms={initial_ms:?}, total_ms={total_ms:?}",
            count * 2
        );
    }
}
