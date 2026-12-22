use super::*;

async fn finalize(ctx: &ActionToolContext) {
    let reply = finalize_submit_cleanup(ctx, "finish", "Finish".into()).await;
    let body: Value = serde_json::from_str(&reply.content).unwrap();
    assert_eq!(body["remote"], "attempted", "{body}");
    assert!(
        body["remoteResults"]
            .as_array()
            .unwrap()
            .iter()
            .all(|b| b["deleted"] == true)
    );
}

async fn remove(
    ctx: &ActionToolContext,
    id: &str,
    delete: bool,
) -> crate::pi_runtime::PiToolExecutionResult {
    handle_manage_submit_worktree(
        ctx,
        &json!({"op":"remove", "groupId":id, "deleteLocalBranch":delete}),
        "Remove".into(),
    )
    .await
}

fn branch_exists(ctx: &ActionToolContext, branch: &str) -> bool {
    !git(&ctx.root, &["branch", "--list", branch]).is_empty()
}

#[tokio::test]
async fn submit_local_cleanup_deletes_only_requested_branches_after_fast_forward() {
    let (_dir, ctx, merged) = split_submission().await;
    git(&ctx.root, &["branch", "--unset-upstream", "first"]);
    finalize(&ctx).await;
    assert!(remove(&ctx, "first", true).await.ok);
    assert!(remove(&ctx, "second", false).await.ok);
    assert!(branch_exists(&ctx, "first"));
    assert_ne!(git(&ctx.root, &["rev-parse", "HEAD"]), merged);
    ctx.run_state.lock().unwrap().published_card = Some(MessageUserCard {
        title: "Two MRs merged".into(),
        subtitle: Some("Closed both issues".into()),
        tone: Some(MessageTone::Success),
        blocks: None,
        links: None,
    });
    let done = ctx.settle(completed()).await.unwrap();
    assert_eq!(git(&ctx.root, &["rev-parse", "HEAD"]), merged);
    assert!(!branch_exists(&ctx, "first"), "{}", done.session.summary);
    assert!(branch_exists(&ctx, "second"));
    assert_eq!(done.session.status, ActionSessionStatus::Done);
    assert!(done.session.summary.contains("first"));
    let message = done.session.message.unwrap();
    assert_eq!(message.title, "Two MRs merged");
    assert!(message.description.contains("first"));
    assert!(message.description.contains("Closed both issues"));
}

#[tokio::test]
async fn submit_local_cleanup_cancellation_does_not_run_deferred_deletion() {
    let (_dir, ctx, _) = split_submission().await;
    let original = git(&ctx.root, &["rev-parse", "HEAD"]);
    finalize(&ctx).await;
    assert!(remove(&ctx, "first", true).await.ok);
    let cancelled = ctx.settle(Ok(PiTaskOutcome::Cancelled)).await.unwrap();
    assert_eq!(cancelled.session.status, ActionSessionStatus::Cancelled);
    assert_eq!(
        ctx.settle(completed()).await.unwrap().session,
        cancelled.session
    );
    assert_eq!(git(&ctx.root, &["rev-parse", "HEAD"]), original);
    assert!(branch_exists(&ctx, "first"));
}

#[tokio::test]
async fn submit_local_cleanup_stops_if_sync_cannot_be_checkpointed() {
    let (dir, ctx, merged) = split_submission().await;
    finalize(&ctx).await;
    assert!(remove(&ctx, "first", true).await.ok);
    assert!(remove(&ctx, "second", true).await.ok);
    let storage = ctx.storage_dir.join(session_store::ACTION_SESSIONS_FILE);
    let backup = dir.path().join("last-checkpoint");
    let reply = crate::repository::local_git::AFTER_FAST_FORWARD
        .scope(
            Box::new(move || {
                fs::rename(&storage, &backup).unwrap();
                fs::create_dir(&storage).unwrap();
                Ok(())
            }),
            ctx.settle(completed()),
        )
        .await
        .unwrap();
    assert_eq!(git(&ctx.root, &["rev-parse", "HEAD"]), merged);
    assert!(branch_exists(&ctx, "first") && branch_exists(&ctx, "second"));
    assert_eq!(reply.session.status, ActionSessionStatus::NeedsDecision);
    assert!(
        reply
            .session
            .summary
            .contains("could not save the recovery record")
    );
}

