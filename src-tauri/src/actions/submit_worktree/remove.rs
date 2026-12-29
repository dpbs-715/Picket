mod status;

use super::{
    inspect::run_git_bytes,
    outputs::{Owner, TemporaryWorktree},
};
use crate::actions::{
    cli_env::redact_sensitive_cli_output,
    policy::is_40_hex_sha,
    session_store::{PendingLocalCleanup, SubmitGroupCheckpoint},
};
use crate::i18n::LanguageKind;
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedWorktreeEntry {
    pub path: String,
    pub head: Option<String>,
    pub branch: Option<String>,
    pub locked: bool,
    pub prunable: bool,
    pub is_original_checkout: bool,
    pub owned_by_picket_submit: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
}

pub async fn parse_worktree_list(
    original_root: &Path,
    recorded_groups: &[SubmitGroupCheckpoint],
) -> Result<Vec<ParsedWorktreeEntry>, String> {
    let (ok, stdout, stderr) = run_git_bytes(
        original_root,
        &["worktree", "list", "--porcelain"],
        false,
        true,
    )
    .await?;
    if !ok {
        return Err(format!("Failed to list Git worktrees: {stderr}"));
    }
    let canon_original =
        fs::canonicalize(original_root).unwrap_or_else(|_| original_root.to_path_buf());
    let text = String::from_utf8_lossy(&stdout);
    let mut entries = Vec::new();
    let mut cur_path: Option<String> = None;
    let mut cur_head: Option<String> = None;
    let mut cur_branch: Option<String> = None;
    let mut cur_locked = false;
    let mut cur_prunable = false;

    let flush = |entries: &mut Vec<ParsedWorktreeEntry>,
                 path_opt: &mut Option<String>,
                 head_opt: &mut Option<String>,
                 branch_opt: &mut Option<String>,
                 locked: &mut bool,
                 prunable: &mut bool| {
        if let Some(p) = path_opt.take() {
            let pb = PathBuf::from(&p);
            let canon = fs::canonicalize(&pb).unwrap_or(pb);
            let matched_group = recorded_groups.iter().find(|g| {
                g.worktree_path.as_deref().is_some_and(|gp| {
                    let gpb = PathBuf::from(gp);
                    fs::canonicalize(&gpb).unwrap_or(gpb) == canon
                })
            });
            entries.push(ParsedWorktreeEntry {
                path: canon.to_string_lossy().into_owned(),
                head: head_opt.take(),
                branch: branch_opt.take(),
                locked: *locked,
                prunable: *prunable,
                is_original_checkout: canon == canon_original,
                owned_by_picket_submit: matched_group.is_some(),
                group_id: matched_group.map(|g| g.group_id.clone()),
            });
            *locked = false;
            *prunable = false;
        }
    };

    for line in text.lines() {
        if line.trim().is_empty() {
            flush(
                &mut entries,
                &mut cur_path,
                &mut cur_head,
                &mut cur_branch,
                &mut cur_locked,
                &mut cur_prunable,
            );
            continue;
        }
        if let Some(p) = line.strip_prefix("worktree ") {
            cur_path = Some(p.trim().to_owned());
        } else if let Some(h) = line.strip_prefix("HEAD ") {
            cur_head = Some(h.trim().to_owned());
        } else if let Some(b) = line.strip_prefix("branch ") {
            let trimmed = b.trim();
            cur_branch = Some(
                trimmed
                    .strip_prefix("refs/heads/")
                    .unwrap_or(trimmed)
                    .to_owned(),
            );
        } else if line == "locked" || line.starts_with("locked ") {
            cur_locked = true;
        } else if line == "prunable" || line.starts_with("prunable ") {
            cur_prunable = true;
        }
    }
    flush(
        &mut entries,
        &mut cur_path,
        &mut cur_head,
        &mut cur_branch,
        &mut cur_locked,
        &mut cur_prunable,
    );
    Ok(entries)
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoveSubmitWorktreeResult {
    pub worktree_path: String,
    pub removed: bool,
    pub already_absent: bool,
    pub branch_deleted: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub branch_note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_backup_dir: Option<PathBuf>,
}

pub(crate) struct RemovalCheck<'a> {
    pub promotion: Option<&'a PendingLocalCleanup>,
    pub evidence: Option<&'a TemporaryWorktree>,
    pub run_id: &'a str,
    pub storage_dir: &'a Path,
    pub keep: &'a std::collections::HashSet<String>,
    pub locale: LanguageKind,
    pub active: &'a (dyn Fn() -> bool + Sync),
}

