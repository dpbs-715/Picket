//! Isolated submit-worktree management, duplicate cleanup, and checkpoint recording tool handlers.

mod cleanup;
mod conflict;
pub(super) use conflict::{TransferDecision, read as read_conflict, write as write_resolution};
mod git;
mod history;
pub(super) use git::isolated_git;
pub(super) use history::all_snapshots;
mod promotion;
mod receipts;
pub(super) use receipts::recover_cleanup_receipts;
mod reuse;
mod selection;
pub(super) use cleanup::{clean_approved_groups, handle_cleanup_submit_duplicates};

use super::{
    context::{ActionToolContext, append_unique_links, push_timeline_step},
    durability::StepError,
    session_helpers::resolve_frozen_file_alias,
    temporary,
};
use crate::{
    actions::{
        session_store::{
            self, SubmitCommitReceipt, SubmitGroupCheckpoint, SubmitPromotionCheckpoint,
            SubmitReviewBase, SubmitSessionLedger,
        },
        submit_worktree::{
            CreatedSubmitWorktree, IsolatedCommitError, Owner, PreparedTransfer,
            RemoveSubmitWorktreeResult, TemporaryWorktree, commit_in_isolated_worktree,
            parse_worktree_list, prepare_transfer, remove_verified_submit_worktree,
        },
        types::{ActionPhase, ActionSessionStatus, CPushLandedCommit, CustomActionLink},
    },
    pi_runtime::PiToolExecutionResult,
};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
};

fn find_group_for_worktree_or_id(
    storage_dir: &Path,
    repository_id: &str,
    ledger: &SubmitSessionLedger,
    group_id: Option<&str>,
    worktree_path: Option<&str>,
) -> Option<SubmitGroupCheckpoint> {
    if let Some(wt) = worktree_path {
        let canon = std::fs::canonicalize(wt).unwrap_or_else(|_| PathBuf::from(wt));
        if let Some(group) = ledger.groups.iter().find(|g| {
            g.worktree_path.as_deref().is_some_and(|p| {
                std::fs::canonicalize(p).unwrap_or_else(|_| PathBuf::from(p)) == canon
            })
        }) {
            return Some(group.clone());
        }
        if let Some((_, group)) =
            session_store::find_owned_worktree_group(storage_dir, repository_id, Path::new(wt))
        {
            return Some(group);
        }
    }
    if let Some(gid) = group_id {
        if let Some(group) = ledger.groups.iter().find(|g| g.group_id == gid) {
            return Some(group.clone());
        }
        for session in session_store::load_all_sessions(storage_dir) {
            if session.repository_id == repository_id
                && let Some(group) = session
                    .submit_ledger
                    .groups
                    .into_iter()
                    .find(|g| g.group_id == gid)
            {
                return Some(group);
            }
        }
    }
    None
}

pub(super) async fn handle_manage_submit_worktree(
    ctx: &ActionToolContext,
    args: &Value,
    status_label: String,
) -> PiToolExecutionResult {
    let op = args.get("op").and_then(Value::as_str).unwrap_or("");
    match op {
        "create" => handle_worktree_create(ctx, args, status_label).await,
        "commit" => handle_worktree_commit(ctx, args).await,
        "list" => handle_worktree_list(ctx, status_label).await,
        "remove" => handle_worktree_remove(ctx, args, status_label).await,
        other => PiToolExecutionResult::error(format!(
            "Unsupported manage_submit_worktree op `{other}` (expected create | commit | list | remove)."
        )),
    }
}

