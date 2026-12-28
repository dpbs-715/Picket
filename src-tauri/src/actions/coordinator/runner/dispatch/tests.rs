mod transfer;

use super::*;
use crate::actions::coordinator::workspace_tests::file_and_shell::context;
use std::{fs, os::unix::fs::PermissionsExt};

#[tokio::test]
async fn assistance_can_inspect_but_never_turn_an_error_into_write_authority() {
    let (_temp, mut context) = context().await;
    context.profile = ActionProfileKind::Assistance.profile();
    let ctx = Arc::new(context);
    let inspect = dispatch(
        ctx.clone(),
        "inspect".into(),
        PiToolName::RunGit,
        json!({"args":["status", "--short"]}),
    )
    .await;
    assert!(inspect.ok, "{}", inspect.content);
    for (name, args) in [
        (
            PiToolName::RunGit,
            json!({"args":["branch", "unrequested"]}),
        ),
        (
            PiToolName::RunGit,
            json!({"args":["diff", "--output=unrequested.txt"]}),
        ),
        (PiToolName::RunGit, json!({"args":["fetch", "origin"]})),
        (PiToolName::SyncAndPush, json!({"mode":"push"})),
        (PiToolName::SyncAndPush, json!({})),
        (PiToolName::CommitExactScope, json!({"fileIds":["@1"]})),
        (
            PiToolName::WriteRepoFile,
            json!({"path":"unrequested.txt", "content":"not allowed"}),
        ),
        (
            PiToolName::RunRepoCommand,
            json!({"program":"git", "args":["push"]}),
        ),
    ] {
        let result = dispatch(ctx.clone(), "denied".into(), name, args).await;
        assert!(result.is_error, "{}", result.content);
    }
    assert!(!ctx.root.join("unrequested.txt").exists());
    assert!(!ctx.run_state.lock().unwrap().wrote_repo);
}

#[tokio::test]
async fn budget_notice_follows_a_saved_checkpoint_and_preserves_tool_results() {
    let (_temp, ctx) = context().await;
    let ctx = Arc::new(ctx);
    let result = dispatch_with_budget(
        ctx.clone(),
        "budget".into(),
        PiToolName::RunGit,
        json!({"args":["rev-parse", "HEAD"]}),
        true,
    )
    .await;
    assert!(result.ok && result.content.contains("exitCode: 0"));
    assert_eq!(result.details.unwrap()["checkpointSavedForBudget"], true);
    let saved = crate::actions::session_store::load_all_sessions(&ctx.storage_dir);
    assert_eq!(saved[0].run_id, ctx.run_id);
    assert_eq!(saved[0].timeline.last().unwrap().state, "done");
    ctx.run_state.lock().unwrap().reconcile_only = true;
    for (name, args) in [
        (
            PiToolName::ManageSubmitWorktree,
            json!({"op":"create", "fileIds":["@1"]}),
        ),
        (
            PiToolName::RunGit,
            json!({"args":["branch", "new-submission"]}),
        ),
        (PiToolName::CommitExactScope, json!({"fileIds":["@1"]})),
        (
            PiToolName::WriteRepoFile,
            json!({"path":"extra.md", "content":"not allowed"}),
        ),
    ] {
        let blocked = dispatch(ctx.clone(), "denied".into(), name, args).await;
        assert!(
            blocked.is_error && blocked.content.contains("continuation"),
            "{}",
            blocked.content
        );
    }
    assert!(!ctx.root.join("extra.md").exists());
    {
        let mut state = ctx.run_state.lock().unwrap();
        state.submit_ledger.final_target = Some("test".into());
        state.submit_ledger.group_mut_or_insert("first");
    }
    let paused = ctx
        .settle(Ok(
            crate::pi_runtime::PiTaskOutcome::CustomActionCompleted {
                summary: "everything done".into(),
                links: vec![],
            },
        ))
        .await
        .unwrap();
    assert_eq!(paused.session.status, ActionSessionStatus::Interrupted);
    assert!(!paused.session.summary.contains("everything done"));
}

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
            json!({"args":["add", "--", path], "output":{"tail":index+1}}),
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
async fn sha_guard_help_is_distinct_from_a_merge_in_the_timeline() {
    let (_temp, ctx) = context().await;
    let bin = ctx.root.join("reports");
    let tool = bin.join("glab");
    fs::write(
        &tool,
        "#!/bin/sh\n[ \"$*\" = 'mr merge --help' ] && echo --sha\n",
    )
    .unwrap();
    fs::set_permissions(&tool, fs::Permissions::from_mode(0o755)).unwrap();
    ctx.coordinator.set_override_cli_dirs(Some(vec![bin]));
    let ctx = Arc::new(ctx);
    let help = dispatch(
        ctx.clone(),
        "help".into(),
        PiToolName::RunPlatformCli,
        json!({"cli":"glab", "args":["mr", "merge", "--help"]}),
    )
    .await;
    assert!(
        help.ok && help.content.contains("--sha"),
        "{}",
        help.content
    );
    let merge = dispatch(
        ctx.clone(),
        "merge".into(),
        PiToolName::RunPlatformCli,
        json!({"cli":"glab", "args":["mr", "merge", "42"]}),
    )
    .await;
    assert_eq!(
        merge.details.unwrap()["policyCode"],
        "missing_head_sha_guard"
    );
    let state = ctx.run_state.lock().unwrap();
    assert_eq!(state.timeline[0].state, "done");
    assert!(state.timeline[0].label.contains("glab mr merge --help"));
    assert_eq!(state.timeline[1].state, "failed");
    assert!(state.timeline[1].label.contains("glab mr merge 42"));
}

