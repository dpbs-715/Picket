use super::*;
use crate::{
    actions::{
        coordinator::{
            tools_finalize_submit::finalize_submit_cleanup,
            tools_submit::{handle_cleanup_submit_duplicates, handle_manage_submit_worktree},
        },
        session_store::SubmitPromotionCheckpoint,
        submit_cleanup::{CleanupEvidence, cleanup_verified_submit_duplicates},
        submit_tests::{git, setup_repo_with_bare_remote},
    },
    i18n::LanguageKind,
    repository::types::CommitSelection,
    skills::RuntimeSkillSnapshot,
};
use serde_json::{Value, json};
use std::{fs, sync::Arc};

const PATH: &str = "auth.ts";
const FIRST: &str = "// first\nexport const auth = 1;\n";
const SECOND: &str = "export const auth = 1;\n// second\n";
const COMBINED: &str = "// first\nexport const auth = 1;\n// second\n";

async fn split_submission() -> (tempfile::TempDir, ActionToolContext, String) {
    let (dir, bare, root) = setup_repo_with_bare_remote();
    let root = root.canonicalize().unwrap();
    fs::write(root.join(PATH), COMBINED).unwrap();
    fs::write(root.join("keep.env"), "staged\n").unwrap();
    git(&root, &["add", "--", "keep.env"]);
    fs::write(root.join("keep.env"), "local draft\n").unwrap();
    let store = RepositoryStore::default();
    let snapshot = store.open(&root).await.unwrap();
    let tree = &snapshot.worktrees[0];
    let target = ReadTarget {
        repository_id: tree.repository_id.clone(),
        worktree_id: tree.worktree_id.clone(),
        session_id: "split".into(),
        scope_version: tree.status_version.clone(),
    };
    let snapshot = store
        .set_local_keep(&target, &["keep.env".into()], true, LanguageKind::En)
        .await
        .unwrap();
    let tree = &snapshot.worktrees[0];
    let file = tree.files.iter().find(|f| f.path == PATH).unwrap();
    let selections = vec![CommitSelection {
        file_id: file.id.clone(),
        commit_token: file.commit_token.clone(),
    }];
    let scope = store
        .extract_cpush_scope(&target, &selections, LanguageKind::En)
        .await
        .unwrap();
    let ctx = ActionToolContext {
        coordinator: CustomActionCoordinator::default(),
        store,
        profile: ActionProfileKind::CustomAction.profile(),
        emit: Arc::new(|_, _, _, _| {}),
        raw_emit: Arc::new(|_| {}),
        run_state: Arc::new(Mutex::new(ActionRunState {
            branch: scope.branch,
            initial_head: scope.initial_head,
            frozen_files: scope.files,
            git_metadata_id: tree.git_metadata_id.clone(),
            ..Default::default()
        })),
        grants: Default::default(),
        skills: Arc::new(RuntimeSkillSnapshot::load_from_data_dir(dir.path())),
        root: root.clone(),
        storage_dir: dir.path().join("data"),
        bundled_node_path: Default::default(),
        output_reviewer: None,
        remotes: Vec::new(),
        frozen_selections: selections,
        live_changes: tree.files.clone(),
        local_keep_paths: ["keep.env".into()].into(),
        target,
        request_id: "split-run".into(),
        run_id: "split-run".into(),
        action_id: "submit".into(),
        action_label: "Submit".into(),
        expected_hash: String::new(),
        locale: LanguageKind::En,
        commit_language: LanguageKind::En,
        approval_mode: ActionApprovalMode::AllowAll,
    };
    // The first transfer saw a temporarily staged slice, the second the original index.
    fs::write(root.join(PATH), FIRST).unwrap();
    git(&root, &["add", "--", PATH]);
    fs::write(root.join(PATH), COMBINED).unwrap();
    for (id, slice) in [("first", FIRST), ("second", SECOND)] {
        if id == "second" {
            git(&root, &["restore", "--staged", "--", PATH]);
        }
        let args = json!({
            "op": "create", "groupId": id, "branch": id,
            "baseRef": "origin/main", "fileIds": ["@1"]
        });
        let create = handle_manage_submit_worktree(&ctx, &args, "create".into()).await;
        assert!(create.ok, "{}", create.content);
        let info: Value = serde_json::from_str(&create.content).unwrap();
        fs::write(
            Path::new(info["worktreePath"].as_str().unwrap()).join(PATH),
            slice,
        )
        .unwrap();
        let commit = handle_manage_submit_worktree(
            &ctx,
            &json!({"op":"commit", "groupId":id, "message":id, "push":true}),
            "commit".into(),
        )
        .await;
        assert!(commit.ok, "{}", commit.content);
    }
    let peer = dir.path().join("peer");
    git(
        &root,
        &["clone", bare.to_str().unwrap(), peer.to_str().unwrap()],
    );
    for name in ["origin/first", "origin/second"] {
        git(&peer, &["merge", "--no-ff", "-m", "Merge topic", name]);
    }
    let merged = git(&peer, &["rev-parse", "HEAD"]);
    git(&peer, &["push", "origin", "main", "main:refs/heads/test"]);
    {
        let mut state = ctx.run_state.lock().unwrap();
        let ledger = &mut state.submit_ledger;
        ledger.first_target = Some("main".into());
        ledger.final_target = Some("test".into());
        ledger.workflow_kind = "submitPromote".into();
        for group in &mut ledger.groups {
            group.issue_closed = true;
            group.pr_state = Some("merged".into());
            group.pr_url = Some(format!("https://example.test/merge/{}", group.group_id));
        }
        ledger.promotion = Some(SubmitPromotionCheckpoint {
            source_branch: "main".into(),
            target_branch: "test".into(),
            pr_url: None,
            pr_number: Some("3".into()),
            pr_state: Some("merged".into()),
            verified_head_sha: Some(merged.clone()),
        });
    }
    (dir, ctx, merged)
}