async fn handle_worktree_create(
    ctx: &ActionToolContext,
    args: &Value,
    status_label: String,
) -> PiToolExecutionResult {
    let group_id = args
        .get("groupId")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    let title = args
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    let branch = args
        .get("branch")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    let base_ref = args
        .get("baseRef")
        .and_then(Value::as_str)
        .unwrap_or("HEAD")
        .trim()
        .to_owned();
    let reuse_existing = args
        .get("reuseExistingBranch")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let requested_ids: Vec<String> = args
        .get("fileIds")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    if group_id.is_empty() || branch.is_empty() || requested_ids.is_empty() {
        return PiToolExecutionResult::error(
            "manage_submit_worktree(create) requires non-empty `groupId`, `branch`, and `fileIds`.",
        );
    }
    let mut matched_changes = Vec::with_capacity(requested_ids.len());
    {
        let Ok(st) = ctx.run_state.lock() else {
            return PiToolExecutionResult::error("Action run state lock is unavailable.");
        };
        if st.submit_ledger.groups.iter().any(|g| {
            g.group_id == group_id
                && !g.commit_receipts.is_empty()
                && (!reuse_existing || g.branch.as_deref() != Some(&branch) || g.worktree_removed)
        }) {
            return PiToolExecutionResult::error(
                "This group already has a committed transfer. Verify its existing worktree and reviewed head before transferring a repair.",
            );
        }
        let mut matched_ids = HashSet::new();
        for token in &requested_ids {
            let token = token.trim();
            let file_id = if token.starts_with('@') {
                let Some(file) = resolve_frozen_file_alias(token, &st.frozen_files) else {
                    return PiToolExecutionResult::policy_rejection(
                        "submit_unknown_file_alias",
                        format!(
                            "Unknown file alias `{token}`. Use an alias shown in Authorized selected files."
                        ),
                    );
                };
                file.file_id.as_str()
            } else {
                token
            };
            if !ctx.frozen_selections.iter().any(|s| s.file_id == file_id) {
                return PiToolExecutionResult::policy_rejection(
                    "submit_group_scope",
                    format!(
                        "File `{file_id}` is outside the user's selected scope (or is in Local Keep). Never transfer unselected files."
                    ),
                );
            }
            let Some(change) = ctx.live_changes.iter().find(|c| c.id == file_id) else {
                return PiToolExecutionResult::error(format!(
                    "Selected file `{file_id}` was not found in the active worktree snapshot."
                ));
            };
            if matched_ids.insert(file_id) {
                matched_changes.push(change.clone());
            }
        }
    }
    let reused = if reuse_existing {
        match reuse::reuse_checked_out_branch(ctx, args, &group_id, &branch, &matched_changes).await
        {
            Ok(result) => result,
            Err(err) => return review_failure(err),
        }
    } else if args.get("worktreePath").is_some() || args.get("expectedHeadSha").is_some() {
        return PiToolExecutionResult::error(
            "Use reuseExistingBranch: true for a reviewed worktree. Never copy or move files manually.",
        );
    } else {
        None
    };
    if let Some((created, history)) = reused {
        return record_transfer(ctx, created, title, status_label, Some(history), None).await;
    }
    if ctx.run_state.lock().is_ok_and(|state| {
        state
            .submit_ledger
            .groups
            .iter()
            .any(|g| g.group_id == group_id && !g.commit_receipts.is_empty())
    }) {
        return PiToolExecutionResult::error(
            "The committed group's worktree could not be verified. Keep its receipts and inspect live Git before continuing.",
        );
    }
    let transfer = match prepare_transfer(
        &ctx.root,
        &group_id,
        &branch,
        &base_ref,
        reuse_existing,
        &matched_changes,
    )
    .await
    {
        Ok(transfer) => transfer,
        Err(err) => return PiToolExecutionResult::error(err),
    };
    if !transfer.conflicts().is_empty() {
        let target = if reuse_existing { &branch } else { &base_ref };
        return conflict::ask(ctx, transfer, title, target, status_label).await;
    }
    apply_transfer(ctx, transfer, title, status_label).await
}

async fn apply_transfer(
    ctx: &ActionToolContext,
    transfer: PreparedTransfer,
    title: String,
    status_label: String,
) -> PiToolExecutionResult {
    let resolved_base = transfer.resolution_base();
    match transfer
        .create(
            &ctx.storage_dir,
            &ctx.target.repository_id,
            &ctx.root,
            async |snapshots| {
                selection::check_selected_sources(ctx, snapshots, false)
                    .await
                    .map(|_| ())
            },
        )
        .await
    {
        Ok(created) => {
            record_transfer(ctx, created, title, status_label, None, resolved_base).await
        }
        Err(err) => PiToolExecutionResult::error(format!(
            "{err}\nFor an existing PR/MR, list worktrees, verify the reviewed head, then use create with reuseExistingBranch: true and expectedHeadSha. Never copy or move files manually."
        )),
    }
}