#[tokio::test]
async fn command_output_preview_keeps_the_real_exit_and_tail_on_both_streams() {
    let (_temp, ctx) = context().await;
    let bin = ctx.root.join("reports");
    let tool = bin.join("example-check");
    fs::write(
        &tool,
        r#"#!/bin/sh
set -e
printf 'begin\n'
for i in 1 2; do
  /usr/bin/awk 'BEGIN { for (i=0;i<40000;i++) print "sample line" }'
  printf 'between %s\nAuthorization: private-value\n' "$i"
done
printf 'end of stdout\n'
/usr/bin/awk 'BEGIN {for (i=0;i<10000;i++) print "warning line"}' >&2
printf 'end of stderr\n' >&2
exit 23
"#,
    )
    .unwrap();
    fs::set_permissions(&tool, fs::Permissions::from_mode(0o755)).unwrap();
    ctx.coordinator.set_override_cli_dirs(Some(vec![bin]));
    let ctx = Arc::new(ctx);
    let result = dispatch(
        ctx.clone(),
        "check".into(),
        PiToolName::RunRepoCommand,
        json!({"command":"example-check", "purpose":"test"}),
    )
    .await;
    assert!(result.is_error);
    for expected in [
        "exitCode: 23",
        "begin",
        "end of stdout",
        "end of stderr",
        "outputId",
        "truncated",
    ] {
        assert!(result.content.contains(expected), "missing {expected}");
    }
    assert!(result.content.len() < 24000);
    assert!(!result.content.contains("between 1"));
    let id = result
        .content
        .split_once("outputId: ")
        .unwrap()
        .1
        .split_whitespace()
        .next()
        .unwrap();
    fs::remove_file(tool).unwrap();
    let query = json!({"outputId":id,"search":"between 1","context":1});
    let saved = dispatch(
        ctx.clone(),
        "lookup".into(),
        PiToolName::ReadCommandOutput,
        query.clone(),
    )
    .await;
    assert!(
        saved.ok && saved.content.contains("40002: between 1"),
        "{}",
        saved.content
    );
    assert!(saved.content.contains("[REDACTED]") && !saved.content.contains("private-value"));
    ctx.checkpoint().await.unwrap();
    let disk = fs::read_to_string(ctx.storage_dir.join("action-sessions.json")).unwrap();
    assert!(!disk.contains("between 1") && !disk.contains(id));
    let history = ctx.outputs();
    ctx.run_state.lock().unwrap().cancel();
    assert!(history.read(query).is_error);
}

