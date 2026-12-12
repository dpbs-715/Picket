use super::*;
use crate::repository::{
    smoke::{Fixture, git},
    types::RepositorySnapshot,
};
use std::{fs, os::unix::fs::symlink};

fn active(snapshot: &RepositorySnapshot) -> &WorktreeSnapshot {
    snapshot
        .worktrees
        .iter()
        .find(|tree| tree.worktree_id == snapshot.active_worktree_id)
        .unwrap()
}

#[tokio::test]
#[ignore = "manual large-index performance fixture; creates 44,000 disposable files"]
async fn measure_large_clean_index_snapshot() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    git(root, &["init", "-b", "main"]).unwrap();
    git(root, &["config", "user.name", "Picket Test"]).unwrap();
    git(root, &["config", "user.email", "test@picket.invalid"]).unwrap();
    git(root, &["config", "commit.gpgSign", "false"]).unwrap();
    let base = root.join(
        "fixtures".to_owned()
            + &"/library-source-implementations-and-contract-test-files".repeat(6),
    );
    for group in 0..80 {
        let folder = base.join(format!("set-{group:03}"));
        fs::create_dir_all(&folder).unwrap();
        for n in 0..550 {
            fs::write(folder.join(format!("test-component-{n:06}.ts")), b"").unwrap();
        }
    }
    git(root, &["add", "--", "fixtures"]).unwrap();
    git(root, &["commit", "-m", "test: clean large index"]).unwrap();
    let stage_size = git(root, &["ls-files", "--stage", "-z"]).unwrap().len();
    assert!(stage_size > 16 * 1024 * 1024);
    let store = RepositoryStore::default();
    let start = std::time::Instant::now();
    let snapshot = store.open(root).await.unwrap();
    eprintln!(
        "clean index: stage_bytes={stage_size}, snapshot_ms={}",
        start.elapsed().as_millis()
    );
    assert!(active(&snapshot).files.is_empty());
    assert_eq!(store.inner.reader.status_reads(), 2);
    assert_eq!(
        store.cached_summaries_in_order()[0].worktrees[0].change_count,
        0
    );
}

#[tokio::test]
async fn one_status_pair_per_snapshot_tree_agrees_with_a_fresh_full_index_scan() {
    let fixture = Fixture::new().unwrap();
    let store = RepositoryStore::default();
    let snapshot = store.open(&fixture.root).await.unwrap();
    assert_eq!(
        store.inner.reader.status_reads(),
        2 * snapshot.worktrees.len()
    );
    for tree in &snapshot.worktrees {
        let root = Path::new(&tree.path);
        let live = store.branch_state(root, LanguageKind::En).await.unwrap();
        assert_eq!(tree.branch_token.as_ref(), Some(&live.token().unwrap()));
        // The linked tree has no changes. Its live guard must still see the full index.
        assert_eq!(
            live.index,
            git(root, &["ls-files", "--stage", "-z"]).unwrap()
        );
        assert!(!live.index.is_empty());
        let registered = store.inner.repositories.lock().unwrap();
        let auth = &registered[&tree.repository_id].commit_states[&tree.worktree_id];
        for file in &tree.files {
            let authorized = &auth.files[&file.id];
            assert_eq!(file.commit_token, authorized.token);
            let expected = if authorized.staged {
                None
            } else {
                live.working_hash(&file.path)
            };
            assert_eq!(authorized.working_hash.as_ref(), expected);
        }
    }
    fixture.verify_unchanged().unwrap();
}

#[tokio::test]
async fn branch_protects_rename_source_symlink_and_partial_draft_without_widening_commit_scope() {
    let fixture = Fixture::new().unwrap();
    let root = fs::canonicalize(&fixture.root).unwrap();
    let renamed = "renamed\tlock\nfile";
    git(&root, &["mv", "--", "pnpm-lock.yaml", renamed]).unwrap();
    symlink("../missing-target", root.join("link")).unwrap();
    let store = RepositoryStore::default();
    let first = store.open(&root).await.unwrap();
    let original = store.branch_state(&root, LanguageKind::En).await.unwrap();
    assert_eq!(
        active(&first).branch_token.as_ref(),
        Some(&original.token().unwrap())
    );
    assert_eq!(
        original.working_hash("pnpm-lock.yaml"),
        Some(&hash(b"missing\0"))
    );
    assert_eq!(
        original.working_hash("link"),
        Some(&hash(b"symlink\0../missing-target"))
    );
    assert!(original.working_hash(renamed).is_some());
    assert!(original.working_hash("part.txt").is_some());

    fs::write(root.join("part.txt"), "first=2\nsecond=4\n").unwrap();
    let edited = store.branch_state(&root, LanguageKind::En).await.unwrap();
    assert_eq!(original.status, edited.status);
    assert_ne!(original.token().unwrap(), edited.token().unwrap());
    let second = store.open(&root).await.unwrap();
    assert_eq!(
        active(&second).branch_token.as_ref(),
        Some(&edited.token().unwrap())
    );
    assert_eq!(
        active(&first).status_version,
        active(&second).status_version
    );
}

#[tokio::test]
async fn same_porcelain_symlink_replacement_during_a_scan_is_not_accepted() {
    let fixture = Fixture::new().unwrap();
    let root = fs::canonicalize(&fixture.root).unwrap();
    let link = root.join("draft-link");
    symlink("../first", &link).unwrap();
    let store = RepositoryStore::default();
    let scan = Scan::begin(&store, &root, LanguageKind::En, Purpose::Snapshot)
        .await
        .unwrap();
    fs::remove_file(&link).unwrap();
    symlink("../other", &link).unwrap();
    let Err(error) = scan.finish().await else {
        panic!("replacement must invalidate the scan");
    };
    assert_eq!(
        error.message,
        i18n::repository::repo_changed_during_read_error(LanguageKind::En)
    );
}
