use super::*;
use crate::{
    repo_lock::RepoWriteCoordinator,
    repository::smoke::{Fixture, git},
};
use std::{fs, os::unix::fs::symlink};

const LOCALE: LanguageKind = LanguageKind::En;
const URL: &str = "https://example.test/team/project.git";

fn staged(parent: &Path, remote: &Path) -> tempfile::TempDir {
    let staging = tempfile::tempdir_in(parent).unwrap();
    git(
        staging.path(),
        &[
            "clone",
            "--no-checkout",
            "--no-recurse-submodules",
            "--template=",
            "--",
            remote.to_str().unwrap(),
            "checkout",
        ],
    )
    .unwrap();
    staging
}

#[tokio::test]
async fn clone_transport_uses_the_pinned_address_and_does_not_check_out_files() {
    let fixture = Fixture::new().unwrap();
    let scratch = tempfile::tempdir().unwrap();
    let url = format!("file://{}", fixture.bare_remote.display());
    let config = scratch.path().join("gitconfig");
    fs::write(
        &config,
        format!("[url \"file:///no-such-origin\"]\n\tinsteadOf = {url}\n"),
    )
    .unwrap();
    let reader = GitReader::default();
    let mut command = process::clone_command(scratch.path(), &reader, &url, "picket-clone-test://");
    // Only the test can opt into a disposable local transport, never an IPC request.
    command
        .env("GIT_ALLOW_PROTOCOL", "file")
        .env("GIT_CONFIG_GLOBAL", config);
    let (_cancel, mut cancelled) = watch::channel(false);
    process::run(command, &mut cancelled, |_| {}).await.unwrap();
    let checkout = scratch.path().join("checkout");
    assert!(!checkout.join("part.txt").exists());
    assert_eq!(
        git(&checkout, &["rev-parse", "HEAD"]).unwrap(),
        git(&fixture.bare_remote, &["rev-parse", "HEAD"]).unwrap()
    );
}

#[tokio::test]
async fn publishes_a_real_checkout_and_keeps_a_safe_open_retry() {
    let fixture = Fixture::new().unwrap();
    let scratch = tempfile::tempdir().unwrap();
    let stage = staged(scratch.path(), &fixture.bare_remote);
    let store = RepositoryStore::default();
    let token = store
        .pick_clone_parent(scratch.path(), LOCALE)
        .unwrap()
        .token;
    let (lease, parent, mut cancelled) = store
        .inner
        .cloning
        .begin("clone-proof", &token, LOCALE)
        .unwrap();
    let stage_dir = SelectedDirectory::capture(stage.path()).unwrap();
    prepare_checkout(
        &store.inner.reader,
        &stage_dir.path.join("checkout"),
        URL,
        &mut cancelled,
        &mut |_| {},
        LOCALE,
    )
    .await
    .unwrap();
    let published = lease
        .publish(|| destination::publish(&parent, &stage_dir, "local clone", LOCALE))
        .unwrap()
        .unwrap();
    assert!(
        !store.cancel_clone("clone-proof").unwrap(),
        "A late cancel must not remove a published clone"
    );
    drop(lease);
    drop(stage);
    assert_eq!(
        fs::read(published.path.join("part.txt")).unwrap(),
        b"first=1\nsecond=1\n"
    );
    assert!(
        git(&published.path, &["status", "--porcelain"])
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        git(&published.path, &["config", "--get", "remote.origin.url"]).unwrap(),
        format!("{URL}\n").into_bytes()
    );
    let CloneOutcome::Cloned {
        snapshot: Some(snapshot),
        ..
    } = store.reopen_clone("clone-proof", LOCALE).await.unwrap()
    else {
        panic!("Clone must register its real checkout");
    };
    assert_eq!(snapshot.repository.name, "local clone");
    assert_eq!(snapshot.worktrees[0].branch, "feat/read-proof");
    assert!(
        store
            .inner
            .cloning
            .begin("clone-proof", &token, LOCALE)
            .is_err()
    );
    fs::rename(&published.path, scratch.path().join("moved by user")).unwrap();
    fs::create_dir(&published.path).unwrap();
    assert!(
        store.reopen_clone("clone-proof", LOCALE).await.is_err(),
        "A retry cannot open a replacement folder"
    );
    assert!(store.reopen_clone("not-a-clone", LOCALE).await.is_err());
}