/// Only host-verified promotions can opt into removal with ignored outputs.
/// Removal stays non-force and is checked against Git and the filesystem.
pub async fn remove_verified_submit_worktree(
    original_root: &Path,
    recorded_group: &SubmitGroupCheckpoint,
    expected_head_sha: Option<&str>,
    delete_local_branch: bool,
    check: Option<&RemovalCheck<'_>>,
) -> Result<RemoveSubmitWorktreeResult, String> {
    let Some(ref raw_wt_path) = recorded_group.worktree_path else {
        return Err("No isolated submit worktree path is recorded for this group.".into());
    };
    let wt_path = PathBuf::from(raw_wt_path);
    let canon_original =
        fs::canonicalize(original_root).unwrap_or_else(|_| original_root.to_path_buf());
    let canon_target = fs::canonicalize(&wt_path).unwrap_or_else(|_| wt_path.clone());
    if canon_target == canon_original {
        return Err(
            "Refused to remove the original user checkout; only temporary Picket submit worktrees can be removed."
                .into(),
        );
    }

    let list = parse_worktree_list(original_root, std::slice::from_ref(recorded_group)).await?;
    let matched = list
        .iter()
        .find(|entry| Path::new(&entry.path) == canon_target);

    if matched.is_none() && !wt_path.try_exists().map_err(|e| e.to_string())? {
        let (branch_deleted, branch_note) = if delete_local_branch {
            try_safe_delete_local_branch(original_root, recorded_group, expected_head_sha, None)
                .await
        } else {
            (false, None)
        };
        return Ok(RemoveSubmitWorktreeResult {
            worktree_path: canon_target.to_string_lossy().into_owned(),
            removed: false,
            already_absent: true,
            output_backup_dir: None,
            branch_deleted,
            branch_note,
        });
    }

    let Some(entry) = matched else {
        return Err(format!(
            "Directory `{}` exists on disk but is not a registered Git worktree; keeping it in place.",
            canon_target.display()
        ));
    };
    if entry.locked || entry.prunable {
        return Err(format!(
            "Worktree `{}` is locked or prunable; keeping it in place.",
            entry.path
        ));
    }
    if let Some(ref expected_branch) = recorded_group.branch
        && entry.branch.as_deref() != Some(expected_branch.as_str())
    {
        return Err(format!(
            "Worktree `{}` is currently on branch {:?} instead of recorded branch `{expected_branch}`; keeping it in place.",
            entry.path, entry.branch
        ));
    }
    let verified_sha = expected_head_sha.or(recorded_group.verified_head_sha.as_deref());
    if let Some(expected_sha) = verified_sha
        && entry.head.as_deref() != Some(expected_sha)
    {
        return Err(format!(
            "Worktree `{}` HEAD {:?} does not match verified revision `{expected_sha}`; keeping it in place.",
            entry.path, entry.head
        ));
    }

    let promotion = check.and_then(|c| c.promotion);
    let changed = promotion.is_some_and(|proof| {
        Path::new(&proof.worktree_path) != canon_target
            || entry.branch.as_ref() != Some(&proof.branch)
            || entry.head.as_ref() != Some(&proof.head)
    });
    let wrong_owner = check.and_then(|c| c.evidence).is_some_and(|tree| {
        !matches!(&tree.owner, Owner::Submit { group, branch } if group == &recorded_group.group_id && Some(branch) == entry.branch.as_ref())
    });
    if changed || wrong_owner {
        return Err("The submission no longer matches the recorded checkout.".into());
    }
    let mut result = remove_registered(&canon_original, entry, check, promotion.is_some()).await?;
    if delete_local_branch {
        (result.branch_deleted, result.branch_note) =
            try_safe_delete_local_branch(original_root, recorded_group, verified_sha, None).await;
    }
    Ok(result)
}

pub(crate) async fn remove_verification_tree(
    original_root: &Path,
    root: &Path,
    check: &RemovalCheck<'_>,
) -> Result<RemoveSubmitWorktreeResult, String> {
    let Some(Owner::Verification { head }) = check.evidence.map(|tree| &tree.owner) else {
        return Err("No verification checkout was recorded for this action.".into());
    };
    let entry = verification_entry(original_root, root, head).await?;
    remove_registered(original_root, &entry, Some(check), true).await
}

pub(crate) async fn verification_entry(
    original_root: &Path,
    root: &Path,
    head: &str,
) -> Result<ParsedWorktreeEntry, String> {
    let entries = parse_worktree_list(original_root, &[]).await?;
    entries.into_iter().find(|e| {
        Path::new(&e.path) == root && !e.is_original_checkout && !e.locked && !e.prunable
            && e.branch.is_none() && e.head.as_deref() == Some(head)
    }).ok_or_else(|| "Verification checkout is missing, locked or changed. Keep it and inspect the worktree list.".into())
}

