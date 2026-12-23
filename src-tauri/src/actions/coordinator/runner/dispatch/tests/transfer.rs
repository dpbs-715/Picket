use super::*;
use crate::actions::{
    coordinator::workspace_tests::{file_and_shell::context_for, submit_reuse::select},
    submit_tests::{git, setup_repo_with_bare_remote},
};
use std::{
    path::Path,
    sync::atomic::{AtomicUsize, Ordering},
};

async fn setup(
    answer: &'static str,
) -> (tempfile::TempDir, Arc<ActionToolContext>, Arc<AtomicUsize>) {
    let (dir, _, root) = setup_repo_with_bare_remote();
    // Adjacent replacement and deletion, plus an unrelated overlapping replacement.
    fs::write(root.join("auth.ts"), "first\nold\nremove\nlast\n").unwrap();
    git(&root, &["commit", "-am", "Base"]);
    git(&root, &["switch", "-c", "target"]);
    fs::write(root.join("auth.ts"), "first\nnew\nremove\nlast\n").unwrap();
    fs::write(root.join("partial.ts"), "remote\nline2\n").unwrap();
    git(&root, &["commit", "-am", "Target"]);
    git(&root, &["switch", "main"]);
    fs::write(root.join("auth.ts"), "first\nold\nlast\n").unwrap();
    fs::write(root.join("partial.ts"), "staged\nline2\n").unwrap();
    git(&root, &["add", "--", "partial.ts"]);
    fs::write(root.join("partial.ts"), "private draft\n").unwrap();
    fs::write(root.join("billing.ts"), "other selected file\n").unwrap();
    let mut ctx = context_for(&root, dir.path().join("data")).await;
    select(&mut ctx, &["auth.ts", "billing.ts", "partial.ts"]).await;
    let coordinator = ctx.coordinator.clone();
    let run_id = ctx.run_id.clone();
    let prompts = Arc::new(AtomicUsize::new(0));
    let count = prompts.clone();
    ctx.emit = Arc::new(move |status, call, message, _| {
        if status != ActionSessionStatus::NeedsDecision {
            return;
        }
        assert_eq!(count.fetch_add(1, Ordering::SeqCst), 0);
        let question = message
            .unwrap()
            .questionnaire
            .unwrap()
            .questions
            .unwrap()
            .remove(0);
        assert!(question.question.contains("auth.ts") && question.question.contains("partial.ts"));
        assert!(question.options.iter().any(|option| option.id == answer));
        coordinator
            .respond_question(&RespondActionQuestionRequest {
                request_id: "answer".into(),
                run_id: run_id.clone(),
                call_id: call.unwrap(),
                response: MessageUserResponse {
                    cancelled: false,
                    answers: vec![MessageUserAnswer {
                        question_index: 0,
                        question_id: question.id,
                        header: question.header,
                        selected_option_ids: vec![answer.into()],
                        selected_labels: vec![],
                        custom_text: None,
                    }],
                    unanswered: vec![],
                    global_note: None,
                    dont_ask_again: None,
                },
                locale: i18n::LanguageKind::En,
            })
            .unwrap();
    });
    (dir, Arc::new(ctx), prompts)
}

async fn call(
    ctx: &Arc<ActionToolContext>,
    tool: PiToolName,
    args: Value,
) -> PiToolExecutionResult {
    dispatch(ctx.clone(), "test".into(), tool, args).await
}

async fn create(ctx: &Arc<ActionToolContext>) -> PiToolExecutionResult {
    call(ctx, PiToolName::ManageSubmitWorktree, json!({"op":"create", "groupId":"g", "branch":"feature", "baseRef":"target", "fileIds":["@1","@2","@3"], "approved":true})).await
}

async fn resolve(
    ctx: &Arc<ActionToolContext>,
    id: &str,
    path: &str,
    block: &str,
) -> PiToolExecutionResult {
    call(
        ctx,
        PiToolName::WriteConflictResolution,
        json!({"conflictId":id,"path":path,"blocks":[block]}),
    )
    .await
}

