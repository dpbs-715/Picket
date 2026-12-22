//! One host-owned decision card for cleanup after a verified two-stage submission.

mod pi;
pub(super) use pi::finalize_submit_cleanup;

use super::{
    context::{ActionToolContext, push_timeline_step},
    durability::StepError,
    submit_local::record_promoted_groups,
    submit_sync::ApprovedUpstream,
    tools_cli::execute_action_git,
    tools_submit::clean_approved_groups,
};
use crate::{
    actions::{
        executor::{ControlledCliOutput, exec_controlled_git},
        policy::{CommandDecision, classify_git_command, is_40_hex_sha},
        session_store::SubmitSessionLedger,
        submit_cleanup::CleanupDuplicatesOutcome,
        submit_worktree::parse_worktree_list,
        types::*,
    },
    i18n::actions::{action_tool_status_label, submit_cleanup_copy},
};
use std::{collections::BTreeMap, time::Instant};

const LOCAL: &str = "clean-local-duplicates";
const REMOTE: &str = "delete-remote-branches";
const APPROVE: &str = "approve";

#[cfg(test)]
mod tests;

#[derive(Debug)]
pub(super) enum CleanupOutcome {
    Unavailable(String),
    AlreadyHandled,
    Cancelled {
        previously_cleaned: bool,
    },
    LocalFailed(String),
    RemoteBlocked {
        local: LocalCleanup,
        reason: String,
    },
    KeptRemote(LocalCleanup),
    RemoteAttempted {
        local: LocalCleanup,
        branches: Vec<BranchCleanup>,
    },
}

#[derive(Debug)]
pub(super) enum LocalCleanup {
    Kept,
    AlreadyCleaned,
    Cleaned(CleanupDuplicatesOutcome),
}

#[derive(Debug)]
pub(super) struct BranchCleanup {
    remote: String,
    branch: String,
    outcome: BranchOutcome,
}

#[derive(Debug)]
enum BranchOutcome {
    AlreadyAbsent,
    Deleted,
    Rejected(ControlledCliOutput),
    Unconfirmed(String),
}

impl BranchCleanup {
    pub(super) fn confirmed(&self) -> bool {
        matches!(
            self.outcome,
            BranchOutcome::AlreadyAbsent | BranchOutcome::Deleted
        )
    }
}

struct BranchDeletion {
    remote: String,
    branch: String,
    source_sha: String,
    args: Vec<String>,
}

