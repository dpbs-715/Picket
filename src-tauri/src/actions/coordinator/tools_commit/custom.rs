//! Custom actions may combine selected files and verified action edits.
use super::super::{
    context::{RecoveryHandlePayload, push_timeline_step},
    session_helpers::resolve_frozen_file_token,
    tools_workspace::sha256_hex,
};
use super::{ActionToolContext, PiToolExecutionResult, Value, string_list};
use crate::{
    actions::types::*,
    repository::{
        read_tools::validate_safe_repo_path,
        remote::PushOutcome,
        types::{CommitRequest, CommitSelection, RepositorySnapshot},
    },
};
use serde_json::json;
use std::{
    collections::{HashMap, HashSet},
    fs,
};

struct ParsedSubsetGroup {
    file_ids: Vec<String>,
    edited_paths: Vec<String>,
    message: String,
}

fn parse_subset_groups(args: &Value) -> Result<Vec<ParsedSubsetGroup>, String> {
    if let Some(groups_arr) = args.get("groups").and_then(Value::as_array) {
        if groups_arr.is_empty() {
            return Err(
                "commit_exact_scope `groups` must contain at least one commit group.".into(),
            );
        }
        let mut out = Vec::with_capacity(groups_arr.len());
        for (idx, item) in groups_arr.iter().enumerate() {
            let Some(obj) = item.as_object() else {
                return Err(format!(
                    "Invalid commit group at index {idx}: expected an object."
                ));
            };
            let file_ids = string_list(obj.get("fileIds"));
            let edited_paths = string_list(obj.get("editedPaths"));
            let message = obj
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_owned();
            if (file_ids.is_empty() && edited_paths.is_empty()) || message.is_empty() {
                return Err(format!(
                    "Commit group {} requires non-empty `message` and at least one entry in `fileIds` or `editedPaths`.",
                    idx + 1
                ));
            }
            out.push(ParsedSubsetGroup {
                file_ids,
                edited_paths,
                message,
            });
        }
        return Ok(out);
    }

    let file_ids = string_list(args.get("fileIds"));
    let edited_paths = string_list(args.get("editedPaths"));
    let message = args
        .get("message")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_owned();
    if (file_ids.is_empty() && edited_paths.is_empty()) || message.is_empty() {
        return Err(
            "commit_exact_scope requires non-empty `message` and at least one entry in `fileIds` or `editedPaths`."
                .into(),
        );
    }
    Ok(vec![ParsedSubsetGroup {
        file_ids,
        edited_paths,
        message,
    }])
}

