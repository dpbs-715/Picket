use super::{types::*, *};
use crate::repository::{
    smoke::git,
    types::{ReadTarget, RepositorySnapshot},
};
use std::{fs, path::Path};

#[path = "remote_tests.rs"]
mod remote;

fn fixture() -> (tempfile::TempDir, PathBuf) {
    let folder = tempfile::tempdir().unwrap();
    let root = fs::canonicalize(folder.path()).unwrap().join("project");
    fs::create_dir(&root).unwrap();
    git(&root, &["init", "-b", "test"]).unwrap();
    for (key, value) in [
        ("user.name", "Picket Test"),
        ("user.email", "test@picket.invalid"),
        ("commit.gpgSign", "false"),
    ] {
        git(&root, &["config", key, value]).unwrap();
    }
    fs::write(root.join("draft"), "base\nsecond\n").unwrap();
    fs::write(root.join(".gitignore"), ".env.local\n").unwrap();
    git(&root, &["add", "--", ".gitignore", "draft"]).unwrap();
    git(&root, &["commit", "-m", "test: base"]).unwrap();
    (folder, root)
}

fn text(root: &Path, args: &[&str]) -> String {
    String::from_utf8(git(root, args).unwrap())
        .unwrap()
        .trim_end_matches('\n')
        .into()
}

fn request(
    snapshot: &RepositorySnapshot,
    id: &str,
    operation: LocalGitOperation,
) -> LocalGitRequest {
    let tree = snapshot
        .worktrees
        .iter()
        .find(|tree| tree.worktree_id == snapshot.active_worktree_id)
        .unwrap();
    LocalGitRequest {
        request_id: id.into(),
        target: ReadTarget {
            repository_id: tree.repository_id.clone(),
            worktree_id: tree.worktree_id.clone(),
            session_id: "session".into(),
            scope_version: "ui".into(),
        },
        branch_token: tree.branch_token.clone().unwrap(),
        git_metadata_id: tree.git_metadata_id.clone().unwrap(),
        operation,
        locale: LanguageKind::En,
    }
}

fn tip(snapshot: &RepositorySnapshot, name: &str) -> BranchTip {
    let branch = snapshot
        .repository
        .branches
        .iter()
        .find(|branch| branch.name == name)
        .unwrap();
    BranchTip {
        name: name.into(),
        head: branch.head.clone().unwrap(),
    }
}

async fn apply(
    store: &RepositoryStore,
    snapshot: &RepositorySnapshot,
    id: &str,
    op: LocalGitOperation,
) -> std::result::Result<LocalGitReply, AppError> {
    store
        .apply_local_git(request(snapshot, id, op), |_| Ok(()))
        .await
}

#[tokio::test]
async fn creates_and_checks_out_a_local_branch_without_rewriting_drafts() {
    let (_folder, root) = fixture();
    fs::write(root.join("draft"), "staged\nsecond\n").unwrap();
    git(&root, &["add", "--", "draft"]).unwrap();
    fs::write(root.join("draft"), "staged\nunstaged\n").unwrap();
    let index = fs::read(root.join(".git/index")).unwrap();
    let store = RepositoryStore::default();
    let before = store.open(&root).await.unwrap();
    let after = apply(
        &store,
        &before,
        "branch-only",
        LocalGitOperation::CreateBranch {
            name: "feat/only".into(),
            start: LocalBranchStart::CurrentHead,
            checkout: false,
        },
    )
    .await
    .unwrap()
    .snapshot;
    assert_eq!(text(&root, &["branch", "--show-current"]), "test");
    assert_eq!(tip(&after, "feat/only").head, tip(&before, "test").head);
    let after = apply(
        &store,
        &after,
        "branch-checkout",
        LocalGitOperation::CreateBranch {
            name: "feat/edit".into(),
            start: LocalBranchStart::CurrentHead,
            checkout: true,
        },
    )
    .await
    .unwrap()
    .snapshot;
    assert_eq!(text(&root, &["branch", "--show-current"]), "feat/edit");
    assert_eq!(tip(&after, "feat/edit").head, tip(&before, "test").head);
    assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
    assert_eq!(fs::read(root.join("draft")).unwrap(), b"staged\nunstaged\n");
}

