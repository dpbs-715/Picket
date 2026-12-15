//! Resume the remaining cleanup of an already promoted submission after the Agent stops.

use super::{
    CustomActionCoordinator,
    context::{ActionRunState, ActionToolContext, ProgressEmitFn, push_timeline_step},
    submit_sync::cleanup_note,
    tools_finalize_submit::finalize_submit_cleanup,
    tools_submit::handle_manage_submit_worktree,
};
use crate::{
    actions::{cli_env::redact_sensitive_cli_output, types::*},
    error::{AppError, AppErrorCode},
    i18n::actions as copy,
    repository::RepositoryStore,
};
use serde::Deserialize;
use serde_json::json;
use std::{
    path::Path,
    sync::{Arc, Mutex},
};

const CONTINUE_CLEANUP: &str = "continue-submit-cleanup";

pub(in crate::actions) fn offer_submit_cleanup(
    session: &mut StoredActionSession,
    reason: &str,
) -> bool {
    let ledger = &session.submit_ledger;
    let Some(promotion) = &ledger.promotion else {
        return false;
    };
    if session.profile != ActionProfileKind::CustomAction
        || promotion.pr_state.as_deref() != Some("merged")
        || promotion.source_branch == promotion.target_branch
        || !ledger.groups.iter().any(|group| !group.worktree_removed)
        || !ledger.groups.iter().all(|group| {
            group.issue_closed
                && group.pr_state.as_deref() == Some("merged")
                && group.worktree_path.is_some()
                && group.verified_head_sha.is_some()
                && group.remote.is_some()
                && group.branch.is_some()
        })
    {
        return false;
    }
    let options = vec![
        WorkflowMessageOption {
            id: CONTINUE_CLEANUP.into(),
            label: copy::submit_cleanup_continue(session.locale).into(),
            recommended: Some(true),
        },
        WorkflowMessageOption {
            id: "dismiss-session".into(),
            label: copy::submit_cleanup_skip(session.locale).into(),
            recommended: None,
        },
    ];
    let title = copy::submit_cleanup_pending(session.locale, &promotion.target_branch);
    session.transition(ActionSessionStatus::NeedsDecision);
    session.summary = reason.to_owned();
    session.card = None;
    session.message = Some(cleanup_message(
        session,
        "question",
        title,
        reason.into(),
        Some(options),
    ));
    true
}

pub(super) fn is_submit_cleanup_message(session: &StoredActionSession) -> bool {
    session.profile == ActionProfileKind::CustomAction
        && session.status == ActionSessionStatus::NeedsDecision
        && session.message.as_ref().is_some_and(|message| {
            message.id == format!("submit-cleanup-{}", session.run_id)
                && message.options.as_ref().is_some_and(|options| {
                    options.iter().any(|option| option.id == CONTINUE_CLEANUP)
                })
        })
}

pub(super) fn finish_submit_cleanup(session: &mut StoredActionSession, description: String) {
    let title = copy::submit_cleanup_finished(session.locale).to_owned();
    session.finish(ActionOutcome::Completed);
    session.summary = title.clone();
    session.card = None;
    session.message = Some(cleanup_message(session, "done", title, description, None));
}

