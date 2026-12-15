//! One host-owned decision card for cleanup after a verified two-stage submission.

use super::{
    context::ActionToolContext, submit_sync::ApprovedUpstream, tools_cli::execute_action_git,
    tools_submit,
};
use crate::{
    actions::{
        executor::exec_controlled_git,
        policy::{CommandDecision, classify_git_command, is_40_hex_sha},
        session_store::SubmitSessionLedger,
        submit_worktree::parse_worktree_list,
        types::*,
    },
    i18n::actions::{action_tool_status_label, submit_cleanup_copy, submit_cleanup_local_keep},
    pi_runtime::PiToolExecutionResult,
};
use serde_json::{Value, json};
use std::{collections::BTreeMap, time::Instant};

const LOCAL: &str = "clean-local-duplicates";
const REMOTE: &str = "delete-remote-branches";
const APPROVE: &str = "approve";

#[cfg(test)]
mod tests;

struct BranchDeletion {
    remote: String,
    branch: String,
    source_sha: String,
    args: Vec<String>,
}

async fn verify_live_target(
    ctx: &ActionToolContext,
    remote: &str,
    target: &str,
    source_sha: &str,
) -> Result<(), String> {
    let target_ref = format!("refs/heads/{target}");
    let lookup = [
        "ls-remote".into(),
        "--heads".into(),
        remote.to_owned(),
        target_ref.clone(),
    ];
    let output = exec_controlled_git(&ctx.root, &lookup, true, true).await?;
    let target_sha = output
        .success
        .then(|| {
            output
                .stdout
                .lines()
                .filter_map(|line| line.split_once('\t'))
                .find_map(|(sha, name)| (name == target_ref && is_40_hex_sha(sha)).then_some(sha))
        })
        .flatten()
        .ok_or_else(|| format!("Could not verify the live target `{remote}/{target}`."))?;
    let present = [
        "cat-file".into(),
        "-e".into(),
        format!("{target_sha}^{{commit}}"),
    ];
    if !exec_controlled_git(&ctx.root, &present, false, true)
        .await?
        .success
    {
        let fetch = [
            "fetch".into(),
            "--no-tags".into(),
            remote.to_owned(),
            target_ref,
        ];
        if !exec_controlled_git(&ctx.root, &fetch, true, true)
            .await?
            .success
        {
            return Err(format!(
                "Could not read the current Git history of `{remote}/{target}`."
            ));
        }
    }
    let proof = [
        "merge-base".into(),
        "--is-ancestor".into(),
        source_sha.into(),
        target_sha.into(),
    ];
    if !exec_controlled_git(&ctx.root, &proof, false, true)
        .await?
        .success
    {
        return Err(format!(
            "The recorded commit is not verified in `{remote}/{target}`."
        ));
    }
    Ok(())
}

async fn verify_promoted_branches(
    ctx: &ActionToolContext,
    ledger: &SubmitSessionLedger,
    first: &str,
    target: &str,
) -> Result<Vec<BranchDeletion>, String> {
    let worktrees = parse_worktree_list(&ctx.root, &ledger.groups).await?;
    let remotes = exec_controlled_git(&ctx.root, &["remote".into()], false, true).await?;
    if !remotes.success {
        return Err("Could not read the registered Git remotes.".into());
    }
    let mut deletions = Vec::new();
    for group in ledger.groups.iter().filter(|group| !group.worktree_removed) {
        let (Some(remote), Some(branch), Some(sha)) =
            (&group.remote, &group.branch, &group.verified_head_sha)
        else {
            return Err("A group has no recorded remote branch and commit.".into());
        };
        if group.pr_state.as_deref() != Some("merged")
            || !group.issue_closed
            || !worktrees.iter().any(|worktree| {
                worktree.group_id.as_ref() == Some(&group.group_id)
                    && !worktree.is_original_checkout
                    && worktree.branch.as_ref() == Some(branch)
                    && worktree.head.as_ref() == Some(sha)
            })
            || branch == first
            || branch == target
            || ledger.original_branch.as_ref() == Some(branch)
            || !remotes.stdout.lines().any(|name| name == remote)
            || remote.starts_with('-')
        {
            return Err("A development branch is not eligible for combined cleanup.".into());
        }
        let remote_ref = format!("refs/heads/{branch}");
        let args = vec![
            "push".into(),
            format!("--force-with-lease={remote_ref}:{sha}"),
            remote.clone(),
            format!(":{remote_ref}"),
        ];
        if !matches!(
            classify_git_command(&args),
            CommandDecision::RequireConfirmTier2 { .. }
        ) {
            return Err("The recorded development branch or commit is invalid.".into());
        }
        verify_live_target(ctx, remote, target, sha).await?;
        deletions.push(BranchDeletion {
            remote: remote.clone(),
            branch: branch.clone(),
            source_sha: sha.clone(),
            args,
        });
    }
    Ok(deletions)
}

