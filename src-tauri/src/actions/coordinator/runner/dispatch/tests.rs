mod transfer;

use super::*;
use crate::actions::coordinator::workspace_tests::file_and_shell::context;
use std::{fs, os::unix::fs::PermissionsExt};

#[tokio::test]
async fn policy_pause_preserves_the_original_scope_problem_and_follow_up() {
    let (_temp, ctx) = context().await;
    let mut first = PiToolExecutionResult::policy_rejection("submit_group_scope", "raw output");
    first.details.as_mut().unwrap()["policyPath"] = json!("src/demo.ts");
    record_result(
        &ctx,
        PiToolName::ManageSubmitWorktree,
        &mut first,
        1,
        Instant::now(),
        "",
    );
    let mut second =
        PiToolExecutionResult::policy_rejection("use_commit_exact_scope", "raw output");
    record_result(&ctx, PiToolName::RunGit, &mut second, 2, Instant::now(), "");
    let message = second.details.as_ref().unwrap()["stopOnPolicyRejection"]
        .as_str()
        .unwrap();
    assert!(message.contains("src/demo.ts"), "{message}");
    assert!(!message.contains("raw output"));
    let reply = ctx
        .settle(Err(crate::error::AppError::action(
            crate::error::AppErrorCode::ActionPolicyDenied,
            message,
        )))
        .await
        .unwrap();
    assert_eq!(reply.session.status, ActionSessionStatus::Interrupted);
    assert!(
        reply
            .session
            .message
            .unwrap()
            .description
            .contains("src/demo.ts")
    );
}

#[tokio::test]
async fn distinct_policy_rejections_allow_diagnosis_but_identical_retries_stop() {
    let (_temp, ctx) = context().await;
    let ctx = Arc::new(ctx);
    for (index, path) in ["one", "two", "two"].iter().enumerate() {
        let result = dispatch(
            ctx.clone(),
            format!("try-{index}"),
            PiToolName::RunGit,
            json!({"args":["add", "--", path]}),
        )
        .await;
        assert!(result.is_error);
        assert_eq!(
            result.details.unwrap()["stopOnPolicyRejection"].is_string(),
            index == 2
        );
    }
}

#[tokio::test]
async fn project_command_trace_keeps_purpose_and_diagnosis_without_script_or_output() {
    let (_temp, mut ctx) = context().await;
    ctx.locale = i18n::LanguageKind::Zh;
    let bin = ctx.root.join("reports");
    let node = bin.join("node");
    fs::write(
        &node,
        "#!/bin/sh\n[ \"$#\" = 2 ] && [ \"$1\" = -e ] || exit 99\nprintf '%s\\n' \"$2\"\nprintf '%s\\n' \"Error: Cannot find module 'private-module'\" >&2\nexit 1\n",
    )
    .unwrap();
    fs::set_permissions(&node, fs::Permissions::from_mode(0o755)).unwrap();
    ctx.coordinator.set_override_cli_dirs(Some(vec![bin]));
    let progress = Arc::new(std::sync::Mutex::new(Vec::new()));
    let emitted = Arc::clone(&progress);
    ctx.emit = Arc::new(move |_, _, message, _| {
        if let Some(message) = message {
            emitted.lock().unwrap().push(message.description);
        }
    });
    let ctx = Arc::new(ctx);
    let result = dispatch(
        Arc::clone(&ctx),
        "probe".into(),
        PiToolName::RunRepoCommand,
        json!({"command":"node", "args":["-e", "private-script"], "purpose":"simulate"}),
    )
    .await;
    assert!(result.is_error && result.content.contains("private-module"));
    assert!(result.content.contains("private-script"));
    assert_eq!(
        result.details,
        Some(json!({"repoCommandFailure":"moduleNotFound"}))
    );
    assert_eq!(*progress.lock().unwrap(), ["执行 node -e · 模拟场景"]);
    ctx.checkpoint().await.unwrap();
    let saved = fs::read_to_string(ctx.storage_dir.join("action-sessions.json")).unwrap();
    assert!(!saved.contains("private-script") && !saved.contains("private-module"));
    let stored: Value = serde_json::from_str(&saved).unwrap();
    let steps = stored["sessions"][0]["timeline"].as_array().unwrap();
    assert_eq!(steps.len(), 1);
    assert_eq!(steps[0]["state"], "failed");
    let label = steps[0]["label"].as_str().unwrap();
    assert!(label.starts_with("执行 node -e · 模拟场景 · exit 1 · "));
    assert!(label.contains("找不到模块"));

    let blocked = dispatch(
        ctx,
        "forbidden".into(),
        PiToolName::RunRepoCommand,
        json!({"command":"git", "args":["status"], "purpose":"inspect"}),
    )
    .await;
    assert!(blocked.is_error && blocked.content.contains("hard redline"));
}