pub(super) async fn commit(
    ctx: &ActionToolContext,
    call_id: &str,
    args: &Value,
) -> PiToolExecutionResult {
    let groups = match parse_subset_groups(args) {
        Ok(g) => g,
        Err(err) => return PiToolExecutionResult::error(err),
    };
    let should_push = args
        .get("push")
        .and_then(Value::as_bool)
        .unwrap_or(ctx.profile.commit_auto_push_default);

    let (frozen_files, mut already_committed, action_edited_hashes, mut committed_edited_paths) =
        ctx.run_state
            .lock()
            .map(|st| {
                (
                    st.frozen_files.clone(),
                    st.committed_file_ids.clone(),
                    st.action_edited_hashes.clone(),
                    st.committed_edited_paths.clone(),
                )
            })
            .unwrap_or_default();

    let selected: HashMap<_, _> = ctx
        .frozen_selections
        .iter()
        .map(|sel| (sel.file_id.as_str(), sel))
        .collect();
    let original: HashMap<_, _> = ctx
        .live_changes
        .iter()
        .map(|change| (change.id.as_str(), change))
        .collect();
    // Validate all groups upfront before writing any commit so partial invalid plans fail cleanly.
    let mut resolved_groups: Vec<(Vec<String>, Vec<String>, String)> =
        Vec::with_capacity(groups.len());
    let mut batch_seen_ids: HashSet<String> = HashSet::new();
    let mut batch_seen_edited: HashSet<String> = HashSet::new();

    for group in groups {
        let mut canonical_ids = Vec::with_capacity(group.file_ids.len());
        for raw_token in &group.file_ids {
            let canonical_id = resolve_frozen_file_token(raw_token, &frozen_files)
                .map(|f| f.file_id.clone())
                .unwrap_or_else(|| raw_token.clone());
            if already_committed.contains(&canonical_id) {
                return PiToolExecutionResult::error(format!(
                    "File `{canonical_id}` was already committed in this run."
                ));
            }
            if !batch_seen_ids.insert(canonical_id.clone()) {
                return PiToolExecutionResult::error(format!(
                    "File `{canonical_id}` appeared in multiple commit groups."
                ));
            }
            if !selected.contains_key(canonical_id.as_str()) {
                return PiToolExecutionResult::error(format!(
                    "File `{raw_token}` is outside the user's selected scope (or is in Local Keep). Never widen past selected files."
                ));
            }
            canonical_ids.push(canonical_id);
        }

        let mut clean_edited = Vec::with_capacity(group.edited_paths.len());
        for raw_path in &group.edited_paths {
            let clean = match validate_safe_repo_path(raw_path) {
                Ok(p) => p,
                Err(err) => return PiToolExecutionResult::error(err),
            };
            if !batch_seen_edited.insert(clean.clone()) {
                return PiToolExecutionResult::error(format!(
                    "Edited path `{clean}` appeared in multiple commit groups."
                ));
            }
            if ctx.local_keep_paths.contains(&clean) {
                return PiToolExecutionResult::error(format!(
                    "Refused to commit `{clean}` because it is in Local Keep."
                ));
            }
            if committed_edited_paths.contains(&clean) {
                return PiToolExecutionResult::error(format!(
                    "Edited file `{clean}` was already committed in this run."
                ));
            }
            let Some(expected_hash) = action_edited_hashes.get(&clean) else {
                return PiToolExecutionResult::error(format!(
                    "File `{clean}` was not created or modified by this action (`edit_repo_file`, `write_repo_file`, or `run_repo_command`); cannot widen past authorized scope."
                ));
            };
            let live_bytes = match fs::read(ctx.root.join(&clean)) {
                Ok(bytes) => bytes,
                Err(err) => {
                    return PiToolExecutionResult::error(format!(
                        "Cannot read edited file `{clean}` before commit: {err}"
                    ));
                }
            };
            if &sha256_hex(&live_bytes) != expected_hash {
                return PiToolExecutionResult::error(format!(
                    "Action-modified file `{clean}` changed externally on disk; refusing to commit unverified changes."
                ));
            }
            clean_edited.push(clean);
        }

        resolved_groups.push((canonical_ids, clean_edited, group.message));
    }

    // The Git journal survives app restarts. A tool call's counter alone is only unique within its run.
    let commit_call_id = sha256_hex(format!("{}\0{call_id}", ctx.request_id).as_bytes());
    let mut landed_commits: Vec<CPushLandedCommit> = Vec::with_capacity(resolved_groups.len());
    let mut latest_snap: Option<RepositorySnapshot> = None;

    for (group_idx, (group_file_ids, group_edited_paths, message)) in
        resolved_groups.into_iter().enumerate()
    {
        let needs_live_refresh = group_idx > 0
            || !already_committed.is_empty()
            || !group_edited_paths.is_empty()
            || group_file_ids.iter().any(|fid| {
                original
                    .get(fid.as_str())
                    .is_some_and(|c| action_edited_hashes.contains_key(&c.path))
            });

        let live_tree_files = if needs_live_refresh {
            match ctx.store.refresh_with_locale(&ctx.target, ctx.locale).await {
                Ok(snap) => match snap
                    .worktrees
                    .into_iter()
                    .find(|wt| wt.worktree_id == ctx.target.worktree_id)
                {
                    Some(tree) => Some(tree.files),
                    None => {
                        return PiToolExecutionResult::error(
                            "Target worktree not found in refreshed repository snapshot.",
                        );
                    }
                },
                Err(err) => return PiToolExecutionResult::error(err.message),
            }
        } else {
            None
        };

        let mut matched_selections: Vec<CommitSelection> = Vec::new();
        let mut seen_selection_ids: HashSet<String> = HashSet::new();
        let mut committed_ids_to_record: Vec<String> = Vec::new();
        let mut committed_paths_to_record: Vec<String> = Vec::new();

        for fid in &group_file_ids {
            let Some(sel) = selected.get(fid.as_str()).copied() else {
                return PiToolExecutionResult::error(format!(
                    "File `{fid}` is outside the user's selected scope."
                ));
            };
            let edited_path = original.get(fid.as_str()).and_then(|c| {
                action_edited_hashes
                    .get(&c.path)
                    .map(|h| (c.path.as_str(), h))
            });
            let resolved_sel = if let Some((path, expected_hash)) = edited_path {
                let live_bytes = match fs::read(ctx.root.join(path)) {
                    Ok(bytes) => bytes,
                    Err(err) => {
                        return PiToolExecutionResult::error(format!(
                            "Cannot read edited file `{path}` before commit: {err}"
                        ));
                    }
                };
                if &sha256_hex(&live_bytes) != expected_hash {
                    return PiToolExecutionResult::error(format!(
                        "Action-modified file `{path}` changed externally on disk; refusing to commit unverified changes."
                    ));
                }
                let Some(live_change) = live_tree_files
                    .as_ref()
                    .and_then(|files| files.iter().find(|c| c.path == path))
                else {
                    return PiToolExecutionResult::error(format!(
                        "Edited file `{path}` has no uncommitted changes to commit."
                    ));
                };
                if live_change.range.kind == "partial" {
                    return PiToolExecutionResult::error(format!(
                        "Edited file `{path}` is partially staged; refusing to commit ambiguous index state."
                    ));
                }
                committed_paths_to_record.push(path.to_owned());
                CommitSelection {
                    file_id: live_change.id.clone(),
                    commit_token: live_change.commit_token.clone(),
                }
            } else if let Some(ref live_files) = live_tree_files {
                // Re-resolve fresh commitToken for subsequent groups after HEAD moved on group 1+,
                // verifying that content, staging range, and Local Keep state have not drifted.
                let Some(orig_change) = original.get(fid.as_str()) else {
                    return PiToolExecutionResult::error(format!(
                        "File `{fid}` metadata missing from initial snapshot."
                    ));
                };
                let Some(live_change) = live_files.iter().find(|c| c.id == *fid) else {
                    return PiToolExecutionResult::error(format!(
                        "Selected file `{}` is no longer present in the working tree.",
                        orig_change.path
                    ));
                };
                if live_change.content_version != orig_change.content_version
                    || live_change.range.kind != orig_change.range.kind
                    || live_change.local_keep != orig_change.local_keep
                {
                    return PiToolExecutionResult::error(format!(
                        "Selected file `{}` changed externally since this action started; refusing to commit stale scope.",
                        orig_change.path
                    ));
                }
                CommitSelection {
                    file_id: live_change.id.clone(),
                    commit_token: live_change.commit_token.clone(),
                }
            } else {
                sel.clone()
            };
            if seen_selection_ids.insert(resolved_sel.file_id.clone()) {
                committed_ids_to_record.push(fid.clone());
                matched_selections.push(resolved_sel);
            }
        }

        for path in &group_edited_paths {
            let Some(live_change) = live_tree_files
                .as_ref()
                .and_then(|files| files.iter().find(|c| c.path == *path))
            else {
                return PiToolExecutionResult::error(format!(
                    "Edited file `{path}` has no uncommitted changes to commit."
                ));
            };
            if live_change.range.kind == "partial" {
                return PiToolExecutionResult::error(format!(
                    "Edited file `{path}` is partially staged; refusing to commit ambiguous index state."
                ));
            }
            committed_paths_to_record.push(path.clone());
            if seen_selection_ids.insert(live_change.id.clone()) {
                committed_ids_to_record.push(live_change.id.clone());
                matched_selections.push(CommitSelection {
                    file_id: live_change.id.clone(),
                    commit_token: live_change.commit_token.clone(),
                });
            }
        }

        let commit_req = CommitRequest {
            request_id: format!("act-commit-{commit_call_id}-{}", group_idx + 1),
            target: ctx.target.clone(),
            selections: matched_selections,
            message,
            push: false,
            locale: ctx.locale,
        };
        match ctx.store.commit(&commit_req).await {
            Ok((snap, landed)) => {
                latest_snap = Some(snap);
                let landed_entry = CPushLandedCommit {
                    oid: landed.oid.clone(),
                    short_oid: landed.short_oid.clone(),
                    title: landed.title.clone(),
                    branch: landed.branch.clone(),
                    file_ids: committed_ids_to_record.clone(),
                };
                for fid in &committed_ids_to_record {
                    already_committed.insert(fid.clone());
                }
                for path in &committed_paths_to_record {
                    committed_edited_paths.insert(path.clone());
                }
                if let Ok(mut st) = ctx.run_state.lock() {
                    st.wrote_repo = true;
                    for fid in &committed_ids_to_record {
                        st.record_committed_file_id(fid.clone());
                    }
                    for path in &committed_paths_to_record {
                        st.committed_edited_paths.insert(path.clone());
                    }
                    st.commits.push(landed_entry.clone());
                    push_timeline_step(
                        &mut st.timeline,
                        "done",
                        format!("{} {}", landed.short_oid, landed.title),
                    );
                }
                landed_commits.push(landed_entry);
                if let Err(error) = ctx.checkpoint().await {
                    return error;
                }
            }
            Err(err) => {
                if let Some(snap) = latest_snap {
                    (ctx.emit)(ActionSessionStatus::Running, None, None, Some(snap));
                }
                return PiToolExecutionResult::error(err.message);
            }
        }
    }

    let last_commit = landed_commits.last().cloned();
    let commits_json: Vec<Value> = landed_commits
        .iter()
        .map(|c| {
            json!({
                "oid": c.oid,
                "shortOid": c.short_oid,
                "title": c.title,
                "branch": c.branch,
            })
        })
        .collect();
    let mut response_json = json!({
        "committed": true,
        "commitCount": landed_commits.len(),
        "commits": commits_json,
    });
    if let Some(last) = last_commit {
        response_json["oid"] = json!(last.oid);
        response_json["shortOid"] = json!(last.short_oid);
        response_json["title"] = json!(last.title);
        response_json["branch"] = json!(last.branch);
    }

    if should_push {
        let (tracked_push, outcome) = ctx.store.push_branch(&ctx.target, None, ctx.locale).await;
        match outcome {
            Ok(PushOutcome::Pushed {
                remote_branch,
                snapshot,
            }) => {
                if let Ok(mut st) = ctx.run_state.lock() {
                    st.recovery_handles.clear();
                }
                latest_snap = snapshot.or(latest_snap);
                response_json["pushed"] = json!(true);
                response_json["remoteBranch"] = json!(remote_branch);
            }
            Ok(PushOutcome::MissingUpstream { remotes, snapshot }) => {
                latest_snap = Some(snapshot);
                let handle = ctx.register_recovery_handle(RecoveryHandlePayload::MissingUpstream {
                    remotes: remotes.clone(),
                });
                response_json["pushed"] = json!(false);
                response_json["pushNote"] =
                    json!(format!("No upstream configured. Remotes: {remotes:?}"));
                response_json["recoveryHandle"] = handle;
            }
            Ok(PushOutcome::Failed {
                remote_branch,
                reason,
                non_fast_forward,
                snapshot,
            }) => {
                latest_snap = Some(snapshot);
                let handle = ctx.register_recovery_handle(RecoveryHandlePayload::PushFailed {
                    tracked_push,
                    remote_target: remote_branch,
                    reason: reason.clone(),
                    title_override: None,
                });
                response_json["pushed"] = json!(false);
                response_json["nonFastForward"] = json!(non_fast_forward);
                response_json["pushError"] = json!(reason);
                response_json["recoveryHandle"] = handle;
            }
            Err(err) | Ok(PushOutcome::DestinationNeedsConfirmation { reason: err, .. }) => {
                let branch = ctx
                    .run_state
                    .lock()
                    .map(|st| st.branch.clone())
                    .unwrap_or_else(|_| "HEAD".into());
                let handle = ctx.register_recovery_handle(RecoveryHandlePayload::PushFailed {
                    tracked_push,
                    remote_target: branch,
                    reason: err.clone(),
                    title_override: None,
                });
                response_json["pushed"] = json!(false);
                response_json["pushError"] = json!(err);
                response_json["recoveryHandle"] = handle;
            }
        }
    }

    (ctx.emit)(ActionSessionStatus::Running, None, None, latest_snap);
    if should_push && let Err(error) = ctx.checkpoint().await {
        return error;
    }
    PiToolExecutionResult::success(response_json.to_string())
}
