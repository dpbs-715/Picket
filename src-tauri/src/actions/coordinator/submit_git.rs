//! Route the Agent's ordinary Git syntax to the same checked writes as the submit
//! tools. Only an active submission can supply the scope for these operations.
use super::{
    context::ActionToolContext,
    tools_submit::{WorktreeRemoval, remove_submit_worktree},
};
use crate::{
    actions::policy::{has_flag, has_short_flag_char},
    pi_runtime::PiToolExecutionResult,
};
use std::path::Path;

pub(super) const KEEP_RECOVERY_EVIDENCE: &str = "Keep the submitted worktrees and branches until duplicate cleanup has been verified. Reconcile both targets and use finalize_submit_cleanup, or leave cleanup pending.";

pub(super) async fn route(
    ctx: &ActionToolContext,
    cwd: &Path,
    args: &[String],
    label: &str,
) -> Option<PiToolExecutionResult> {
    // The global options accepted by classify_git_command have no operands.
    let (cmd, rest) = args.split_at(args.iter().position(|a| !a.starts_with('-'))? + 1);
    let command = cmd.last()?.as_str();
    if command == "worktree"
        && let Some(result) = super::temporary::verification_request(ctx, cwd, rest, label).await
    {
        return Some(result);
    }
    let remove_tree = command == "worktree" && rest.first().is_some_and(|s| s == "remove");
    let delete_branch = command == "branch"
        && (has_flag(rest, "--delete")
            || has_short_flag_char(rest, 'd')
            || has_short_flag_char(rest, 'D'));
    let delete_remote = command == "push"
        && (has_flag(rest, "--delete")
            || has_short_flag_char(rest, 'd')
            || rest.iter().any(|arg| arg.starts_with(':')));
    if !(remove_tree || delete_branch || delete_remote || matches!(command, "merge" | "pull")) {
        return None;
    }
    let error = |reason: &str| Some(PiToolExecutionResult::error(reason));
    let ledger = {
        let Ok(state) = ctx.run_state.lock() else {
            return error("Action state is unavailable.");
        };
        if state.submit_ledger.needs_duplicate_cleanup()
            && (remove_tree || delete_branch || delete_remote)
        {
            return error(KEEP_RECOVERY_EVIDENCE);
        }
        if delete_remote
            || state.submit_ledger.groups.is_empty()
            || (!state.submit_cleanup_started && state.submit_ledger.cleanup.is_none())
        {
            return None;
        }
        state.submit_ledger.clone()
    };
    if command == "merge" || command == "pull" {
        if cwd != ctx.root {
            return None;
        }
        let [flag, tail @ ..] = rest else {
            return error("Specify the verified upstream for a fast-forward.");
        };
        let [target] = without_separator(tail) else {
            return error("Expected merge --ff-only <verified upstream>.");
        };
        if command != "merge" || flag != "--ff-only" {
            return error(
                "Use merge --ff-only <verified upstream> for a submission update; do not move drafts aside.",
            );
        }
        return Some(match ctx.request_fast_forward(target).await {
            Ok(receipt) => PiToolExecutionResult::success(receipt),
            Err(err) => err.into(),
        });
    }
    if !ledger.requires_promotion() {
        return None;
    }
    let [name] = without_separator(&rest[1..]) else {
        return error("Specify one submitted worktree path or branch at a time.");
    };
    if delete_branch && !matches!(rest[0].as_str(), "-d" | "--delete") {
        return error(
            "Only safe branch -d is supported for a submitted branch. Inspect its tip and merge status.",
        );
    }
    let mut groups = ledger.pending_local_cleanup.iter().filter(|(_, pending)| {
        if remove_tree {
            pending.worktree_path == *name
        } else {
            pending.branch == *name
        }
    });
    let Some((id, pending)) = groups.next() else {
        return error(
            "No matching pending local cleanup. Verify the worktree list, branch tip and previous results; never repeat a completed deletion.",
        );
    };
    if groups.next().is_some() {
        return error(
            "More than one group matches this request. Check the submission and worktree list.",
        );
    }
    let group = ledger.groups.iter().find(|g| g.group_id == *id);
    let Some(group) = group.filter(|g| remove_tree || g.worktree_removed) else {
        return error("Verify the group and remove its owned worktree before deleting the branch.");
    };
    let request = WorktreeRemoval {
        group_id: Some(id),
        worktree_path: Some(&pending.worktree_path),
        expected_head_sha: Some(&pending.head),
        delete_local_branch: delete_branch,
    };
    if remove_tree {
        return Some(
            match remove_submit_worktree(ctx, request, label.into()).await {
                Ok(result) => PiToolExecutionResult::success(serde_json::json!(result).to_string()),
                Err(err) => err.into(),
            },
        );
    }
    // A branch-only request must never attempt worktree removal a second time.
    let verified = match super::submit_local::prepare_removal(ctx, &ledger, group, &request).await {
        Ok(Some(verified)) => verified,
        Ok(None) => return error("The local cleanup no longer matches this branch."),
        Err(err) => return Some(err.into()),
    };
    let result = super::submit_local::finish_requested_branch(ctx, group, &verified).await;
    if let Err(err) = ctx.save_checkpoint().await {
        return Some(err.into());
    }
    Some(match result {
        Ok(note) => PiToolExecutionResult::success(note),
        Err(reason) => PiToolExecutionResult::error(reason),
    })
}

fn without_separator(args: &[String]) -> &[String] {
    match args {
        [separator, tail @ ..] if separator == "--" => tail,
        _ => args,
    }
}
