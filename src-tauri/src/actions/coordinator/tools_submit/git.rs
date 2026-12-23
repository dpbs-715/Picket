//! Accept familiar Git syntax without handing raw staging or commit flags to Git.
//! Only a transfer made by this run can identify an eligible isolated checkout.
use super::{ActionToolContext, PiToolExecutionResult, handle_worktree_commit, selection};
use crate::actions::submit_worktree::run_git_bytes;
use serde_json::json;
use std::path::Path;

pub(in crate::actions::coordinator) async fn isolated_git(
    ctx: &ActionToolContext,
    path: &Path,
    args: &[String],
) -> PiToolExecutionResult {
    let Some((command, args)) = args.split_first() else {
        return PiToolExecutionResult::error("Missing Git command.");
    };
    let Some((group, base)) = ctx.run_state.lock().ok().and_then(|state| {
        let group = state.submit_ledger.groups.iter().find(|g| {
            !g.worktree_removed && g.worktree_path.as_deref().map(Path::new) == Some(path)
        })?;
        let base = state.live_transfers.get(path)?;
        (!group.transferred_paths.is_empty() && group.review_base.is_none())
            .then(|| (group.clone(), base.clone()))
    }) else {
        return PiToolExecutionResult::error(
            "No active isolated transfer here. Use the scoped commit tool for the original checkout or an approved review fix.",
        );
    };
    if let Err(reason) = selection::verify_transferred_group(ctx, &group, &base, path).await {
        return PiToolExecutionResult::error(reason);
    }
    if command == "commit" {
        let [flag, message] = args else {
            return PiToolExecutionResult::error("Use commit -m <message> without extra flags.");
        };
        if !matches!(flag.as_str(), "-m" | "--message") || message.trim().is_empty() {
            return PiToolExecutionResult::error("Expected commit -m <message>.");
        }
        // The scoped commit tool commits the entire transfer. Never widen a partial `git add`.
        let Ok((true, status, _)) = run_git_bytes(
            path,
            &[
                "status",
                "--porcelain=v1",
                "-z",
                "--no-renames",
                "--untracked-files=all",
            ],
            false,
            true,
        )
        .await
        else {
            return PiToolExecutionResult::error("Cannot verify the isolated index.");
        };
        if status.is_empty()
            || status
                .split(|b| *b == 0)
                .filter(|r| !r.is_empty())
                .any(|r| {
                    r.get(1) != Some(&b' ')
                        || !matches!(r.first(), Some(b'A' | b'D' | b'M' | b'T'))
                        || !group
                            .transferred_paths
                            .iter()
                            .any(|p| Some(p.as_bytes()) == r.get(3..))
                })
        {
            return PiToolExecutionResult::error(
                "Stage the complete transferred group first. No additional paths or unstaged changes can be committed.",
            );
        }
        return handle_worktree_commit(
            ctx,
            &json!({"groupId":group.group_id, "worktreePath":path, "message":message}),
        )
        .await;
    }
    let paths = if args.first().is_some_and(|s| s == "--") {
        &args[1..]
    } else {
        args
    };
    if !matches!(command.as_str(), "add" | "stage")
        || paths.is_empty()
        || paths
            .iter()
            .any(|p| p.starts_with('-') || !group.transferred_paths.contains(p))
    {
        return PiToolExecutionResult::error(
            "Use add -- <exact transferred paths>. Do not include options, directories, or unselected files.",
        );
    }
    let mut add = vec!["add", "--"];
    add.extend(paths.iter().map(String::as_str));
    match run_git_bytes(path, &add, false, true).await {
        Ok((true, _, _)) => PiToolExecutionResult::success(
            json!({"staged": paths, "groupId":group.group_id}).to_string(),
        ),
        _ => PiToolExecutionResult::error(
            "Could not stage the isolated paths. Inspect git status before continuing.",
        ),
    }
}