#[tokio::test]
async fn isolated_git_commands_require_current_ownership_and_the_exact_transferred_scope() {
    let (_dir, ctx, _) = setup("stop").await;
    let index = fs::read(ctx.root.join(".git/index")).unwrap();
    let result = call(
        &ctx,
        PiToolName::ManageSubmitWorktree,
        json!({"op":"create", "groupId":"g", "branch":"feature", "fileIds":["@1","@2"]}),
    )
    .await;
    let created: Value = serde_json::from_str(&result.content).unwrap();
    let path = created["worktreePath"].as_str().unwrap();
    let wt = Path::new(path);
    let git_call = |args: Value| {
        call(
            &ctx,
            PiToolName::RunGit,
            json!({"worktreePath":path,"args":args}),
        )
    };
    assert!(
        git_call(json!(["reflog", "show", "feature", "-n", "1"]))
            .await
            .ok
    );
    for args in [
        json!(["add", "."]),
        json!(["add", "--", "partial.ts"]),
        json!(["add", "--", "*.ts"]),
        json!(["commit", "--amend", "-m", "test"]),
    ] {
        assert!(git_call(args).await.is_error);
    }
    assert!(
        call(&ctx, PiToolName::RunGit, json!({"args":["add","auth.ts"]}))
            .await
            .is_error
    );
    assert!(git(wt, &["diff", "--cached", "--name-only"]).is_empty());
    let first = git_call(json!(["add", "--", "auth.ts"])).await;
    assert!(first.ok, "{}", first.content);
    assert_eq!(git(wt, &["diff", "--cached", "--name-only"]), "auth.ts");
    assert!(
        git_call(json!(["commit", "-m", "incomplete"]))
            .await
            .is_error
    );
    assert!(git_call(json!(["add", "billing.ts"])).await.ok);
    let commit = git_call(json!(["commit", "-m", "feat: selected changes"])).await;
    assert!(commit.ok, "{}", commit.content);
    assert_eq!(
        ctx.stored().unwrap().commits[0].oid,
        git(wt, &["rev-parse", "HEAD"])
    );
    assert_eq!(fs::read(ctx.root.join(".git/index")).unwrap(), index);
    assert!(
        git_call(json!(["commit", "-m", "duplicate"]))
            .await
            .is_error
    );
}

#[tokio::test]
async fn transfer_conflicts_require_one_host_decision_then_resume_the_exact_group() {
    let (_dir, ctx, prompts) = setup("agent-merge").await;
    let index = fs::read(ctx.root.join(".git/index")).unwrap();
    let result = create(&ctx).await;
    assert_eq!(prompts.load(Ordering::SeqCst), 1, "{}", result.content);
    assert!(result.ok, "{}", result.content);
    let pending: Value = serde_json::from_str(&result.content).unwrap();
    let id = pending["conflictId"].as_str().unwrap();
    assert!(create(&ctx).await.is_error);
    let bypass = call(
        &ctx,
        PiToolName::RunGit,
        json!({"args":["apply", "draft.patch"]}),
    )
    .await;
    assert!(bypass.is_error && bypass.content.contains("conflict"));
    let read = call(
        &ctx,
        PiToolName::ReadConflictFile,
        json!({"path":"partial.ts","section":"local"}),
    )
    .await;
    assert!(read.ok && read.content.contains("staged") && !read.content.contains("private"));
    assert!(
        resolve(&ctx, "previous", "auth.ts", "wrong\n")
            .await
            .is_error
    );
    assert!(resolve(&ctx, id, "billing.ts", "wrong\n").await.is_error);
    assert!(
        resolve(&ctx, id, "auth.ts", "<<<<<<< target\n")
            .await
            .is_error
    );
    assert!(resolve(&ctx, id, "auth.ts", "new\n").await.ok);
    assert!(git(&ctx.root, &["branch", "--list", "feature"]).is_empty());
    let finished = resolve(&ctx, id, "partial.ts", "combined\n").await;
    assert!(finished.ok, "{}", finished.content);
    let created: Value = serde_json::from_str(&finished.content).unwrap();
    let wt = Path::new(created["worktreePath"].as_str().unwrap());
    assert_eq!(created["transferredPaths"].as_array().unwrap().len(), 3);
    assert_eq!(
        fs::read_to_string(wt.join("auth.ts")).unwrap(),
        "first\nnew\nlast\n"
    );
    assert_eq!(
        fs::read_to_string(wt.join("partial.ts")).unwrap(),
        "combined\nline2\n"
    );
    assert!(resolve(&ctx, id, "auth.ts", "again\n").await.is_error);
    let commit = call(
        &ctx,
        PiToolName::ManageSubmitWorktree,
        json!({"op":"commit","groupId":"g","message":"feat: merged"}),
    )
    .await;
    assert!(commit.ok, "{}", commit.content);
    assert_eq!(git(wt, &["show", "HEAD:partial.ts"]), "combined\nline2");
    assert_eq!(fs::read(ctx.root.join(".git/index")).unwrap(), index);
    assert_eq!(
        fs::read_to_string(ctx.root.join("partial.ts")).unwrap(),
        "private draft\n"
    );
}