#[tokio::test]
async fn creates_a_linked_worktree_and_removes_only_a_clean_directory() {
    let (_folder, root) = fixture();
    fs::write(root.join("draft"), "local draft\n").unwrap();
    let store = RepositoryStore::default();
    let before = store.open(&root).await.unwrap();
    let primary = before
        .worktrees
        .iter()
        .find(|tree| tree.worktree_id == before.active_worktree_id)
        .unwrap();
    let keep_primary = apply(
        &store,
        &before,
        "keep-primary",
        LocalGitOperation::RemoveWorktree {
            worktree_id: primary.worktree_id.clone(),
            worktree_token: primary.branch_token.clone().unwrap(),
            worktree_metadata_id: primary.git_metadata_id.clone().unwrap(),
        },
    )
    .await
    .err()
    .unwrap();
    assert!(keep_primary.message.contains("primary") && root.is_dir());
    let create = request(
        &before,
        "parent",
        LocalGitOperation::CreateBranch {
            name: "unused".into(),
            start: LocalBranchStart::CurrentHead,
            checkout: false,
        },
    );
    let parent = store
        .select_worktree_parent(&create.target, root.parent().unwrap(), LanguageKind::En)
        .await
        .unwrap();
    let worktree_branch = WorktreeBranch::New {
        name: "feat/linked".into(),
        start: LocalBranchStart::CurrentHead,
    };
    fs::create_dir(root.parent().unwrap().join("exists")).unwrap();
    assert!(
        apply(
            &store,
            &before,
            "existing-folder",
            LocalGitOperation::CreateWorktree {
                branch: worktree_branch.clone(),
                parent_id: parent.id.clone(),
                folder: "exists".into(),
            }
        )
        .await
        .is_err()
    );
    let opened = apply(
        &store,
        &before,
        "create-worktree",
        LocalGitOperation::CreateWorktree {
            branch: worktree_branch,
            parent_id: parent.id,
            folder: "linked checkout".into(),
        },
    )
    .await
    .unwrap()
    .snapshot;
    let path = root.parent().unwrap().join("linked checkout");
    assert_eq!(text(&path, &["branch", "--show-current"]), "feat/linked");
    assert_eq!(fs::read(path.join("draft")).unwrap(), b"base\nsecond\n");
    assert_eq!(fs::read(root.join("draft")).unwrap(), b"local draft\n");
    let linked = opened
        .worktrees
        .iter()
        .find(|tree| tree.worktree_id == opened.active_worktree_id)
        .unwrap();
    assert_eq!(linked.can_remove, Some(true));
    let remove = LocalGitOperation::RemoveWorktree {
        worktree_id: linked.worktree_id.clone(),
        worktree_token: linked.branch_token.clone().unwrap(),
        worktree_metadata_id: linked.git_metadata_id.clone().unwrap(),
    };
    git(&root, &["worktree", "lock", path.to_str().unwrap()]).unwrap();
    let locked = apply(&store, &opened, "remove-locked", remove.clone())
        .await
        .err()
        .unwrap();
    assert!(locked.message.contains("locked") && path.exists());
    git(&root, &["worktree", "unlock", path.to_str().unwrap()]).unwrap();
    fs::write(path.join(".env.local"), "keep this ignored draft\n").unwrap();
    let blocked = apply(&store, &opened, "remove-dirty", remove.clone())
        .await
        .err()
        .unwrap();
    assert!(
        blocked.message.contains("ignored") && blocked.message.contains(".env.local"),
        "{}",
        blocked.message
    );
    assert_eq!(
        fs::read(path.join(".env.local")).unwrap(),
        b"keep this ignored draft\n"
    );
    fs::remove_file(path.join(".env.local")).unwrap();
    let stopped = store
        .apply_local_git(request(&opened, "remove-running", remove.clone()), |id| {
            assert_eq!(id, Some(linked.worktree_id.as_str()));
            Err(AppError::internal("running service"))
        })
        .await;
    assert!(stopped.is_err() && path.exists());
    let removed = apply(&store, &opened, "remove-clean", remove)
        .await
        .unwrap();
    assert!(!path.exists());
    assert_eq!(
        removed.removed_worktree_id.as_deref(),
        Some(linked.worktree_id.as_str())
    );
    assert_eq!(
        removed.snapshot.active_worktree_id,
        before.active_worktree_id
    );
    assert_eq!(
        tip(&removed.snapshot, "feat/linked").head,
        tip(&before, "test").head
    );
    assert_eq!(fs::read(root.join("draft")).unwrap(), b"local draft\n");
}

