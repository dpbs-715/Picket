//! Resume the remaining cleanup of an already promoted submission after the Agent stops.

use super::{
    CustomActionCoordinator,
    context::{ActionRunState, ActionToolContext, push_timeline_step},
    durability::StepError,
    submit_local,
    submit_sync::{apply_sync_notice, backup_note, retained_note},
    tools_finalize_submit::{CleanupOutcome, LocalCleanup, finalize_cleanup},
    tools_submit::{WorktreeRemoval, remove_submit_worktree},
};
use crate::{
    actions::{cli_env::redact_sensitive_cli_output, types::*},
    error::{AppError, AppErrorCode},
    i18n::actions as copy,
    repository::RepositoryStore,
};
use std::{
    path::Path,
    sync::{Arc, Mutex},
};

pub(in crate::actions) fn offer_submit_cleanup(
    session: &mut StoredActionSession,
    reason: &str,
) -> bool {
    if !session.await_submit_cleanup() {
        return false;
    }
    session.summary = reason.to_owned();
    session.card = None;
    session.message = Some(cleanup_question(session));
    true
}

pub(in crate::actions) fn cleanup_question(session: &StoredActionSession) -> WorkflowUiMessage {
    let options = vec![
        WorkflowMessageOption {
            id: "continue-submit-cleanup".into(),
            recovery_action: Some(SessionRecoveryAction::ContinueSubmitCleanup),
            label: copy::submit_cleanup_continue(session.locale).into(),
            recommended: Some(true),
        },
        WorkflowMessageOption {
            id: "dismiss-session".into(),
            recovery_action: Some(SessionRecoveryAction::DismissSession),
            label: copy::submit_cleanup_skip(session.locale).into(),
            recommended: None,
        },
    ];
    let target = session
        .submit_ledger
        .promotion
        .as_ref()
        .map(|p| p.target_branch.as_str())
        .unwrap_or_default();
    cleanup_message(
        session,
        "question",
        copy::submit_cleanup_pending(session.locale, target),
        session.summary.clone(),
        Some(options),
    )
}

pub(super) fn finish_submit_cleanup(session: &mut StoredActionSession, mut description: String) {
    session.finish(ActionOutcome::Completed);
    session.card = session
        .submit_ledger
        .cleanup
        .as_ref()
        .filter(|c| !c.retained_paths.is_empty())
        .map(|c| MessageUserCard {
            title: super::submit_sync::retained_title(session.locale, c),
            tone: Some(MessageTone::Warning),
            subtitle: None,
            blocks: None,
            links: None,
        });
    apply_sync_notice(session, &mut description);
    let title = session
        .card
        .as_ref()
        .map(|card| card.title.clone())
        .unwrap_or_else(|| copy::submit_cleanup_finished(session.locale).to_owned());
    session.summary = if session
        .submit_ledger
        .cleanup
        .as_ref()
        .is_some_and(|c| c.sync.is_some())
    {
        description.clone()
    } else {
        title.clone()
    };
    let mut message = cleanup_message(session, "done", title, description, None);
    message.card = session.card.clone();
    session.message = Some(message);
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
        if !session.awaits_submit_cleanup() || !session.has_pending_cleanup() {
            return Err(AppError::action(
                AppErrorCode::ActionInvalidInput,
                copy::submit_cleanup_unavailable(locale),
            ));
        }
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
        let state = Arc::new(Mutex::new(ActionRunState::resume_submit_cleanup(session)));
        let checking = copy::submit_cleanup_running(locale);
        let progress = cleanup_message(session, "progress", checking.into(), String::new(), None);
        let (progress_tx, mut progress_rx) = tokio::sync::mpsc::unbounded_channel();
        let emit = self.progress_emitter(
            state.clone(),
            session.into(),
            Some(progress),
            Arc::new(move |event| {
                let _ = progress_tx.send(event);
            }),
        );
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
        (ctx.emit)(ActionSessionStatus::Running, None, None, None);
        let cleanup = clean_promoted_submission(&ctx, request_id, checking);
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

        let result = {
            let mut state = state
                .lock()
                .map_err(|_| AppError::internal("Session state is unavailable"))?;
            match state.begin_settlement() {
                std::ops::ControlFlow::Break(previous) => return *previous,
                std::ops::ControlFlow::Continue(true) => Err(StepError::Failed(
                    copy::submit_cleanup_cancelled(locale).into(),
                )),
                std::ops::ControlFlow::Continue(false) => result,
            }
        };
        let branch_notes = if result.is_ok() {
            submit_local::finish_updates(&ctx).await
        } else {
            Vec::new()
        };
        let mut stored = state
            .lock()
            .map_err(|_| AppError::internal("Session state is unavailable"))?
            .to_stored_session(&ctx.persist_meta());
        let result = result.and_then(|kept| match submit_local::pending_note(&stored) {
            Some(reason) => Err(StepError::Failed(reason)),
            None => Ok(kept),
        });
        match result {
            Ok(kept) => {
                let cleanup = stored.submit_ledger.cleanup.as_ref();
                let mut notes = branch_notes;
                if let Some(record) = cleanup {
                    notes.extend(retained_note(locale, record));
                    notes.extend(backup_note(locale, record));
                }
                if kept || cleanup.is_some_and(|record| !record.retained_paths.is_empty()) {
                    notes.push(copy::submit_cleanup_keeping_work(locale).into());
                }
                finish_submit_cleanup(&mut stored, notes.join("\n"));
            }
            Err(StepError::Checkpoint(reason)) => return Err(AppError::storage(reason)),
            Err(StepError::Failed(reason)) => {
                let reason = redact_sensitive_cli_output(&reason);
                let mut reason: String = reason.chars().take(750).collect();
                apply_sync_notice(&mut stored, &mut reason);
                push_timeline_step(&mut stored.timeline, "failed", reason.clone());
                stored.fail();
                if !offer_submit_cleanup(&mut stored, &reason) {
                    return Err(to_error(reason));
                }
                // A reply to the previous prompt must not answer the next attempt.
                if let Some(message) = &mut stored.message {
                    message.id = format!("cleanup-retry-{request_id}");
                }
            }
        }
        self.publish_outcome(storage_dir, &mut stored)
            .await
            .map_err(to_error)?;
        let reply = ActionCommandReply {
            protocol_version: ACTION_PROTOCOL_VERSION,
            kind: "action",
            request_id: request_id.into(),
            session: stored.to_public(),
            trusted_action_update: None,
            repository_snapshot: store.refresh_with_locale(&ctx.target, locale).await.ok(),
        };
        if let Ok(mut state) = state.lock() {
            state.finish_run(Ok(reply.clone()));
        }
        Ok(reply)
    }
}

