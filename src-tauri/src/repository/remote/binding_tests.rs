use super::*;
use crate::{
    repo_lock::RepoWriteCoordinator,
    repository::{
        remote::{PushDestination, PushOutcome},
        smoke::git,
    },
};

fn target(snapshot: &RepositorySnapshot) -> ReadTarget {
    ReadTarget {
        repository_id: snapshot.repository.id.clone(),
        worktree_id: snapshot.active_worktree_id.clone(),
        session_id: "bind-remote-session".into(),
        scope_version: "bind-remote-scope".into(),
    }
}

fn metadata(snapshot: &RepositorySnapshot) -> &str {
    snapshot
        .worktrees
        .iter()
        .find(|tree| tree.worktree_id == snapshot.active_worktree_id)
        .unwrap()
        .git_metadata_id
        .as_deref()
        .unwrap()
}

#[test]
fn accepts_https_and_ssh_without_credentials_or_executable_transports() {
    for value in [
        " https://example.test/team/project.git ",
        "ssh://git@git.example.test:2222/team/project.git",
        "git@git.example.test:team/project.git",
    ] {
        assert_eq!(
            validated_url(value, LanguageKind::En).unwrap(),
            value.trim()
        );
    }
    for value in [
        "",
        "https://example.test/",
        "https://example.test/team?token=redacted",
        "https://user:placeholder@example.test/team",
        "https://user@example.test/team",
        "ssh://git:placeholder@example.test/team",
        "ssh://-v@example.test/team",
        "-host:team/project",
        "ext::untrusted-helper",
        "file:///tmp/project",
        "http://example.test/team",
        "./project",
        "git@example.test:team\nproject",
    ] {
        assert!(
            validated_url(value, LanguageKind::En).is_err(),
            "accepted invalid URL: {value}"
        );
    }
}

#[tokio::test]
async fn connects_an_empty_repo_without_fetching_staging_or_creating_an_upstream() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path();
    let locale = LanguageKind::En;
    let store = RepositoryStore::default();
    fs::write(root.join("draft.txt"), b"not staged\r\n").unwrap();
    let before = store.create_local_repository(root, locale).await.unwrap();
    assert_eq!(before.repository.has_remotes, Some(false));
    let address = "https://example.test/acme/project.git";
    let target = target(&before);
    let after = store
        .bind_repository_remote(&target, metadata(&before), address, locale)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(after.repository.has_remotes, Some(true));
    assert!(matches!(
        after.worktrees[0].remote,
        crate::repository::types::Remote::Missing { .. }
    ));
    assert_eq!(
        git(root, &["remote", "get-url", "origin"]).unwrap(),
        format!("{address}\n").as_bytes()
    );
    assert_eq!(fs::read(root.join("draft.txt")).unwrap(), b"not staged\r\n");
    assert!(!root.join(".git/index").exists());
    assert!(git(root, &["rev-parse", "--verify", "HEAD"]).is_err());
    assert!(
        git(root, &["for-each-ref", "refs/remotes/"])
            .unwrap()
            .is_empty()
    );
    let config_file = root.join(".git/config");
    let config = fs::read(&config_file).unwrap();
    let replacement = store
        .bind_repository_remote(
            &target,
            metadata(&before),
            "git@other.test:team/other.git",
            locale,
        )
        .await;
    assert!(replacement.is_err());
    assert_eq!(fs::read(config_file).unwrap(), config);
}

#[tokio::test]
async fn binding_acknowledges_saved_config_even_if_the_snapshot_cannot_be_read() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path();
    let locale = LanguageKind::En;
    let store = RepositoryStore::default();
    let before = store.create_local_repository(root, locale).await.unwrap();
    let target = target(&before);
    let address = "git@example.test:team/project.git";
    let index = root.join(".git/index");
    fs::write(&index, b"invalid index for test").unwrap();
    assert!(
        store
            .bind_repository_remote(&target, metadata(&before), address, locale)
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(
        git(root, &["remote", "get-url", "origin"]).unwrap(),
        format!("{address}\n").as_bytes()
    );
    fs::remove_file(index).unwrap();
    assert_eq!(
        store
            .refresh_with_locale(&target, locale)
            .await
            .unwrap()
            .repository
            .has_remotes,
        Some(true)
    );

    fs::rename(root.join(".git"), root.join("old-git")).unwrap();
    git(root, &["init"]).unwrap();
    let replacement = store.open(root).await.unwrap();
    assert_ne!(metadata(&replacement), metadata(&before));
    assert!(
        store
            .bind_repository_remote(&target, metadata(&before), address, locale)
            .await
            .is_err()
    );
    assert!(git(root, &["remote"]).unwrap().is_empty());
}

