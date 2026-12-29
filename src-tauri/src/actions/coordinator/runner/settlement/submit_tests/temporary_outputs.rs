use super::{
    local_cleanup::{agent_git, finalize, remove},
    *,
};
use crate::actions::coordinator::tools_command::handle_run_repo_command;
use std::{os::unix::fs::PermissionsExt, path::PathBuf};

fn first_tree(ctx: &ActionToolContext) -> PathBuf {
    PathBuf::from(
        ctx.stored().unwrap().submit_ledger.groups[0]
            .worktree_path
            .as_ref()
            .unwrap(),
    )
}

// Like a project test runner targeting a different checkout by its absolute manifest path.
async fn run_tests(ctx: &ActionToolContext, tree: &Path, exit: i32) {
    let script = ctx.root.join("test-runner");
    fs::write(&script, "#!/bin/sh\nset -eu\ncd \"${1%/*}\"\nmkdir -p target/classes\necho compiled > target/classes/App.class\necho diagnostic > test.log\necho result > coverage.report\nexit \"$2\"\n").unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
    let result = handle_run_repo_command(
        ctx,
        "tests",
        &json!({"command":"./test-runner", "args":[tree.join("api/pom.xml"),exit.to_string()]}),
        "Tests".into(),
    )
    .await;
    fs::remove_file(script).unwrap();
    assert_eq!(result.ok, exit == 0, "{}", result.content);
    assert!(tree.join("api/test.log").exists(), "{}", result.content);
    assert!(
        ctx.run_state
            .lock()
            .unwrap()
            .action_edited_hashes
            .is_empty()
    );
}

fn check_backup(reply: &str) {
    let body: Value = serde_json::from_str(reply).unwrap();
    let backup = Path::new(body["outputBackupDir"].as_str().expect("missing backup"));
    assert_eq!(
        fs::metadata(backup).unwrap().permissions().mode() & 0o777,
        0o700
    );
    let log = backup.join("api/test.log");
    assert_eq!(
        fs::metadata(&log).unwrap().permissions().mode() & 0o777,
        0o600
    );
    assert_eq!(fs::read(log).unwrap(), b"diagnostic\n");
    assert_eq!(
        fs::read(backup.join("api/coverage.report")).unwrap(),
        b"result\n"
    );
}

#[tokio::test]
async fn backs_up_new_ignored_outputs_even_after_test_failure() {
    let (_dir, ctx, _) = prepare_submission(true).await;
    let tree = first_tree(&ctx);
    run_tests(&ctx, &tree, 1).await;
    assert!(remove(&ctx, "first", true).await.is_error);
    finalize(&ctx).await;
    assert!(fast_forward(&ctx).await.ok);
    let result = remove(&ctx, "first", true).await;
    assert!(result.ok, "{}", result.content);
    assert!(!tree.exists());
    check_backup(&result.content);
    assert_eq!(git(&ctx.root, &["status", "--porcelain"]), "MM keep.env");
}