async fn record_transfer(
    ctx: &ActionToolContext,
    created: CreatedSubmitWorktree,
    title: String,
    status_label: String,
    review_history: Option<Vec<SubmitCommitReceipt>>,
    resolved_base: Option<SubmitReviewBase>,
) -> PiToolExecutionResult {
    if let Ok(mut st) = ctx.run_state.lock() {
        st.wrote_repo = true;
        st.transfer_conflict = None;
        if st.submit_ledger.workflow_kind.is_empty() {
            st.submit_ledger.workflow_kind = "submit".into();
        }
        if st.submit_ledger.original_branch.is_none() {
            st.submit_ledger.original_branch = Some(created.original_branch.clone());
        }
        if st.submit_ledger.original_head.is_none() {
            st.submit_ledger.original_head = Some(created.original_head.clone());
        }
        let base = SubmitReviewBase {
            branch: created.branch.clone(),
            head: created.base_sha.clone(),
        };
        let root = PathBuf::from(&created.worktree_path);
        if review_history.is_none()
            && let Some(tree) = TemporaryWorktree::created(
                &root,
                &ctx.run_id,
                Owner::Submit {
                    group: created.group_id.clone(),
                    branch: created.branch.clone(),
                },
            )
        {
            st.submit_ledger
                .temporary_worktrees
                .insert(root.clone(), tree);
        }
        st.live_transfers.insert(root, base.clone());
        let group = st.submit_ledger.group_mut_or_insert(&created.group_id);
        if !title.is_empty() {
            group.title = title;
        }
        group.branch = Some(created.branch.clone());
        group.base_ref = Some(created.base_ref.clone());
        group.worktree_path = Some(created.worktree_path.clone());
        group.worktree_removed = false;
        if let Some(history) = review_history {
            group.verified_head_sha = Some(base.head.clone());
            group.review_base = Some(base);
            group.commit_receipts = history;
        } else {
            group.review_base = None;
            group.commit_receipts.clear();
        }
        group.resolved_base = resolved_base;
        group
            .transferred_paths
            .clone_from(&created.transferred_paths);
        group
            .preflight_snapshots
            .clone_from(&created.preflight_snapshots);
        push_timeline_step(&mut st.timeline, "done", status_label);
    }
    if let Err(error) = ctx.checkpoint().await {
        return error;
    }
    let body = serde_json::to_string_pretty(&created).unwrap_or_else(|_| "{}".into());
    PiToolExecutionResult::success(body)
}

fn review_failure(err: String) -> PiToolExecutionResult {
    PiToolExecutionResult {
        details: Some(json!({ "submitReviewFailed": true })),
        ..PiToolExecutionResult::error(format!(
            "{err}\nPreserve both checkouts. Never copy, move or remove files to bypass this check."
        ))
    }
}

