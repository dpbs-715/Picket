//! Plan changes are allowed until there is a corresponding resource to protect.
//! Only structured checkpoints describe a promotion, never text in the button or follow-up.
use crate::actions::session_store::SubmitSessionLedger;
use serde_json::Value;

pub(super) fn check_checkpoint(
    ledger: &SubmitSessionLedger,
    args: &Value,
) -> Result<(), &'static str> {
    if let Some(group) = args.get("group")
        && let Some(id) = group["groupId"].as_str()
        && let Some(old) = ledger.groups.iter().find(|g| g.group_id == id.trim())
        && !old.commit_receipts.is_empty()
    {
        for (field, recorded) in [
            ("branch", &old.branch),
            ("remote", &old.remote),
            ("verifiedHeadSha", &old.verified_head_sha),
            ("issueNumber", &old.issue_number),
            ("prNumber", &old.pr_number),
        ] {
            if group[field]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .zip(recorded.as_deref())
                .is_some_and(|(new, prior)| new != prior)
            {
                return Err(
                    "The checkpoint would replace the identity of a committed group. Recheck the recorded branch, request and commit.",
                );
            }
        }
    }
    let promotion = ledger.promotion.as_ref();
    let first_started = promotion.is_some()
        || ledger.groups.iter().any(|g| {
            g.worktree_path.is_some()
                || g.pr_number.is_some()
                || g.pr_url.is_some()
                || g.verified_head_sha.is_some()
        });
    for (field, branch, planned, recorded, started) in [
        (
            "firstTarget",
            "sourceBranch",
            ledger.first_target.as_deref(),
            promotion.map(|p| p.source_branch.as_str()),
            first_started,
        ),
        (
            "finalTarget",
            "targetBranch",
            ledger.final_target.as_deref(),
            promotion.map(|p| p.target_branch.as_str()),
            promotion.is_some(),
        ),
    ] {
        let requested = args[field]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let target = requested.or(planned).or(recorded);
        let incoming = args["promotion"][branch]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if ((started || ledger.cleanup.is_some())
            && planned.zip(requested).is_some_and(|(a, b)| a != b))
            || target.zip(recorded).is_some_and(|(a, b)| a != b)
            || target.zip(incoming).is_some_and(|(a, b)| a != b)
        {
            return Err(
                "The checkpoint conflicts with an existing submission. Verify its branches before continuing.",
            );
        }
    }
    Ok(())
}
