use super::{ActionSessionStatus, ActionToolContext, PiToolExecutionResult, push_timeline_step};
use crate::actions::{
    coordinator::{submit_sync::ApprovedUpstream, tools_finalize_submit::confirm_local_cleanup},
    session_store::SubmitSessionLedger,
    submit_cleanup::{CleanupEvidence, cleanup_verified_submit_duplicates},
    types::ActionApprovalMode,
};
use serde_json::Value;
use std::{collections::HashSet, time::Instant};

pub(in crate::actions::coordinator) async fn handle_cleanup_submit_duplicates(
    ctx: &ActionToolContext,
    call_id: &str,
    args: &Value,
    status_label: String,
) -> PiToolExecutionResult {
    let filter_ids: HashSet<String> = args
        .get("groupIds")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect();
    if args.get("groupIds").is_some_and(|ids| {
        ids.as_array().is_none_or(|ids| {
            ids.is_empty()
                || ids.len() != filter_ids.len()
                || filter_ids.iter().any(|id| id.trim().is_empty())
        })
    }) {
        return PiToolExecutionResult::error(
            "Specify non-empty, distinct submit group IDs or omit groupIds.",
        );
    }
    if args
        .get("userConfirmed")
        .is_some_and(|answer| answer.as_bool() != Some(true))
    {
        return PiToolExecutionResult::error("Local cleanup was not approved.");
    }
    let ledger = {
        let Ok(state) = ctx.run_state.lock() else {
            return PiToolExecutionResult::error("Action run state lock is unavailable.");
        };
        if state.submit_cleanup_started {
            return PiToolExecutionResult::error("Cleanup has already been handled. Do not retry.");
        }
        state.submit_ledger.clone()
    };
    let upstream = if filter_ids.is_empty() {
        ApprovedUpstream::capture(ctx, &ledger).await
    } else {
        None
    };
    if ctx.approval_mode != ActionApprovalMode::AllowAll {
        if filter_ids.is_empty() {
            // A model-supplied userConfirmed flag cannot authorize updating the branch.
            match confirm_local_cleanup(ctx, call_id).await {
                Ok(true) => {}
                Ok(false) => {
                    if let Ok(mut state) = ctx.run_state.lock() {
                        state.submit_cleanup_started = true;
                        state.pending_upstream = None;
                    }
                    return PiToolExecutionResult::error(
                        "Local cleanup was declined. Keep the local changes and do not retry.",
                    );
                }
                Err(error) => return error,
            }
        } else if args.get("userConfirmed").and_then(Value::as_bool) != Some(true) {
            return PiToolExecutionResult::error(
                "Ask for approval before cleaning selected submit groups.",
            );
        }
    }
    clean_approved_groups(ctx, &ledger, filter_ids, upstream, status_label).await
}