#[tokio::test]
async fn handles_empty_remote_and_never_replaces_any_destination() {
    let scratch = tempfile::tempdir().unwrap();
    let origin = scratch.path().join("origin");
    fs::create_dir(&origin).unwrap();
    git(&origin, &["init", "--bare", "-b", "main"]).unwrap();
    let stage = staged(scratch.path(), &origin);
    let stage_dir = SelectedDirectory::capture(stage.path()).unwrap();
    let parent = SelectedDirectory::capture(scratch.path()).unwrap();
    let (_cancel, mut cancelled) = watch::channel(false);
    prepare_checkout(
        &GitReader::default(),
        &stage_dir.path.join("checkout"),
        URL,
        &mut cancelled,
        &mut |_| {},
        LOCALE,
    )
    .await
    .unwrap();
    fs::create_dir(scratch.path().join("existing")).unwrap();
    symlink("not-present", scratch.path().join("alias")).unwrap();
    for name in ["existing", "alias"] {
        assert!(destination::publish(&parent, &stage_dir, name, LOCALE).is_err());
        assert!(stage_dir.path.join("checkout/.git").is_dir());
    }
    let published = destination::publish(&parent, &stage_dir, "empty", LOCALE).unwrap();
    let store = RepositoryStore::default();
    let CloneOutcome::Cloned {
        snapshot: Some(snapshot),
        ..
    } = store.read_cloned(&published, LOCALE).await.unwrap()
    else {
        panic!("Empty remote must still open");
    };
    assert!(snapshot.worktrees[0].head.is_none());
    assert!(
        fs::read_dir(scratch.path().join("existing"))
            .unwrap()
            .next()
            .is_none()
    );
    assert_eq!(
        fs::read_link(scratch.path().join("alias")).unwrap(),
        Path::new("not-present")
    );
}

#[tokio::test]
async fn validates_parent_and_request_and_blocks_clone_during_update_or_shutdown() {
    let coordinator = RepoWriteCoordinator::default();
    let store = RepositoryStore::with_write_coordinator(coordinator.clone());
    let scratch = tempfile::tempdir().unwrap();
    let parent = scratch.path().join("chosen");
    fs::create_dir(&parent).unwrap();
    let selected = store.pick_clone_parent(&parent, LOCALE).unwrap();
    for name in [
        "", ".", "..", ".GIT", "a/b", "a\\b", "a:b", "/project", "a\nb",
    ] {
        assert!(destination::folder_name(name, LOCALE).is_err());
    }
    let mut request = CloneRepositoryRequest {
        request_id: "clone-1".into(),
        destination_token: selected.token,
        url: URL.into(),
        folder_name: "target".into(),
        locale: LOCALE,
    };
    let drain = coordinator.try_begin_update_drain(false, LOCALE).unwrap();
    assert_eq!(
        store.clone_remote(&request, |_| {}).await.unwrap_err().code,
        AppErrorCode::UpdaterDraining
    );
    drop(drain);
    fs::rename(&parent, scratch.path().join("original")).unwrap();
    fs::create_dir(&parent).unwrap();
    request.request_id = "clone-2".into();
    assert!(store.clone_remote(&request, |_| {}).await.is_err());
    assert!(fs::read_dir(&parent).unwrap().next().is_none());
    store.shutdown().await;
    request.request_id = "clone-3".into();
    assert_eq!(
        store.clone_remote(&request, |_| {}).await.unwrap_err().code,
        AppErrorCode::RepoBusy
    );
}

#[tokio::test]
async fn cancellation_is_bound_to_the_run_and_prevents_publication() {
    let store = RepositoryStore::default();
    let scratch = tempfile::tempdir().unwrap();
    let token = store
        .pick_clone_parent(scratch.path(), LOCALE)
        .unwrap()
        .token;
    let (lease, _, mut cancelled) = store
        .inner
        .cloning
        .begin("pending", &token, LOCALE)
        .unwrap();
    assert!(!store.cancel_clone("other").unwrap());
    assert!(!*cancelled.borrow());
    assert!(
        store
            .inner
            .cloning
            .begin("competing", &token, LOCALE)
            .is_err()
    );
    assert!(store.cancel_clone("pending").unwrap());
    assert!(cancelled.changed().await.is_ok() && *cancelled.borrow_and_update());
    assert!(
        lease
            .publish(|| panic!("A cancelled run must not publish"))
            .unwrap()
            .is_none()
    );
    drop(lease);
    assert!(store.inner.cloning.begin("retry", &token, LOCALE).is_ok());
}
