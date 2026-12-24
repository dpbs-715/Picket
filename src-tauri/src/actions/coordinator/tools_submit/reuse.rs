//! Reusing a worktree proves its identity, not permission to reuse a previous selection.
use super::{ActionToolContext, SubmitGroupCheckpoint, parse_worktree_list, session_store};
use crate::{
    actions::{
        policy::is_40_hex_sha,
        session_store::{SubmitCommitReceipt, SubmitReviewBase},
        submit_worktree::{CreatedSubmitWorktree, ReviewTransfer, verify_review_worktree},
    },
    repository::types::Change,
};
use serde_json::Value;
use std::path::Path;

pub(super) async fn reuse_checked_out_branch(
    ctx: &ActionToolContext,
    args: &Value,
    group_id: &str,
    branch: &str,
    selected: &[Change],
) -> Result<Option<(CreatedSubmitWorktree, Vec<SubmitCommitReceipt>)>, String> {
    let requested = args.get("worktreePath").and_then(Value::as_str);
    let expected = args.get("expectedHeadSha").and_then(Value::as_str);
    let entries = parse_worktree_list(&ctx.root, &[]).await?;
    let mut matching = entries
        .iter()
        .filter(|entry| entry.branch.as_deref() == Some(branch));
    let Some(entry) = matching.next() else {
        if requested.is_some() || expected.is_some() {
            return Err("The reviewed worktree is no longer checked out. List worktrees and recheck the MR before continuing.".into());
        }
        return Ok(None);
    };
    if matches!(branch, "HEAD" | "main" | "master")
        || branch.starts_with('-')
        || matching.next().is_some()
        || requested.is_some_and(|p| p != entry.path)
        || entry.is_original_checkout
        || entry.locked
        || entry.prunable
    {
        return Err("Cannot uniquely identify an unlocked isolated development worktree. Keep both checkouts unchanged.".into());
    }
    let path = Path::new(&entry.path);
    let (owner, recorded) = session_store::find_owned_worktree_group(
        &ctx.storage_dir,
        &ctx.target.repository_id,
        path,
    )
    .ok_or("This branch is in a worktree not owned by Picket. Do not copy or move files there.")?;
    let current = {
        let state = ctx
            .run_state
            .lock()
            .map_err(|_| "Action state unavailable")?;
        if owner.worktree_id != ctx.target.worktree_id
            || owner.git_metadata_id != state.git_metadata_id
            || owner.action_id != ctx.action_id
            || owner.action_prompt_hash != ctx.expected_hash
            || owner.branch != state.branch
            || owner.initial_head != state.initial_head
        {
            return Err("The recorded submit worktree belongs to another action or checkout revision. Preserve it and recheck the submission.".into());
        }
        state
            .submit_ledger
            .groups
            .iter()
            .find(|g| g.group_id == group_id)
            .cloned()
    };
    let head = expected.or_else(|| current.as_ref()?.verified_head_sha.as_deref())
        .filter(|sha| is_40_hex_sha(sha))
        .ok_or("List worktrees and pass the full reviewed PR/MR expectedHeadSha to create. Do not copy or move files manually.")?;
    if recorded.worktree_removed
        || recorded.worktree_path.as_deref() != Some(&entry.path)
        || recorded.group_id != group_id
        || recorded.branch.as_deref() != Some(branch)
        || recorded.verified_head_sha.as_deref() != Some(head)
        || entry.head.as_deref() != Some(head)
        || current.as_ref().is_some_and(|g| {
            g.worktree_removed
                || g.branch.as_deref().is_some_and(|b| b != branch)
                || g.worktree_path.as_ref().is_some_and(|p| p != &entry.path)
                || (!g.commit_receipts.is_empty() && g.commit_receipts != recorded.commit_receipts)
                || g.verified_head_sha
                    .as_deref()
                    .is_some_and(|sha| sha != head)
                || g.remote
                    .as_ref()
                    .zip(recorded.remote.as_ref())
                    .is_some_and(|(a, b)| a != b)
                || g.pr_number
                    .as_ref()
                    .zip(recorded.pr_number.as_ref())
                    .is_some_and(|(a, b)| a != b)
        })
    {
        return Err("Worktree owner, group, branch or reviewed HEAD changed. Recheck the request and do not copy or move files.".into());
    }
    let base = SubmitReviewBase {
        branch: branch.to_owned(),
        head: head.to_owned(),
    };
    let transfer = ReviewTransfer::prepare(&ctx.root, selected).await?;
    let (original_branch, original_head) =
        super::selection::check_selected_sources(ctx, &transfer.snapshots, true).await?;
    let diff_stat = transfer.apply(&ctx.root, path, &base).await?;
    Ok(Some((
        CreatedSubmitWorktree {
            group_id: group_id.to_owned(),
            worktree_path: entry.path.clone(),
            branch: base.branch,
            base_ref: current
                .and_then(|g| g.base_ref)
                .or(recorded.base_ref)
                .unwrap_or_else(|| base.head.clone()),
            base_sha: base.head,
            original_branch,
            original_head,
            transferred_paths: transfer
                .snapshots
                .iter()
                .map(|snap| snap.path.clone())
                .collect(),
            preflight_snapshots: transfer.snapshots,
            diff_stat,
        },
        recorded.commit_receipts,
    )))
}

pub(super) async fn verify_review_commit(
    ctx: &ActionToolContext,
    group: &SubmitGroupCheckpoint,
    path: &Path,
) -> Result<(), String> {
    let Some(base) = &group.review_base else {
        return Ok(());
    };
    if group.branch.as_ref() != Some(&base.branch)
        || group.verified_head_sha.as_ref() != Some(&base.head)
        || !group
            .transferred_paths
            .iter()
            .eq(group.preflight_snapshots.iter().map(|s| &s.path))
    {
        return Err(
            "Review transfer changed or was already committed. Check live history before retrying."
                .into(),
        );
    }
    super::selection::check_selected_sources(ctx, &group.preflight_snapshots, true).await?;
    verify_review_worktree(&ctx.root, path, base, &group.preflight_snapshots, false).await?;
    Ok(())
}
