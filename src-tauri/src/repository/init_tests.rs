use super::*;
use crate::{
    repo_lock::RepoWriteCoordinator,
    repository::{smoke::git, types::ReadTarget},
};

#[tokio::test]
async fn creates_and_opens_empty_and_existing_folders_without_staging_or_committing() {
    let scratch = tempfile::tempdir().unwrap();
    let store = RepositoryStore::default();
    for (name, draft) in [
        ("new project", None),
        ("existing project", Some(b"draft\r\n")),
    ] {
        let root = scratch.path().join(name);
        fs::create_dir(&root).unwrap();
        if let Some(bytes) = draft {
            fs::write(root.join("draft.txt"), bytes).unwrap();
        }
        let snapshot = store
            .create_local_repository(&root, LanguageKind::En)
            .await
            .unwrap();
        let tree = &snapshot.worktrees[0];
        assert_eq!(snapshot.repository.name, name);
        assert_eq!(tree.worktree_id, snapshot.active_worktree_id);
        assert_eq!(Path::new(&tree.path), root.canonicalize().unwrap());
        assert!(!tree.detached && tree.head.is_none());
        assert!(git(&root, &["rev-parse", "--verify", "HEAD"]).is_err());
        assert!(git(&root, &["remote"]).unwrap().is_empty());
        assert!(!root.join(".git/index").exists());
        assert!(
            !root.join(".git/hooks").exists(),
            "must not copy Git templates"
        );
        assert_eq!(
            fs::read_dir(&root).unwrap().count(),
            1 + usize::from(draft.is_some())
        );
        if let Some(bytes) = draft {
            assert_eq!(fs::read(root.join("draft.txt")).unwrap(), bytes);
            assert_eq!(tree.files.len(), 1);
            assert_eq!(tree.files[0].path, "draft.txt");
            assert_eq!(tree.files[0].git_status, "??");
        } else {
            assert!(tree.files.is_empty());
        }
        let reopened = RepositoryStore::default().open(&root).await.unwrap();
        assert_eq!(reopened.repository.id, snapshot.repository.id);
        assert_eq!(reopened.active_worktree_id, snapshot.active_worktree_id);
    }
}

#[tokio::test]
async fn refuses_to_reinitialize_an_existing_repository_or_create_a_nested_one() {
    let scratch = tempfile::tempdir().unwrap();
    git(scratch.path(), &["init", "-b", "test-existing"]).unwrap();
    let child = scratch.path().join("child");
    fs::create_dir(&child).unwrap();
    let config = scratch.path().join(".git/config");
    let original = fs::read(&config).unwrap();
    let store = RepositoryStore::default();
    for path in [scratch.path(), child.as_path()] {
        let err = store
            .create_local_repository(path, LanguageKind::En)
            .await
            .unwrap_err();
        assert_eq!(err.code, AppErrorCode::RepoInvalidTarget);
    }
    assert_eq!(fs::read(&config).unwrap(), original);
    assert!(!child.join(".git").exists());
}

#[tokio::test]
async fn refuses_bare_repositories_and_broken_git_markers() {
    let scratch = tempfile::tempdir().unwrap();
    let bare = scratch.path().join("bare.git");
    let broken = scratch.path().join("broken");
    let symlinked = scratch.path().join("symlinked");
    for root in [&bare, &broken, &symlinked] {
        fs::create_dir(root).unwrap();
    }
    git(&bare, &["init", "--bare"]).unwrap();
    fs::write(broken.join(".git"), "not valid gitdir metadata\n").unwrap();
    let missing = scratch.path().join("missing");
    std::os::unix::fs::symlink(&missing, symlinked.join(".git")).unwrap();
    let store = RepositoryStore::default();
    for root in [&bare, &broken, &symlinked] {
        let err = store
            .create_local_repository(root, LanguageKind::En)
            .await
            .unwrap_err();
        assert_eq!(err.code, AppErrorCode::RepoInvalidTarget);
        assert!(
            store
                .open_picked_repository(root, LanguageKind::En, |_| async {
                    panic!(
                        "a bare repository or invalid Git metadata must not offer initialization"
                    );
                })
                .await
                .is_err()
        );
    }
    assert!(!bare.join(".git").exists());
    assert_eq!(
        fs::read_to_string(broken.join(".git")).unwrap(),
        "not valid gitdir metadata\n"
    );
    assert_eq!(fs::read_link(symlinked.join(".git")).unwrap(), missing);
}