async fn handle_worktree_commit(ctx: &ActionToolContext, args: &Value) -> PiToolExecutionResult {
    let group_id = args.get("groupId").and_then(Value::as_str);
    let worktree_path = args.get("worktreePath").and_then(Value::as_str);
    let message = args
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    let push = args.get("push").and_then(Value::as_bool).unwrap_or(false);
    let remote = args
        .get("remote")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let ledger = ctx
        .run_state
        .lock()
        .map(|st| st.submit_ledger.clone())
        .unwrap_or_default();
    // A previous run can establish ownership for create, never commit authority by itself.
    let Some((group, wt_path)) = ledger.groups.iter().find_map(|g| {
        let path = g.worktree_path.as_deref()?;
        (!g.worktree_removed
            && (group_id.is_some() || worktree_path.is_some())
            && group_id.is_none_or(|id| id == g.group_id)
            && worktree_path.is_none_or(|wt| wt == path))
        .then_some((g, path))
    }) else {
        return PiToolExecutionResult::policy_rejection(
            "submit_group_scope",
            "No matching transfer in this session. List worktrees, then use create with reuseExistingBranch: true, expectedHeadSha and selected fileIds before commit. Never copy or move files manually.",
        );
    };
    let Some(transfer) = ctx
        .run_state
        .lock()
        .ok()
        .and_then(|state| state.live_transfers.get(Path::new(wt_path)).cloned())
        .filter(|base| group.branch.as_ref() == Some(&base.branch))
    else {
        return PiToolExecutionResult::policy_rejection(
            "submit_group_scope",
            "No live transfer for this run. Historical cleanup evidence cannot authorize a commit. Use create with reuseExistingBranch and the reviewed head for a new repair.",
        );
    };
    if let Some(base) = &group.resolved_base
        && let Err(err) =
            selection::verify_transferred_group(ctx, group, base, Path::new(wt_path)).await
    {
        return PiToolExecutionResult::policy_rejection("submit_resolution_changed", err);
    }
    if let Err(err) = reuse::verify_review_commit(ctx, group, Path::new(wt_path)).await {
        return review_failure(err);
    }
    match commit_in_isolated_worktree(
        Path::new(wt_path),
        &group.transferred_paths,
        &message,
        push,
        remote,
    )
    .await
    {
        Ok(res) => {
            let remote_name = remote.unwrap_or("origin").to_owned();
            if let Ok(mut st) = ctx.run_state.lock() {
                st.wrote_repo = true;
                st.live_transfers.remove(Path::new(wt_path));
                if let Some(existing) = st
                    .submit_ledger
                    .groups
                    .iter_mut()
                    .find(|g| g.group_id == group.group_id)
                {
                    existing.verified_head_sha = Some(res.oid.clone());
                    existing.branch = Some(res.branch.clone());
                    if res.pushed {
                        existing.remote = Some(remote_name);
                    }
                    existing.commit_receipts.push(SubmitCommitReceipt {
                        base: transfer,
                        head: res.oid.clone(),
                        worktree_path: wt_path.to_owned(),
                        remote: existing.remote.clone(),
                        snapshots: group.preflight_snapshots.clone(),
                    });
                }
                st.commits.push(CPushLandedCommit {
                    oid: res.oid.clone(),
                    short_oid: res.short_oid.clone(),
                    title: res.title.clone(),
                    branch: res.branch.clone(),
                    file_ids: Vec::new(),
                });
                push_timeline_step(
                    &mut st.timeline,
                    "done",
                    format!("{} {}", res.short_oid, res.title),
                );
            }
            if let Err(error) = ctx.checkpoint().await {
                return error;
            }
            let body = serde_json::to_string_pretty(&res).unwrap_or_else(|_| "{}".into());
            let mut result = PiToolExecutionResult::success(body);
            if crate::actions::policy::is_40_hex_sha(&res.oid)
                && group.branch.as_ref() == Some(&res.branch)
            {
                result.details = Some(json!({"savedSubmitMilestone":res.oid}));
            }
            result
        }
        Err(IsolatedCommitError::OutsideScope(path)) => PiToolExecutionResult {
            details: Some(json!({ "policyCode": "submit_group_scope", "policyPath": path })),
            ..PiToolExecutionResult::error(IsolatedCommitError::OutsideScope(path).to_string())
        },
        Err(err) => PiToolExecutionResult::error(err.to_string()),
    }
}

async fn handle_worktree_list(
    ctx: &ActionToolContext,
    status_label: String,
) -> PiToolExecutionResult {
    let mut all_groups = ctx
        .run_state
        .lock()
        .map(|st| st.submit_ledger.groups.clone())
        .unwrap_or_default();
    for session in session_store::load_all_sessions(&ctx.storage_dir) {
        if session.repository_id != ctx.target.repository_id {
            continue;
        }
        for g in session.submit_ledger.groups {
            if !all_groups.iter().any(|existing| {
                existing.worktree_path == g.worktree_path && existing.group_id == g.group_id
            }) {
                all_groups.push(g);
            }
        }
    }
    match parse_worktree_list(&ctx.root, &all_groups).await {
        Ok(entries) => {
            if let Ok(mut st) = ctx.run_state.lock() {
                push_timeline_step(&mut st.timeline, "done", status_label);
            }
            let body = serde_json::to_string_pretty(&entries).unwrap_or_else(|_| "[]".into());
            PiToolExecutionResult::success(body)
        }
        Err(err) => PiToolExecutionResult::error(err),
    }
}

