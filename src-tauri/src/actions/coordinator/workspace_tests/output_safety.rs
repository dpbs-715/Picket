use super::super::output_review::OutputReviewer;
use super::{file_and_shell::context, *};
use crate::{
    models::smoke::LocalModelSseServer,
    pi_runtime::{OutputReviewIntent, PiProviderSpec, RequestContext},
};

const REPORT: &str = "reports/result.md";

fn reviewer(ctx: &ActionToolContext, server: &LocalModelSseServer) -> OutputReviewer {
    OutputReviewer {
        supervisor: PiSupervisor::default(),
        paths: PiPaths::development(),
        model: PiProviderSpec {
            provider: "custom",
            api_format: Some("openai-completions"),
            model_id: "test-output-reviewer".into(),
            base_url: format!("{}/v1", server.base_url),
            api_key: "test-output-review-key".into(),
            context_window: None,
            max_output_tokens: None,
            thinking_level: None,
            temperature: None,
        },
        context: RequestContext {
            repository_id: ctx.target.repository_id.clone(),
            worktree_id: ctx.target.worktree_id.clone(),
            session_id: ctx.target.session_id.clone(),
            scope_version: ctx.target.scope_version.clone(),
        },
        intent: OutputReviewIntent {
            action_prompt: "Run the check and update reports/result.md.".into(),
            extra_prompt: "Do not edit source files.".into(),
            follow_up_prompt: None,
        },
    }
}

fn answer_on_confirmation(
    ctx: &mut ActionToolContext,
    approve: bool,
    before_answer: impl Fn(&Path) + Send + Sync + 'static,
) {
    let coordinator = ctx.coordinator.clone();
    let run_id = ctx.run_id.clone();
    let root = ctx.root.clone();
    ctx.emit = Arc::new(move |status, call_id, _, _| {
        if status != ActionSessionStatus::NeedsDecision {
            return;
        }
        before_answer(&root);
        let call_id = call_id.unwrap();
        coordinator
            .respond_question(&RespondActionQuestionRequest {
                request_id: format!("reply-{call_id}"),
                run_id: run_id.clone(),
                call_id,
                locale: LanguageKind::En,
                response: MessageUserResponse {
                    cancelled: false,
                    answers: vec![MessageUserAnswer {
                        question_index: 0,
                        question_id: "confirm-write".into(),
                        header: "Confirm".into(),
                        selected_option_ids: vec![if approve {
                            "approve-write".into()
                        } else {
                            "cancel-write".into()
                        }],
                        selected_labels: Vec::new(),
                        custom_text: None,
                    }],
                    unanswered: Vec::new(),
                    global_note: None,
                    dont_ask_again: None,
                },
            })
            .unwrap();
    });
}

#[tokio::test]
async fn both_ignored_output_writers_use_the_tool_less_auto_review_and_honor_denial() {
    for (use_edit, approve) in [(true, true), (false, true), (true, false), (false, false)] {
        let (_temp, mut ctx) = context().await;
        let answer = if approve {
            r#"{"decision":"allow"}"#
        } else {
            r#"{"decision":"deny"}"#
        };
        let server = LocalModelSseServer::start_with_text(answer).unwrap();
        ctx.approval_mode = ActionApprovalMode::Auto;
        ctx.output_reviewer = Some(reviewer(&ctx, &server));
        ctx.emit =
            Arc::new(|status, _, _, _| assert_ne!(status, ActionSessionStatus::NeedsDecision));
        let result = if use_edit {
            handle_edit_repo_file(
                &ctx,
                "ignored-edit",
                &json!({"path":REPORT,"oldText":"old report","newText":"new report"}),
            )
            .await
        } else {
            handle_write_repo_file(
                &ctx,
                "ignored-replace",
                &json!({"path":REPORT,"content":"new report\n","replaceOutput":true}),
            )
            .await
        };
        assert_eq!(result.ok, approve, "{}", result.content);
        assert_eq!(
            fs::read_to_string(ctx.root.join(REPORT)).unwrap(),
            if approve {
                "new report\n"
            } else {
                "old report\n"
            }
        );
        assert!(
            !ctx.run_state
                .lock()
                .unwrap()
                .action_edited_hashes
                .contains_key(REPORT)
        );
        let requests = server.requests();
        assert_eq!(requests.len(), 1);
        let body: serde_json::Value = serde_json::from_str(&requests[0].body).unwrap();
        assert!(body.get("temperature").is_none());
        assert!(
            body.get("tools")
                .is_none_or(|value| value.as_array().is_some_and(Vec::is_empty))
        );
        assert!(requests[0].body.contains("reports/result.md"));
        assert!(!requests[0].body.contains("old report"));
        assert!(!requests[0].body.contains("new report"));
    }
}

#[tokio::test]
async fn invalid_auto_review_requires_confirmation_and_declining_preserves_the_output() {
    let (_temp, mut ctx) = context().await;
    let server =
        LocalModelSseServer::start_with_text(r#"{"decision":"allow","path":"other.md"}"#).unwrap();
    ctx.approval_mode = ActionApprovalMode::Auto;
    ctx.output_reviewer = Some(reviewer(&ctx, &server));
    let approved = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let replied = Arc::clone(&approved);
    answer_on_confirmation(&mut ctx, false, move |_| {
        replied.store(true, std::sync::atomic::Ordering::SeqCst)
    });
    let result = handle_edit_repo_file(
        &ctx,
        "invalid-review",
        &json!({"path":REPORT,"oldText":"old report","newText":"new report"}),
    )
    .await;
    assert!(!result.ok && result.content.contains("did not authorize"));
    assert!(approved.load(std::sync::atomic::Ordering::SeqCst));
    assert_eq!(
        fs::read_to_string(ctx.root.join(REPORT)).unwrap(),
        "old report\n"
    );
}

#[tokio::test]
async fn source_and_output_edits_reject_a_branch_switch_during_confirmation_even_with_the_same_head()
 {
    for path in ["tracked.txt", REPORT] {
        let (_temp, mut ctx) = context().await;
        let original = fs::read(ctx.root.join(path)).unwrap();
        git(&ctx.root, &["branch", "other-branch"]);
        ctx.approval_mode = ActionApprovalMode::Ask;
        answer_on_confirmation(&mut ctx, true, |root| {
            git(root, &["switch", "--quiet", "other-branch"]);
        });
        let old_text = if path == REPORT {
            "old report"
        } else {
            "first"
        };
        let result = handle_edit_repo_file(
            &ctx,
            "stale-edit",
            &json!({"path":path,"oldText":old_text,"newText":"new"}),
        )
        .await;
        assert!(
            !result.ok && result.content.contains("branch or HEAD changed"),
            "{}",
            result.content
        );
        assert_eq!(fs::read(ctx.root.join(path)).unwrap(), original);
    }
}

#[tokio::test]
async fn file_creation_rejects_a_new_head_on_the_same_branch_after_confirmation() {
    let (_temp, mut ctx) = context().await;
    ctx.approval_mode = ActionApprovalMode::Ask;
    answer_on_confirmation(&mut ctx, true, |root| {
        git(
            root,
            &[
                "commit",
                "--quiet",
                "--allow-empty",
                "-m",
                "test: advance the current branch",
            ],
        );
    });
    let result = handle_write_repo_file(
        &ctx,
        "stale-create",
        &json!({"path":"new.txt","content":"data"}),
    )
    .await;
    assert!(
        !result.ok && result.content.contains("branch or HEAD changed"),
        "{}",
        result.content
    );
    assert!(!ctx.root.join("new.txt").exists());
}
