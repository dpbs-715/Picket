//! All model tool calls cross the profile check, even when a previous call failed.
#[cfg(test)]
mod tests;

use crate::{
    actions::{
        cli_env::redact_sensitive_cli_output,
        coordinator::{
            context::{ActionToolContext, format_tool_status_label, push_timeline_step},
            tools_cli, tools_command, tools_commit, tools_finalize_submit, tools_submit,
            tools_sync, tools_workspace,
        },
        types::*,
    },
    i18n,
    pi_runtime::{PiToolExecutionResult, PiToolName},
};
use serde_json::{Value, json};
use std::{
    hash::{DefaultHasher, Hash, Hasher},
    sync::Arc,
    time::Instant,
};

pub(super) async fn dispatch_with_budget(
    ctx: Arc<ActionToolContext>,
    call_id: String,
    name: PiToolName,
    args: Value,
    checkpoint_due: bool,
) -> PiToolExecutionResult {
    let mut result = dispatch(Arc::clone(&ctx), call_id, name, args).await;
    if !checkpoint_due
        || result.is_checkpoint_failure()
        || result
            .details
            .as_ref()
            .is_some_and(|d| d["savedSubmitMilestone"].is_string())
        || !ctx.run_state.lock().is_ok_and(|state| state.running())
    {
        return result;
    }
    if let Err(failure) = ctx.checkpoint().await {
        return failure;
    }
    let details = result.details.get_or_insert_with(|| json!({}));
    if let Some(fields) = details.as_object_mut() {
        fields.insert("checkpointSavedForBudget".into(), true.into());
        if let Ok(mut state) = ctx.run_state.lock() {
            state.budget_warning = true;
        }
    }
    result
}

pub(super) async fn dispatch(
    ctx: Arc<ActionToolContext>,
    call_id: String,
    tool_name: PiToolName,
    args: Value,
) -> PiToolExecutionResult {
    {
        let Ok(state) = ctx.run_state.lock() else {
            return PiToolExecutionResult::error("Action unavailable.");
        };
        if !state.running() {
            return PiToolExecutionResult::error("Action already settled or cancelled by user.");
        }
        if state.reconcile_only
            && (matches!(
                tool_name,
                PiToolName::EditRepoFile
                    | PiToolName::WriteRepoFile
                    | PiToolName::CommitExactScope
                    | PiToolName::SyncAndPush
            ) || (tool_name == PiToolName::ManageSubmitWorktree
                && !matches!(args["op"].as_str(), Some("list" | "remove"))))
        {
            return PiToolExecutionResult::error(
                "Submission continuation only. Do not edit or commit additional drafts. Reconcile the recorded requests and remaining cleanup.",
            );
        }
        if state
            .transfer_conflict
            .as_ref()
            .is_some_and(|pending| !pending.permits(tool_name))
        {
            return PiToolExecutionResult::error(
                "Submission paused for conflict resolution. Use the authorized conflict tools or ask the user. Do not retry with a smaller group or another write tool.",
            );
        }
    }
    if !ctx.profile.allows_tool(tool_name) {
        return PiToolExecutionResult::error(format!(
            "Tool `{tool_name}` is not permitted for execution profile `{:?}`.",
            ctx.profile.kind
        ));
    }
    let label = redact_sensitive_cli_output(&format_tool_status_label(
        ctx.locale,
        tool_name.as_str(),
        &args,
    ));
    let track = ctx.profile.kind != ActionProfileKind::Cpush
        && !matches!(
            tool_name,
            PiToolName::ReadSkillOverrideDoc
                | PiToolName::MessageUser
                | PiToolName::HandoffToRecovery
        );
    let mut fingerprint = DefaultHasher::new();
    tool_name.hash(&mut fingerprint);
    // A view change is not a different attempted write. Match the Pi loop guard.
    if matches!(
        tool_name,
        PiToolName::RunGit
            | PiToolName::RunPlatformCli
            | PiToolName::RunRepoCommand
            | PiToolName::RunProjectShell
    ) && let Some(fields) = args.as_object()
    {
        for (key, value) in fields {
            if key != "output" && !(tool_name == PiToolName::RunRepoCommand && key == "purpose") {
                key.hash(&mut fingerprint);
                value.hash(&mut fingerprint);
            }
        }
    } else {
        args.hash(&mut fingerprint);
    }
    let started = Instant::now();
    let started_at = crate::time::now_utc_iso();
    if track {
        show_tool(&ctx, &label);
    }
    let mut result = invoke(&ctx, &call_id, tool_name, args, label).await;
    if track {
        record_result(
            &ctx,
            tool_name,
            &mut result,
            fingerprint.finish(),
            started,
            &started_at,
        );
    }
    result
}