#[tokio::test]
async fn submit_local_cleanup_unverified_sync_does_not_delete_or_replay() {
    let (_dir, ctx, merged) = split_submission().await;
    finalize(&ctx).await;
    assert!(remove(&ctx, "first", true).await.ok);
    assert!(remove(&ctx, "second", false).await.ok);
    let reply = crate::repository::local_git::AFTER_FAST_FORWARD
        .scope(
            Box::new(|| Err("readback failed".into())),
            ctx.settle(completed()),
        )
        .await
        .unwrap();
    assert_eq!(reply.session.status, ActionSessionStatus::NeedsDecision);
    assert!(reply.session.summary.contains("could not be verified"));
    assert!(branch_exists(&ctx, "first"));
    assert_eq!(git(&ctx.root, &["rev-parse", "HEAD"]), merged);
    let reflog = git(&ctx.root, &["reflog", "show", "main"]);
    let pending = session_store::load_all_sessions(&ctx.storage_dir).remove(0);
    let done = ctx
        .coordinator
        .execute_submit_cleanup(
            &ctx.storage_dir,
            &ctx.store,
            "checked",
            &pending,
            &mut |_| Ok(()),
        )
        .await
        .unwrap();
    assert_eq!(done.session.status, ActionSessionStatus::Done);
    assert_eq!(git(&ctx.root, &["reflog", "show", "main"]), reflog);
    assert!(!branch_exists(&ctx, "first"));
    assert!(branch_exists(&ctx, "second"));
}

#[tokio::test]
async fn submit_local_cleanup_only_accepts_ignored_outputs_of_tracked_maven_modules() {
    let (_dir, ctx, _) = prepare_submission(true).await;
    let groups = ctx.stored().unwrap().submit_ledger.groups;
    let tree = Path::new(groups[0].worktree_path.as_ref().unwrap());
    fs::create_dir_all(tree.join("api/target/classes")).unwrap();
    let class = tree.join("api/target/classes/Example.class");
    fs::write(&class, "compiled").unwrap();
    fs::write(tree.join("api/.flattened-pom.xml"), "generated").unwrap();
    assert!(
        remove(&ctx, "first", true).await.is_error,
        "a model checkpoint is not merge proof"
    );
    finalize(&ctx).await;
    for stray in [
        ".env",
        "target/unrelated",
        "api/notes.txt",
        ".flattened-pom.xml",
    ] {
        let path = tree.join(stray);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, "keep").unwrap();
        assert!(remove(&ctx, "first", true).await.is_error, "{stray}");
        assert_eq!(fs::read_to_string(&path).unwrap(), "keep");
        assert!(class.exists());
        fs::remove_file(path).unwrap();
    }
    let draft = tree.join("api/pom.xml");
    fs::write(&draft, "draft").unwrap();
    assert!(remove(&ctx, "first", true).await.is_error);
    assert_eq!(fs::read_to_string(&draft).unwrap(), "draft");
    git(tree, &["add", "--", "api/pom.xml"]);
    assert!(remove(&ctx, "first", true).await.is_error);
    git(
        tree,
        &["restore", "--staged", "--worktree", "--", "api/pom.xml"],
    );
    let link = tree.join("api/target/current");
    std::os::unix::fs::symlink(ctx.root.join(PATH), &link).unwrap();
    assert!(remove(&ctx, "first", true).await.is_error);
    fs::remove_file(link).unwrap();
    // An index flag can hide drafts even from `status --ignored`.
    git(tree, &["update-index", "--assume-unchanged", "billing.ts"]);
    fs::write(tree.join("billing.ts"), "hidden draft").unwrap();
    assert!(remove(&ctx, "first", true).await.is_error);
    assert_eq!(
        fs::read_to_string(tree.join("billing.ts")).unwrap(),
        "hidden draft"
    );
    git(
        tree,
        &["update-index", "--no-assume-unchanged", "billing.ts"],
    );
    git(tree, &["restore", "--", "billing.ts"]);
    let reply = remove(&ctx, "first", true).await;
    assert!(reply.ok && !reply.is_error, "{}", reply.content);
    assert!(!tree.exists());
    assert!(remove(&ctx, "second", true).await.ok);
    ctx.settle(completed()).await.unwrap();
    assert!(!branch_exists(&ctx, "first"));
    assert_eq!(fs::read_to_string(ctx.root.join(PATH)).unwrap(), COMBINED);
}

