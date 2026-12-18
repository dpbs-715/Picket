use super::*;
use crate::actions::{
    coordinator::tools_submit::handle_record_action_checkpoint,
    submit_tests::setup_repo_with_bare_remote,
};
use serde_json::Value;
use std::path::PathBuf;

async fn select(ctx: &mut ActionToolContext, paths: &[&str]) {
    let snapshot = ctx.store.open(&ctx.root).await.unwrap();
    let tree = snapshot
        .worktrees
        .iter()
        .find(|tree| tree.worktree_id == snapshot.active_worktree_id)
        .unwrap();
    ctx.target.repository_id.clone_from(&tree.repository_id);
    ctx.target.worktree_id.clone_from(&tree.worktree_id);
    ctx.target.scope_version.clone_from(&tree.status_version);
    ctx.live_changes.clone_from(&tree.files);
    ctx.frozen_selections = paths
        .iter()
        .map(|path| {
            let file = tree.files.iter().find(|f| f.path == *path).unwrap();
            CommitSelection {
                file_id: file.id.clone(),
                commit_token: file.commit_token.clone(),
            }
        })
        .collect();
    let scope = ctx
        .store
        .extract_cpush_scope(&ctx.target, &ctx.frozen_selections, ctx.locale)
        .await
        .unwrap();
    ctx.run_state = Arc::new(Mutex::new(ActionRunState {
        git_metadata_id: tree.git_metadata_id.clone(),
        branch: scope.branch,
        initial_head: scope.initial_head,
        frozen_files: scope.files,
        ..Default::default()
    }));
}

async fn manage(ctx: &ActionToolContext, args: &Value) -> Value {
    let reply = handle_manage_submit_worktree(ctx, args, "Worktree".into()).await;
    assert!(reply.ok, "{}", reply.content);
    serde_json::from_str(&reply.content).unwrap()
}

async fn review() -> (tempfile::TempDir, ActionToolContext, PathBuf, Value) {
    let (dir, _, root) = setup_repo_with_bare_remote();
    let mut ctx = file_and_shell::context_for(&root, dir.path().join("data")).await;
    fs::write(root.join("auth.ts"), "first submission\n").unwrap();
    select(&mut ctx, &["auth.ts"]).await;
    let created = manage(
        &ctx,
        &json!({"op":"create", "groupId":"g", "branch":"topic", "fileIds":["@1"]}),
    )
    .await;
    let path = PathBuf::from(created["worktreePath"].as_str().unwrap());
    let first = manage(
        &ctx,
        &json!({"op":"commit", "groupId":"g", "message":"feat: submit", "push":true}),
    )
    .await;
    assert_eq!(first["pushed"], true);

    // A changed selection starts a new run. Only the original run owns the worktree.
    ctx.run_id = "review".into();
    ctx.request_id.clone_from(&ctx.run_id);
    ctx.target.session_id = "review-session".into();
    fs::write(root.join("billing.ts"), "selected\n").unwrap();
    fs::write(root.join("partial.ts"), "selected slice\n").unwrap();
    git(&root, &["add", "--", "partial.ts"]);
    fs::write(root.join("partial.ts"), "local draft\n").unwrap();
    fs::write(root.join("unselected.ts"), "not selected\n").unwrap();
    select(&mut ctx, &["auth.ts", "billing.ts", "partial.ts"]).await;
    let checkpoint = handle_record_action_checkpoint(
        &ctx,
        &json!({"group":{
            "groupId":"g", "branch":"topic", "verifiedHeadSha":first["oid"], "prNumber":"23", "prState":"open"
        }}),
        "Checkpoint".into(),
    ).await;
    assert!(checkpoint.ok, "{}", checkpoint.content);
    let edited = handle_edit_repo_file(
        &ctx,
        "fix",
        &json!({
            "path":"billing.ts", "oldText":"selected", "newText":"review fix"
        }),
    )
    .await;
    assert!(edited.ok, "{}", edited.content);
    let args = json!({"op":"create", "reuseExistingBranch":true, "groupId":"g", "branch":"topic",
        "fileIds":["@2", "@3"], "expectedHeadSha":first["oid"]});
    (dir, ctx, path, args)
}