#[tokio::test]
async fn rejects_unknown_targets_and_blocks_binding_during_an_update_drain() {
    let scratch = tempfile::tempdir().unwrap();
    let locale = LanguageKind::En;
    let writes = RepoWriteCoordinator::default();
    let store = RepositoryStore::with_write_coordinator(writes.clone());
    let snapshot = store
        .create_local_repository(scratch.path(), locale)
        .await
        .unwrap();
    let target = target(&snapshot);
    let mut stale = target.clone();
    stale.worktree_id = "other-worktree".into();
    let url = "git@example.test:team/project.git";
    assert!(
        store
            .bind_repository_remote(&stale, metadata(&snapshot), url, locale)
            .await
            .is_err()
    );
    let drain = writes.try_begin_update_drain(false, locale).unwrap();
    let error = store
        .bind_repository_remote(&target, metadata(&snapshot), url, locale)
        .await
        .unwrap_err();
    assert_eq!(error.code, AppErrorCode::UpdaterDraining);
    drop(drain);
    assert!(git(scratch.path(), &["remote"]).unwrap().is_empty());
}

#[tokio::test]
async fn bound_push_checks_the_exact_commit_and_effective_push_address() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path();
    let locale = LanguageKind::En;
    git(root, &["init", "-b", "main"]).unwrap();
    git(
        root,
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
    let head = String::from_utf8(git(root, &["rev-parse", "HEAD"]).unwrap()).unwrap();
    let approved = "https://example.test/acme/project.git";
    let store = RepositoryStore::default();
    let snapshot = store.open(root).await.unwrap();
    let target = target(&snapshot);
    assert!(
        store
            .prepare_first_push(
                &target,
                approved,
                "wrong-branch",
                head.trim(),
                Some(metadata(&snapshot)),
                locale
            )
            .await
            .is_err()
    );
    assert!(git(root, &["remote"]).unwrap().is_empty());
    let approval = store
        .prepare_first_push(
            &target,
            approved,
            "main",
            head.trim(),
            Some(metadata(&snapshot)),
            locale,
        )
        .await
        .unwrap();
    assert!(approval.create_address.is_some());
    assert!(
        git(root, &["remote"]).unwrap().is_empty(),
        "preparing makes no writes"
    );
    store
        .bind_repository_remote(&target, metadata(&snapshot), approved, locale)
        .await
        .unwrap();
    let destination = PushDestination::Bound {
        approval: &approval.binding,
        create_address: None,
    };
    git(
        root,
        &[
            "config",
            "remote.origin.pushurl",
            "https://other.invalid/private.git",
        ],
    )
    .unwrap();
    let result = store.push_to(&target, destination, locale).await.unwrap();
    assert!(
        matches!(result, PushOutcome::DestinationNeedsConfirmation { reason, .. }
        if reason == i18n::repository::remote_push_address_changed(locale))
    );
    git(root, &["switch", "-c", "other"]).unwrap();
    let error = store
        .push_to(&target, destination, locale)
        .await
        .unwrap_err();
    assert_eq!(error, i18n::repository::remote_push_scope_changed(locale));
}

#[tokio::test]
async fn can_confirm_an_existing_address_added_from_another_worktree_without_replacing_it() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().join("project");
    let other = scratch.path().join("other");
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
    let head = git(&root, &["rev-parse", "HEAD"]).unwrap();
    let head = std::str::from_utf8(&head).unwrap().trim();
    let store = RepositoryStore::default();
    let locale = LanguageKind::En;
    let snapshot = store.open(&root).await.unwrap();
    let target = target(&snapshot);
    let expected_metadata = Some(metadata(&snapshot));
    let address = "git@example.test:team/project.git";
    let pending = store
        .prepare_first_push(&target, address, "main", head, expected_metadata, locale)
        .await
        .unwrap();
    assert!(pending.create_address.is_some());

    git(
        &root,
        &["worktree", "add", "-b", "other", other.to_str().unwrap()],
    )
    .unwrap();
    git(&other, &["remote", "add", "upstream", address]).unwrap();
    let config_file = root.join(".git/config");
    let config = fs::read(&config_file).unwrap();
    assert!(
        store
            .prepare_first_push(
                &target,
                "git@other.test:team/project.git",
                "main",
                head,
                expected_metadata,
                locale
            )
            .await
            .is_err()
    );
    let stale = store
        .push_to(
            &target,
            PushDestination::Bound {
                approval: &pending.binding,
                create_address: pending.create_address.as_deref(),
            },
            locale,
        )
        .await
        .unwrap();
    assert!(
        matches!(stale, PushOutcome::DestinationNeedsConfirmation { snapshot: Some(snapshot), .. }
        if snapshot.repository.has_remotes == Some(true))
    );
    let confirmed = store
        .prepare_first_push(&target, address, "main", head, expected_metadata, locale)
        .await
        .unwrap();
    assert!(confirmed.create_address.is_none());
    assert_eq!(confirmed.binding.remote_name, "upstream");
    assert_eq!(fs::read(config_file).unwrap(), config);
}
