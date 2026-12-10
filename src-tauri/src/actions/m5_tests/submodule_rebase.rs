use super::*;

const CHILD: &str = "vendor/submodule";

fn record_pointer(root: &Path, oid: &str) {
    git(
        root,
        &[
            "update-index",
            "--add",
            "--cacheinfo",
            &format!("160000,{oid},{CHILD}"),
        ],
    )
    .unwrap();
}

fn seed_tracked_submodule(pair: &BareRemotePair) -> (PathBuf, String) {
    let child = pair.clone_a.join(CHILD);
    fs::create_dir_all(&child).unwrap();
    git(&child, &["init", "-b", "main"]).unwrap();
    git(&child, &["config", "user.name", "Submodule Fixture"]).unwrap();
    git(
        &child,
        &["config", "user.email", "submodule@picket.invalid"],
    )
    .unwrap();
    let base = bump_checkout(&child, "initial child contents\n");
    fs::write(
        pair.clone_a.join(".gitmodules"),
        format!("[submodule \"child\"]\n\tpath = {CHILD}\n\turl = ../child.git\n"),
    )
    .unwrap();
    git(&pair.clone_a, &["add", "--", ".gitmodules"]).unwrap();
    record_pointer(&pair.clone_a, &base);
    git(&pair.clone_a, &["commit", "-m", "test: register child"]).unwrap();
    git(&pair.clone_a, &["push", "origin", "main"]).unwrap();
    git(
        &pair.clone_b,
        &[
            "pull",
            "--ff-only",
            "--no-recurse-submodules",
            "origin",
            "main",
        ],
    )
    .unwrap();
    (child, base)
}

fn bump_checkout(child: &Path, contents: &str) -> String {
    fs::write(child.join("skill.md"), contents).unwrap();
    git(child, &["add", "--", "skill.md"]).unwrap();
    git(child, &["commit", "-m", "test: child revision"]).unwrap();
    text_git(child, &["rev-parse", "HEAD"])
}

fn target_from(snapshot: &crate::repository::types::RepositorySnapshot) -> ReadTarget {
    let tree = snapshot
        .worktrees
        .iter()
        .find(|tree| tree.worktree_id == snapshot.active_worktree_id)
        .unwrap();
    ReadTarget {
        repository_id: tree.repository_id.clone(),
        worktree_id: tree.worktree_id.clone(),
        session_id: "submodule-test".into(),
        scope_version: tree.status_version.clone(),
    }
}

#[tokio::test]
async fn rebase_keeps_a_checkout_only_gitlink_and_stops_before_overlapping_updates() {
    let pair = BareRemotePair::new("origin", "main");
    let (child, base) = seed_tracked_submodule(&pair);
    let a = &pair.clone_a;
    let b = &pair.clone_b;
    fs::write(a.join("LOCAL.md"), "local commit\n").unwrap();
    git(a, &["add", "--", "LOCAL.md"]).unwrap();
    git(a, &["commit", "-m", "test: local parent commit"]).unwrap();
    let checked_out = bump_checkout(&child, "new local child contents\n");
    let child_index = fs::read(child.join(".git/index")).unwrap();
    fs::write(a.join("part.txt"), "first=staged\nsecond=1\n").unwrap();
    git(a, &["add", "--", "part.txt"]).unwrap();
    fs::write(a.join("part.txt"), "first=staged\nsecond=working\n").unwrap();
    let staged_before = git(a, &["ls-files", "--stage", "--", "part.txt", CHILD]).unwrap();
    for (key, value) in [
        ("submodule.recurse", "true"),
        ("fetch.recurseSubmodules", "true"),
        ("rebase.autoStash", "true"),
        ("diff.ignoreSubmodules", "all"),
    ] {
        git(a, &["config", key, value]).unwrap();
    }
    fs::write(b.join("REMOTE.md"), "remote commit\n").unwrap();
    git(b, &["add", "--", "REMOTE.md"]).unwrap();
    git(b, &["commit", "-m", "test: disjoint upstream change"]).unwrap();
    git(b, &["push", "origin", "main"]).unwrap();

    let store = RepositoryStore::default();
    let before = store.open(a).await.unwrap();
    let target = target_from(&before);
    let RebaseSyncOutcome::Completed {
        snapshot,
        rebased_commits,
    } = store.sync_rebase_onto_upstream(&target).await.unwrap()
    else {
        panic!("a disjoint rebase should preserve the changed checkout");
    };
    assert_eq!(rebased_commits.len(), 1);
    assert_eq!(text_git(a, &["show", "HEAD:LOCAL.md"]), "local commit");
    assert_eq!(text_git(a, &["show", "HEAD:REMOTE.md"]), "remote commit");
    assert_eq!(text_git(a, &["rev-parse", &format!("HEAD:{CHILD}")]), base);
    assert_eq!(text_git(&child, &["rev-parse", "HEAD"]), checked_out);
    assert_eq!(fs::read(child.join(".git/index")).unwrap(), child_index);
    assert!(!child.join(".git/FETCH_HEAD").exists());
    assert_eq!(
        git(a, &["ls-files", "--stage", "--", "part.txt", CHILD]).unwrap(),
        staged_before
    );
    assert_eq!(
        fs::read(a.join("part.txt")).unwrap(),
        b"first=staged\nsecond=working\n"
    );
    assert!(
        snapshot.worktrees[0]
            .files
            .iter()
            .any(|file| file.path == CHILD
                && file.submodule == Some(true)
                && file.range.kind == "unstaged")
    );
    assert!(matches!(
        store.sync_rebase_onto_upstream(&target).await.unwrap(),
        RebaseSyncOutcome::AlreadyUpToDate { .. }
    ));

    // Git was configured to ignore submodules and recurse, but Picket must still see the overlap
    // and must not overwrite the user checkout, its index or the parent staging state.
    let remote_child = text_git(
        &child,
        &[
            "commit-tree",
            "HEAD^{tree}",
            "-p",
            &base,
            "-m",
            "test: different child revision",
        ],
    );
    record_pointer(b, &remote_child);
    git(
        b,
        &["commit", "-m", "test: upstream touches the same pointer"],
    )
    .unwrap();
    git(b, &["push", "origin", "main"]).unwrap();
    let head_before_conflict = text_git(a, &["rev-parse", "HEAD"]);
    let RebaseSyncOutcome::UnsafeDirtyOverlap {
        overlapping_paths, ..
    } = store.sync_rebase_onto_upstream(&target).await.unwrap()
    else {
        panic!("overlapping pointer change must pause before rebase");
    };
    assert_eq!(overlapping_paths, [CHILD]);
    assert_eq!(text_git(a, &["rev-parse", "HEAD"]), head_before_conflict);
    assert_eq!(
        git(a, &["ls-files", "--stage", "--", "part.txt", CHILD]).unwrap(),
        staged_before
    );
    assert_eq!(text_git(&child, &["rev-parse", "HEAD"]), checked_out);
    assert_eq!(fs::read(child.join(".git/index")).unwrap(), child_index);
    assert_eq!(
        fs::read(child.join("skill.md")).unwrap(),
        b"new local child contents\n"
    );
}