async fn remote_branch_absent(
    ctx: &ActionToolContext,
    deletion: &BranchDeletion,
    push_url: &str,
) -> bool {
    let fetch_url = ["remote".into(), "get-url".into(), deletion.remote.clone()];
    if !exec_controlled_git(&ctx.root, &fetch_url, false, true)
        .await
        .is_ok_and(|out| out.success && out.stdout.trim() == push_url)
    {
        return false;
    }
    let args = [
        "ls-remote".into(),
        "--heads".into(),
        deletion.remote.clone(),
        format!("refs/heads/{}", deletion.branch),
    ];
    exec_controlled_git(&ctx.root, &args, true, true)
        .await
        .is_ok_and(|out| out.success && out.stdout.trim().is_empty())
}

async fn push_destination(ctx: &ActionToolContext, remote: &str) -> Option<String> {
    let args = [
        "remote".into(),
        "get-url".into(),
        "--push".into(),
        "--all".into(),
        remote.into(),
    ];
    let out = exec_controlled_git(&ctx.root, &args, false, true)
        .await
        .ok()?;
    let destination = out.stdout.trim();
    (out.success && destination.lines().count() == 1).then(|| destination.to_owned())
}

fn cleanup_question(
    id: &str,
    header: &str,
    question: &str,
    approve_label: &str,
    keep_label: &str,
) -> MessageQuestionItem {
    MessageQuestionItem {
        id: id.into(),
        header: header.into(),
        question: question.into(),
        options: vec![
            MessageQuestionOption {
                id: APPROVE.into(),
                label: approve_label.into(),
                description: String::new(),
                recommended: None,
                preview: None,
            },
            MessageQuestionOption {
                id: "keep".into(),
                label: keep_label.into(),
                description: String::new(),
                recommended: None,
                preview: None,
            },
        ],
        multi_select: None,
    }
}

fn approved(response: &MessageUserResponse, question_id: &str) -> bool {
    !response.cancelled
        && response.answers.iter().any(|answer| {
            answer.question_id == question_id && answer.selected_option_ids == [APPROVE]
        })
}

fn unavailable(reason: impl Into<String>) -> PiToolExecutionResult {
    PiToolExecutionResult::success(json!({"available": false, "reason": reason.into()}).to_string())
}

pub(super) async fn confirm_local_cleanup(
    ctx: &ActionToolContext,
    call_id: &str,
) -> Result<bool, PiToolExecutionResult> {
    let copy = submit_cleanup_copy(ctx.locale);
    let question = MessageUserRequest {
        title: Some(copy.local.into()),
        subtitle: None,
        tone: Some(MessageTone::Warning),
        blocks: None,
        links: None,
        questions: Some(vec![cleanup_question(
            LOCAL,
            copy.local,
            copy.local_question,
            copy.clean,
            copy.keep,
        )]),
        context: None,
    };
    let response = ctx.request_host_confirmation(call_id, question).await?;
    Ok(approved(&response, LOCAL))
}