#[tokio::test]
async fn transfer_conflicts_cannot_commit_a_substituted_resolution() {
    let (_dir, ctx, _) = setup("agent-merge").await;
    let pending: Value = serde_json::from_str(&create(&ctx).await.content).unwrap();
    let id = pending["conflictId"].as_str().unwrap();
    assert!(resolve(&ctx, id, "auth.ts", "new\n").await.ok);
    let done = resolve(&ctx, id, "partial.ts", "combined\n").await;
    let created: Value = serde_json::from_str(&done.content).unwrap();
    let wt = Path::new(created["worktreePath"].as_str().unwrap());
    let head = git(wt, &["rev-parse", "HEAD"]);
    fs::write(wt.join("auth.ts"), "unrelated change after approval\n").unwrap();
    let commit = call(
        &ctx,
        PiToolName::ManageSubmitWorktree,
        json!({"op":"commit","groupId":"g","message":"feat: replaced"}),
    )
    .await;
    assert!(commit.is_error, "{}", commit.content);
    assert_eq!(git(wt, &["rev-parse", "HEAD"]), head);
    assert!(git(wt, &["diff", "--cached", "--name-only"]).is_empty());
}

#[tokio::test]
async fn transfer_conflicts_pause_with_no_writes_or_false_success() {
    for answer in ["stop", "agent-merge"] {
        let (_dir, ctx, prompts) = setup(answer).await;
        let result = create(&ctx).await;
        assert_eq!(prompts.load(Ordering::SeqCst), 1);
        assert_eq!(result.is_error, answer == "stop");
        if answer == "stop" {
            assert_eq!(result.details.unwrap()["stopAgent"], true);
            let read = call(
                &ctx,
                PiToolName::ReadConflictFile,
                json!({"path":"auth.ts"}),
            )
            .await;
            assert!(read.is_error);
        }
        assert!(create(&ctx).await.is_error);
        let reply = ctx
            .settle(Ok(
                crate::pi_runtime::PiTaskOutcome::CustomActionCompleted {
                    summary: "everything merged".into(),
                    links: vec![],
                },
            ))
            .await
            .unwrap();
        assert_eq!(reply.session.status, ActionSessionStatus::Interrupted);
        let message = reply.session.message.unwrap();
        assert!(
            message.description.contains("auth.ts")
                && !message.description.contains("everything merged")
        );
        assert!(git(&ctx.root, &["branch", "--list", "feature"]).is_empty());
        let saved = fs::read_to_string(ctx.storage_dir.join("action-sessions.json")).unwrap();
        assert!(!saved.contains("<<<<<<< target") && !saved.contains("private draft"));
    }
}

#[tokio::test]
async fn transfer_conflicts_discard_late_results_after_source_base_or_run_changes() {
    for change in ["draft", "base", "cancel"] {
        let (_dir, ctx, _) = setup("agent-merge").await;
        let pending: Value = serde_json::from_str(&create(&ctx).await.content).unwrap();
        let id = pending["conflictId"].as_str().unwrap();
        assert!(resolve(&ctx, id, "auth.ts", "new\n").await.ok);
        match change {
            "draft" => fs::write(ctx.root.join("billing.ts"), "later draft\n").unwrap(),
            "base" => {
                git(&ctx.root, &["branch", "-f", "target", "main"]);
            }
            _ => ctx.run_state.lock().unwrap().cancel(),
        }
        assert!(resolve(&ctx, id, "partial.ts", "combined\n").await.is_error);
        assert!(git(&ctx.root, &["branch", "--list", "feature"]).is_empty());
        assert!(
            ctx.run_state
                .lock()
                .unwrap()
                .submit_ledger
                .groups
                .is_empty()
        );
    }
}