fn cleanup_tool_reply<T: serde::Serialize>(result: Result<T, StepError>) -> PiToolExecutionResult {
    match result {
        Ok(outcome) => match serde_json::to_string_pretty(&outcome) {
            Ok(body) => PiToolExecutionResult::success(body),
            Err(err) => PiToolExecutionResult::error(err.to_string()),
        },
        Err(err) => err.into(),
    }
}

async fn checkpoint_cleanup(ctx: &ActionToolContext) -> Result<(), StepError> {
    ctx.save_checkpoint().await?;
    if let Ok(snap) = ctx.store.refresh_with_locale(&ctx.target, ctx.locale).await {
        (ctx.emit)(ActionSessionStatus::Running, None, None, Some(snap));
    }
    Ok(())
}

pub(super) struct WorktreeRemoval<'a> {
    pub group_id: Option<&'a str>,
    pub worktree_path: Option<&'a str>,
    pub expected_head_sha: Option<&'a str>,
    pub delete_local_branch: bool,
}

async fn handle_worktree_remove(
    ctx: &ActionToolContext,
    args: &Value,
    status_label: String,
) -> PiToolExecutionResult {
    let request = WorktreeRemoval {
        group_id: args.get("groupId").and_then(Value::as_str),
        worktree_path: args.get("worktreePath").and_then(Value::as_str),
        expected_head_sha: args
            .get("expectedHeadSha")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty()),
        delete_local_branch: args
            .get("deleteLocalBranch")
            .and_then(Value::as_bool)
            .unwrap_or(false),
    };
    cleanup_tool_reply(remove_submit_worktree(ctx, request, status_label).await)
}

pub(super) async fn remove_submit_worktree(
    ctx: &ActionToolContext,
    request: WorktreeRemoval<'_>,
    status_label: String,
) -> Result<RemoveSubmitWorktreeResult, StepError> {
    let ledger = ctx
        .run_state
        .lock()
        .map_err(|_| StepError::Failed("Action run state lock is unavailable.".into()))?
        .submit_ledger
        .clone();
    if ledger.needs_duplicate_cleanup() {
        return Err(StepError::Failed(
            super::submit_git::KEEP_RECOVERY_EVIDENCE.into(),
        ));
    }
    let group = find_group_for_worktree_or_id(
        &ctx.storage_dir,
        &ctx.target.repository_id,
        &ledger,
        request.group_id,
        request.worktree_path,
    )
    .ok_or_else(|| {
        StepError::Failed(
            "Refused to remove worktree: not owned by any Picket submit session.".into(),
        )
    })?;
    let proof = super::submit_local::prepare_removal(ctx, &ledger, &group, &request).await?;
    let recovering = ctx
        .run_state
        .lock()
        .is_ok_and(|state| state.running_phase == Some(ActionPhase::SubmitCleanup));
    if group.worktree_removed && proof.is_none() && request.delete_local_branch {
        return Err(StepError::Failed("This worktree was already removed. No pending branch deletion was found. Inspect the live branch; do not delete a recreated ref.".into()));
    }
    let evidence = group
        .worktree_path
        .as_deref()
        .and_then(|path| ledger.temporary_worktrees.get(Path::new(path)))
        .filter(|tree| tree.run_id == ctx.run_id);
    let active = || temporary::active(ctx);
    let check = temporary::removal_check(ctx, proof.as_ref(), evidence, &active);
    let mut removed = match remove_verified_submit_worktree(
        &ctx.root,
        &group,
        request.expected_head_sha,
        request.delete_local_branch && proof.is_none(),
        Some(&check),
    )
    .await
    {
        Ok(result) => result,
        Err(reason) => {
            let reason = crate::actions::cli_env::redact_sensitive_cli_output(&reason);
            if let Ok(mut state) = ctx.run_state.lock()
                && let Some(pending) = state
                    .submit_ledger
                    .pending_local_cleanup
                    .get_mut(&group.group_id)
                && Some(&*pending) == proof.as_ref()
            {
                pending.worktree_blocker = Some(reason.chars().take(750).collect());
            }
            return Err(StepError::Failed(reason));
        }
    };
    let mut group = group;
    {
        let mut st = ctx
            .run_state
            .lock()
            .map_err(|_| StepError::Checkpoint("Action state is unavailable".into()))?;
        temporary::record_removal(ctx, &mut st, &removed);
        if let Some(existing) = st.submit_ledger.groups.iter_mut().find(|g| **g == group) {
            existing.worktree_removed = true;
            group.worktree_removed = true;
        }
        push_timeline_step(&mut st.timeline, "done", status_label);
    }
    checkpoint_cleanup(ctx).await?;
    if let Some(pending) = proof.filter(|p| p.delete_branch == Some(true) && !recovering) {
        match super::submit_local::finish_requested_branch(ctx, &group, &pending).await {
            Ok(_) => removed.branch_deleted = true,
            Err(reason) => removed.branch_note = Some(reason),
        }
        ctx.save_checkpoint().await?;
    }
    Ok(removed)
}