fn completed() -> Result<PiTaskOutcome, AppError> {
    Ok(PiTaskOutcome::CustomActionCompleted {
        summary: "MRs merged".into(),
        links: vec![],
    })
}

#[tokio::test]
async fn submit_cleanup_reconciles_both_slices_once_then_fast_forwards_with_local_keep() {
    let (_dir, ctx, merged) = split_submission().await;
    let root = &ctx.root;
    let old = git(root, &["rev-parse", "HEAD"]);
    let subset = handle_cleanup_submit_duplicates(
        &ctx,
        "subset",
        &json!({"groupIds":["second"]}),
        "subset".into(),
    )
    .await;
    assert!(subset.is_error && subset.content.contains("all contributing groups"));
    let reply = finalize_submit_cleanup(&ctx, "finish", "Finish".into()).await;
    let body: Value = serde_json::from_str(&reply.content).unwrap();
    assert_eq!(body["local"]["cleanedPaths"], json!([PATH]), "{body}");
    assert_eq!(body["local"]["retainedPaths"], json!([]));
    let backup = Path::new(body["local"]["backupDir"].as_str().unwrap());
    let manifest: Value =
        serde_json::from_slice(&fs::read(backup.join("manifest.json")).unwrap()).unwrap();
    assert_eq!(manifest["entries"].as_array().unwrap().len(), 1);
    assert_eq!(
        manifest["entries"][0]["indexOid"],
        git(root, &["rev-parse", "HEAD:auth.ts"])
    );
    assert_eq!(
        fs::read_to_string(backup.join("worktree/entry-0000.file")).unwrap(),
        COMBINED
    );
    assert_eq!(git(root, &["rev-parse", "HEAD"]), old);
    let done = ctx.settle(completed()).await.unwrap();
    assert!(
        done.session.summary.contains("Fast-forwarded main"),
        "{}",
        done.session.summary
    );
    assert_eq!(git(root, &["rev-parse", "HEAD"]), merged);
    assert_eq!(git(root, &["rev-parse", "@{u}"]), merged);
    assert_eq!(fs::read_to_string(root.join(PATH)).unwrap(), COMBINED);
    assert_eq!(git(root, &["status", "--porcelain"]), "MM keep.env");
    assert_eq!(git(root, &["show", ":keep.env"]), "staged");
    assert_eq!(
        fs::read_to_string(root.join("keep.env")).unwrap(),
        "local draft\n"
    );
    assert!(
        matches!(ctx.stored().unwrap().submit_ledger.cleanup.unwrap().sync, Some(SubmitBranchSync::FastForwarded { head, .. }) if head == merged)
    );
    assert!(ctx.run_state.lock().unwrap().pending_upstream.is_none());
}