#[tokio::test]
async fn command_output_views_do_not_truncate_git_evidence_or_rerun_platform_commands() {
    use crate::actions::executor::exec_controlled_git;
    let (_temp, ctx) = context().await;
    let bin = ctx.root.join("reports");
    let tool = bin.join("glab");
    fs::write(&tool, "#!/bin/sh\nprintf 'first\\nsecond\\nlast\\n'\n").unwrap();
    fs::set_permissions(&tool, fs::Permissions::from_mode(0o755)).unwrap();
    ctx.coordinator.set_override_cli_dirs(Some(vec![bin]));
    let ctx = Arc::new(ctx);
    let listing = dispatch(
        ctx.clone(),
        "list".into(),
        PiToolName::RunPlatformCli,
        json!({"cli":"glab", "args":["mr", "list"], "output":{"tail":1}}),
    )
    .await;
    assert!(listing.ok && listing.content.contains("last") && !listing.content.contains("second"));
    let id = listing
        .content
        .split_once("outputId: ")
        .unwrap()
        .1
        .split_whitespace()
        .next()
        .unwrap();
    fs::remove_file(tool).unwrap();
    let read = dispatch(
        ctx.clone(),
        "lookup".into(),
        PiToolName::ReadCommandOutput,
        json!({"outputId":id,"offset":2,"limit":1,"stream":"stdout"}),
    )
    .await;
    assert!(read.ok && read.content.contains("second") && !read.content.contains("last"));

    let log = format!(
        "{}\nAuthorization: private-value\nlast line\n",
        "line\n".repeat(16_000)
    );
    fs::write(ctx.root.join("tracked.txt"), log).unwrap();
    let diff = vec!["diff".to_owned(), "--".into(), "tracked.txt".into()];
    let internal = exec_controlled_git(&ctx.root, &diff, false, true)
        .await
        .unwrap();
    assert!(internal.stdout.len() > 64 * 1024 && internal.stdout.ends_with("+last line\n"));
    let preview = dispatch(
        ctx.clone(),
        "diff".into(),
        PiToolName::RunGit,
        json!({"args":diff,"output":{"tail":2}}),
    )
    .await;
    assert!(
        preview.ok
            && preview.content.contains("+last line")
            && preview.content.contains("[REDACTED]")
    );
    assert!(!preview.content.contains("private-value") && !preview.content.contains("diff --git"));
    let history = ctx.outputs();
    ctx.settle(Ok(
        crate::pi_runtime::PiTaskOutcome::CustomActionCompleted {
            summary: "Checked".into(),
            links: vec![],
        },
    ))
    .await
    .unwrap();
    assert!(history.read(json!({"outputId":id})).is_error);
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
    assert!(!result.content.contains("read_command_output"));

    let blocked = dispatch(
        ctx,
        "forbidden".into(),
        PiToolName::RunRepoCommand,
        json!({"command":"git", "args":["status"], "purpose":"inspect"}),
    )
    .await;
    assert!(blocked.is_error && blocked.content.contains("hard redline"));
}

#[tokio::test]
async fn command_failure_points_to_the_hidden_diagnostic_without_persisting_it() {
    let (_temp, mut ctx) = context().await;
    ctx.locale = i18n::LanguageKind::Zh;
    let bin = ctx.root.join("reports");
    let tool = bin.join("node");
    fs::write(
        &tool,
        "#!/bin/sh\nprintf '%s\\n' 'TAP version 13' '# Error [ERR_MODULE_NOT_FOUND]: Cannot find module /private/path' 'not ok 1'\nexit 1\n",
    )
    .unwrap();
    fs::set_permissions(&tool, fs::Permissions::from_mode(0o755)).unwrap();
    ctx.coordinator.set_override_cli_dirs(Some(vec![bin]));
    let ctx = Arc::new(ctx);
    let result = dispatch(
        ctx.clone(),
        "test".into(),
        PiToolName::RunRepoCommand,
        json!({"command":"node", "args":["--test"], "output":{"tail":1}}),
    )
    .await;
    assert!(result.is_error && !result.content.contains("/private/path"));
    let hint = result
        .content
        .lines()
        .find_map(|line| line.strip_prefix("read_command_output: "));
    let query: Value = serde_json::from_str(hint.expect("missing output lookup")).unwrap();
    assert_eq!(query["stream"], "stdout");
    assert_eq!(query["offset"], 2);
    fs::remove_file(tool).unwrap();
    let read = dispatch(
        ctx.clone(),
        "read".into(),
        PiToolName::ReadCommandOutput,
        query,
    )
    .await;
    assert!(read.ok && read.content.contains("/private/path"));
    ctx.checkpoint().await.unwrap();
    let saved = fs::read_to_string(ctx.storage_dir.join("action-sessions.json")).unwrap();
    assert!(saved.contains("ERR_MODULE_NOT_FOUND"));
    assert!(!saved.contains("/private/path") && !saved.contains("cmd-"));
}
