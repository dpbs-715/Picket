use super::{WorkbenchPersistence, types::*};
use crate::{
    error::{AppError, AppErrorCode},
    runner::types::PersistedRunCommand,
};
use crate::{
    i18n::LanguageKind,
    repository::{
        RepositoryStore,
        smoke::Fixture,
        types::{EditorKind, ReadTarget},
    },
};
use std::{fs, path::Path};

#[tokio::test]
async fn removing_an_open_repo_preserves_git_and_settings_and_never_restores_its_membership() {
    let fixture = Fixture::new().unwrap();
    let other = Fixture::new().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let store = RepositoryStore::default();
    let persistence = WorkbenchPersistence::default();
    let opened = store.open(&fixture.root).await.unwrap();
    let other = store.open(&other.root).await.unwrap();
    let repository_id = opened.repository.id;
    let linked = opened
        .worktrees
        .iter()
        .find(|tree| tree.worktree_id != opened.active_worktree_id)
        .unwrap();
    let target = ReadTarget {
        repository_id: repository_id.clone(),
        worktree_id: linked.worktree_id.clone(),
        session_id: "test-session".into(),
        scope_version: String::new(),
    };
    let locale = LanguageKind::En;
    assert_eq!(
        store
            .worktree_root_for_target(&target, locale)
            .await
            .unwrap(),
        Path::new(&linked.path)
    );
    store
        .set_local_keep(&target, &["local.txt".into()], true, locale)
        .await
        .unwrap();
    let request = |revision| WorkbenchSaveRequest {
        writer_id: 0,
        revision,
        locale,
        theme: ThemeKind::System,
        action_approval_mode: Default::default(),
        editor: EditorKind::Idea,
        default_commit_language: locale,
        repository_settings: vec![PersistedRepositorySettings {
            repository_id: repository_id.clone(),
            editor: EditorKind::Rustrover,
            commit_language: locale,
            local_keep_paths: vec![],
            custom_actions: vec![],
            active_action_id: None,
            run_commands: vec![PersistedRunCommand {
                id: "serve".into(),
                label: "Serve".into(),
                command: "pnpm dev".into(),
                cwd: None,
                group: None,
                icon: None,
                env: vec![],
            }],
            run_shared_env: vec![],
        }],
        window_preferences: None,
        navigation_usage: vec![PersistedRepositoryUsage {
            repository_id: repository_id.clone(),
            visits: 4,
            branches: vec![],
            run_commands: vec![],
        }],
        active_worktree_id: (revision == 1).then(|| target.worktree_id.clone()),
        empty_prompt: String::new(),
        worktrees: vec![],
    };
    persistence
        .save(dir.path(), &store, request(1))
        .await
        .unwrap();
    let index = fixture.root.join(".git/index");
    let original_index = fs::read(&index).unwrap();
    let head = fixture.root.join(".git/HEAD");
    let original_head = fs::read(&head).unwrap();

    let rejected = persistence
        .remove_opened_repository(dir.path(), &store, &repository_id, locale, || {
            Err(AppError::repository(
                AppErrorCode::RepoBusy,
                "service running",
            ))
        })
        .await;
    assert!(rejected.is_err());
    assert_eq!(store.cached_snapshots_in_order().len(), 2);

    let (removed, queued_refresh) = tokio::join!(
        biased;
        persistence.remove_opened_repository(dir.path(), &store, &repository_id, locale, || Ok(())),
        store.refresh(&target),
    );
    removed.unwrap();
    assert!(
        queued_refresh.is_err(),
        "a refresh queued behind removal must not reopen the repository"
    );
    assert_eq!(
        store
            .cached_snapshots_in_order()
            .iter()
            .map(|item| &item.repository.id)
            .collect::<Vec<_>>(),
        vec![&other.repository.id]
    );
    assert!(store.refresh(&target).await.is_err());
    assert!(
        store
            .worktree_root_for_target(&target, locale)
            .await
            .is_err()
    );
    let cold = RepositoryStore::default();
    let restored = WorkbenchPersistence::default()
        .restore(dir.path(), &cold)
        .await
        .unwrap();
    assert!(restored.active_worktree_id.is_none());
    assert!(restored.navigation_usage.is_empty());
    assert_eq!(restored.snapshots.len(), 1);
    assert_eq!(restored.snapshots[0].repository.id, other.repository.id);

    persistence
        .save(dir.path(), &store, request(2))
        .await
        .unwrap();
    let cold = RepositoryStore::default();
    let restored = WorkbenchPersistence::default()
        .restore(dir.path(), &cold)
        .await
        .unwrap();
    assert_eq!(restored.snapshots.len(), 1);
    assert_eq!(restored.repository_settings[0].run_commands[0].id, "serve");
    assert!(restored.navigation_usage.is_empty());
    assert_eq!(fs::read(&index).unwrap(), original_index);
    assert_eq!(fs::read(&head).unwrap(), original_head);
    assert!(Path::new(&linked.path).is_dir());
    let reopened = cold.open(&fixture.root).await.unwrap();
    assert_eq!(reopened.repository.id, repository_id);
    assert_eq!(reopened.repository.local_keep_paths, ["local.txt"]);
    assert_eq!(reopened.worktrees.len(), opened.worktrees.len());
}

#[tokio::test]
async fn removal_does_not_unregister_the_repo_if_its_saved_list_cannot_be_updated() {
    let fixture = Fixture::new().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let store = RepositoryStore::default();
    let opened = store.open(&fixture.root).await.unwrap();
    let file = dir.path().join("workbench-state.json");
    fs::write(&file, b"unreadable state").unwrap();
    let persistence = WorkbenchPersistence::default();
    let result = persistence
        .remove_opened_repository(
            dir.path(),
            &store,
            &opened.repository.id,
            LanguageKind::En,
            || Ok(()),
        )
        .await;
    assert!(result.is_err());
    assert_eq!(store.cached_snapshots_in_order().len(), 1);
    assert_eq!(fs::read(file).unwrap(), b"unreadable state");
}