#[tokio::test]
async fn submit_cleanup_protects_later_staging_and_reports_the_real_retained_path() {
    let (_dir, ctx, _) = split_submission().await;
    let head = git(&ctx.root, &["rev-parse", "HEAD"]);
    git(&ctx.root, &["add", "--", PATH]);
    let result =
        handle_cleanup_submit_duplicates(&ctx, "clean", &json!({}), "cleanup".into()).await;
    let body: Value = serde_json::from_str(&result.content).unwrap();
    assert_eq!(body["retainedPaths"][0]["path"], PATH, "{body}");
    assert!(body["backupDir"].is_null());
    ctx.run_state.lock().unwrap().published_card = Some(MessageUserCard {
        title: "All clean".into(),
        subtitle: Some("Just pull".into()),
        tone: Some(MessageTone::Success),
        blocks: None,
        links: None,
    });
    let done = ctx.settle(completed()).await.unwrap();
    let message = done.session.message.unwrap();
    assert!(message.description.contains(PATH));
    assert!(!message.description.contains("Just pull"));
    assert_eq!(message.card.unwrap().tone, Some(MessageTone::Warning));
    assert_eq!(git(&ctx.root, &["rev-parse", "HEAD"]), head);
    assert_eq!(git(&ctx.root, &["show", ":auth.ts"]), COMBINED.trim());
}

#[tokio::test]
async fn submit_cleanup_requires_every_shared_contribution_and_exact_live_coverage() {
    let (dir, ctx, merged) = split_submission().await;
    let mut groups = ctx.stored().unwrap().submit_ledger.groups;
    groups.reverse();
    let evidence = CleanupEvidence {
        unchanged_unstaged: [PATH.into()].into(),
        ..Default::default()
    };
    let base = git(&ctx.root, &["rev-parse", "HEAD"]);
    let verify = || {
        cleanup_verified_submit_duplicates(
            &ctx.root,
            "main",
            &base,
            &groups,
            Some("main"),
            &evidence,
        )
    };
    let bare = dir.path().join("remote.git");
    let second = groups[0].verified_head_sha.as_deref().unwrap();
    git(&bare, &["update-ref", "refs/heads/main", second]);
    let missing = verify().await.unwrap();
    assert!(missing.cleaned_paths.is_empty() && missing.backup_dir.is_none());
    assert!(
        missing.retained_paths[0]
            .reason
            .contains("every contribution")
    );
    git(&bare, &["update-ref", "refs/heads/main", &merged]);
    fs::write(ctx.root.join(PATH), "a later edit\n").unwrap();
    let later = verify().await.unwrap();
    assert!(later.cleaned_paths.is_empty() && later.backup_dir.is_none());
    assert_eq!(
        fs::read_to_string(ctx.root.join(PATH)).unwrap(),
        "a later edit\n"
    );
    fs::write(ctx.root.join(PATH), COMBINED).unwrap();
    let peer = dir.path().join("peer");
    fs::write(peer.join(PATH), "changed upstream\n").unwrap();
    git(&peer, &["commit", "-am", "change after merge"]);
    git(&peer, &["push", "origin", "main"]);
    let changed = verify().await.unwrap();
    assert!(changed.cleaned_paths.is_empty() && changed.backup_dir.is_none());
    assert!(
        changed.retained_paths[0]
            .reason
            .contains("merged file differs")
    );
    assert_eq!(fs::read_to_string(ctx.root.join(PATH)).unwrap(), COMBINED);
}

#[tokio::test]
async fn submit_cleanup_cancelled_before_settlement_never_advances_the_branch() {
    let (_dir, ctx, _) = split_submission().await;
    let old = git(&ctx.root, &["rev-parse", "HEAD"]);
    let reply = handle_cleanup_submit_duplicates(&ctx, "clean", &json!({}), "cleanup".into()).await;
    assert!(reply.ok && ctx.run_state.lock().unwrap().pending_upstream.is_some());
    let done = ctx.settle(Ok(PiTaskOutcome::Cancelled)).await.unwrap();
    assert_eq!(done.session.status, ActionSessionStatus::Cancelled);
    assert_eq!(git(&ctx.root, &["rev-parse", "HEAD"]), old);
}

