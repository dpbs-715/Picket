use super::{
    ActionToolContext, PiToolExecutionResult, StepError, checkpoint_cleanup, cleanup_tool_reply,
    push_timeline_step,
};
use crate::actions::{
    coordinator::{
        submit_sync::ApprovedUpstream,
        tools_finalize_submit::{confirm_local_cleanup, verify_promotion},
    },
    session_store::SubmitSessionLedger,
    submit_cleanup::{
        CleanupDuplicatesOutcome, CleanupEvidence, cleanup_verified_submit_duplicates,
    },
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
    if ledger.first_target.is_none() && ledger.promotion.is_none() {
        return PiToolExecutionResult::error(
            "Record the verified firstTarget (and finalTarget for two targets) before cleanup. Do not infer the destination from the checkout.",
        );
    }
    if ledger.requires_promotion() && ledger.recorded_promotion().is_none() {
        return PiToolExecutionResult::error(
            "Local cleanup is deferred. Verify and checkpoint both merges, then use finalize_submit_cleanup. Do not retry cleanup before promotion.",
        );
    }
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
                Err(error) => return PiToolExecutionResult::error(error),
            }
        } else if args.get("userConfirmed").and_then(Value::as_bool) != Some(true) {
            return PiToolExecutionResult::error(
                "Ask for approval before cleaning selected submit groups.",
            );
        }
    }
    if ledger.requires_promotion()
        && let Err(reason) = verify_promotion(ctx, &ledger).await
    {
        return PiToolExecutionResult::error(reason);
    }
    cleanup_tool_reply(
        clean_approved_groups(ctx, &ledger, filter_ids, upstream, status_label).await,
    )
}

pub(in crate::actions::coordinator) async fn clean_approved_groups(
    ctx: &ActionToolContext,
    ledger: &SubmitSessionLedger,
    filter_ids: HashSet<String>,
    upstream: Option<ApprovedUpstream>,
    status_label: String,
) -> Result<CleanupDuplicatesOutcome, StepError> {
    let started = Instant::now();
    let mut evidence = CleanupEvidence {
        locale: ctx.locale,
        ..Default::default()
    };
    let (Some(branch), Some(head)) = (
        ledger.original_branch.as_deref(),
        ledger.original_head.as_deref(),
    ) else {
        return Err(StepError::Failed(
            "No recorded original checkout for duplicate cleanup.".into(),
        ));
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
        return Err(StepError::Failed(
            "Shared files must be verified with all contributing groups.".into(),
        ));
    }
    let snapshot = ctx
        .store
        .refresh_with_locale(&ctx.target, ctx.locale)
        .await
        .map_err(|err| err.message)?;
    let Some(tree) = snapshot
        .worktrees
        .iter()
        .find(|tree| tree.worktree_id == ctx.target.worktree_id && tree.read_error.is_none())
    else {
        return Err(StepError::Failed(
            "Original checkout is unavailable.".into(),
        ));
    };
    if selected.iter().any(|path| {
        ctx.local_keep_paths.contains(*path)
            || snapshot
                .repository
                .local_keep_paths
                .iter()
                .any(|kept| kept == *path)
    }) {
        return Err(StepError::Failed(
            crate::i18n::actions::submit_cleanup_local_keep(ctx.locale).into(),
        ));
    }
    {
        let state = ctx
            .run_state
            .lock()
            .map_err(|_| StepError::Failed("Action run state lock is unavailable.".into()))?;
        if state
            .git_metadata_id
            .as_ref()
            .is_some_and(|id| Some(id) != tree.git_metadata_id.as_ref())
            || state
                .initial_head
                .as_ref()
                .is_some_and(|original| original != head || state.branch != branch)
            || !state.running()
            || &state.submit_ledger != ledger
        {
            return Err(StepError::Failed(
                "Checkout or submission changed while checking cleanup.".into(),
            ));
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
            return Err(StepError::Failed(err));
        }
    };
    {
        let mut state = ctx
            .run_state
            .lock()
            .map_err(|_| StepError::Checkpoint("Action state is unavailable".into()))?;
        state.wrote_repo |= !outcome.cleaned_paths.is_empty();
        state.pending_upstream =
            if !outcome.cleaned_paths.is_empty() && outcome.retained_paths.is_empty() {
                upstream
            } else {
                None
            };
        let mut receipt = outcome.to_record();
        receipt.verified_promotion_target =
            ledger.recorded_promotion().map(|p| p.target_branch.clone());
        state.submit_ledger.cleanup = Some(receipt);
        push_timeline_step(&mut state.timeline, "done", status_label);
    }
    checkpoint_cleanup(ctx).await?;
    Ok(outcome)
}