#[tokio::test]
async fn merge_pins_both_sides_and_delete_requires_a_merged_unoccupied_local_branch() {
    let (_folder, root) = fixture();
    git(&root, &["switch", "-c", "feat/pay"]).unwrap();
    fs::write(root.join("pay"), "approved\n").unwrap();
    git(&root, &["add", "pay"]).unwrap();
    git(&root, &["commit", "-m", "test: pay"]).unwrap();
    git(&root, &["switch", "test"]).unwrap();
    let store = RepositoryStore::default();
    let before = store.open(&root).await.unwrap();
    let source = tip(&before, "feat/pay");
    assert!(
        apply(
            &store,
            &before,
            "unmerged",
            LocalGitOperation::DeleteBranch {
                tip: source.clone()
            }
        )
        .await
        .is_err()
    );
    let stale = BranchTip {
        head: tip(&before, "test").head,
        ..source.clone()
    };
    assert!(
        apply(
            &store,
            &before,
            "stale-source",
            LocalGitOperation::MergeBranch { source: stale }
        )
        .await
        .is_err()
    );
    assert_eq!(
        text(&root, &["rev-parse", "HEAD"]),
        tip(&before, "test").head
    );
    let joined = apply(
        &store,
        &before,
        "merge-approved",
        LocalGitOperation::MergeBranch {
            source: source.clone(),
        },
    )
    .await
    .unwrap();
    assert_eq!(joined.outcome, LocalGitOutcome::FastForwarded);
    assert_eq!(text(&root, &["rev-parse", "HEAD"]), source.head);
    let noop = apply(
        &store,
        &joined.snapshot,
        "merge-noop",
        LocalGitOperation::MergeBranch {
            source: source.clone(),
        },
    )
    .await
    .unwrap();
    assert_eq!(noop.outcome, LocalGitOutcome::AlreadyMerged);
    let deleted = apply(
        &store,
        &noop.snapshot,
        "delete-merged",
        LocalGitOperation::DeleteBranch { tip: source },
    )
    .await
    .unwrap();
    assert!(
        !deleted
            .snapshot
            .repository
            .branches
            .iter()
            .any(|branch| branch.name == "feat/pay")
    );
}

#[tokio::test]
async fn paused_merge_only_aborts_an_untouched_conflict_or_commits_the_staged_resolution() {
    let (_folder, root) = fixture();
    git(&root, &["switch", "-c", "feat/pay"]).unwrap();
    fs::write(root.join("draft"), "source\nsecond\n").unwrap();
    git(&root, &["commit", "-am", "test: source"]).unwrap();
    git(&root, &["switch", "test"]).unwrap();
    fs::write(root.join("draft"), "destination\nsecond\n").unwrap();
    git(&root, &["commit", "-am", "test: target"]).unwrap();
    let store = RepositoryStore::default();
    let before = store.open(&root).await.unwrap();
    let source = tip(&before, "feat/pay");
    let merge = LocalGitOperation::MergeBranch {
        source: source.clone(),
    };
    let paused = apply(&store, &before, "conflict-a", merge.clone())
        .await
        .unwrap();
    assert_eq!(paused.outcome, LocalGitOutcome::MergePending);
    assert!(
        paused.snapshot.worktrees[0]
            .pending_merge
            .as_ref()
            .unwrap()
            .can_abort
    );
    let done = apply(
        &store,
        &paused.snapshot,
        "abort-a",
        LocalGitOperation::AbortMerge {
            merge_id: "conflict-a".into(),
        },
    )
    .await
    .unwrap();
    assert_eq!(
        fs::read(root.join("draft")).unwrap(),
        b"destination\nsecond\n"
    );
    assert!(done.snapshot.worktrees[0].pending_merge.is_none());

    let paused = apply(&store, &done.snapshot, "conflict-b", merge)
        .await
        .unwrap();
    assert_eq!(paused.outcome, LocalGitOutcome::MergePending);
    fs::write(root.join("draft"), "resolved\n").unwrap();
    let edited = store.open(&root).await.unwrap();
    assert!(
        apply(
            &store,
            &edited,
            "abort-edited",
            LocalGitOperation::AbortMerge {
                merge_id: "conflict-b".into()
            }
        )
        .await
        .is_err()
    );
    assert_eq!(fs::read(root.join("draft")).unwrap(), b"resolved\n");
    git(&root, &["add", "--", "draft"]).unwrap();
    let staged = store.open(&root).await.unwrap();
    assert!(
        staged.worktrees[0]
            .pending_merge
            .as_ref()
            .unwrap()
            .can_continue
    );
    let completed = apply(
        &store,
        &staged,
        "finish-b",
        LocalGitOperation::ContinueMerge {
            merge_id: "conflict-b".into(),
        },
    )
    .await
    .unwrap();
    assert_eq!(completed.outcome, LocalGitOutcome::Merged);
    assert_eq!(
        text(&root, &["log", "-1", "--format=%P"]),
        format!("{} {}", tip(&before, "test").head, source.head)
    );
    assert!(completed.snapshot.worktrees[0].pending_merge.is_none());
}