#[tokio::test]
async fn names_unproven_and_changed_files_and_preserves_them_on_retry() {
    let (_dir, ctx, _) = prepare_submission(true).await;
    let tree = first_tree(&ctx);
    fs::write(tree.join("api/test.log"), "previous").unwrap();
    run_tests(&ctx, &tree, 0).await;
    fs::write(tree.join("api/coverage.report"), "my draft").unwrap();
    finalize(&ctx).await;
    assert!(fast_forward(&ctx).await.ok);
    let blocked = remove(&ctx, "first", true).await;
    assert!(
        blocked.is_error
            && blocked.content.contains("api/test.log")
            && blocked
                .content
                .contains("api/coverage.report (changed after command)"),
        "{}",
        blocked.content
    );
    assert!(remove(&ctx, "second", true).await.ok);
    let stopped = ctx.settle(completed()).await.unwrap();
    assert!(
        stopped.session.summary.contains("api/test.log"),
        "{}",
        stopped.session.summary
    );
    let pending = session_store::load_all_sessions(&ctx.storage_dir).remove(0);
    let retry = ctx
        .coordinator
        .execute_submit_cleanup(&ctx.storage_dir, &ctx.store, "retry", &pending, &mut |_| {
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(retry.session.status, ActionSessionStatus::NeedsDecision);
    assert!(retry.session.summary.contains("api/coverage.report"));
    assert_eq!(
        fs::read(tree.join("api/coverage.report")).unwrap(),
        b"my draft"
    );
    assert!(tree.join("api/test.log").exists());
}

#[tokio::test]
async fn detached_verification_cleanup_is_independent_of_pending_merges() {
    let (dir, ctx, _) = prepare_submission(true).await;
    let check = dir.path().canonicalize().unwrap().join("baseline");
    let path = check.to_str().unwrap();
    let added = agent_git(&ctx, &["worktree", "add", "--detach", path, "HEAD"]).await;
    assert!(added.ok, "{}", added.content);
    run_tests(&ctx, &check, 0).await;
    for (command, allowed) in [("status", true), ("fetch", false)] {
        let inspected = crate::actions::coordinator::tools_cli::handle_run_git(
            &ctx,
            "inspect",
            &json!({"args":[command],"worktreePath":path}),
            "Inspect".into(),
        )
        .await;
        assert_eq!(inspected.ok, allowed, "{}", inspected.content);
    }
    fs::write(check.join("draft.txt"), "preserve").unwrap();
    let args = ["worktree", "remove", "--", path];
    let blocked = agent_git(&ctx, &args).await;
    assert!(
        blocked.is_error && blocked.content.contains("draft.txt"),
        "{}",
        blocked.content
    );
    fs::remove_file(check.join("draft.txt")).unwrap();
    let removed = agent_git(&ctx, &args).await;
    assert!(removed.ok, "{}", removed.content);
    check_backup(&removed.content);
    assert!(!check.exists());
    assert!(first_tree(&ctx).exists());
    assert!(
        ctx.stored()
            .unwrap()
            .submit_ledger
            .needs_duplicate_cleanup()
    );
    git(&ctx.root, &["worktree", "add", "--detach", path, "HEAD"]);
    assert!(agent_git(&ctx, &args).await.is_error);
    assert!(check.exists());
}

#[tokio::test]
async fn changed_protected_and_unrelated_outputs_remain_in_place() {
    let (_dir, mut ctx, _) = prepare_submission(true).await;
    let tree = first_tree(&ctx);
    ctx.local_keep_paths.insert("api/test.log".into());
    let script = ctx.root.join("private-test");
    fs::write(&script, "#!/bin/sh\nset -eu\ncd \"$1\"\necho local > test.log\necho private > .env\nln -s .env alias.log\nln .env other.log\n").unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
    let ran = handle_run_repo_command(
        &ctx,
        "private",
        &json!({"command":"./private-test", "args":[tree.join("api")]}),
        "Tests".into(),
    )
    .await;
    assert!(ran.ok, "{}", ran.content);
    fs::remove_file(script).unwrap();
    finalize(&ctx).await;
    assert!(fast_forward(&ctx).await.ok);
    let blocked = remove(&ctx, "first", true).await;
    assert!(blocked.is_error && blocked.content.contains("protected"));
    for path in ["api/.env", "api/alias.log", "api/other.log", "api/test.log"] {
        assert!(
            blocked.content.contains(path) && tree.join(path).exists(),
            "{}",
            blocked.content
        );
    }
    assert!(!ctx.storage_dir.join("worktree-backups").exists());
    // Removing a Local Keep rule later cannot grant retroactive provenance.
    ctx.local_keep_paths.remove("api/test.log");
    let retry = remove(&ctx, "first", true).await;
    assert!(retry.content.contains("api/test.log (unverified output)"));
}

#[tokio::test]
async fn cancelled_and_stale_verification_never_remove_or_reclassify_outputs() {
    let (dir, ctx, _) = prepare_submission(true).await;
    let check = dir.path().canonicalize().unwrap().join("inspect");
    let path = check.to_str().unwrap();
    let args = ["worktree", "remove", path];
    assert!(
        agent_git(&ctx, &["worktree", "add", "--detach", path, "HEAD"])
            .await
            .ok
    );
    run_tests(&ctx, &check, 0).await;
    fs::write(
        check.join("api/target/classes/App.class"),
        "not build output",
    )
    .unwrap();
    let blocked = agent_git(&ctx, &args).await;
    assert!(
        blocked.is_error && blocked.content.contains("App.class"),
        "{}",
        blocked.content
    );
    fs::remove_file(check.join("api/target/classes/App.class")).unwrap();
    ctx.run_state.lock().unwrap().cancel();
    assert!(agent_git(&ctx, &args).await.is_error);
    assert!(check.join("api/test.log").exists());
    assert!(!ctx.storage_dir.join("worktree-backups").exists());
}

#[tokio::test]
async fn backup_failure_keeps_tree_and_explicit_recovery_rechecks_saved_outputs() {
    let (dir, ctx, _) = prepare_submission(true).await;
    let tree = first_tree(&ctx);
    run_tests(&ctx, &tree, 0).await;
    finalize(&ctx).await;
    assert!(fast_forward(&ctx).await.ok);
    let parent = ctx.storage_dir.join("worktree-backups");
    let outside = dir.path().join("outside");
    fs::create_dir(&outside).unwrap();
    std::os::unix::fs::symlink(&outside, &parent).unwrap();
    let blocked = remove(&ctx, "first", true).await;
    assert!(
        blocked.is_error && blocked.content.contains("backup"),
        "{}",
        blocked.content
    );
    assert!(tree.join("api/test.log").exists());
    assert_eq!(fs::read_dir(outside).unwrap().count(), 0);
    assert!(remove(&ctx, "second", true).await.ok);
    ctx.settle(completed()).await.unwrap();
    let pending = session_store::load_all_sessions(&ctx.storage_dir).remove(0);
    fs::remove_file(&parent).unwrap();
    let resumed = ctx
        .coordinator
        .execute_submit_cleanup(&ctx.storage_dir, &ctx.store, "retry", &pending, &mut |_| {
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(
        resumed.session.status,
        ActionSessionStatus::Done,
        "{}",
        resumed.session.summary
    );
    assert!(!tree.exists());
    let backups = fs::read_dir(parent)
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect::<Vec<_>>();
    assert_eq!(backups.len(), 1);
    assert_eq!(
        fs::read(backups[0].join("api/test.log")).unwrap(),
        b"diagnostic\n"
    );
    assert!(
        resumed
            .session
            .timeline
            .iter()
            .any(|t| t.label.contains("worktree-backups"))
    );
}

#[tokio::test]
async fn legacy_session_does_not_adopt_an_ignored_log() {
    let (_dir, ctx, _) = prepare_submission(true).await;
    let tree = first_tree(&ctx);
    run_tests(&ctx, &tree, 0).await;
    finalize(&ctx).await;
    assert!(fast_forward(&ctx).await.ok);
    let mut legacy = serde_json::to_value(ctx.stored().unwrap().submit_ledger).unwrap();
    legacy.as_object_mut().unwrap().remove("temporaryWorktrees");
    ctx.run_state.lock().unwrap().submit_ledger = serde_json::from_value(legacy).unwrap();
    let blocked = remove(&ctx, "first", true).await;
    assert!(
        blocked.is_error && blocked.content.contains("api/test.log"),
        "{}",
        blocked.content
    );
    assert!(tree.exists() && !ctx.storage_dir.join("worktree-backups").exists());
}

#[tokio::test]
async fn verification_requires_the_same_run_revision_directory_and_clean_index() {
    let (dir, mut ctx, _) = prepare_submission(true).await;
    let check = dir.path().canonicalize().unwrap().join("verify");
    let path = check.to_str().unwrap();
    let create = ["worktree", "add", "--detach", path, "HEAD"];
    let remove = ["worktree", "remove", path];
    fs::create_dir(&check).unwrap();
    assert!(agent_git(&ctx, &create).await.is_error);
    assert!(check.exists());
    fs::remove_dir(&check).unwrap();
    assert!(agent_git(&ctx, &create).await.ok);
    let original = std::mem::replace(&mut ctx.run_id, "another-run".into());
    assert!(agent_git(&ctx, &remove).await.is_error);
    ctx.run_id = original;
    git(&check, &["switch", "--detach", "HEAD~1"]);
    assert!(agent_git(&ctx, &remove).await.is_error);
    git(&check, &["switch", "--detach", "main"]);
    git(&check, &["update-index", "--skip-worktree", "billing.ts"]);
    assert!(agent_git(&ctx, &remove).await.is_error);
    git(
        &check,
        &["update-index", "--no-skip-worktree", "billing.ts"],
    );
    git(&ctx.root, &["worktree", "remove", path]);
    git(&ctx.root, &create);
    assert!(agent_git(&ctx, &remove).await.is_error);
    assert!(check.exists());
}
