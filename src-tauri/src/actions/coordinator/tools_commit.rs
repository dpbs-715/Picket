//! Select the authorized commit policy before parsing any plan. Recovery
//! resumes the same sequential executor as an uninterrupted C-Push.
mod cpush;
mod custom;
mod planned;

use super::context::ActionToolContext;
use crate::{actions::profile::CommitCoveragePolicy, pi_runtime::PiToolExecutionResult};
use serde_json::Value;

fn string_list(field: Option<&Value>) -> Vec<String> {
    field
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect()
}

pub(super) async fn handle_commit_exact_scope(
    ctx: &ActionToolContext,
    call_id: &str,
    args: &Value,
) -> PiToolExecutionResult {
    match ctx.profile.commit_coverage {
        CommitCoveragePolicy::ExactAllSelected => cpush::commit(ctx, call_id, args).await,
        CommitCoveragePolicy::SubsetOrEdited => custom::commit(ctx, call_id, args).await,
    }
}
