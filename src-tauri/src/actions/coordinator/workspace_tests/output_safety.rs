use super::file_and_shell::context;
use super::*;
const REPORT: &str = "reports/result.md";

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
async fn declining_replacement_preserves_the_ignored_output() {
    let (_temp, mut ctx) = context().await;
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
async fn ignored_output_rejects_a_branch_switch_even_with_the_same_head() {
    {
        let path = REPORT;
        let (_temp, mut ctx) = context().await;
        let original = fs::read(ctx.root.join(path)).unwrap();
        git(&ctx.root, &["branch", "other-branch"]);
        answer_on_confirmation(&mut ctx, true, |root| {
            git(root, &["switch", "--quiet", "other-branch"]);
        });
        let old_text = "old report";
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
async fn source_writes_reject_a_new_head_or_branch_during_preparation() {
    use super::super::tools_workspace::{ensure_same_revision, workspace_revision};
    let (_temp, ctx) = context().await;
    let initial = workspace_revision(&ctx, "new.txt").await.unwrap();
    git(&ctx.root, &["switch", "-c", "other"]);
    assert!(
        ensure_same_revision(&ctx, "tracked.txt", &initial)
            .await
            .is_err()
    );
    git(&ctx.root, &["switch", "main"]);
    git(
        &ctx.root,
        &[
            "commit",
            "--quiet",
            "--allow-empty",
            "-m",
            "test: advance the current branch",
        ],
    );
    assert!(
        ensure_same_revision(&ctx, "new.txt", &initial)
            .await
            .is_err()
    );
    assert!(!ctx.root.join("new.txt").exists());
}