pub(super) async fn handle_record_action_checkpoint(
    ctx: &ActionToolContext,
    args: &Value,
    status_label: String,
) -> PiToolExecutionResult {
    let mut added_links: Vec<CustomActionLink> = Vec::new();
    if let Ok(mut st) = ctx.run_state.lock() {
        if st.reconcile_only
            && let Some(group) = args.get("group")
            && !st
                .submit_ledger
                .groups
                .iter()
                .any(|old| Some(old.group_id.as_str()) == group["groupId"].as_str().map(str::trim))
        {
            return PiToolExecutionResult::error(
                "A continuation cannot add a new submission group.",
            );
        }
        if let Err(reason) = promotion::check_checkpoint(&st.submit_ledger, args) {
            return PiToolExecutionResult::error(reason);
        }
        if let Some(wk) = args.get("workflowKind").and_then(Value::as_str)
            && !wk.trim().is_empty()
            && st.submit_ledger.workflow_kind != "submitPromote"
        {
            st.submit_ledger.workflow_kind = wk.trim().to_owned();
        }
        if let Some(ft) = args.get("firstTarget").and_then(Value::as_str)
            && !ft.trim().is_empty()
        {
            st.submit_ledger.first_target = Some(ft.trim().to_owned());
        }
        if let Some(fin) = args.get("finalTarget").and_then(Value::as_str)
            && !fin.trim().is_empty()
        {
            st.submit_ledger.final_target = Some(fin.trim().to_owned());
        }
        if let Some(gobj) = args.get("group").and_then(Value::as_object)
            && let Some(gid) = gobj
                .get("groupId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
        {
            let entry = st.submit_ledger.group_mut_or_insert(gid);
            if let Some(v) = gobj.get("title").and_then(Value::as_str)
                && !v.trim().is_empty()
            {
                entry.title = v.trim().to_owned();
            }
            if let Some(v) = gobj.get("issueUrl").and_then(Value::as_str)
                && !v.trim().is_empty()
            {
                entry.issue_url = Some(v.trim().to_owned());
                let label = gobj
                    .get("issueNumber")
                    .and_then(Value::as_str)
                    .map(|n| format!("Issue #{n}"))
                    .unwrap_or_else(|| "Issue".into());
                added_links.push(CustomActionLink {
                    label,
                    url: v.trim().to_owned(),
                });
            }
            if let Some(v) = gobj.get("issueNumber").and_then(Value::as_str)
                && !v.trim().is_empty()
            {
                entry.issue_number = Some(v.trim().to_owned());
            }
            if let Some(v) = gobj.get("issueClosed").and_then(Value::as_bool) {
                entry.issue_closed = v;
            }
            if let Some(v) = gobj.get("branch").and_then(Value::as_str)
                && !v.trim().is_empty()
            {
                entry.branch = Some(v.trim().to_owned());
            }
            if let Some(v) = gobj.get("baseRef").and_then(Value::as_str)
                && !v.trim().is_empty()
            {
                entry.base_ref = Some(v.trim().to_owned());
            }
            if let Some(v) = gobj.get("remote").and_then(Value::as_str)
                && !v.trim().is_empty()
            {
                entry.remote = Some(v.trim().to_owned());
            }
            if let Some(v) = gobj.get("verifiedHeadSha").and_then(Value::as_str)
                && !v.trim().is_empty()
            {
                entry.verified_head_sha = Some(v.trim().to_owned());
            }
            if let Some(v) = gobj.get("prUrl").and_then(Value::as_str)
                && !v.trim().is_empty()
            {
                entry.pr_url = Some(v.trim().to_owned());
                let label = gobj
                    .get("prNumber")
                    .and_then(Value::as_str)
                    .map(|n| format!("PR #{n}"))
                    .unwrap_or_else(|| "PR/MR".into());
                added_links.push(CustomActionLink {
                    label,
                    url: v.trim().to_owned(),
                });
            }
            if let Some(v) = gobj.get("prNumber").and_then(Value::as_str)
                && !v.trim().is_empty()
            {
                entry.pr_number = Some(v.trim().to_owned());
            }
            if let Some(v) = gobj.get("prState").and_then(Value::as_str)
                && !v.trim().is_empty()
            {
                entry.pr_state = Some(v.trim().to_owned());
            }
        }
        if let Some(pobj) = args.get("promotion").and_then(Value::as_object) {
            let src = pobj
                .get("sourceBranch")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_owned();
            let dst = pobj
                .get("targetBranch")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_owned();
            if !src.is_empty() && !dst.is_empty() {
                let prev = st.submit_ledger.promotion.clone();
                let pr_url = pobj
                    .get("prUrl")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_owned())
                    .or_else(|| prev.as_ref().and_then(|p| p.pr_url.clone()));
                let pr_number = pobj
                    .get("prNumber")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_owned())
                    .or_else(|| prev.as_ref().and_then(|p| p.pr_number.clone()));
                let pr_state = pobj
                    .get("prState")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_owned())
                    .or_else(|| prev.as_ref().and_then(|p| p.pr_state.clone()));
                let verified_head_sha = pobj
                    .get("verifiedHeadSha")
                    .and_then(Value::as_str)
                    .map(|s| s.trim().to_owned())
                    .or_else(|| prev.as_ref().and_then(|p| p.verified_head_sha.clone()));
                if let Some(ref url) = pr_url {
                    added_links.push(CustomActionLink {
                        label: format!("{src} -> {dst}"),
                        url: url.clone(),
                    });
                }
                st.submit_ledger.promotion = Some(SubmitPromotionCheckpoint {
                    source_branch: src,
                    target_branch: dst,
                    pr_url,
                    pr_number,
                    pr_state,
                    verified_head_sha,
                });
            }
        }
        if let Some(links_arr) = args.get("links").and_then(Value::as_array) {
            for item in links_arr {
                if let (Some(label), Some(url)) = (
                    item.get("label").and_then(Value::as_str),
                    item.get("url").and_then(Value::as_str),
                ) && !url.trim().is_empty()
                {
                    added_links.push(CustomActionLink {
                        label: label.trim().to_owned(),
                        url: url.trim().to_owned(),
                    });
                }
            }
        }
        append_unique_links(&mut st.links, added_links);
        push_timeline_step(&mut st.timeline, "done", status_label);
    }
    if let Err(error) = ctx.checkpoint().await {
        return error;
    }
    let summary_json = ctx
        .run_state
        .lock()
        .map(|st| {
            json!({
                "saved": true,
                "groupCount": st.submit_ledger.groups.len(),
                "linkCount": st.links.len(),
                "hasPromotion": st.submit_ledger.promotion.is_some(),
            })
            .to_string()
        })
        .map_err(|_| "Action state is unavailable");
    match summary_json {
        Ok(summary) => PiToolExecutionResult::success(summary),
        Err(err) => PiToolExecutionResult::error(err),
    }
}