async fn remove_registered(
    original_root: &Path,
    entry: &ParsedWorktreeEntry,
    check: Option<&RemovalCheck<'_>>,
    allow_outputs: bool,
) -> Result<RemoveSubmitWorktreeResult, String> {
    let canon_target = Path::new(&entry.path);
    let current = || {
        check.is_none_or(|c| {
            (c.active)()
                && c.evidence
                    .is_none_or(|tree| tree.matches(canon_target, c.run_id))
        })
    };
    if !current() {
        return Err("Cleanup stopped: action or worktree identity changed.".into());
    }
    super::inspect::ensure_same_repository(original_root, canon_target).await?;
    super::inspect::ensure_no_git_operation(canon_target).await?;
    let paths = status::inspect(canon_target, check, allow_outputs).await?;
    let output_backup_dir = if paths.is_empty() {
        None
    } else {
        let check = check.ok_or("No output backup authorization.")?;
        let tree = check.evidence.ok_or("Missing output evidence.")?;
        let dir = tree
            .backup(check.storage_dir, canon_target, &paths)
            .map_err(|e| format!("Output backup failed; kept worktree: {e}"))?;
        if status::inspect(canon_target, Some(check), allow_outputs).await? != paths {
            return Err("Worktree changed during backup; kept it in place.".into());
        }
        Some(dir)
    };
    // Recheck identity, branch, revision, operations and cancellation after potentially slow I/O.
    super::inspect::ensure_no_git_operation(canon_target).await?;
    if !parse_worktree_list(original_root, &[])
        .await?
        .iter()
        .any(|e| {
            e.path == entry.path
                && e.branch == entry.branch
                && e.head == entry.head
                && !e.locked
                && !e.prunable
                && !e.is_original_checkout
        })
        || !current()
    {
        return Err("Cleanup stopped: action or worktree identity changed.".into());
    }
    let target_str = entry.path.clone();
    let (ok_rm, _, err_rm) = run_git_bytes(
        original_root,
        &["worktree", "remove", "--", &target_str],
        false,
        true,
    )
    .await?;
    if !ok_rm {
        return Err(format!(
            "Git refused non-force `git worktree remove` for `{target_str}`: {err_rm}"
        ));
    }

    // Recheck worktree list & filesystem path after removal.
    let list_after = parse_worktree_list(original_root, &[]).await?;
    if list_after
        .iter()
        .any(|item| Path::new(&item.path) == canon_target)
        || canon_target.try_exists().map_err(|e| e.to_string())?
    {
        return Err(format!(
            "Worktree `{target_str}` still appears present after `git worktree remove`."
        ));
    }

    Ok(RemoveSubmitWorktreeResult {
        worktree_path: target_str,
        removed: true,
        already_absent: false,
        branch_deleted: false,
        branch_note: None,
        output_backup_dir,
    })
}

pub(crate) async fn local_branch_tip(root: &Path, branch: &str) -> Result<Option<String>, String> {
    let name = format!("refs/heads/{branch}");
    let (ok, out, err) = run_git_bytes(
        root,
        &[
            "for-each-ref",
            "--format=%(refname)%09%(objectname)%09%(symref)",
            "--",
            &name,
        ],
        false,
        true,
    )
    .await?;
    if ok && out.is_empty() && err.is_empty() {
        return Ok(None);
    }
    if ok
        && err.is_empty()
        && let Ok(line) = std::str::from_utf8(&out)
        && let Some(tip) = line
            .strip_prefix(&format!("{name}\t"))
            .and_then(|s| s.strip_suffix("\t\n"))
        && is_40_hex_sha(tip)
    {
        return Ok(Some(tip.to_owned()));
    }
    Err(format!("Could not verify local branch `{branch}`."))
}

pub(crate) async fn try_safe_delete_local_branch(
    original_root: &Path,
    group: &SubmitGroupCheckpoint,
    expected_head_sha: Option<&str>,
    verified_promotion: Option<&PendingLocalCleanup>,
) -> (bool, Option<String>) {
    let Some(branch) = group
        .branch
        .as_deref()
        .map(str::trim)
        .filter(|b| !b.is_empty())
    else {
        return (false, None);
    };
    if matches!(branch, "main" | "master" | "HEAD") {
        return (false, Some(format!("Kept protected branch `{branch}`.")));
    }
    let tip = match local_branch_tip(original_root, branch).await {
        Ok(None) => return (false, None),
        Ok(Some(tip)) => tip,
        Err(reason) => return (false, Some(reason)),
    };
    if expected_head_sha
        .or(group.verified_head_sha.as_deref())
        .is_some_and(|sha| sha != tip)
    {
        return (
            false,
            Some(format!(
                "Kept local branch `{branch}` because its tip changed."
            )),
        );
    }
    // Safe merged-only delete (`-d`, NEVER `-D`):
    let refusal = match run_git_bytes(original_root, &["branch", "-d", "--", branch], false, true)
        .await
    {
        Ok((true, _, _)) => None,
        Ok((false, _, err)) => (!delete_using_verified_merge_target(
            original_root,
            group,
            branch,
            &tip,
            verified_promotion,
        )
        .await)
            .then(|| {
                let detail: String = err
                    .lines()
                    .next()
                    .unwrap_or_default()
                    .chars()
                    .take(350)
                    .collect();
                format!(
                    "Kept local branch `{branch}` because safe `git branch -d` refused removal. {}",
                    redact_sensitive_cli_output(&detail)
                )
            }),
        Err(err) => Some(err),
    };
    match local_branch_tip(original_root, branch).await {
        Ok(None) => (true, None),
        Ok(Some(_)) => (
            false,
            refusal.or_else(|| Some(format!("Local branch `{branch}` is still present."))),
        ),
        Err(reason) => (false, Some(reason)),
    }
}

