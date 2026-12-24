//! Recover cleanup evidence, never commit authority, across interrupted submissions.
use super::{
    ActionToolContext, SubmitGroupCheckpoint, SubmitSessionLedger, parse_worktree_list,
    session_store,
};
use crate::actions::{
    policy::is_40_hex_sha,
    submit_worktree::{isolated_submit_dir, run_git_bytes},
    types::StoredActionSession,
};
use std::path::Path;

fn incomplete(group: &SubmitGroupCheckpoint) -> bool {
    !group.worktree_removed
        && (group.worktree_path.is_none() || group.preflight_snapshots.is_empty())
}

fn matching_group(current: &SubmitGroupCheckpoint, old: &SubmitGroupCheckpoint) -> bool {
    !old.worktree_removed
        && old.has_complete_receipts()
        && (current.commit_receipts.is_empty() || current.commit_receipts == old.commit_receipts)
        && (current.review_base.is_none() || current.review_base == old.review_base)
        && old.worktree_path.is_some()
        && !old.preflight_snapshots.is_empty()
        && old.branch == current.branch
        && old.remote == current.remote
        && old.verified_head_sha == current.verified_head_sha
        && current
            .worktree_path
            .as_ref()
            .is_none_or(|p| Some(p) == old.worktree_path.as_ref())
        && (current.preflight_snapshots.is_empty()
            || current.preflight_snapshots == old.preflight_snapshots)
        && !current
            .pr_number
            .as_ref()
            .zip(old.pr_number.as_ref())
            .is_some_and(|(a, b)| a != b)
        && !current
            .issue_number
            .as_ref()
            .zip(old.issue_number.as_ref())
            .is_some_and(|(a, b)| a != b)
}

fn same_origin(session: &StoredActionSession, current: &StoredActionSession) -> bool {
    session.repository_id == current.repository_id
        && session.worktree_id == current.worktree_id
        && session.git_metadata_id == current.git_metadata_id
        && current.git_metadata_id.is_some()
        && session.profile == current.profile
        && session.action_id == current.action_id
        && session.branch == current.branch
        && session.action_prompt_hash == current.action_prompt_hash
        && session.submit_ledger.original_branch.as_ref() == Some(&current.branch)
        && session.submit_ledger.original_head == session.initial_head
        && session.initial_head.as_deref().is_some_and(is_40_hex_sha)
        && current.initial_head.as_deref().is_some_and(is_40_hex_sha)
        && !session
            .submit_ledger
            .first_target
            .as_ref()
            .zip(current.submit_ledger.first_target.as_ref())
            .is_some_and(|(a, b)| a != b)
        && !session
            .submit_ledger
            .final_target
            .as_ref()
            .zip(current.submit_ledger.final_target.as_ref())
            .is_some_and(|(a, b)| a != b)
}

// A newer checkout is safe only when it descends from the recorded checkout and
// every affected Git entry (including rename sources and modes) stayed identical.
async fn compatible_base(
    root: &Path,
    prior: &StoredActionSession,
    current: &StoredActionSession,
    group: &SubmitGroupCheckpoint,
) -> Result<bool, String> {
    let (Some(old), Some(new)) = (&prior.initial_head, &current.initial_head) else {
        return Ok(false);
    };
    if old == new {
        return Ok(true);
    }
    if !run_git_bytes(
        root,
        &["merge-base", "--is-ancestor", old, new],
        false,
        true,
    )
    .await?
    .0
    {
        return Ok(false);
    }
    let mut args = vec!["diff-tree", "--no-renames", "--quiet", "-r", old, new, "--"];
    for snap in super::history::all_snapshots(group) {
        args.push(snap.path.as_str());
        args.extend(snap.previous_path.as_deref());
    }
    Ok(run_git_bytes(root, &args, false, true).await?.0)
}