#[tokio::test]
async fn submit_cleanup_does_not_follow_a_retargeted_remote() {
    let (dir, ctx, _) = split_submission().await;
    let old = git(&ctx.root, &["rev-parse", "HEAD"]);
    let result =
        handle_cleanup_submit_duplicates(&ctx, "clean", &json!({}), "cleanup".into()).await;
    assert!(result.ok);
    // Even a replacement with identical history is not the remote approved for cleanup.
    let replacement = dir.path().join("peer");
    git(
        &ctx.root,
        &["remote", "set-url", "origin", replacement.to_str().unwrap()],
    );
    let done = ctx.settle(completed()).await.unwrap();
    assert!(
        done.session.summary.contains("no matching upstream"),
        "{}",
        done.session.summary
    );
    assert_eq!(git(&ctx.root, &["rev-parse", "HEAD"]), old);
}

#[tokio::test]
async fn submit_cleanup_cannot_grant_itself_approval_or_retry_after_refusal() {
    let (_dir, mut ctx, _) = split_submission().await;
    ctx.approval_mode = ActionApprovalMode::Auto;
    let coordinator = ctx.coordinator.clone();
    let run_id = ctx.run_id.clone();
    ctx.emit = Arc::new(move |status, call, message, _| {
        if status != ActionSessionStatus::NeedsDecision {
            return;
        }
        let question = message
            .unwrap()
            .questionnaire
            .unwrap()
            .questions
            .unwrap()
            .remove(0);
        assert!(question.question.contains("fast-forward"));
        coordinator
            .respond_question(&RespondActionQuestionRequest {
                request_id: "keep-local".into(),
                run_id: run_id.clone(),
                call_id: call.unwrap(),
                response: MessageUserResponse {
                    cancelled: false,
                    answers: vec![MessageUserAnswer {
                        question_index: 0,
                        question_id: question.id,
                        header: question.header,
                        selected_option_ids: vec!["keep".into()],
                        selected_labels: Vec::new(),
                        custom_text: None,
                    }],
                    unanswered: Vec::new(),
                    global_note: None,
                    dont_ask_again: None,
                },
                locale: LanguageKind::En,
            })
            .unwrap();
    });
    let result = handle_cleanup_submit_duplicates(
        &ctx,
        "clean",
        &json!({"userConfirmed":true}),
        "cleanup".into(),
    )
    .await;
    assert!(result.is_error && result.content.contains("declined"));
    let retry = handle_cleanup_submit_duplicates(
        &ctx,
        "retry",
        &json!({"groupIds":["first","second"], "userConfirmed":true}),
        "cleanup".into(),
    )
    .await;
    assert!(retry.is_error && retry.content.contains("already been handled"));
    assert!(ctx.run_state.lock().unwrap().pending_upstream.is_none());
    assert!(ctx.stored().unwrap().submit_ledger.cleanup.is_none());
    assert_eq!(fs::read_to_string(ctx.root.join(PATH)).unwrap(), COMBINED);
}

#[tokio::test]
async fn submit_cleanup_reports_a_draft_arriving_before_fast_forward() {
    let (_dir, ctx, _) = split_submission().await;
    let old = git(&ctx.root, &["rev-parse", "HEAD"]);
    let reply = handle_cleanup_submit_duplicates(&ctx, "clean", &json!({}), "cleanup".into()).await;
    assert!(reply.ok && ctx.run_state.lock().unwrap().pending_upstream.is_some());
    fs::write(ctx.root.join("new.txt"), "late draft").unwrap();
    let done = ctx.settle(completed()).await.unwrap();
    assert!(done.session.summary.contains("outside Local Keep"));
    assert_eq!(git(&ctx.root, &["rev-parse", "HEAD"]), old);
    assert_eq!(
        fs::read_to_string(ctx.root.join("new.txt")).unwrap(),
        "late draft"
    );
    assert!(matches!(
        ctx.stored().unwrap().submit_ledger.cleanup.unwrap().sync,
        Some(SubmitBranchSync::Skipped { .. })
    ));
}
