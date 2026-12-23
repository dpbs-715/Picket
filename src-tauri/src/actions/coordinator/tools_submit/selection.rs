//! Selection checks shared by new transfers and authorized review fixes.
use super::{ActionToolContext, SubmitGroupCheckpoint, SubmitReviewBase};
use crate::actions::{
    session_store::{SubmitPathPreflightSnapshot, SubmitWorktreeEntryState},
    submit_worktree::{inspect_worktree_entry, verify_resolved_worktree, verify_review_sources},
};

pub(super) async fn verify_transferred_group(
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
        return Err("The transfer no longer matches this submission group.".into());
    }
    verify_resolved_worktree(&ctx.root, path, base, &group.preflight_snapshots).await?;
    check_selected_sources(ctx, &group.preflight_snapshots, false).await?;
    Ok(())
}

pub(super) async fn check_selected_sources(
    ctx: &ActionToolContext,
    snapshots: &[SubmitPathPreflightSnapshot],
    review: bool,
) -> Result<(String, String), String> {
    let latest = ctx
        .store
        .refresh_with_locale(&ctx.target, ctx.locale)
        .await
        .map_err(|err| err.message)?;
    let tree = latest
        .worktrees
        .iter()
        .find(|t| t.worktree_id == ctx.target.worktree_id && t.read_error.is_none())
        .ok_or("Original checkout unavailable.")?;
    if review {
        verify_review_sources(&ctx.root, snapshots).await?;
    }
    let edits = {
        let state = ctx
            .run_state
            .lock()
            .map_err(|_| "Action state unavailable")?;
        state.action_edited_hashes.clone()
    };
    let files: std::collections::HashMap<_, _> =
        tree.files.iter().map(|file| (&file.path, file)).collect();
    let selections: std::collections::HashMap<_, _> = ctx
        .frozen_selections
        .iter()
        .map(|s| (&s.file_id, s))
        .collect();
    let mut entries = snapshots.iter();
    while let Some(snap) = entries.next() {
        let path = &snap.path;
        let file = files
            .get(path)
            .ok_or_else(|| format!("Selected `{path}` is no longer changed."))?;
        let selection = selections
            .get(&file.id)
            .ok_or_else(|| format!("`{path}` is not selected for this transfer."))?;
        let authorized = match edits.get(path) {
            Some(hash) => {
                // Compare the exact local source, not a replay that includes upstream edits.
                file.range.kind == "unstaged"
                    && file.previous_path.is_none()
                    && snap.head_oid == snap.index_oid
                    && matches!(&snap.worktree_state, SubmitWorktreeEntryState::File {sha256, ..} if sha256 == hash)
                    && if review {
                        snap.submitted_state == snap.worktree_state
                    } else {
                        inspect_worktree_entry(&ctx.root, path).await? == snap.worktree_state
                    }
            }
            None => file.commit_token == selection.commit_token,
        };
        if !authorized
            || file.local_keep
            || ctx.local_keep_paths.contains(path)
            || file.range.kind != snap.range_kind
            || file.previous_path != snap.previous_path
            // A rename's old path immediately follows it and shares its commit token.
            || snap.previous_path.as_ref().is_some_and(|previous| {
                review || entries.next().is_none_or(|old| &old.path != previous)
            })
            || file.status == "U"
            || file.submodule == Some(true)
        {
            return Err(format!(
                "Selected source `{path}` changed or is outside the authorized scope. Preserve the draft and refresh."
            ));
        }
    }
    if ctx
        .coordinator
        .request_cancelled(&ctx.run_id, &ctx.request_id)
    {
        return Err("Action cancelled.".into());
    }
    let state = ctx
        .run_state
        .lock()
        .map_err(|_| "Action state unavailable")?;
    if !state.running()
        || state.submit_cleanup_started
        || tree.detached
        || tree.branch != state.branch
        || tree.head != state.initial_head
        || tree.git_metadata_id != state.git_metadata_id
        || state.action_edited_hashes != edits
    {
        return Err("Original checkout or action changed during transfer.".into());
    }
    Ok((
        tree.branch.clone(),
        tree.head.clone().ok_or("Missing original HEAD")?,
    ))
}
