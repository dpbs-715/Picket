//! One host-owned decision card for cleanup after a verified two-stage submission.

use super::{context::ActionToolContext, tools_cli::execute_action_git, tools_submit};
use crate::{
    actions::{
        executor::exec_controlled_git,
        policy::{CommandDecision, classify_git_command, format_preview},
        session_store::SubmitSessionLedger,
        submit_worktree::parse_worktree_list,
        types::*,
    },
    i18n::actions::{action_tool_status_label, submit_cleanup_copy},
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
    args: Vec<String>,
}

impl BranchDeletion {
    fn preview(&self) -> String {
        format_preview("git", &self.args)
    }
}

async fn verify_promoted_branches(
    ctx: &ActionToolContext,
    ledger: &SubmitSessionLedger,
    first: &str,
    target: &str,
) -> Result<Vec<BranchDeletion>, String> {
    let worktrees = parse_worktree_list(&ctx.root, &ledger.groups).await?;
    let mut deletions = Vec::new();
    for group in &ledger.groups {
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
            || !ctx.remotes.iter().any(|entry| &entry.remote == remote)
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
        let proof = [
            "merge-base".into(),
            "--is-ancestor".into(),
            sha.clone(),
            format!("refs/remotes/{remote}/{target}"),
        ];
        if !exec_controlled_git(&ctx.root, &proof, false, true)
            .await
            .is_ok_and(|out| out.success)
        {
            return Err(format!(
                "The recorded commit is not verified in `{remote}/{target}`."
            ));
        }
        deletions.push(BranchDeletion {
            remote: remote.clone(),
            branch: branch.clone(),
            args,
        });
    }
    Ok(deletions)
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
    preview: Option<String>,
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
                preview,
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
    let require_approval = ctx.approval_mode != ActionApprovalMode::AllowAll;
    let mut questions = Vec::new();
    if offer_local && require_approval {
        questions.push(cleanup_question(
            LOCAL,
            copy.local,
            copy.local_question,
            copy.clean,
            copy.keep,
            None,
        ));
    }
    if require_approval {
        let preview = deletions
            .iter()
            .map(BranchDeletion::preview)
            .collect::<Vec<_>>()
            .join("\n");
        questions.push(cleanup_question(
            REMOTE,
            copy.remote,
            copy.remote_question,
            copy.delete,
            copy.keep,
            Some(preview),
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

    let local: Value = if clean_local {
        let label = action_tool_status_label(ctx.locale, "cleanup_submit_duplicates", "");
        let result = tools_submit::handle_cleanup_submit_duplicates(
            ctx,
            &json!({"userConfirmed": true}),
            label,
        )
        .await;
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
            let label = action_tool_status_label(
                ctx.locale,
                "run_git",
                &format!("push {} :refs/heads/{}", deletion.remote, deletion.branch),
            );
            let result = execute_action_git(ctx, &ctx.root, &deletion.args, false, label).await;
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