#[tokio::test]
async fn divergent_merge_keeps_source_drafts_and_rejects_worktree_overwrites() {
    let (_folder, root) = fixture();
    let path = root.parent().unwrap().join("pay");
    git(
        &root,
        &["worktree", "add", "-b", "feat/pay", path.to_str().unwrap()],
    )
    .unwrap();
    fs::write(path.join(".env.local"), "source tracked\n").unwrap();
    git(&path, &["add", "-f", "--", ".env.local"]).unwrap();
    git(&path, &["commit", "-m", "test: pay"]).unwrap();
    fs::write(path.join("draft"), "unsaved source\n").unwrap();
    fs::write(root.join("another"), "destination\n").unwrap();
    git(&root, &["add", "--", "another"]).unwrap();
    git(&root, &["commit", "-m", "test: target"]).unwrap();
    fs::write(root.join(".env.local"), "ignored destination draft\n").unwrap();
    let store = RepositoryStore::default();
    let before = store.open(&root).await.unwrap();
    let source = tip(&before, "feat/pay");
    let op = LocalGitOperation::MergeBranch {
        source: source.clone(),
    };
    let blocked = apply(&store, &before, "blocked-ignore", op.clone())
        .await
        .err()
        .unwrap();
    assert!(blocked.message.contains(".env.local"));
    assert_eq!(
        fs::read(root.join(".env.local")).unwrap(),
        b"ignored destination draft\n"
    );
    assert_eq!(
        text(&root, &["rev-parse", "HEAD"]),
        tip(&before, "test").head
    );
    fs::remove_file(root.join(".env.local")).unwrap();
    let fresh = store.open(&root).await.unwrap();
    let merged = apply(&store, &fresh, "clean-merge", op).await.unwrap();
    assert_eq!(merged.outcome, LocalGitOutcome::Merged);
    assert_eq!(
        text(&root, &["log", "-1", "--format=%P"]),
        format!("{} {}", tip(&fresh, "test").head, source.head)
    );
    assert_eq!(fs::read(root.join("draft")).unwrap(), b"base\nsecond\n");
    assert_eq!(fs::read(path.join("draft")).unwrap(), b"unsaved source\n");
}

#[test]
fn rejects_arbitrary_paths_and_extra_git_arguments_in_management_requests() {
    let op = serde_json::json!({"kind":"createWorktree", "branch":{"kind":"new","name":"feat/test","start":{"kind":"currentHead"}}, "parentId":"native-selection", "folder":"feat-test"});
    assert!(serde_json::from_value::<LocalGitOperation>(op.clone()).is_ok());
    for key in ["path", "shell", "force", "args"] {
        let mut bad = op.clone();
        bad[key] = "untrusted".into();
        assert!(serde_json::from_value::<LocalGitOperation>(bad).is_err());
    }
}