#[tokio::test]
async fn rebase_replays_a_local_version_commit_without_recursing_into_submodules() {
    let pair = BareRemotePair::new("origin", "main");
    let (child, _) = seed_tracked_submodule(&pair);
    let a = &pair.clone_a;
    let b = &pair.clone_b;
    let oid = bump_checkout(&child, "new version committed in parent\n");
    let store = RepositoryStore::default();
    let initial = store.open(a).await.unwrap();
    let target = target_from(&initial);
    let file = initial.worktrees[0]
        .files
        .iter()
        .find(|file| file.path == CHILD)
        .unwrap();
    let (_, commit) = store
        .commit(&crate::repository::types::CommitRequest {
            request_id: "replay-local-version".into(),
            target: target.clone(),
            selections: vec![CommitSelection {
                file_id: file.id.clone(),
                commit_token: file.commit_token.clone(),
            }],
            message: "test: record a local child version".into(),
            locale: LanguageKind::En,
            push: false,
        })
        .await
        .unwrap();
    git(a, &["config", "submodule.recurse", "true"]).unwrap();
    git(a, &["config", "diff.ignoreSubmodules", "all"]).unwrap();
    let child_index = fs::read(child.join(".git/index")).unwrap();
    fs::write(b.join("REMOTE.md"), "unrelated upstream change\n").unwrap();
    git(b, &["add", "--", "REMOTE.md"]).unwrap();
    git(b, &["commit", "-m", "test: upstream change"]).unwrap();
    git(b, &["push", "origin", "main"]).unwrap();
    let RebaseSyncOutcome::Completed {
        rebased_commits, ..
    } = store.sync_rebase_onto_upstream(&target).await.unwrap()
    else {
        panic!("a local pointer commit on a disjoint upstream must be replayed");
    };
    assert_eq!(rebased_commits.len(), 1);
    assert_ne!(rebased_commits[0].oid, commit.oid);
    assert_eq!(text_git(a, &["rev-parse", &format!("HEAD:{CHILD}")]), oid);
    assert_eq!(
        text_git(a, &["show", "HEAD:REMOTE.md"]),
        "unrelated upstream change"
    );
    assert_eq!(text_git(&child, &["rev-parse", "HEAD"]), oid);
    assert_eq!(fs::read(child.join(".git/index")).unwrap(), child_index);
}

#[tokio::test]
async fn rebase_refuses_replayed_submodule_removal_even_when_later_restored() {
    let pair = BareRemotePair::new("origin", "main");
    let (child, base) = seed_tracked_submodule(&pair);
    let a = &pair.clone_a;
    let b = &pair.clone_b;
    git(a, &["rm", "--cached", "--", CHILD]).unwrap();
    git(a, &["commit", "-m", "test: remove child pointer"]).unwrap();
    record_pointer(a, &base);
    git(a, &["commit", "-m", "test: restore child pointer"]).unwrap();
    git(
        b,
        &["commit", "--allow-empty", "-m", "test: advance upstream"],
    )
    .unwrap();
    git(b, &["push", "origin", "main"]).unwrap();
    let head_before = text_git(a, &["rev-parse", "HEAD"]);

    let store = RepositoryStore::default();
    let before = store.open(a).await.unwrap();
    let err = store
        .sync_rebase_onto_upstream(&target_from(&before))
        .await
        .unwrap_err();
    assert!(err.contains("submodule"), "{err}");
    assert_eq!(text_git(a, &["rev-parse", "HEAD"]), head_before);
    assert_eq!(text_git(a, &["rev-parse", &format!("HEAD:{CHILD}")]), base);
    assert_eq!(text_git(&child, &["rev-parse", "HEAD"]), base);
}