async fn clean_promoted_submission(
    ctx: &ActionToolContext,
    request_id: &str,
    label: &str,
) -> Result<bool, StepError> {
    if ctx
        .run_state
        .lock()
        .is_ok_and(|state| !state.submit_ledger.pending_local_cleanup.is_empty())
    {
        return remove_remaining_worktrees(ctx, true).await;
    }
    match finalize_cleanup(ctx, request_id, label.to_owned()).await? {
        CleanupOutcome::Unavailable(reason)
        | CleanupOutcome::LocalFailed(reason)
        | CleanupOutcome::RemoteBlocked { reason, .. } => Err(StepError::Failed(reason)),
        CleanupOutcome::Cancelled { .. } => Err(StepError::Failed(
            copy::submit_cleanup_cancelled(ctx.locale).into(),
        )),
        CleanupOutcome::AlreadyHandled | CleanupOutcome::KeptRemote(_) => Ok(true),
        CleanupOutcome::RemoteAttempted { local, branches } => {
            if !branches.iter().all(|branch| branch.confirmed()) {
                return Err(StepError::Failed(
                    copy::submit_cleanup_unavailable(ctx.locale).into(),
                ));
            }
            let kept_branch = remove_remaining_worktrees(ctx, false).await?;
            Ok(kept_branch || matches!(local, LocalCleanup::Kept))
        }
    }
}

async fn remove_remaining_worktrees(
    ctx: &ActionToolContext,
    local_only: bool,
) -> Result<bool, StepError> {
    let ledger = ctx
        .run_state
        .lock()
        .map_err(|_| StepError::Failed("Session state is unavailable".into()))?
        .submit_ledger
        .clone();
    if local_only {
        submit_local::verify_remaining_groups(ctx, &ledger).await?;
    }
    let mut kept_branch = false;
    for group in ledger.groups.iter().filter(|group| !group.worktree_removed) {
        let pending = ledger.pending_local_cleanup.get(&group.group_id);
        if local_only && pending.is_none() {
            return Err(StepError::Failed(
                copy::submit_cleanup_unavailable(ctx.locale).into(),
            ));
        }
        let request = WorktreeRemoval {
            group_id: Some(&group.group_id),
            worktree_path: group.worktree_path.as_deref(),
            expected_head_sha: group.verified_head_sha.as_deref(),
            delete_local_branch: pending.and_then(|p| p.delete_branch).unwrap_or(true),
        };
        let label = copy::action_tool_status_label(ctx.locale, "manage_submit_worktree", "remove");
        let removed = remove_submit_worktree(ctx, request, label).await?;
        if pending.is_none()
            && let Some(note) = removed.branch_note
        {
            kept_branch = true;
            if let Ok(mut state) = ctx.run_state.lock() {
                push_timeline_step(
                    &mut state.timeline,
                    "done",
                    redact_sensitive_cli_output(&note),
                );
            }
        }
    }
    Ok(kept_branch)
}