#[tokio::test]
async fn opening_plain_folder_requires_confirmation_and_preserves_existing_files() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().join("project with spaces");
    fs::create_dir(&root).unwrap();
    let root = root.canonicalize().unwrap();
    let draft = root.join("draft.txt");
    fs::write(&draft, b"draft\r\n").unwrap();
    let store = RepositoryStore::default();
    let locale = LanguageKind::En;

    assert!(
        store.open_with_locale(&root, locale).await.is_err(),
        "read-only restore must still refuse ordinary folders"
    );
    let cancelled = store
        .open_picked_repository(&root, locale, |shown| {
            assert_eq!(shown, root);
            async { Ok(false) }
        })
        .await
        .unwrap();
    assert!(cancelled.is_none());
    assert_eq!(fs::read_dir(&root).unwrap().count(), 1);
    assert!(store.registered_roots().unwrap().is_empty());

    let snapshot = store
        .open_picked_repository(&root, locale, |shown| {
            assert_eq!(shown, root);
            assert!(
                !shown.join(".git").exists(),
                "confirmation must precede Git writes"
            );
            async { Ok(true) }
        })
        .await
        .unwrap()
        .unwrap();
    assert_eq!(snapshot.repository.name, "project with spaces");
    assert!(snapshot.worktrees[0].head.is_none());
    assert_eq!(snapshot.worktrees[0].files[0].git_status, "??");
    assert!(!root.join(".git/index").exists());
    assert_eq!(fs::read(draft).unwrap(), b"draft\r\n");

    let child = root.join("child");
    fs::create_dir(&child).unwrap();
    for path in [&root, &child] {
        let existing = store
            .open_picked_repository(path, locale, |_| async {
                panic!("an existing working directory must not offer initialization");
            })
            .await
            .unwrap()
            .unwrap();
        assert_eq!(existing.repository.id, snapshot.repository.id);
    }
    assert!(!child.join(".git").exists());
}

#[tokio::test]
async fn open_confirmation_cannot_reinitialize_a_repository_created_while_asking() {
    let root = tempfile::tempdir().unwrap();
    let store = RepositoryStore::default();
    let result = store
        .open_picked_repository(root.path(), LanguageKind::En, |folder| async move {
            git(&folder, &["init", "-b", "external"]).unwrap();
            git(&folder, &["config", "user.name", "Keep this name"]).unwrap();
            Ok(true)
        })
        .await;
    assert_eq!(result.unwrap_err().code, AppErrorCode::RepoInvalidTarget);
    assert_eq!(
        git(root.path(), &["symbolic-ref", "HEAD"]).unwrap(),
        b"refs/heads/external\n"
    );
    assert_eq!(
        git(root.path(), &["config", "user.name"]).unwrap(),
        b"Keep this name\n"
    );
    assert!(store.registered_roots().unwrap().is_empty());
}

#[tokio::test]
async fn open_confirmation_cannot_initialize_a_replacement_folder() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().join("project");
    let previous = scratch.path().join("old project");
    fs::create_dir(&root).unwrap();
    let store = RepositoryStore::default();
    let result = store
        .open_picked_repository(&root, LanguageKind::En, |folder| {
            fs::rename(&folder, &previous).unwrap();
            fs::create_dir(&folder).unwrap();
            async { Ok(true) }
        })
        .await;
    assert_eq!(
        result.unwrap_err().message,
        i18n::repository::initialize_folder_changed(LanguageKind::En)
    );
    assert!(!root.join(".git").exists());
    assert!(!previous.join(".git").exists());
}

