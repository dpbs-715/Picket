//! One host-authorized batch, owned by the current action. No transfer or source edit
//! occurs until all blocks have answers and the original selection is verified again.
use super::{
    ActionToolContext, PiToolExecutionResult, SubmitGroupCheckpoint, SubmitReviewBase, selection,
};
use crate::{
    actions::{
        coordinator::conflict_flow::format_paginated_section,
        submit_worktree::{PreparedTransfer, TransferConflict, verify_resolved_worktree},
        types::{MessageQuestionItem, MessageQuestionOption, MessageTone, MessageUserRequest},
    },
    i18n::actions::submit::{insertion_copy, transfer_paused, transfer_question},
    pi_runtime::PiToolName,
    repository::read_tools::{protected_read_path, validate_safe_repo_path},
};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicU64, Ordering};

pub(in crate::actions::coordinator) struct TransferDecision {
    pub(in crate::actions::coordinator) paths: String,
    active: Option<AuthorizedTransfer>,
}

struct AuthorizedTransfer {
    id: String,
    title: String,
    transfer: PreparedTransfer,
}

impl TransferDecision {
    pub(in crate::actions::coordinator) fn permits(&self, tool: PiToolName) -> bool {
        self.active.is_some()
            && matches!(
                tool,
                PiToolName::ReadConflictFile
                    | PiToolName::WriteConflictResolution
                    | PiToolName::ReadRepoFile
                    | PiToolName::SearchRepo
                    | PiToolName::ReadScopeDiff
                    | PiToolName::ReadSkillOverrideDoc
                    | PiToolName::MessageUser
            )
    }
}

fn option(id: &str, label: &str) -> MessageQuestionOption {
    MessageQuestionOption {
        id: id.into(),
        label: label.into(),
        description: String::new(),
        recommended: None,
        preview: None,
    }
}