#[tokio::test]
async fn review_recovers_two_identical_untracked_copies_without_inheriting_old_files() {
    let (_dir, mut ctx, path, mut args) = review().await;
    let files = ["src/change.ts", "src/change.test.ts"];
    fs::create_dir(ctx.root.join("src")).unwrap();
    fs::create_dir(path.join("src")).unwrap();
    for file in files {
        fs::write(ctx.root.join(file), "before review\n").unwrap();
    }
    select(&mut ctx, &files).await;
    for file in files {
        let edited = handle_edit_repo_file(
            &ctx,
            file,
            &json!({
                "path":file, "oldText":"before review", "newText":"verified fix"
            }),
        )
        .await;
        assert!(edited.ok, "{}", edited.content);
        fs::copy(ctx.root.join(file), path.join(file)).unwrap();
    }
    let list = manage(&ctx, &json!({"op":"list"})).await;
    let entry = list
        .as_array()
        .unwrap()
        .iter()
        .find(|wt| wt["ownedByPicketSubmit"] == true)
        .unwrap();
    args["worktreePath"] = entry["path"].clone();
    args["fileIds"] = json!(["@1", "@2"]);
    let transfer = manage(&ctx, &args).await;
    assert_eq!(transfer["transferredPaths"], json!(files));
    let result = manage(
        &ctx,
        &json!({"op":"commit", "worktreePath":entry["path"], "message":"fix: review", "push":true}),
    )
    .await;
    assert_eq!(result["pushed"], true);
    assert_eq!(
        git(&path, &["diff", "--name-only", "HEAD^", "HEAD"]),
        "src/change.test.ts\nsrc/change.ts"
    );
    for file in files {
        assert_eq!(
            fs::read_to_string(ctx.root.join(file)).unwrap(),
            "verified fix\n"
        );
        assert_eq!(
            git(&path, &["show", &format!("HEAD:{file}")]),
            "verified fix"
        );
    }
}

#[tokio::test]
async fn review_reuses_owned_branch_with_fresh_scope_and_preserves_partial_draft() {
    let (dir, ctx, path, args) = review().await;
    let created = manage(&ctx, &args).await;
    assert_eq!(created["worktreePath"], path.to_str().unwrap());
    assert_eq!(created["baseSha"], args["expectedHeadSha"]);
    assert_eq!(
        created["transferredPaths"],
        json!(["billing.ts", "partial.ts"])
    );
    assert_eq!(
        fs::read_to_string(path.join("billing.ts")).unwrap(),
        "review fix\n"
    );
    assert_eq!(
        fs::read_to_string(path.join("partial.ts")).unwrap(),
        "selected slice\n"
    );
    let saved = find_session_by_run_id(
        &ctx.storage_dir,
        &ctx.target.repository_id,
        &ctx.target.worktree_id,
        &ctx.run_id,
    )
    .unwrap();
    let group = &saved.submit_ledger.groups[0];
    assert_eq!(group.pr_number.as_deref(), Some("23"));
    assert_eq!(group.preflight_snapshots.len(), 2);
    assert_eq!(group.transferred_paths, ["billing.ts", "partial.ts"]);
    ctx.run_state.lock().unwrap().submit_ledger = saved.submit_ledger;
    let commit = json!({"op":"commit", "groupId":"g", "message":"fix: review", "push":true});
    let result = manage(&ctx, &commit).await;
    assert_eq!(result["pushed"], true);
    assert_eq!(
        git(&path, &["diff", "--name-only", "HEAD^", "HEAD"]),
        "billing.ts\npartial.ts"
    );
    assert_eq!(git(&path, &["rev-parse", "HEAD^"]), args["expectedHeadSha"]);
    assert_eq!(
        git(&dir.path().join("remote.git"), &["rev-parse", "topic"]),
        result["oid"]
    );
    assert_eq!(git(&ctx.root, &["show", ":partial.ts"]), "selected slice");
    assert_eq!(
        fs::read_to_string(ctx.root.join("partial.ts")).unwrap(),
        "local draft\n"
    );
    assert_eq!(
        fs::read_to_string(ctx.root.join("unselected.ts")).unwrap(),
        "not selected\n"
    );
    assert!(
        !handle_manage_submit_worktree(&ctx, &commit, "Retry".into())
            .await
            .ok
    );
    assert_eq!(git(&path, &["rev-parse", "HEAD"]), result["oid"]);
}