pub(super) async fn finalize_submit_cleanup(
    ctx: &ActionToolContext,
    call_id: &str,
    status_label: String,
) -> PiToolExecutionResult {
    let Ok(ledger) = ctx
        .run_state
        .lock()
        .map(|state| state.submit_ledger.clone())
    else {
        return PiToolExecutionResult::error("Action run state lock is unavailable.");
    };
    let Some(promotion) = ledger.promotion.as_ref().filter(|promotion| {
        promotion.pr_state.as_deref() == Some("merged")
            && promotion.source_branch != promotion.target_branch
    }) else {
        return unavailable("No verified two-stage promotion is recorded.");
    };
    if ledger.groups.is_empty() {
        return unavailable("No isolated submit groups are recorded.");
    }
    let deletions = match verify_promoted_branches(
        ctx,
        &ledger,
        &promotion.source_branch,
        &promotion.target_branch,
    )
    .await
    {
        Ok(deletions) => deletions,
        Err(err) => return unavailable(err),
    };
    let mut destinations = BTreeMap::new();
    for deletion in &deletions {
        if !destinations.contains_key(&deletion.remote) {
            let Some(destination) = push_destination(ctx, &deletion.remote).await else {
                return unavailable("The development branch push destination is ambiguous.");
            };
            destinations.insert(deletion.remote.clone(), destination);
        }
    }
    {
        let Ok(mut state) = ctx.run_state.lock() else {
            return PiToolExecutionResult::error("Action run state lock is unavailable.");
        };
        if state.submit_cleanup_started {
            return PiToolExecutionResult::success(
                json!({"available": true, "alreadyHandled": true}).to_string(),
            );
        }
        state.submit_cleanup_started = true;
    }

    let copy = submit_cleanup_copy(ctx.locale);
    let offer_local = ledger.cleanup.is_none();
    let upstream = ApprovedUpstream::capture(ctx, &ledger).await;
    let require_approval = ctx.approval_mode != ActionApprovalMode::AllowAll;
    let mut questions = Vec::new();
    if offer_local && require_approval {
        questions.push(cleanup_question(
            LOCAL,
            copy.local,
            copy.local_question,
            copy.clean,
            copy.keep,
        ));
    }
    if require_approval {
        let targets = deletions
            .iter()
            .map(|deletion| format!("{}/{}", deletion.remote, deletion.branch))
            .collect::<Vec<_>>()
            .join("\n");
        questions.push(cleanup_question(
            REMOTE,
            copy.remote,
            &format!("{}\n{targets}", copy.remote_question),
            copy.delete,
            copy.keep,
        ));
    }
    let (clean_local, delete_remote, cancelled) = if questions.is_empty() {
        (offer_local, true, false)
    } else {
        let question = MessageUserRequest {
            title: Some(format!("{} · {}", copy.title, promotion.target_branch)),
            subtitle: None,
            tone: Some(MessageTone::Warning),
            blocks: None,
            links: None,
            questions: Some(questions),
            context: None,
        };
        let started = Instant::now();
        let response = match ctx.request_host_confirmation(call_id, question).await {
            Ok(response) => response,
            Err(err) => return err,
        };
        if let Ok(mut state) = ctx.run_state.lock() {
            super::context::push_timeline_step(
                &mut state.timeline,
                "done",
                format!(
                    "{} · {} ms",
                    copy.confirmation,
                    started.elapsed().as_millis()
                ),
            );
        }
        (
            offer_local && approved(&response, LOCAL),
            approved(&response, REMOTE),
            response.cancelled,
        )
    };

    if require_approval && (clean_local || delete_remote) {
        for deletion in &deletions {
            if let Err(reason) = verify_live_target(
                ctx,
                &deletion.remote,
                &promotion.target_branch,
                &deletion.source_sha,
            )
            .await
            {
                return unavailable(reason);
            }
        }
    }
    let local: Value = if clean_local {
        if ledger
            .groups
            .iter()
            .flat_map(|group| &group.preflight_snapshots)
            .any(|file| {
                ctx.local_keep_paths.contains(&file.path)
                    || file
                        .previous_path
                        .as_ref()
                        .is_some_and(|path| ctx.local_keep_paths.contains(path))
            })
        {
            return PiToolExecutionResult::success(
                json!({"available": true,
                "localError": submit_cleanup_local_keep(ctx.locale), "remote": "kept"})
                .to_string(),
            );
        }
        let label = action_tool_status_label(ctx.locale, "cleanup_submit_duplicates", "");
        let result =
            tools_submit::clean_approved_groups(ctx, &ledger, Default::default(), upstream, label)
                .await;
        if result.is_checkpoint_failure() {
            return result;
        }
        if !result.ok || result.is_error {
            return PiToolExecutionResult::success(
                json!({
                    "available": true, "localError": result.content, "remote": "kept"
                })
                .to_string(),
            );
        }
        serde_json::from_str(&result.content).unwrap_or(Value::Null)
    } else {
        json!(if offer_local {
            "kept"
        } else {
            "alreadyCleaned"
        })
    };

    let mut remote_results = Vec::new();
    if delete_remote {
        for (remote, before) in &destinations {
            if push_destination(ctx, remote).await.as_ref() != Some(before) {
                if let Ok(mut state) = ctx.run_state.lock() {
                    state.pending_upstream = None;
                }
                return PiToolExecutionResult::success(
                    json!({
                        "available": true, "local": local, "remote": "kept",
                        "remoteError": "The push destination changed during cleanup."
                    })
                    .to_string(),
                );
            }
        }
        for deletion in deletions {
            if remote_branch_absent(ctx, &deletion, &destinations[&deletion.remote]).await {
                remote_results.push(
                    json!({"remote": deletion.remote, "branch": deletion.branch, "deleted": true}),
                );
                continue;
            }
            let label = action_tool_status_label(
                ctx.locale,
                "run_git",
                &format!("push {} :refs/heads/{}", deletion.remote, deletion.branch),
            );
            let result = execute_action_git(ctx, &ctx.root, &deletion.args, false, label).await;
            if result.is_checkpoint_failure() {
                return result;
            }
            if (!result.ok || result.is_error)
                && let Ok(mut state) = ctx.run_state.lock()
            {
                state.pending_upstream = None;
            }
            remote_results.push(json!({
                "remote": deletion.remote, "branch": deletion.branch,
                "deleted": result.ok && !result.is_error,
                "error": result.is_error.then_some(result.content),
            }));
        }
    }

    if let Ok(mut state) = ctx.run_state.lock()
        && state
            .timeline
            .last()
            .is_some_and(|entry| entry.state == "active")
    {
        super::context::push_timeline_step(&mut state.timeline, "done", status_label);
    }
    PiToolExecutionResult::success(
        json!({
            "available": true, "cancelled": cancelled, "local": local,
            "remote": if delete_remote { "attempted" } else { "kept" },
            "remoteResults": remote_results,
        })
        .to_string(),
    )
}