pub(super) async fn ask(
    ctx: &ActionToolContext,
    mut transfer: PreparedTransfer,
    title: String,
    base: &str,
    label: String,
) -> PiToolExecutionResult {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    let id = format!("transfer-{}", NEXT.fetch_add(1, Ordering::Relaxed));
    let files = transfer.conflicts();
    let paths = files
        .iter()
        .map(|f| f.path.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    if files.iter().any(|f| {
        protected_read_path(&f.path)
            || validate_safe_repo_path(&f.path).is_err()
            || f.path.contains(char::is_control)
    }) {
        return PiToolExecutionResult::error(
            "Cannot expose protected conflict files. Stop for manual review.",
        );
    }
    if let Err(err) = selection::check_selected_sources(ctx, transfer.snapshots(), false).await {
        return PiToolExecutionResult::error(err);
    }
    let prompt = resolution_prompt(ctx, &id, base, &paths, files);
    let response = ctx.request_host_confirmation(&id, prompt).await.ok();
    let choice = response.as_ref().and_then(|r| {
        let [answer] = r.answers.as_slice() else {
            return None;
        };
        let [option] = answer.selected_option_ids.as_slice() else {
            return None;
        };
        (!r.cancelled
            && r.unanswered.is_empty()
            && answer.question_index == 0
            && answer.question_id == id)
            .then_some(option.as_str())
    });
    if matches!(choice, Some("target-first" | "selected-first"))
        && let [file] = files
        && let Some((_, target, selected)) = file.insertion()
    {
        let path = file.path.clone();
        let block = if choice == Some("target-first") {
            [target, selected]
        } else {
            [selected, target]
        }
        .concat();
        if let Err(err) = transfer.resolve(&path, &[&block]) {
            return PiToolExecutionResult::error(err);
        }
        return super::apply_transfer(ctx, transfer, title, label).await;
    }
    let approved = choice == Some("agent-merge");
    let result = if approved {
        let files = files
            .iter()
            .map(|file| json!({"path": file.path, "blockStartLines": file.lines()}))
            .collect::<Vec<_>>();
        PiToolExecutionResult::success(json!({
            "status":"awaitingResolution", "conflictId":id, "files": files,
            "instruction":response.and_then(|r| r.answers.into_iter().next()?.custom_text.or(r.global_note)),
            "next":"The user authorized this batch. No worktree yet. Read conflicts with read_conflict_file. Use write_conflict_resolution with this conflictId, path and replacement blocks in order. The last resolution creates the entire original group. Ask about ambiguous intent via message_user."
        }).to_string())
    } else {
        PiToolExecutionResult {
            details: Some(json!({"stopAgent":true})),
            ..PiToolExecutionResult::error(transfer_paused(ctx.locale, &paths))
        }
    };
    let Ok(mut state) = ctx.run_state.lock() else {
        return PiToolExecutionResult::error("Action unavailable.");
    };
    if !state.running() || state.transfer_conflict.is_some() {
        return PiToolExecutionResult::error("This resolution request is no longer active.");
    }
    state.transfer_conflict = Some(TransferDecision {
        paths,
        active: approved.then_some(AuthorizedTransfer {
            id,
            title,
            transfer,
        }),
    });
    result
}

fn resolution_prompt(
    ctx: &ActionToolContext,
    id: &str,
    base: &str,
    paths: &str,
    files: &[TransferConflict],
) -> MessageUserRequest {
    let (mut heading, mut question, agent, mut stop) = transfer_question(ctx.locale, base, paths);
    let mut options = vec![option("agent-merge", agent)];
    if let [file] = files
        && let Some((line, target, selected)) = file.insertion()
    {
        let copy = insertion_copy(
            ctx.locale,
            &file.path,
            line,
            target.lines().count(),
            selected.lines().count(),
        );
        heading = copy.title;
        question = copy.question;
        stop = copy.stop;
        options.extend([
            option("target-first", copy.target_first),
            option("selected-first", copy.selected_first),
        ]);
    }
    options.push(option("stop", stop));
    MessageUserRequest {
        title: Some(heading.into()),
        subtitle: None,
        tone: Some(MessageTone::Warning),
        blocks: None,
        links: None,
        context: None,
        questions: Some(vec![MessageQuestionItem {
            id: id.into(),
            header: heading.into(),
            question,
            options,
            multi_select: None,
        }]),
    }
}

pub(in crate::actions::coordinator) fn read(
    ctx: &ActionToolContext,
    args: &Value,
) -> PiToolExecutionResult {
    let Ok(state) = ctx.run_state.lock() else {
        return PiToolExecutionResult::error("Action unavailable.");
    };
    let path = args["path"].as_str().unwrap_or_default();
    let Some(file) = state
        .transfer_conflict
        .as_ref()
        .and_then(|d| d.active.as_ref())
        .and_then(|a| a.transfer.conflicts().iter().find(|f| f.path == path))
    else {
        return PiToolExecutionResult::error("No active authorization for this conflict file.");
    };
    let section = args["section"].as_str().unwrap_or("conflicted");
    let text = match section {
        "base" => &file.base,
        "local" => &file.local,
        "upstream" => &file.upstream,
        "conflicted" => &file.conflicted,
        _ => return PiToolExecutionResult::error("Unknown conflict section."),
    };
    let line = |key: &str| args[key].as_u64().map(|n| n as usize);
    PiToolExecutionResult::success(format_paginated_section(
        path,
        section,
        text,
        line("startLine"),
        line("endLine"),
    ))
}

pub(in crate::actions::coordinator) async fn write(
    ctx: &ActionToolContext,
    args: &Value,
    label: String,
) -> PiToolExecutionResult {
    let Some(blocks) = args["blocks"]
        .as_array()
        .and_then(|values| values.iter().map(Value::as_str).collect::<Option<Vec<_>>>())
    else {
        return PiToolExecutionResult::error(
            "Supply replacement strings in `blocks`, not the complete file.",
        );
    };
    let batch = {
        let Ok(mut state) = ctx.run_state.lock() else {
            return PiToolExecutionResult::error("Action unavailable.");
        };
        let Some(active) = state.transfer_conflict.as_mut().map(|d| &mut d.active) else {
            return PiToolExecutionResult::error("No active transfer conflict.");
        };
        let Some(batch) = active
            .as_mut()
            .filter(|a| args["conflictId"].as_str() == Some(&a.id))
        else {
            return PiToolExecutionResult::error("Unknown or expired conflictId.");
        };
        if let Err(err) = batch
            .transfer
            .resolve(args["path"].as_str().unwrap_or_default(), &blocks)
        {
            return PiToolExecutionResult::error(err);
        }
        let remaining = batch.transfer.conflicts();
        if !remaining.is_empty() {
            return PiToolExecutionResult::success(json!({"status":"awaitingResolution", "remaining": remaining.iter().map(|f| &f.path).collect::<Vec<_>>()}).to_string());
        }
        active.take().expect("batch just validated")
    };
    super::apply_transfer(ctx, batch.transfer, batch.title, label).await
}

pub(super) async fn verify_commit(
    ctx: &ActionToolContext,
    group: &SubmitGroupCheckpoint,
    base: &SubmitReviewBase,
    path: &std::path::Path,
) -> Result<(), String> {
    if group.branch.as_ref() != Some(&base.branch)
        || !group
            .transferred_paths
            .iter()
            .eq(group.preflight_snapshots.iter().map(|snap| &snap.path))
    {
        return Err("The resolved transfer no longer matches this submission group.".into());
    }
    selection::check_selected_sources(ctx, &group.preflight_snapshots, false).await?;
    verify_resolved_worktree(&ctx.root, path, base, &group.preflight_snapshots).await
}