fn cleanup_message(
    session: &StoredActionSession,
    kind: &str,
    title: String,
    description: String,
    options: Option<Vec<WorkflowMessageOption>>,
) -> WorkflowUiMessage {
    let prefix = match kind {
        "progress" => "progress-submit-cleanup",
        "done" => "done-submit-cleanup",
        _ => "submit-cleanup",
    };
    WorkflowUiMessage {
        id: format!("{prefix}-{}", session.run_id),
        kind: kind.into(),
        title,
        description,
        options,
        scope: session
            .submit_ledger
            .promotion
            .as_ref()
            .map(|promotion| promotion.target_branch.clone()),
        links: (!session.links.is_empty()).then(|| session.links.clone()),
        files: None,
        commits: None,
        card: None,
        questionnaire: None,
        progress: None,
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CleanupResult {
    available: bool,
    reason: Option<String>,
    #[serde(default)]
    cancelled: bool,
    local: Option<serde_json::Value>,
    local_error: Option<String>,
    remote: Option<String>,
    remote_error: Option<String>,
    #[serde(default)]
    remote_results: Vec<RemoteCleanupResult>,
}

#[derive(Deserialize)]
struct RemoteCleanupResult {
    deleted: bool,
}

impl CustomActionCoordinator {
    pub(super) async fn execute_submit_cleanup(
        &self,
        storage_dir: &Path,
        store: &RepositoryStore,
        request_id: &str,
        session: &StoredActionSession,
        on_progress: &mut (impl FnMut(ActionProgressEvent) -> Result<(), String> + Send),
    ) -> Result<ActionCommandReply, AppError> {
        let locale = session.locale;
        let target = session.read_target();
        let to_error = |message: String| AppError::action(AppErrorCode::ActionFailed, message);
        let root = store
            .worktree_root_for_target(&target, locale)
            .await
            .map_err(to_error)?;
        let snapshot = store.refresh_with_locale(&target, locale).await?;
        let local_keep_paths = snapshot.repository.local_keep_paths.into_iter().collect();
        let original_mode = session
            .prompt_counts
            .map_or(ActionApprovalMode::Ask, |counts| counts.approval_mode);
        let approval_mode = if original_mode == ActionApprovalMode::AllowAll {
            self.approval_reader
                .and_then(|read| read(storage_dir))
                .unwrap_or(original_mode)
        } else {
            original_mode
        };
        let mut state = ActionRunState {
            submit_ledger: session.submit_ledger.clone(),
            branch: session.branch.clone(),
            initial_head: session.initial_head.clone(),
            frozen_files: session.frozen_files.clone(),
            model_id: session.model_id.clone(),
            prompt: session.prompt.clone(),
            recent_commits: session.recent_commits.clone(),
            unselected_paths: session.unselected_paths.clone(),
            action_edited_hashes: session.edited_file_hashes.clone().into_iter().collect(),
            ..Default::default()
        };
        state.sync_from_stored(session);
        state.running_phase = Some(ActionPhase::SubmitCleanup);
        let state = Arc::new(Mutex::new(state));
        let (progress_tx, mut progress_rx) = tokio::sync::mpsc::unbounded_channel();
        let emit: ProgressEmitFn = {
            let source = session.clone();
            let state = state.clone();
            let coordinator = self.clone();
            Arc::new(
                move |status, pending_call_id, message, repository_snapshot| {
                    let Ok(mut state) = state.lock() else { return };
                    let replace_question =
                        message.is_none() && status == ActionSessionStatus::Running;
                    state.apply_progress(status, pending_call_id, message);
                    if replace_question
                        && state
                            .message
                            .as_ref()
                            .is_some_and(|current| current.questionnaire.is_some())
                    {
                        state.message = Some(cleanup_message(
                            &source,
                            "progress",
                            copy::submit_cleanup_running(source.locale).into(),
                            String::new(),
                            None,
                        ));
                    }
                    let mut stored = source.clone();
                    if state.status == ActionSessionStatus::Running {
                        stored.begin_phase(ActionPhase::SubmitCleanup);
                    } else {
                        stored.transition(state.status);
                    }
                    stored.pending_call_id = state.pending_call_id.clone();
                    stored.message = state.message.clone();
                    stored.timeline = state.timeline.clone();
                    stored.submit_ledger = state.submit_ledger.clone();
                    let _ = coordinator.save_session_in_memory(&stored);
                    let _ = progress_tx.send(ActionProgressEvent {
                        protocol_version: ACTION_PROTOCOL_VERSION,
                        session: stored.to_public(),
                        trusted_action_update: None,
                        repository_snapshot,
                    });
                },
            )
        };
        let ctx = ActionToolContext {
            coordinator: self.clone(),
            store: store.clone(),
            profile: session.profile.profile(),
            emit,
            raw_emit: Arc::new(|_| {}),
            run_state: state.clone(),
            grants: Default::default(),
            skills: Default::default(),
            root,
            storage_dir: storage_dir.into(),
            bundled_node_path: Default::default(),
            output_reviewer: None,
            remotes: Vec::new(),
            frozen_selections: Vec::new(),
            live_changes: Vec::new(),
            local_keep_paths,
            target,
            request_id: request_id.into(),
            run_id: session.run_id.clone(),
            action_id: session.action_id.clone(),
            action_label: session.action_label.clone(),
            expected_hash: session.action_prompt_hash.clone(),
            locale,
            commit_language: session.commit_language,
            approval_mode,
        };
        let checking = copy::submit_cleanup_running(locale).to_owned();
        (ctx.emit)(
            ActionSessionStatus::Running,
            None,
            Some(cleanup_message(
                session,
                "progress",
                checking.clone(),
                String::new(),
                None,
            )),
            None,
        );
        let cleanup = clean_promoted_submission(&ctx, request_id, &checking);
        tokio::pin!(cleanup);
        let result = loop {
            tokio::select! {
                outcome = &mut cleanup => break outcome,
                Some(event) = progress_rx.recv() => {
                    let awaiting_approval = event.session.pending_call_id.is_some();
                    if on_progress(event).is_err() && awaiting_approval {
                        self.cancel_pending_questions_for_run(&session.run_id);
                    }
                }
            }
        };

        if result.is_ok() {
            ctx.finish_upstream_update().await;
        }
        let mut stored = {
            let mut state = state
                .lock()
                .map_err(|_| AppError::internal("Session state is unavailable"))?;
            if let Some(reply) = state.settled_reply.take() {
                return Ok(reply);
            }
            state.to_stored_session(&ctx.persist_meta())
        };
        match result {
            Ok(mut description) => {
                if let Some(note) = stored
                    .submit_ledger
                    .cleanup
                    .as_ref()
                    .and_then(|cleanup| cleanup_note(locale, cleanup))
                {
                    description = format!("{note}\n{description}");
                }
                finish_submit_cleanup(&mut stored, description);
            }
            Err(reason) => {
                let reason = redact_sensitive_cli_output(&reason);
                let reason: String = reason.chars().take(750).collect();
                push_timeline_step(&mut stored.timeline, "failed", reason.clone());
                if !offer_submit_cleanup(&mut stored, &reason) {
                    return Err(to_error(reason));
                }
            }
        }
        self.publish_outcome(storage_dir, &mut stored)
            .await
            .map_err(to_error)?;
        Ok(ActionCommandReply {
            protocol_version: ACTION_PROTOCOL_VERSION,
            kind: "action",
            request_id: request_id.into(),
            session: stored.to_public(),
            trusted_action_update: None,
            repository_snapshot: store.refresh_with_locale(&ctx.target, locale).await.ok(),
        })
    }
}

async fn clean_promoted_submission(
    ctx: &ActionToolContext,
    request_id: &str,
    label: &str,
) -> Result<String, String> {
    let result = finalize_submit_cleanup(ctx, request_id, label.to_owned()).await;
    if result.is_error || !result.ok {
        return Err(result.content);
    }
    let outcome: CleanupResult = serde_json::from_str(&result.content)
        .map_err(|_| copy::submit_cleanup_unavailable(ctx.locale).to_owned())?;
    if outcome.cancelled {
        return Err(copy::submit_cleanup_cancelled(ctx.locale).into());
    }
    if !outcome.available {
        return Err(outcome
            .reason
            .unwrap_or_else(|| copy::submit_cleanup_unavailable(ctx.locale).into()));
    }
    if let Some(error) = outcome.local_error.or(outcome.remote_error) {
        return Err(error);
    }
    let (backup_note, retained_paths) = {
        let state = ctx
            .run_state
            .lock()
            .map_err(|_| "Session state is unavailable")?;
        let cleanup = state.submit_ledger.cleanup.as_ref();
        let backup_note = cleanup.and_then(|cleanup| {
            cleanup.backup_dir.as_deref().map(|path| {
                copy::submit_cleanup_backup(ctx.locale, cleanup.cleaned_paths.len(), path)
            })
        });
        (
            backup_note,
            cleanup.is_some_and(|cleanup| !cleanup.retained_paths.is_empty()),
        )
    };
    let describe = |kept: bool| {
        let mut lines = backup_note.into_iter().collect::<Vec<_>>();
        if kept || retained_paths {
            lines.push(copy::submit_cleanup_keeping_work(ctx.locale).into());
        }
        lines.join("\n")
    };
    if outcome.remote.as_deref() != Some("attempted") {
        return Ok(describe(true));
    }
    if outcome.remote_results.iter().any(|item| !item.deleted) {
        return Err(copy::submit_cleanup_unavailable(ctx.locale).into());
    }

    let groups = ctx
        .run_state
        .lock()
        .map_err(|_| "Session state is unavailable")?
        .submit_ledger
        .groups
        .clone();
    let mut kept = outcome.local.as_ref().and_then(|value| value.as_str()) == Some("kept");
    for group in groups.into_iter().filter(|group| !group.worktree_removed) {
        let args = json!({ "op": "remove", "groupId": group.group_id, "worktreePath": group.worktree_path,
            "expectedHeadSha": group.verified_head_sha, "deleteLocalBranch": true });
        let label = copy::action_tool_status_label(ctx.locale, "manage_submit_worktree", "remove");
        let result = handle_manage_submit_worktree(ctx, &args, label).await;
        if result.is_error || !result.ok {
            return Err(result.content);
        }
        if let Ok(reply) = serde_json::from_str::<serde_json::Value>(&result.content)
            && let Some(note) = reply.get("branchNote").and_then(serde_json::Value::as_str)
            && let Ok(mut state) = ctx.run_state.lock()
        {
            kept = true;
            push_timeline_step(
                &mut state.timeline,
                "done",
                redact_sensitive_cli_output(note),
            );
        }
    }
    Ok(describe(kept))
}