async fn delete_using_verified_merge_target(
    root: &Path,
    group: &SubmitGroupCheckpoint,
    branch: &str,
    verified_tip: &str,
    verified_promotion: Option<&PendingLocalCleanup>,
) -> bool {
    let (Some(remote), Some(base)) = (group.remote.as_deref(), group.base_ref.as_deref()) else {
        return false;
    };
    let base = base.strip_prefix("refs/remotes/").unwrap_or(base);
    let Some(target) = verified_promotion
        .map(|proof| proof.source.as_str())
        .or_else(|| {
            base.strip_prefix(remote)
                .and_then(|base| base.strip_prefix('/'))
        })
    else {
        return false;
    };
    if !group.matches_merge_target(remote, target)
        || target == branch
        || group.pr_state.as_deref() != Some("merged")
        || !group.issue_closed
        || !is_40_hex_sha(verified_tip)
        || group.verified_head_sha.as_deref() != Some(verified_tip)
    {
        return false;
    }

    // A resumed promotion may have a verified final target but no new grant to
    // fast-forward the original checkout. Git still has to prove containment.
    let target_ref = match verified_promotion {
        Some(proof)
            if proof.source == target
                && proof.remote == remote
                && proof.branch == branch
                && proof.head == verified_tip
                && proof.target != branch =>
        {
            format!("refs/remotes/{remote}/{}", proof.target)
        }
        Some(_) => return false,
        None => format!("refs/remotes/{base}"),
    };
    let source_ref = format!("refs/heads/{branch}");
    let remote_key = format!("branch.{branch}.remote");
    let merge_key = format!("branch.{branch}.merge");
    let proof_remote = format!("picket-cleanup-{}-{verified_tip}", std::process::id());
    // Only substitute the upstream set when Picket pushed this exact development branch.
    let (upstream_remote, upstream_merge, proof, remotes) = tokio::join!(
        async { run_git_bytes(root, &["config", "--get", &remote_key], false, true).await },
        async { run_git_bytes(root, &["config", "--get-all", &merge_key], false, true).await },
        async {
            run_git_bytes(
                root,
                &["merge-base", "--is-ancestor", verified_tip, &target_ref],
                false,
                true,
            )
            .await
        },
        run_git_bytes(root, &["remote"], false, true),
    );
    if !upstream_remote
        .is_ok_and(|(ok, value, _)| ok && value.strip_suffix(b"\n") == Some(remote.as_bytes()))
        || !upstream_merge.is_ok_and(|(ok, value, _)| {
            ok && value.strip_suffix(b"\n") == Some(source_ref.as_bytes())
        })
        || !proof.is_ok_and(|(ok, _, _)| ok)
        || !remotes.is_ok_and(|(ok, output, _)| {
            let names = String::from_utf8_lossy(&output);
            ok && names.lines().any(|name| name == remote)
                && !names.lines().any(|name| name == proof_remote)
        })
        || !run_git_bytes(
            root,
            &["show-ref", "--hash", "--verify", &source_ref],
            false,
            true,
        )
        .await
        .is_ok_and(|(ok, value, _)| {
            ok && value.strip_suffix(b"\n") == Some(verified_tip.as_bytes())
        })
    {
        return false;
    }

    // A command-local fetch mapping makes Git's own -d check use the verified target.
    // It only resolves a local ref; it neither fetches nor changes the checkout or Git config.
    let args = [
        "-c",
        &format!("{remote_key}={proof_remote}"),
        "-c",
        &format!("remote.{proof_remote}.url=."),
        "-c",
        &format!("remote.{proof_remote}.fetch=+{source_ref}:{target_ref}"),
        "branch",
        "-d",
        "--",
        branch,
    ];
    run_git_bytes(root, &args, false, true)
        .await
        .is_ok_and(|(ok, _, _)| ok)
}
