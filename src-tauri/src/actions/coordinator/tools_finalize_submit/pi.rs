//! Preserve the existing `finalize_submit_cleanup` wire format for the bundled Agent.
use super::{
    ActionToolContext, BranchCleanup, BranchOutcome, CleanupOutcome, LocalCleanup, finalize_cleanup,
};
use crate::{actions::coordinator::tools_cli::cli_output_text, pi_runtime::PiToolExecutionResult};
use serde_json::{Value, json};

pub(in crate::actions::coordinator) async fn finalize_submit_cleanup(
    ctx: &ActionToolContext,
    call_id: &str,
    status_label: String,
) -> PiToolExecutionResult {
    match finalize_cleanup(ctx, call_id, status_label).await {
        Ok(result) => PiToolExecutionResult::success(tool_body(result).to_string()),
        Err(error) => error.into(),
    }
}

fn local_body(local: LocalCleanup) -> Value {
    match local {
        LocalCleanup::Kept => json!("kept"),
        LocalCleanup::AlreadyCleaned => json!("alreadyCleaned"),
        LocalCleanup::Cleaned(outcome) => json!(outcome),
    }
}

fn branch_body(result: BranchCleanup) -> Value {
    let mut entry =
        json!({"remote": result.remote, "branch": result.branch, "deleted": result.confirmed()});
    // The existing tool omits `error` for an absent ref and sends null for a successful push.
    match result.outcome {
        BranchOutcome::AlreadyAbsent => {}
        BranchOutcome::Deleted => entry["error"] = Value::Null,
        BranchOutcome::Rejected(out) => entry["error"] = Value::String(cli_output_text(&out)),
        BranchOutcome::Unconfirmed(reason) => entry["error"] = Value::String(reason),
    }
    entry
}

fn tool_body(result: CleanupOutcome) -> Value {
    match result {
        CleanupOutcome::Unavailable(reason) => json!({"available": false, "reason": reason}),
        CleanupOutcome::AlreadyHandled => json!({"available": true, "alreadyHandled": true}),
        CleanupOutcome::Cancelled { previously_cleaned } => json!({
            "available": true, "cancelled": true,
            "local": if previously_cleaned { "alreadyCleaned" } else { "kept" },
            "remote": "kept", "remoteResults": [],
        }),
        CleanupOutcome::LocalFailed(reason) => json!({
            "available": true, "localError": reason, "remote": "kept",
        }),
        CleanupOutcome::RemoteBlocked { local, reason } => json!({
            "available": true, "local": local_body(local), "remote": "kept", "remoteError": reason,
        }),
        CleanupOutcome::KeptRemote(local) => json!({
            "available": true, "cancelled": false, "local": local_body(local),
            "remote": "kept", "remoteResults": [],
        }),
        CleanupOutcome::RemoteAttempted { local, branches } => json!({
            "available": true, "cancelled": false, "local": local_body(local),
            "remote": "attempted", "remoteResults": branches.into_iter().map(branch_body).collect::<Vec<_>>(),
        }),
    }
}