async fn invoke(
    ctx: &ActionToolContext,
    call_id: &str,
    name: PiToolName,
    args: Value,
    label: String,
) -> PiToolExecutionResult {
    match name {
        PiToolName::ReadSkillOverrideDoc => tools_cli::handle_read_skill_override_doc(ctx, &args),
        PiToolName::ReadScopeDiff => tools_cli::handle_read_scope_diff(ctx, &args, label).await,
        PiToolName::ReadRepoFile | PiToolName::SearchRepo => {
            tools_cli::handle_read_repo_tool(ctx, name.as_str(), &args, label).await
        }
        PiToolName::CheckCliEnv => {
            let refresh = args
                .get("refresh")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            tools_cli::handle_check_cli_env(ctx, refresh, label).await
        }
        PiToolName::InstallPlatformCli => tools_cli::handle_install_platform_cli(ctx, &args).await,
        PiToolName::MessageUser => tools_cli::handle_message_user(ctx, call_id, args).await,
        PiToolName::ReadCommandOutput => ctx.outputs().read(args),
        PiToolName::RunGit => tools_cli::handle_run_git(ctx, call_id, &args, label).await,
        PiToolName::RunPlatformCli => {
            tools_cli::handle_run_platform_cli(ctx, call_id, &args, label).await
        }
        PiToolName::EditRepoFile => {
            tools_workspace::handle_edit_repo_file(ctx, call_id, &args).await
        }
        PiToolName::WriteRepoFile => {
            tools_workspace::handle_write_repo_file(ctx, call_id, &args).await
        }
        PiToolName::RunRepoCommand => {
            tools_command::handle_run_repo_command(ctx, call_id, &args, label).await
        }
        #[cfg(target_os = "macos")]
        PiToolName::RunProjectShell => {
            crate::actions::coordinator::tools_shell::handle_run_project_shell(ctx, call_id, args)
                .await
        }
        PiToolName::CommitExactScope => {
            tools_commit::handle_commit_exact_scope(ctx, call_id, &args).await
        }
        PiToolName::SyncAndPush => tools_sync::handle_sync_and_push(ctx, call_id, &args).await,
        PiToolName::HandoffToRecovery => tools_sync::handle_handoff_to_recovery(ctx, &args).await,
        PiToolName::ManageSubmitWorktree => {
            tools_submit::handle_manage_submit_worktree(ctx, &args, label).await
        }
        PiToolName::CleanupSubmitDuplicates => {
            tools_submit::handle_cleanup_submit_duplicates(ctx, call_id, &args, label).await
        }
        PiToolName::FinalizeSubmitCleanup => {
            tools_finalize_submit::finalize_submit_cleanup(ctx, call_id, label).await
        }
        PiToolName::RecordActionCheckpoint => {
            tools_submit::handle_record_action_checkpoint(ctx, &args, label).await
        }
        #[cfg(not(target_os = "macos"))]
        PiToolName::RunProjectShell => {
            PiToolExecutionResult::error("Isolated shell is unavailable.")
        }
        PiToolName::ReadConflictFile => tools_submit::read_conflict(ctx, &args),
        PiToolName::WriteConflictResolution => {
            tools_submit::write_resolution(ctx, &args, label).await
        }
    }
}