#[tokio::test]
async fn review_reuse_checks_all_files_before_writing_and_accepts_only_exact_leftovers() {
    let (_dir, ctx, path, mut args) = review().await;
    let original = fs::read(path.join("billing.ts")).unwrap();
    args["worktreePath"] = json!(path);
    let reject = async |request: &Value| {
        let reply = handle_manage_submit_worktree(&ctx, request, "Worktree".into()).await;
        assert!(!reply.ok, "{}", reply.content);
        assert_eq!(fs::read(path.join("billing.ts")).unwrap(), original);
        assert!(
            ctx.run_state.lock().unwrap().submit_ledger.groups[0]
                .transferred_paths
                .is_empty()
        );
    };
    for (field, invalid) in [
        ("expectedHeadSha", json!("0".repeat(40))),
        ("groupId", json!("another")),
        ("worktreePath", json!(ctx.root)),
        ("fileIds", json!(["@2", "@4"])),
    ] {
        let mut bad = args.clone();
        bad[field] = invalid;
        reject(&bad).await;
    }
    fs::write(ctx.root.join("billing.ts"), "external change\n").unwrap();
    reject(&args).await;
    fs::write(ctx.root.join("billing.ts"), "review fix\n").unwrap();
    fs::write(path.join("partial.ts"), "other pending work\n").unwrap();
    reject(&args).await;
    assert_eq!(
        fs::read_to_string(path.join("partial.ts")).unwrap(),
        "other pending work\n"
    );
    fs::write(path.join("partial.ts"), "selected slice\n").unwrap();
    fs::write(path.join("unrelated.txt"), "preserve\n").unwrap();
    reject(&args).await;
    fs::remove_file(path.join("unrelated.txt")).unwrap();
    manage(&ctx, &args).await;
    manage(&ctx, &args).await;
    let commit = json!({"op":"commit", "groupId":"g", "message":"fix: review"});
    fs::write(ctx.root.join("billing.ts"), "new external edit\n").unwrap();
    assert!(
        !handle_manage_submit_worktree(&ctx, &commit, "Commit".into())
            .await
            .ok
    );
    fs::write(ctx.root.join("billing.ts"), "review fix\n").unwrap();
    fs::write(path.join("billing.ts"), "changed since transfer\n").unwrap();
    assert!(
        !handle_manage_submit_worktree(&ctx, &commit, "Commit".into())
            .await
            .ok
    );
    assert_eq!(git(&path, &["rev-parse", "HEAD"]), args["expectedHeadSha"]);
    assert!(git(&path, &["diff", "--cached", "--name-only"]).is_empty());
}

#[tokio::test]
async fn review_cannot_commit_on_old_authority_or_retarget_a_transferred_fix() {
    let (_dir, ctx, path, args) = review().await;
    let commit = json!({"op":"commit", "worktreePath":path, "message":"fix: review"});
    fs::write(path.join("auth.ts"), "old group only\n").unwrap();
    let denied = handle_manage_submit_worktree(&ctx, &commit, "Commit".into()).await;
    assert_eq!(denied.details.unwrap()["policyCode"], "submit_group_scope");
    assert!(denied.content.contains("reuseExistingBranch"));
    assert_eq!(git(&path, &["rev-parse", "HEAD"]), args["expectedHeadSha"]);
    fs::write(path.join("auth.ts"), "first submission\n").unwrap();
    git(&ctx.root, &["worktree", "lock", path.to_str().unwrap()]);
    assert!(
        !handle_manage_submit_worktree(&ctx, &args, "Worktree".into())
            .await
            .ok
    );
    git(&ctx.root, &["worktree", "unlock", path.to_str().unwrap()]);
    let selected = vec!["billing.ts".to_owned()];
    ctx.store
        .set_local_keep(&ctx.target, &selected, true, ctx.locale)
        .await
        .unwrap();
    assert!(
        !handle_manage_submit_worktree(&ctx, &args, "Worktree".into())
            .await
            .ok
    );
    ctx.store
        .set_local_keep(&ctx.target, &selected, false, ctx.locale)
        .await
        .unwrap();
    fs::write(ctx.root.join("partial.ts"), "different index\n").unwrap();
    git(&ctx.root, &["add", "--", "partial.ts"]);
    fs::write(ctx.root.join("partial.ts"), "local draft\n").unwrap();
    assert!(
        !handle_manage_submit_worktree(&ctx, &args, "Worktree".into())
            .await
            .ok
    );
    assert!(git(&path, &["status", "--porcelain"]).is_empty());
    let mut repair = args.clone();
    repair["fileIds"] = json!(["@2"]);
    manage(&ctx, &repair).await;
    git(&path, &["switch", "-c", "other-topic"]);
    assert!(
        !handle_manage_submit_worktree(&ctx, &commit, "Commit".into())
            .await
            .ok
    );
    assert_eq!(git(&path, &["rev-parse", "HEAD"]), args["expectedHeadSha"]);
    git(&path, &["switch", "topic"]);
    git(&path, &["commit", "--allow-empty", "-m", "external commit"]);
    let moved = git(&path, &["rev-parse", "HEAD"]);
    assert!(
        !handle_manage_submit_worktree(&ctx, &commit, "Commit".into())
            .await
            .ok
    );
    assert_eq!(git(&path, &["rev-parse", "HEAD"]), moved);
    assert!(git(&path, &["diff", "--cached", "--name-only"]).is_empty());
}
