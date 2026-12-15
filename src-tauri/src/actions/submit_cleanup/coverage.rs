//! Find a live remote tree against which the cleanup engine can verify each submitted path.

use crate::actions::{session_store::SubmitGroupCheckpoint, submit_worktree::run_git_bytes};
use serde::Serialize;
use std::path::Path;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct VerifiedGroupProof {
    group_id: String,
    branch: String,
    remote: String,
    pr_url: String,
    /// The branch whose live tree was inspected (may differ from the submitted branch).
    proof_branch: String,
    pub(super) remote_tip_sha: String,
}

pub(super) struct MergedTargetProof {
    pub(super) submitted_sha: String,
    pub(super) tip_sha: String,
}

impl VerifiedGroupProof {
    pub(super) fn covers_submission(&self, merged: &MergedTargetProof) -> bool {
        if self.proof_branch == self.branch {
            self.remote_tip_sha == merged.submitted_sha
        } else {
            self.remote_tip_sha == merged.tip_sha
        }
    }

    pub(super) async fn merged_target(
        &self,
        root: &Path,
        group: &SubmitGroupCheckpoint,
        target: &str,
    ) -> Result<MergedTargetProof, String> {
        let known_tip = (self.proof_branch == target).then_some(self.remote_tip_sha.as_str());
        merged_target_proof(root, group, &self.remote, &self.branch, target, known_tip).await
    }
}

fn is_sha(value: &str) -> bool {
    value.len() == 40 && value.bytes().all(|b| b.is_ascii_hexdigit())
}

async fn live_tip(root: &Path, remote: &str, branch: &str) -> Result<Option<String>, String> {
    let refname = format!("refs/heads/{branch}");
    let (valid, _, _) = run_git_bytes(root, &["check-ref-format", &refname], false, true).await?;
    if !valid {
        return Err("Invalid recorded branch for duplicate cleanup.".into());
    }
    let (ok, out, err) = run_git_bytes(
        root,
        &["ls-remote", "--heads", "--", remote, &refname],
        true,
        true,
    )
    .await?;
    if !ok {
        return Err(format!(
            "Could not verify remote tip for `{remote}/{branch}`: {err}"
        ));
    }
    if out.is_empty() {
        return Ok(None); // Only an exact, successful empty lookup permits merged-target recovery.
    }
    let listing = std::str::from_utf8(&out).map_err(|_| "Invalid remote tip response")?;
    let sha = listing
        .trim_end_matches('\n')
        .split_once('\t')
        .filter(|(oid, name)| is_sha(oid) && *name == refname)
        .map(|(oid, _)| oid)
        .ok_or("Unexpected remote ref returned for duplicate cleanup")?;
    let spec = format!("{sha}^{{commit}}");
    let check = ["cat-file", "-e", &spec];
    if !run_git_bytes(root, &check, false, true).await?.0 {
        let (ok, _, err) = run_git_bytes(
            root,
            &[
                "fetch",
                "--no-tags",
                "--no-write-fetch-head",
                "--",
                remote,
                &refname,
            ],
            true,
            true,
        )
        .await?;
        if !ok || !run_git_bytes(root, &check, false, true).await?.0 {
            return Err(format!(
                "Could not read verified commit of `{remote}/{branch}`: {err}"
            ));
        }
    }
    Ok(Some(sha.to_owned()))
}

async fn merged_target_proof(
    root: &Path,
    group: &SubmitGroupCheckpoint,
    remote: &str,
    branch: &str,
    target: &str,
    known_tip: Option<&str>,
) -> Result<MergedTargetProof, String> {
    if target.is_empty() || target == branch {
        return Err("No distinct first merge target was recorded.".into());
    }
    let base = format!("{remote}/{target}");
    if !group
        .pr_state
        .as_deref()
        .is_some_and(|s| s.eq_ignore_ascii_case("merged"))
        || group.remote.is_none()
        || !group
            .base_ref
            .as_deref()
            .is_some_and(|r| r.strip_prefix("refs/remotes/").unwrap_or(r) == base)
    {
        return Err(
            "The recorded merged request, remote and worktree base must agree on the first target."
                .into(),
        );
    }
    let submitted = group
        .verified_head_sha
        .as_deref()
        .filter(|s| is_sha(s))
        .ok_or("No valid submitted commit was recorded.")?;
    let tip_sha = match known_tip {
        Some(sha) => sha.to_owned(),
        None => live_tip(root, remote, target)
            .await?
            .ok_or_else(|| format!("The first target `{base}` was not found on the remote."))?,
    };
    if !run_git_bytes(
        root,
        &["merge-base", "--is-ancestor", submitted, &tip_sha],
        false,
        true,
    )
    .await?
    .0
    {
        return Err(format!(
            "Cannot verify that `{base}` contains submitted commit {submitted} (history may have been squashed or rebased)."
        ));
    }
    Ok(MergedTargetProof {
        submitted_sha: submitted.to_owned(),
        tip_sha,
    })
}

pub(super) async fn resolve_group_proof(
    root: &Path,
    group: &SubmitGroupCheckpoint,
    first_target: Option<&str>,
) -> Result<VerifiedGroupProof, String> {
    let pr_url = group
        .pr_url
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| {
            format!(
                "Group `{}` has no recorded PR/MR URL for cleanup.",
                group.group_id
            )
        })?;
    let branch = group
        .branch
        .as_deref()
        .filter(|s| !s.is_empty())
        .ok_or("Missing submitted branch for cleanup")?;
    let remote = group.remote.as_deref().unwrap_or("origin");
    let (ok, names, _) = run_git_bytes(root, &["remote"], false, true).await?;
    if !ok
        || remote.starts_with('-')
        || !String::from_utf8_lossy(&names)
            .lines()
            .any(|name| name == remote)
    {
        return Err("Cleanup requires a named remote configured in this repository.".into());
    }
    let (proof_branch, tip) = if let Some(sha) = live_tip(root, remote, branch).await? {
        (branch, sha)
    } else {
        let retained = |reason: &str| {
            format!(
                "Submitted branch `{remote}/{branch}` is gone. {reason} Local changes retained."
            )
        };
        let target = first_target.unwrap_or_default();
        let proof = merged_target_proof(root, group, remote, branch, target, None)
            .await
            .map_err(|reason| retained(&reason))?;
        (target, proof.tip_sha)
    };
    Ok(VerifiedGroupProof {
        group_id: group.group_id.clone(),
        branch: branch.into(),
        remote: remote.into(),
        pr_url: pr_url.into(),
        proof_branch: proof_branch.into(),
        remote_tip_sha: tip,
    })
}