fn show_tool(ctx: &ActionToolContext, label: &str) {
    let card = ctx.run_state.lock().ok().and_then(|mut st| {
        push_timeline_step(&mut st.timeline, "active", label.to_owned());
        st.published_card.clone()
    });
    (ctx.emit)(
        ActionSessionStatus::Running,
        None,
        Some(WorkflowUiMessage {
            id: format!("progress-{}", ctx.run_id),
            kind: "progress".into(),
            title: card
                .as_ref()
                .map(|c| c.title.clone())
                .unwrap_or_else(|| ctx.action_label.clone()),
            description: label.into(),
            scope: None,
            files: None,
            commits: None,
            options: None,
            links: None,
            card,
            questionnaire: None,
            progress: Some(WorkflowMessageProgress::stage(label)),
        }),
        None,
    );
}

fn record_result(
    ctx: &ActionToolContext,
    name: PiToolName,
    result: &mut PiToolExecutionResult,
    fingerprint: u64,
    started: Instant,
    started_at: &str,
) {
    let Ok(mut st) = ctx.run_state.lock() else {
        return;
    };
    if !st.running() {
        return;
    }
    let cleanup_pending = name == PiToolName::FinalizeSubmitCleanup
        && result
            .details
            .as_ref()
            .is_some_and(|details| details["cleanupPending"] == true);
    if result.ok && !result.is_error && !cleanup_pending {
        if let Some(last) = st.timeline.last_mut().filter(|step| step.state == "active") {
            last.state = "done".into();
        }
        st.last_rejection = None;
        return;
    }
    let field = |key: &str| result.details.as_ref()?.get(key)?.as_str();
    let code = field("policyCode");
    let reason = if cleanup_pending {
        i18n::actions::submit_cleanup_unavailable(ctx.locale)
    } else if let Some(code) = code {
        i18n::actions::action_tool_rejection_reason(ctx.locale, code)
    } else if name == PiToolName::ManageSubmitWorktree
        && result
            .details
            .as_ref()
            .is_some_and(|details| details["submitReviewFailed"] == true)
    {
        i18n::actions::submit_review_failed(ctx.locale)
    } else if name == PiToolName::RunRepoCommand
        && let Some(failure) = field("repoCommandFailure")
    {
        i18n::actions::command::failure(ctx.locale, failure)
    } else {
        i18n::actions::action_tool_failed(ctx.locale)
    };
    let path = field("policyPath").map(|path| {
        let compact: String = path
            .chars()
            .filter(|ch| !ch.is_control())
            .take(160)
            .collect();
        redact_sensitive_cli_output(&compact)
    });
    if cleanup_pending && st.timeline.last().is_none_or(|step| step.state != "active") {
        let label = i18n::actions::action_tool_status_label(ctx.locale, name.as_str(), "");
        push_timeline_step(&mut st.timeline, "active", label);
    }
    if let Some(last) = st.timeline.last_mut().filter(|step| step.state != "done") {
        last.state = "failed".into();
        if !last.label.contains(" ms") {
            last.label
                .push_str(&format!(" · {} ms", started.elapsed().as_millis()));
        }
        last.label.push_str(&format!(" · {started_at}\n{reason}"));
        if let Some(code) = code {
            last.label.push_str(&format!(" ({code})"));
        }
        if let Some(path) = &path {
            last.label.push_str(&format!(" · {path}"));
        }
    }
    let previous = st.last_rejection.take();
    if let Some(code) = code {
        if let Some((last, rule, first)) = previous
            && ((fingerprint == last && rule == code)
                || (rule == "submit_group_scope"
                    && matches!(code, "use_commit_exact_scope" | "destructive_restore")))
        {
            let summary = format!(
                "{}: {first}",
                i18n::actions::action_repeated_rejection(ctx.locale)
            );
            result.details = Some(json!({"stopOnPolicyRejection": summary}));
        } else {
            let detail =
                path.map_or_else(|| reason.to_owned(), |path| format!("{reason} · {path}"));
            st.last_rejection = Some((fingerprint, code.to_owned(), detail));
        }
    }
}