#[tokio::test]
async fn submit_local_cleanup_blocked_worktree_overrides_success_and_resumes_only_local_work() {
    let (dir, ctx, merged) = prepare_submission(true).await;
    finalize(&ctx).await;
    let groups = ctx.stored().unwrap().submit_ledger.groups;
    let tree = Path::new(groups[0].worktree_path.as_ref().unwrap());
    fs::write(tree.join(".env"), "private").unwrap();
    assert!(remove(&ctx, "first", true).await.is_error);
    assert!(remove(&ctx, "second", true).await.ok);
    let reply = ctx.settle(completed()).await.unwrap();
    assert_eq!(reply.session.status, ActionSessionStatus::NeedsDecision);
    assert!(reply.session.summary.contains("first"));
    assert!(reply.session.summary.contains("Fast-forwarded"));
    assert!(!branch_exists(&ctx, "second"));
    assert!(branch_exists(&ctx, "first"));
    assert_eq!(fs::read_to_string(tree.join(".env")).unwrap(), "private");
    let pending = session_store::load_all_sessions(&ctx.storage_dir).remove(0);
    assert!(pending.awaits_submit_cleanup());
    // Even a recreated remote ref at the same commit is not part of local-only recovery.
    let bare = dir.path().join("remote.git");
    let sha = groups[0].verified_head_sha.as_ref().unwrap();
    git(&bare, &["update-ref", "refs/heads/first", sha]);
    fs::remove_file(tree.join(".env")).unwrap();
    let done = ctx
        .coordinator
        .execute_submit_cleanup(
            &ctx.storage_dir,
            &ctx.store,
            "local-retry",
            &pending,
            &mut |_| Ok(()),
        )
        .await
        .unwrap();
    assert_eq!(
        done.session.status,
        ActionSessionStatus::Done,
        "{}",
        done.session.summary
    );
    assert!(!tree.exists());
    assert!(!branch_exists(&ctx, "first"));
    assert_eq!(git(&bare, &["rev-parse", "refs/heads/first"]), *sha);
    assert_eq!(git(&ctx.root, &["rev-parse", "HEAD"]), merged);
}

#[tokio::test]
async fn submit_local_cleanup_changed_branch_after_removal_stays_pending_until_verified_absent() {
    let (_dir, ctx, _) = split_submission().await;
    git(&ctx.root, &["branch", "--unset-upstream", "first"]);
    finalize(&ctx).await;
    assert!(remove(&ctx, "first", true).await.ok);
    assert!(remove(&ctx, "second", false).await.ok);
    let replacement = git(&ctx.root, &["rev-parse", "HEAD"]);
    git(&ctx.root, &["update-ref", "refs/heads/first", &replacement]);
    let reply = ctx.settle(completed()).await.unwrap();
    assert_eq!(reply.session.status, ActionSessionStatus::NeedsDecision);
    assert_eq!(git(&ctx.root, &["rev-parse", "first"]), replacement);
    let live = ctx.store.refresh(&ctx.target).await.unwrap();
    let (restored, _) = CustomActionCoordinator::default()
        .restore_all_sessions_async(&ctx.storage_dir, &ctx.store, &[live], LanguageKind::En)
        .await
        .unwrap();
    assert_eq!(restored[0].status, ActionSessionStatus::NeedsDecision);
    let pending = session_store::load_all_sessions(&ctx.storage_dir).remove(0);
    assert!(
        pending
            .submit_ledger
            .groups
            .iter()
            .all(|g| g.worktree_removed)
    );
    assert!(pending.awaits_submit_cleanup());
    git(&ctx.root, &["branch", "-d", "first"]);
    let done = ctx
        .coordinator
        .execute_submit_cleanup(
            &ctx.storage_dir,
            &ctx.store,
            "branch-only",
            &pending,
            &mut |_| Ok(()),
        )
        .await
        .unwrap();
    assert_eq!(
        done.session.status,
        ActionSessionStatus::Done,
        "{}",
        done.session.summary
    );
    assert!(branch_exists(&ctx, "second"));
}
