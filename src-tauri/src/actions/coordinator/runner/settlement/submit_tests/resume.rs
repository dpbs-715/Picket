use super::*;
use crate::actions::coordinator::{
    checkpoint::{self, CheckoutScope},
    tools_workspace::handle_edit_repo_file,
    workspace_tests::submit_reuse::select,
};

async fn transfer(ctx: &ActionToolContext, args: Value) -> Value {
    let reply = handle_manage_submit_worktree(ctx, &args, "Transfer".into()).await;
    assert!(reply.ok, "{}", reply.content);
    serde_json::from_str(&reply.content).unwrap()
}

#[tokio::test]
async fn promoted_review_resume_keeps_all_receipts_but_not_transfer_authority() {
    let (dir, bare, root) = setup_repo_with_bare_remote();
    let root = root.canonicalize().unwrap();
    let mut ctx = crate::actions::coordinator::workspace_tests::file_and_shell::context_for(
        &root,
        dir.path().join("data"),
    )
    .await;
    for path in ["auth.ts", "billing.ts", "added.ts"] {
        fs::write(root.join(path), "first version\n").unwrap();
    }
    select(&mut ctx, &["auth.ts", "added.ts", "billing.ts"]).await;
    {
        let mut state = ctx.run_state.lock().unwrap();
        let ledger = &mut state.submit_ledger;
        ledger.workflow_kind = "submitPromote".into();
        ledger.first_target = Some("main".into());
        ledger.final_target = Some("test".into());
    }
    let create = transfer(&ctx, json!({"op":"create","groupId":"a","branch":"topic-a","baseRef":"origin/main","fileIds":["@1","@2"]})).await;
    let first = transfer(
        &ctx,
        json!({"op":"commit","groupId":"a","message":"feat: a","push":true}),
    )
    .await;
    let edit = handle_edit_repo_file(
        &ctx,
        "fix",
        &json!({"path":"auth.ts","oldText":"first version","newText":"reviewed version"}),
    )
    .await;
    assert!(edit.ok, "{}", edit.content);
    let fix = transfer(&ctx, json!({"op":"create","groupId":"a","branch":"topic-a","reuseExistingBranch":true,"worktreePath":create["worktreePath"],"expectedHeadSha":first["oid"],"fileIds":["@1"]})).await;
    assert_eq!(fix["transferredPaths"], json!(["auth.ts"]));
    transfer(
        &ctx,
        json!({"op":"commit","groupId":"a","message":"fix: review","push":true}),
    )
    .await;
    transfer(&ctx, json!({"op":"create","groupId":"b","branch":"topic-b","baseRef":"origin/main","fileIds":["@3"]})).await;
    transfer(
        &ctx,
        json!({"op":"commit","groupId":"b","message":"feat: b","push":true}),
    )
    .await;
    let peer = dir.path().join("peer");
    git(
        &root,
        &[
            "clone",
            "--branch",
            "main",
            bare.to_str().unwrap(),
            peer.to_str().unwrap(),
        ],
    );
    for branch in ["origin/topic-a", "origin/topic-b"] {
        git(&peer, &["merge", "--no-ff", "-m", "Merge topic", branch]);
    }
    let head = git(&peer, &["rev-parse", "HEAD"]);
    git(&peer, &["push", "origin", "main", "main:refs/heads/test"]);
    let mut prior = ctx.stored().unwrap();
    for group in &mut prior.submit_ledger.groups {
        group.pr_url = Some(format!("https://example.test/merge/{}", group.group_id));
        group.pr_state = Some("merged".into());
    }
    ctx.run_state.lock().unwrap().submit_ledger = prior.submit_ledger;
    let timeout = ctx
        .settle(Err(AppError::model(
            AppErrorCode::ModelTimeBudgetExceeded,
            "Wait limit",
        )))
        .await
        .unwrap();
    assert_eq!(timeout.session.status, ActionSessionStatus::Interrupted);
    assert_eq!(timeout.session.commits.len(), 3);
    fs::write(root.join("extra.md"), "not submitted\n").unwrap();
    select(&mut ctx, &["auth.ts", "extra.md", "added.ts", "billing.ts"]).await;
    ctx.run_id = "resumed".into();
    ctx.request_id.clone_from(&ctx.run_id);
    let request: StartActionRequest = serde_json::from_value(json!({
        "requestId":ctx.request_id, "target":ctx.target,"modelId":"model","profile":"customAction",
        "action":{"id":ctx.action_id,"label":"Submit","prompt":"submit to main then test"},
        "selections":ctx.frozen_selections.iter().map(|s| json!({"fileId":s.file_id,"commitToken":s.commit_token})).collect::<Vec<_>>()
    })).unwrap();
    let current = ctx.stored().unwrap();
    let load = |request: &StartActionRequest| {
        checkpoint::load(
            &ctx.storage_dir,
            request,
            &ctx.expected_hash,
            CheckoutScope {
                git_metadata_id: current.git_metadata_id.as_deref(),
                branch: &current.branch,
                head: current.initial_head.as_deref(),
                files: &current.frozen_files,
                clean: false,
            },
            &root,
            &ctx.local_keep_paths,
        )
        .prepare()
    };
    let mut changed_request = request.clone();
    changed_request.extra_prompt = "New destination".into();
    assert!(load(&changed_request).ledger.groups.is_empty());
    let next = load(&request);
    assert!(
        next.summary
            .as_deref()
            .is_some_and(|s| s.contains("added.ts") && s.contains("cleanup only"))
    );
    assert_eq!(
        next.ledger.groups.len(),
        2,
        "must reuse submitted groups without adopting extra.md"
    );
    assert!(next.reconcile_only && next.edited_hashes.is_empty());
    assert_eq!(next.ledger.groups[0].commit_receipts.len(), 2);
    assert_eq!(next.ledger.groups[0].commit_receipts[0].snapshots.len(), 2);
    assert_eq!(next.ledger.groups[0].commit_receipts[1].snapshots.len(), 1);
    ctx.frozen_selections.clear();
    {
        let mut state = ctx.run_state.lock().unwrap();
        state.reconcile_only = next.reconcile_only;
        state.commits = next.submitted;
        state.submit_ledger = next.ledger;
        for group in &mut state.submit_ledger.groups {
            group.issue_closed = true;
        }
        state.submit_ledger.promotion = Some(SubmitPromotionCheckpoint {
            source_branch: "main".into(),
            target_branch: "test".into(),
            pr_number: Some("3".into()),
            pr_state: Some("merged".into()),
            pr_url: None,
            verified_head_sha: Some(head),
        });
    }
    let repeat = handle_manage_submit_worktree(
        &ctx,
        &json!({"op":"commit","groupId":"b","message":"no replay"}),
        "Commit".into(),
    )
    .await;
    assert!(
        repeat.is_error
            && repeat
                .details
                .as_ref()
                .is_some_and(|d| d["policyCode"] == "submit_group_scope")
    );
    let good = ctx.stored().unwrap().submit_ledger;
    {
        let mut state = ctx.run_state.lock().unwrap();
        state.submit_ledger.groups[0].commit_receipts[0].base.head = "0".repeat(40);
    }
    let invalid = finalize_submit_cleanup(&ctx, "invalid", "Finish".into()).await;
    assert!(invalid.content.contains("localError") && root.join("added.ts").exists());
    assert!(!git(&root, &["ls-remote", "origin", "refs/heads/topic-a"]).is_empty());
    {
        // Retry from a new run reconstructed from MR identities alone.
        let mut state = ctx.run_state.lock().unwrap();
        state.submit_cleanup_started = false;
        state.commits.clear();
        state.submit_ledger = good;
        for group in &mut state.submit_ledger.groups {
            group.commit_receipts.clear();
            group.review_base = None;
            group.preflight_snapshots.clear();
            group.transferred_paths.clear();
            group.worktree_path = None;
        }
    }
    let reply = finalize_submit_cleanup(&ctx, "finish", "Finish".into()).await;
    let body: Value = serde_json::from_str(&reply.content).unwrap();
    assert_eq!(
        body["local"]["cleanedPaths"].as_array().map(Vec::len),
        Some(3),
        "{body}"
    );
    assert!(
        body["local"]["retainedPaths"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        fs::read_to_string(root.join("extra.md")).unwrap(),
        "not submitted\n"
    );
    assert!(!root.join("added.ts").exists());
    assert_eq!(git(&root, &["status", "--porcelain"]), "?? extra.md");
    assert_eq!(
        ctx.stored()
            .unwrap()
            .submit_ledger
            .pending_local_cleanup
            .len(),
        2
    );
    let sync = fast_forward(&ctx).await;
    assert!(sync.is_error && sync.content.contains("outside Local Keep"));
    assert_eq!(
        fs::read_to_string(root.join("extra.md")).unwrap(),
        "not submitted\n"
    );
}

#[tokio::test]
async fn pending_duplicate_cleanup_prevents_removal_and_overrides_a_model_success() {
    let (_dir, mut ctx, _) = split_submission().await;
    ctx.local_keep_paths.insert(PATH.into());
    let reply = finalize_submit_cleanup(&ctx, "finish", "Finish".into()).await;
    assert!(reply.content.contains("localError"));
    let worktree = ctx.stored().unwrap().submit_ledger.groups[0]
        .worktree_path
        .clone()
        .unwrap();
    let remove = handle_manage_submit_worktree(
        &ctx,
        &json!({"op":"remove","groupId":"first"}),
        "Remove".into(),
    )
    .await;
    assert!(
        remove.is_error && Path::new(&worktree).exists(),
        "{}",
        remove.content
    );
    assert!(
        local_cleanup::agent_git(&ctx, &["worktree", "remove", &worktree])
            .await
            .is_error
    );
    assert!(Path::new(&worktree).exists());
    assert!(
        local_cleanup::agent_git(&ctx, &["push", "origin", ":refs/heads/first"])
            .await
            .is_error
    );
    assert!(!git(&ctx.root, &["ls-remote", "origin", "refs/heads/first"]).is_empty());
    let result = ctx.settle(completed()).await.unwrap();
    assert_eq!(result.session.status, ActionSessionStatus::NeedsDecision);
    assert_eq!(result.session.message.unwrap().options.unwrap().len(), 2);
    assert_eq!(fs::read_to_string(ctx.root.join(PATH)).unwrap(), COMBINED);
    let saved = session_store::load_all_sessions(&ctx.storage_dir).remove(0);
    assert!(saved.awaits_submit_cleanup());
    let done = ctx
        .coordinator
        .execute_submit_cleanup(&ctx.storage_dir, &ctx.store, "retry", &saved, &mut |_| {
            Ok(())
        })
        .await
        .unwrap();
    assert_eq!(
        done.session.status,
        ActionSessionStatus::Done,
        "{}",
        done.session.summary
    );
    assert!(!Path::new(&worktree).exists());
}