pub(super) async fn verify_live_target(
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

pub(super) async fn confirm_local_cleanup(
    ctx: &ActionToolContext,
    call_id: &str,
) -> Result<bool, String> {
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

async fn ask_cleanup(
    ctx: &ActionToolContext,
    call_id: &str,
    target: &str,
    offer_local: bool,
    deletions: &[BranchDeletion],
) -> Result<MessageUserResponse, String> {
    let copy = submit_cleanup_copy(ctx.locale);
    let mut questions = Vec::new();
    if offer_local {
        questions.push(cleanup_question(
            LOCAL,
            copy.local,
            copy.local_question,
            copy.clean,
            copy.keep,
        ));
    }
    let targets = deletions
        .iter()
        .map(|d| format!("{}/{}", d.remote, d.branch))
        .collect::<Vec<_>>()
        .join("\n");
    questions.push(cleanup_question(
        REMOTE,
        copy.remote,
        &format!("{}\n{targets}", copy.remote_question),
        copy.delete,
        copy.keep,
    ));
    let question = MessageUserRequest {
        title: Some(format!("{} · {target}", copy.title)),
        subtitle: None,
        tone: Some(MessageTone::Warning),
        blocks: None,
        links: None,
        questions: Some(questions),
        context: None,
    };
    let started = Instant::now();
    let response = ctx.request_host_confirmation(call_id, question).await?;
    if let Ok(mut state) = ctx.run_state.lock() {
        push_timeline_step(
            &mut state.timeline,
            "done",
            format!(
                "{} · {} ms",
                copy.confirmation,
                started.elapsed().as_millis()
            ),
        );
    }
    Ok(response)
}

pub(super) async fn finalize_cleanup(
    ctx: &ActionToolContext,
    call_id: &str,
    status_label: String,
) -> Result<CleanupOutcome, StepError> {
    let lock_error = |_| StepError::Failed("Action run state lock is unavailable.".into());
    let ledger = ctx
        .run_state
        .lock()
        .map_err(lock_error)?
        .submit_ledger
        .clone();
    let Some(promotion) = ledger.promotion.as_ref().filter(|promotion| {
        promotion.pr_state.as_deref() == Some("merged")
            && promotion.source_branch != promotion.target_branch
    }) else {
        return Ok(CleanupOutcome::Unavailable(
            "No verified two-stage promotion is recorded.".into(),
        ));
    };
    if ledger.groups.is_empty() {
        return Ok(CleanupOutcome::Unavailable(
            "No isolated submit groups are recorded.".into(),
        ));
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
        Err(err) => return Ok(CleanupOutcome::Unavailable(err)),
    };
    let mut destinations = BTreeMap::new();
    for deletion in &deletions {
        if !destinations.contains_key(&deletion.remote) {
            let Some(destination) = push_destination(ctx, &deletion.remote).await else {
                return Ok(CleanupOutcome::Unavailable(
                    "The development branch push destination is ambiguous.".into(),
                ));
            };
            destinations.insert(deletion.remote.clone(), destination);
        }
    }
    {
        let mut state = ctx.run_state.lock().map_err(lock_error)?;
        if state.submit_cleanup_started {
            return Ok(CleanupOutcome::AlreadyHandled);
        }
        state.submit_cleanup_started = true;
    }

    let offer_local = ledger.cleanup.is_none();
    let upstream = ApprovedUpstream::capture(ctx, &ledger).await;
    let require_approval = ctx.approval_mode != ActionApprovalMode::AllowAll;
    let (clean_local, delete_remote) = if !require_approval {
        (offer_local, true)
    } else {
        let response = ask_cleanup(
            ctx,
            call_id,
            &promotion.target_branch,
            offer_local,
            &deletions,
        )
        .await?;
        if response.cancelled {
            return Ok(CleanupOutcome::Cancelled {
                previously_cleaned: !offer_local,
            });
        }
        (
            offer_local && approved(&response, LOCAL),
            approved(&response, REMOTE),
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
                return Ok(CleanupOutcome::Unavailable(reason));
            }
        }
    }
    let local = if clean_local {
        // The shared local operation checks both frozen and current Local Keep paths.
        let label = action_tool_status_label(ctx.locale, "cleanup_submit_duplicates", "");
        match clean_approved_groups(ctx, &ledger, Default::default(), upstream, label).await {
            Ok(outcome) => LocalCleanup::Cleaned(outcome),
            Err(StepError::Failed(reason)) => return Ok(CleanupOutcome::LocalFailed(reason)),
            Err(error @ StepError::Checkpoint(_)) => return Err(error),
        }
    } else if offer_local {
        LocalCleanup::Kept
    } else {
        LocalCleanup::AlreadyCleaned
    };

    let outcome = if delete_remote {
        for (remote, before) in &destinations {
            if push_destination(ctx, remote).await.as_ref() != Some(before) {
                if let Ok(mut state) = ctx.run_state.lock() {
                    state.pending_upstream = None;
                }
                return Ok(CleanupOutcome::RemoteBlocked {
                    local,
                    reason: "The push destination changed during cleanup.".into(),
                });
            }
        }
        let mut branches = Vec::with_capacity(deletions.len());
        for deletion in deletions {
            let destination = &destinations[&deletion.remote];
            let branch = clean_remote_branch(ctx, deletion, destination).await?;
            if !branch.confirmed() {
                ctx.run_state.lock().map_err(lock_error)?.pending_upstream = None;
            }
            branches.push(branch);
        }
        if branches.iter().all(BranchCleanup::confirmed) {
            record_promoted_groups(ctx, &ledger).await?;
        }
        CleanupOutcome::RemoteAttempted { local, branches }
    } else {
        CleanupOutcome::KeptRemote(local)
    };

    if let Ok(mut state) = ctx.run_state.lock()
        && state
            .timeline
            .last()
            .is_some_and(|entry| entry.state == "active")
    {
        push_timeline_step(&mut state.timeline, "done", status_label);
    }
    Ok(outcome)
}

async fn clean_remote_branch(
    ctx: &ActionToolContext,
    deletion: BranchDeletion,
    destination: &str,
) -> Result<BranchCleanup, StepError> {
    let outcome = if remote_branch_absent(ctx, &deletion, destination).await {
        BranchOutcome::AlreadyAbsent
    } else {
        let label = action_tool_status_label(
            ctx.locale,
            "run_git",
            &format!("push {} :refs/heads/{}", deletion.remote, deletion.branch),
        );
        match execute_action_git(ctx, &ctx.root, &deletion.args, false, label).await {
            Ok(out) if out.success => BranchOutcome::Deleted,
            Ok(out) => BranchOutcome::Rejected(out),
            Err(StepError::Failed(reason)) => BranchOutcome::Unconfirmed(reason),
            Err(error @ StepError::Checkpoint(_)) => return Err(error),
        }
    };
    Ok(BranchCleanup {
        remote: deletion.remote,
        branch: deletion.branch,
        outcome,
    })
}
