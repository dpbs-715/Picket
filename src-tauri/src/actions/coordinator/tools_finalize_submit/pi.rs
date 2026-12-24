//! Preserve the existing `finalize_submit_cleanup` wire format for the bundled Agent.
use super::{
    ActionToolContext, BranchCleanup, BranchOutcome, CleanupOutcome, LocalCleanup, finalize_cleanup,
};
use crate::pi_runtime::PiToolExecutionResult;
use serde_json::{Value, json};

pub(in crate::actions::coordinator) async fn finalize_submit_cleanup(
    ctx: &ActionToolContext,
    call_id: &str,
    status_label: String,
) -> PiToolExecutionResult {
    match finalize_cleanup(ctx, call_id, status_label).await {
        Ok(result) => {
            let mut body = tool_body(ctx, result);
            if let Some(reference) = ctx.fast_forward_ref() {
                body["fastForwardRef"] = json!(reference);
            }
            // Keep the structured reply for the Agent even when no work was possible.
            let pending = body["available"] == false
                || body.get("localError").is_some()
                || body.get("remoteError").is_some()
                || body["remoteResults"]
                    .as_array()
                    .is_some_and(|items| items.iter().any(|item| item["deleted"] != true));
            let mut reply = PiToolExecutionResult::success(body.to_string());
            if pending {
                reply.details = Some(json!({"cleanupPending":true}));
            } else if body["remote"] == "attempted" {
                reply.details = Some(json!({"savedSubmitMilestone":"promoted-cleanup"}));
            }
            reply
        }
        Err(error) => error.into(),
    }
}

fn local_body(local: LocalCleanup) -> Value {
    match local {
        LocalCleanup::AlreadyCleaned => json!("alreadyCleaned"),
        LocalCleanup::Cleaned(outcome) => json!(outcome),
    }
}

fn branch_body(ctx: &ActionToolContext, result: BranchCleanup) -> Value {
    let mut entry =
        json!({"remote": result.remote, "branch": result.branch, "deleted": result.confirmed()});
    // The existing tool omits `error` for an absent ref and sends null for a successful push.
    match result.outcome {
        BranchOutcome::AlreadyAbsent => {}
        BranchOutcome::Deleted => entry["error"] = Value::Null,
        BranchOutcome::Rejected(out) => {
            entry["error"] = Value::String(ctx.outputs().preview(&out, None).cli_text(&out, None))
        }
        BranchOutcome::Unconfirmed(reason) => entry["error"] = Value::String(reason),
    }
    entry
}

fn tool_body(ctx: &ActionToolContext, result: CleanupOutcome) -> Value {
    match result {
        CleanupOutcome::Unavailable(reason) => json!({"available": false, "reason": reason}),
        CleanupOutcome::AlreadyHandled => json!({"available": true, "alreadyHandled": true}),
        CleanupOutcome::LocalFailed(reason) => json!({
            "available": true, "localError": reason, "remote": "kept",
        }),
        CleanupOutcome::RemoteBlocked { local, reason } => json!({
            "available": true, "local": local_body(local), "remote": "kept", "remoteError": reason,
        }),
        CleanupOutcome::RemoteAttempted { local, branches } => json!({
            "available": true, "cancelled": false, "local": local_body(local),
            "remote": "attempted", "remoteResults": branches.into_iter().map(|branch| branch_body(ctx, branch)).collect::<Vec<_>>(),
        }),
    }
}