pub(in crate::actions::coordinator) async fn clean_approved_groups(
    ctx: &ActionToolContext,
    ledger: &SubmitSessionLedger,
    filter_ids: HashSet<String>,
    upstream: Option<ApprovedUpstream>,
    status_label: String,
) -> PiToolExecutionResult {
    let started = Instant::now();
    let mut evidence = CleanupEvidence {
        locale: ctx.locale,
        ..Default::default()
    };
    let (Some(branch), Some(head)) = (
        ledger.original_branch.as_deref(),
        ledger.original_head.as_deref(),
    ) else {
        return PiToolExecutionResult::error(
            "No recorded original checkout for duplicate cleanup.",
        );
    };
    let groups: Vec<_> = ledger
        .groups
        .iter()
        .filter(|g| filter_ids.is_empty() || filter_ids.contains(&g.group_id))
        .cloned()
        .collect();
    let selected: HashSet<_> = groups
        .iter()
        .flat_map(|group| &group.preflight_snapshots)
        .flat_map(|s| std::iter::once(s.path.as_str()).chain(s.previous_path.as_deref()))
        .collect();
    if ledger
        .groups
        .iter()
        .filter(|group| !filter_ids.is_empty() && !filter_ids.contains(&group.group_id))
        .flat_map(|group| &group.preflight_snapshots)
        .any(|s| {
            selected.contains(s.path.as_str())
                || s.previous_path
                    .as_deref()
                    .is_some_and(|path| selected.contains(path))
        })
    {
        return PiToolExecutionResult::error(
            "Shared files must be verified with all contributing groups.",
        );
    }
    let snapshot = match ctx.store.refresh_with_locale(&ctx.target, ctx.locale).await {
        Ok(snapshot) => snapshot,
        Err(err) => return PiToolExecutionResult::error(err.message),
    };
    let Some(tree) = snapshot
        .worktrees
        .iter()
        .find(|tree| tree.worktree_id == ctx.target.worktree_id && tree.read_error.is_none())
    else {
        return PiToolExecutionResult::error("Original checkout is unavailable.");
    };
    if selected.iter().any(|path| {
        ctx.local_keep_paths.contains(*path)
            || snapshot
                .repository
                .local_keep_paths
                .iter()
                .any(|kept| kept == *path)
    }) {
        return PiToolExecutionResult::error(crate::i18n::actions::submit_cleanup_local_keep(
            ctx.locale,
        ));
    }
    {
        let Ok(state) = ctx.run_state.lock() else {
            return PiToolExecutionResult::error("Action run state lock is unavailable.");
        };
        if state
            .git_metadata_id
            .as_ref()
            .is_some_and(|id| Some(id) != tree.git_metadata_id.as_ref())
            || state
                .initial_head
                .as_ref()
                .is_some_and(|original| original != head || state.branch != branch)
            || state.user_cancelled
            || state.settled_reply.is_some()
            || &state.submit_ledger != ledger
        {
            return PiToolExecutionResult::error(
                "Checkout or submission changed while checking cleanup.",
            );
        }
        evidence
            .action_edits
            .clone_from(&state.action_edited_hashes);
        // The authorized scope predates temporary staging in any of the groups.
        let live: std::collections::HashMap<_, _> =
            tree.files.iter().map(|f| (f.id.as_str(), f)).collect();
        for frozen in &state.frozen_files {
            if frozen.range_kind == "unstaged"
                && frozen.previous_path.is_none()
                && live.get(frozen.file_id.as_str()).is_some_and(|f| {
                    f.path == frozen.path
                        && f.range.kind == frozen.range_kind
                        && f.content_version == frozen.content_version
                        && !f.local_keep
                        && f.submodule != Some(true)
                })
            {
                evidence.unchanged_unstaged.insert(frozen.path.clone());
            }
        }
    }
    let target = ledger
        .first_target
        .as_deref()
        .or_else(|| ledger.promotion.as_ref().map(|p| p.source_branch.as_str()));
    let result =
        cleanup_verified_submit_duplicates(&ctx.root, branch, head, &groups, target, &evidence)
            .await;
    let status_label = format!("{status_label} · {} ms", started.elapsed().as_millis());
    let outcome = match result {
        Ok(outcome) => outcome,
        Err(err) => {
            if let Ok(mut state) = ctx.run_state.lock() {
                push_timeline_step(&mut state.timeline, "failed", status_label);
            }
            return PiToolExecutionResult::error(err);
        }
    };
    if let Ok(mut state) = ctx.run_state.lock() {
        state.wrote_repo |= !outcome.cleaned_paths.is_empty();
        state.pending_upstream =
            if !outcome.cleaned_paths.is_empty() && outcome.retained_paths.is_empty() {
                upstream
            } else {
                None
            };
        state.submit_ledger.cleanup = Some(outcome.to_record());
        push_timeline_step(&mut state.timeline, "done", status_label);
    }
    if let Err(error) = ctx.checkpoint().await {
        return error;
    }
    if let Ok(snap) = ctx.store.refresh_with_locale(&ctx.target, ctx.locale).await {
        (ctx.emit)(ActionSessionStatus::Running, None, None, Some(snap));
    }
    let body = serde_json::to_string_pretty(&outcome).unwrap_or_else(|_| "{}".into());
    PiToolExecutionResult::success(body)
}