#[tokio::test]
async fn refresh_distinguishes_a_plain_primary_folder_from_a_damaged_worktree() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().join("project");
    let linked = scratch.path().join("linked");
    fs::create_dir(&root).unwrap();
    git(&root, &["init", "-b", "main"]).unwrap();
    git(
        &root,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@picket.invalid",
            "-c",
            "commit.gpgSign=false",
            "commit",
            "--allow-empty",
            "-m",
            "test: seed",
        ],
    )
    .unwrap();
    git(
        &root,
        &["worktree", "add", "-b", "linked", linked.to_str().unwrap()],
    )
    .unwrap();
    let store = RepositoryStore::default();
    let locale = LanguageKind::Zh;
    let snapshot = store.open_with_locale(&root, locale).await.unwrap();
    let target_for = |name| {
        let tree = snapshot
            .worktrees
            .iter()
            .find(|tree| tree.label == name)
            .unwrap();
        ReadTarget {
            repository_id: tree.repository_id.clone(),
            worktree_id: tree.worktree_id.clone(),
            session_id: "refresh-test".into(),
            scope_version: tree.status_version.clone(),
        }
    };

    fs::rename(linked.join(".git"), scratch.path().join("saved-pointer")).unwrap();
    let error = store
        .refresh_with_locale(&target_for("linked"), locale)
        .await
        .unwrap_err();
    assert_eq!(error.code, AppErrorCode::GitFailed);
    assert!(error.read_sequence.unwrap() > snapshot.read_sequence);
    let linked_failure = error.read_sequence.unwrap();

    // A new repo can occupy the same path without being the old linked checkout.
    git(&linked, &["init", "-b", "main"]).unwrap();
    let replacement = store.open(&linked).await.unwrap();
    assert_ne!(replacement.repository.id, snapshot.repository.id);
    assert_eq!(
        replacement.active_worktree_id,
        target_for("linked").worktree_id
    );
    let reopened_original = store
        .refresh_with_locale(&target_for("project"), locale)
        .await
        .unwrap();
    assert!(
        reopened_original
            .worktrees
            .iter()
            .find(|tree| tree.label == "linked")
            .unwrap()
            .read_error
            .is_some()
    );
    assert_eq!(
        store
            .cached_snapshots_in_order()
            .iter()
            .flat_map(|snap| &snap.worktrees)
            .filter(|tree| tree.worktree_id == replacement.active_worktree_id)
            .count(),
        1
    );

    fs::rename(root.join(".git"), scratch.path().join("saved-metadata")).unwrap();
    let target = target_for("project");
    let error = store
        .refresh_with_locale(&target, locale)
        .await
        .unwrap_err();
    assert_eq!(error.code, AppErrorCode::RepoNotInitialized);
    assert!(error.read_sequence.unwrap() > linked_failure);
    assert_eq!(
        serde_json::to_value(error).unwrap()["code"],
        "repoNotInitialized"
    );
    assert!(
        !root.join(".git").exists(),
        "status refresh must never initialize Git"
    );

    fs::write(root.join(".git"), b"not a gitdir\n").unwrap();
    let error = store
        .refresh_with_locale(&target, locale)
        .await
        .unwrap_err();
    assert_eq!(error.code, AppErrorCode::GitFailed);
    assert_eq!(fs::read(root.join(".git")).unwrap(), b"not a gitdir\n");
    fs::remove_file(root.join(".git")).unwrap();
    let recreated = store.create_local_repository(&root, locale).await.unwrap();
    let tree = recreated
        .worktrees
        .iter()
        .find(|tree| tree.label == "project")
        .unwrap();
    assert_eq!(recreated.repository.id, target.repository_id);
    assert_ne!(
        recreated.repository.git_metadata_id,
        snapshot.repository.git_metadata_id
    );
    assert_eq!(tree.worktree_id, target.worktree_id);
    assert_ne!(
        tree.git_metadata_id,
        snapshot
            .worktrees
            .iter()
            .find(|old| old.label == "project")
            .unwrap()
            .git_metadata_id
    );
    assert!(tree.head.is_none());
}

#[tokio::test]
async fn update_drain_and_shutdown_do_not_initialize_the_folder() {
    let root = tempfile::tempdir().unwrap();
    let writes = RepoWriteCoordinator::default();
    let store = RepositoryStore::with_write_coordinator(writes.clone());
    let drain = writes
        .try_begin_update_drain(false, LanguageKind::En)
        .unwrap();
    let err = store
        .create_local_repository(root.path(), LanguageKind::En)
        .await
        .unwrap_err();
    assert_eq!(err.code, AppErrorCode::UpdaterDraining);
    drop(drain);

    store.shutdown().await;
    assert!(
        store
            .create_local_repository(root.path(), LanguageKind::En)
            .await
            .is_err()
    );
    assert!(fs::read_dir(root.path()).unwrap().next().is_none());
}