pub(in crate::actions::coordinator) async fn recover_cleanup_receipts(
    ctx: &ActionToolContext,
    ledger: SubmitSessionLedger,
) -> Result<SubmitSessionLedger, String> {
    if ledger.cleanup.is_some() || !ledger.groups.iter().any(incomplete) {
        return Ok(ledger);
    }
    let unavailable =
        || "Submission changed while checking historical cleanup evidence.".to_owned();
    let current = ctx
        .run_state
        .lock()
        .map_err(|_| unavailable())?
        .to_stored_session(&ctx.persist_meta());
    if current.submit_ledger != ledger
        || ledger
            .original_branch
            .as_ref()
            .is_some_and(|b| b != &current.branch)
        || ledger
            .original_head
            .as_ref()
            .is_some_and(|head| Some(head) != current.initial_head.as_ref())
    {
        return Err(unavailable());
    }
    let storage = ctx.storage_dir.clone();
    let history = tokio::task::spawn_blocking(move || session_store::load_all_sessions(&storage))
        .await
        .map_err(|_| "Cannot read submission history.")?;
    let history: Vec<_> = history
        .iter()
        .filter(|s| same_origin(s, &current))
        .collect();
    let worktrees = parse_worktree_list(&ctx.root, &[]).await?;
    let managed = isolated_submit_dir(&ctx.storage_dir, &ctx.target.repository_id)
        .canonicalize()
        .ok();
    let mut recovered = ledger.clone();
    let mut commits = Vec::new();
    for group in recovered.groups.iter_mut().filter(|g| incomplete(g)) {
        let (Some(branch), Some(sha), Some(_)) =
            (&group.branch, &group.verified_head_sha, &group.remote)
        else {
            return Err(format!(
                "Missing branch, remote or commit for group `{}`. Verify the submitted request before cleanup.",
                group.group_id
            ));
        };
        let mut matched = None;
        for prior in &history {
            let Some(commit) = prior
                .commits
                .iter()
                .find(|c| &c.branch == branch && &c.oid == sha)
            else {
                continue;
            };
            for old in prior
                .submit_ledger
                .groups
                .iter()
                .filter(|old| matching_group(group, old))
            {
                let Some(path) = old.worktree_path.as_deref().map(Path::new) else {
                    continue;
                };
                if managed.is_none()
                    || path.parent() != managed.as_deref()
                    || path.canonicalize().ok().as_deref() != Some(path)
                    || !worktrees.iter().any(|wt| {
                        !wt.is_original_checkout
                            && !wt.locked
                            && !wt.prunable
                            && Path::new(&wt.path) == path
                            && wt.branch == group.branch
                            && wt.head == group.verified_head_sha
                    })
                {
                    continue;
                }
                if !compatible_base(&ctx.root, prior, &current, old).await? {
                    continue;
                }
                if let Some((other, _)) = matched
                    && !matching_group(other, old)
                {
                    return Err(format!(
                        "Conflicting cleanup snapshots for `{branch}`. Keep the drafts and inspect the submission history."
                    ));
                }
                matched = Some((old, commit));
            }
        }
        let Some((proof, commit)) = matched else {
            return Err(format!(
                "Missing verified worktree ownership or original file snapshots for `{branch}` at `{sha}`. Check the original submission and live worktree; nothing was cleaned."
            ));
        };
        if super::history::all_snapshots(proof).any(|s| {
            !current
                .frozen_files
                .iter()
                .any(|file| file.path == s.path || file.previous_path.as_ref() == Some(&s.path))
        }) {
            return Err(format!(
                "The recovered files for `{branch}` are not all in the current selection. Preserve the drafts."
            ));
        }
        group.worktree_path.clone_from(&proof.worktree_path);
        group
            .preflight_snapshots
            .clone_from(&proof.preflight_snapshots);
        group.commit_receipts.clone_from(&proof.commit_receipts);
        group.review_base.clone_from(&proof.review_base);
        group.transferred_paths.clear();
        commits.push(commit.clone());
    }
    recovered.original_branch = Some(current.branch);
    recovered.original_head = current.initial_head;
    if ctx
        .coordinator
        .request_cancelled(&ctx.run_id, &ctx.request_id)
    {
        return Err(unavailable());
    }
    let mut state = ctx.run_state.lock().map_err(|_| unavailable())?;
    if !state.running() || state.submit_cleanup_started || state.submit_ledger != ledger {
        return Err(unavailable());
    }
    for commit in commits {
        if !state
            .commits
            .iter()
            .any(|c| c.oid == commit.oid && c.branch == commit.branch)
        {
            state.commits.push(commit);
        }
    }
    state.submit_ledger.clone_from(&recovered);
    Ok(recovered)
}
