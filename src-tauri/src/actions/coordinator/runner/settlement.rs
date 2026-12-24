//! Convert a stopped Pi task into one host result. A tool-settled reply takes
//! precedence over cancellation or any later model output.
#[cfg(test)]
mod submit_tests;

use super::action_error;
use crate::{
    actions::{
        coordinator::{
            CustomActionCoordinator,
            context::{
                ActionRunState, ActionToolContext, RawEventEmitFn, RecoveryHandlePayload,
                append_unique_links,
            },
            session_helpers::{enter_conflict_state, enter_push_failed_state, summarize_commits},
            submit_local, submit_recovery, submit_sync,
        },
        profile::RecoveryHandoffPolicy,
        types::*,
    },
    error::{AppError, AppErrorCode},
    i18n,
    pi_runtime::PiTaskOutcome,
    repository::{
        RepositoryStore,
        types::{ReadTarget, RepositorySnapshot},
    },
};
use std::{path::Path, sync::Mutex};

impl ActionToolContext {
    pub(super) fn stored(&self) -> Result<StoredActionSession, AppError> {
        self.run_state
            .lock()
            .map(|state| state.to_stored_session(&self.persist_meta()))
            .map_err(|_| AppError::internal("Action run state lock is unavailable"))
    }

    pub(super) async fn settle(
        &self,
        outcome: Result<PiTaskOutcome, AppError>,
    ) -> Result<ActionCommandReply, AppError> {
        let cancelled = {
            let mut state = self
                .run_state
                .lock()
                .map_err(|_| AppError::internal("Action run state lock is unavailable"))?;
            match state.begin_settlement() {
                std::ops::ControlFlow::Continue(cancelled) => cancelled,
                std::ops::ControlFlow::Break(previous) => return *previous,
            }
        };
        let cancelled = cancelled
            || self
                .coordinator
                .request_cancelled(&self.run_id, &self.request_id);
        let outcome = if cancelled {
            Ok(PiTaskOutcome::Cancelled)
        } else {
            outcome
        };
        let result = if self.profile.kind == ActionProfileKind::Cpush {
            self.settle_cpush(outcome).await
        } else {
            self.settle_agent(outcome).await
        };
        if let Ok(mut state) = self.run_state.lock() {
            state.finish_run(result.clone());
        }
        result
    }

    async fn settle_agent(
        &self,
        outcome: Result<PiTaskOutcome, AppError>,
    ) -> Result<ActionCommandReply, AppError> {
        // A stopped tool loop cannot turn a pending transfer into a successful submission.
        let blocked = self.run_state.lock().ok().and_then(|state| {
            state
                .transfer_conflict
                .as_ref()
                .map(|pending| pending.paths.clone())
        });
        if let Some(paths) = blocked
            && !matches!(outcome, Ok(PiTaskOutcome::Cancelled))
        {
            let mut session = self.stored()?;
            session.interrupt();
            session.summary = i18n::actions::submit::transfer_paused(self.locale, &paths);
            session.card = None;
            session.message =
                crate::actions::session_store::build_restored_ui_message(&session, self.locale);
            self.coordinator
                .publish_outcome(&self.storage_dir, &mut session)
                .await
                .map_err(action_error)?;
            return Ok(self.reply(&session, None));
        }
        // Closing the model loop reports receipts only. Never start a Git write after
        // the Agent has lost the opportunity to inspect its outcome.
        let branch_notes = self
            .run_state
            .lock()
            .map_err(|_| AppError::internal("Action run state lock is unavailable"))?
            .local_branch_notes
            .clone();
        let refreshed = self
            .store
            .refresh_with_locale(&self.target, self.locale)
            .await
            .ok();
        // Agent-first actions may finish without explicitly handing off a live conflict.
        if self.profile.recovery_mode == RecoveryHandoffPolicy::AgentFirst
            && let Some(reply) = self
                .coordinator
                .maybe_surface_dangling_conflict_recovery(
                    &self.storage_dir,
                    &self.store,
                    &self.request_id,
                    &self.target,
                    &self.run_state,
                    &|| self.stored().ok(),
                    &self.raw_emit,
                    self.locale,
                )
                .await
        {
            return Ok(reply);
        }
        self.settle_custom(outcome, refreshed, branch_notes).await
    }

    async fn settle_custom(
        &self,
        outcome: Result<PiTaskOutcome, AppError>,
        refreshed: Option<RepositorySnapshot>,
        branch_notes: Vec<String>,
    ) -> Result<ActionCommandReply, AppError> {
        let mut session = self.stored()?;
        match outcome {
            Ok(PiTaskOutcome::CustomActionCompleted { summary, links }) => {
                append_unique_links(
                    &mut session.links,
                    links
                        .into_iter()
                        .map(|link| WorkflowLink {
                            label: link.label,
                            url: link.url,
                        })
                        .collect(),
                );
                if self
                    .run_state
                    .lock()
                    .is_ok_and(|state| state.budget_warning)
                    && session.submit_ledger.needs_duplicate_cleanup()
                    && session.submit_ledger.recorded_promotion().is_none()
                {
                    session.interrupt();
                    session.card = None;
                    session.summary = i18n::actions::submit_budget_paused(session.locale).into();
                    session.message = crate::actions::session_store::build_restored_ui_message(
                        &session,
                        self.locale,
                    );
                } else {
                    complete_custom_action(&mut session, summary, branch_notes);
                }
            }
            Ok(PiTaskOutcome::Cancelled) => {
                session.cancel();
                session.summary = i18n::actions::action_cancelled_summary(self.locale).into();
                session.message = None;
                self.coordinator
                    .remove_session_in_memory(&self.target.worktree_id)
                    .map_err(action_error)?;
                self.coordinator
                    .persist_session(&self.storage_dir, &session)
                    .await
                    .map_err(AppError::storage)?;
                return Ok(self.reply(&session, refreshed));
            }
            Err(err)
                if err.is_model_wait_timeout() || err.code == AppErrorCode::ActionPolicyDenied =>
            {
                if err.code == AppErrorCode::ActionPolicyDenied
                    || (err.code == AppErrorCode::ModelTimeBudgetExceeded
                        && !session.submit_ledger.groups.is_empty())
                {
                    session.interrupt();
                } else {
                    session.fail();
                }
                if !submit_recovery::offer_submit_cleanup(&mut session, &err.message) {
                    session.summary = err.message.clone();
                    session.card = None;
                    session.message = Some(WorkflowUiMessage {
                        id: format!("error-{}", session.run_id),
                        kind: "error".into(),
                        title: session.action_label.clone(),
                        description: err.message,
                        links: (!session.links.is_empty()).then(|| session.links.clone()),
                        scope: None,
                        files: None,
                        commits: (!session.commits.is_empty())
                            .then(|| summarize_commits(&session.commits)),
                        options: None,
                        card: None,
                        questionnaire: None,
                        progress: None,
                    });
                }
                self.coordinator
                    .publish_outcome(&self.storage_dir, &mut session)
                    .await
                    .map_err(action_error)?;
                return Ok(self.reply(&session, refreshed));
            }
            unexpected => {
                let error = match unexpected {
                    Err(err) => err,
                    Ok(other) => AppError::model(
                        AppErrorCode::PiRuntimeError,
                        format!("Unexpected Pi outcome for action: {other:?}"),
                    ),
                };
                session.fail();
                session.summary = error.message.clone();
                session.message = None;
                self.coordinator
                    .remove_session_in_memory(&self.target.worktree_id)
                    .map_err(action_error)?;
                self.coordinator
                    .persist_session(&self.storage_dir, &session)
                    .await
                    .map_err(AppError::storage)?;
                return Err(error);
            }
        }
        self.coordinator
            .publish_outcome(&self.storage_dir, &mut session)
            .await
            .map_err(action_error)?;
        Ok(self.reply(&session, refreshed))
    }

    fn reply(
        &self,
        session: &StoredActionSession,
        repository_snapshot: Option<RepositorySnapshot>,
    ) -> ActionCommandReply {
        ActionCommandReply {
            protocol_version: ACTION_PROTOCOL_VERSION,
            kind: "action",
            request_id: self.request_id.clone(),
            session: session.to_public(),
            repository_snapshot,
        }
    }

    async fn settle_cpush(
        &self,
        outcome: Result<PiTaskOutcome, AppError>,
    ) -> Result<ActionCommandReply, AppError> {
        let mut session = self.stored()?;
        let cancelled = matches!(outcome, Ok(PiTaskOutcome::Cancelled));
        let mut snapshot = None;
        if cancelled {
            let live = self
                .store
                .inspect_live_remote_status(&self.target, false, self.locale)
                .await
                .ok();
            if let Some((status, snap)) = live {
                let upstream = status.upstream.as_ref().map(|u| u.display.as_str());
                if let Some(conflict) = status.conflict
                    && !status.conflicted_files.is_empty()
                {
                    enter_conflict_state(
                        &mut session,
                        conflict,
                        upstream.unwrap_or_else(|| {
                            i18n::repository::remote_branch_fallback(self.locale)
                        }),
                        &status.conflicted_files,
                        None,
                    );
                    snapshot = Some(snap);
                } else if !session.commits.is_empty() {
                    let destination = upstream.unwrap_or(&session.branch).to_owned();
                    enter_push_failed_state(
                        &mut session,
                        &destination,
                        i18n::actions::action_cancelled_summary(self.locale),
                        None,
                    );
                    snapshot = Some(snap);
                }
            }
        }
        if snapshot.is_some() {
            self.coordinator
                .publish_outcome(&self.storage_dir, &mut session)
                .await
                .map_err(action_error)?;
        } else if !session.commits.is_empty() {
            // A live Git read failure is not a storage failure. Retain the verified
            // local receipts without offering a push against an unknown branch.
            session.fail();
            session.summary = i18n::cpush::unverified_commit_title(self.locale).into();
            session.message = Some(WorkflowUiMessage {
                id: format!("unverified-{}", self.run_id),
                kind: "error".into(),
                title: session.summary.clone(),
                description: i18n::cpush::unverified_commit_description(self.locale).into(),
                commits: Some(summarize_commits(&session.commits)),
                scope: None,
                files: None,
                options: None,
                links: None,
                card: None,
                questionnaire: None,
                progress: None,
            });
            self.coordinator
                .publish_outcome(&self.storage_dir, &mut session)
                .await
                .map_err(action_error)?;
            return Ok(self.reply(&session, None));
        } else {
            self.coordinator
                .remove_session_in_memory(&self.target.worktree_id)
                .map_err(action_error)?;
            self.coordinator
                .remove_persisted_session(
                    &self.storage_dir,
                    &self.target.worktree_id,
                    Some(&self.run_id),
                )
                .await
                .map_err(AppError::storage)?;
            session.close();
            session.timeline.clear();
        }
        let reply = self.reply(&session, snapshot);
        (self.raw_emit)(ActionProgressEvent {
            protocol_version: ACTION_PROTOCOL_VERSION,
            session: reply.session.clone(),
            repository_snapshot: reply.repository_snapshot.clone(),
        });
        if cancelled {
            return Ok(reply);
        }
        // A model summary never proves that the host committed the requested scope.
        Err(match outcome {
            Ok(PiTaskOutcome::CustomActionCompleted { summary, .. }) => {
                action_error(if summary.trim().is_empty() {
                    "Model finished without calling commit_exact_scope.".to_owned()
                } else {
                    summary
                })
            }
            Ok(other) => AppError::model(
                AppErrorCode::PiRuntimeError,
                format!("C-Push returned an unexpected event type: {other:?}"),
            ),
            Err(error) => error,
        })
    }
}

fn complete_custom_action(
    session: &mut StoredActionSession,
    mut summary: String,
    branch_notes: Vec<String>,
) {
    let pending = submit_local::pending_note(session).or_else(|| {
        let ledger = &session.submit_ledger;
        let promotion = ledger.recorded_promotion()?;
        (ledger.cleanup.is_none()
            || (session.has_pending_cleanup()
                && ledger.pending_local_cleanup.is_empty()
                && ledger.cleanup.as_ref().is_some_and(|receipt| {
                    receipt.retained_paths.is_empty() && receipt.sync.is_none()
                })))
        .then(|| i18n::actions::submit_cleanup_review(session.locale, &promotion.target_branch))
    });
    if pending.is_some() {
        // A model's success card must not hide a pending host decision.
        if let Some(links) = session.card.take().and_then(|card| card.links) {
            append_unique_links(&mut session.links, links);
        }
        summary.clear();
    }
    if let Some(cleanup) = &session.submit_ledger.cleanup
        && let Some(mut note) = submit_sync::retained_note(session.locale, cleanup)
    {
        // A model's card can incorrectly promise that pulling will resolve retained drafts.
        if let Some(backup) = submit_sync::backup_note(session.locale, cleanup) {
            note.push('\n');
            note.push_str(&backup);
        }
        session.card = Some(MessageUserCard {
            title: submit_sync::retained_title(session.locale, cleanup),
            subtitle: None,
            tone: Some(MessageTone::Warning),
            blocks: None,
            links: session.card.take().and_then(|card| card.links),
        });
        summary = note;
    } else {
        submit_sync::apply_sync_notice(session, &mut summary);
    }
    if !branch_notes.is_empty() {
        submit_sync::prepend_cleanup_notice(session, &mut summary, branch_notes.join("\n"), false);
    }
    for step in &mut session.timeline {
        if step.state == "active" {
            step.state = "done".into();
        }
    }
    if let Some(reason) = pending {
        summary = format!("{reason}\n{summary}");
        if session.has_pending_cleanup() {
            session.fail();
            submit_recovery::offer_submit_cleanup(session, &summary);
            return;
        }
        session.interrupt();
        session.summary = summary;
        session.message =
            crate::actions::session_store::build_restored_ui_message(session, session.locale);
        return;
    }
    session.finish(ActionOutcome::Completed);
    let title = session
        .card
        .as_ref()
        .map(|c| c.title.clone())
        .unwrap_or_else(|| {
            i18n::actions::action_completed_title(session.locale, &session.action_label)
        });
    let description = session
        .card
        .as_ref()
        .and_then(|c| c.subtitle.clone())
        .unwrap_or_else(|| summary.clone());
    session.summary = if session
        .submit_ledger
        .cleanup
        .as_ref()
        .is_some_and(|c| c.verified_promotion_target.is_some() && !c.retained_paths.is_empty())
    {
        format!("{title}\n{summary}")
    } else {
        summary
    };
    session.message = Some(WorkflowUiMessage {
        id: format!("done-action-{}", session.run_id),
        kind: "done".into(),
        title,
        description,
        scope: None,
        files: None,
        commits: (!session.commits.is_empty()).then(|| summarize_commits(&session.commits)),
        options: None,
        links: (!session.links.is_empty()).then(|| session.links.clone()),
        card: session.card.clone(),
        questionnaire: None,
        progress: None,
    });
}

impl CustomActionCoordinator {
    #[allow(clippy::too_many_arguments)]
    pub(in crate::actions::coordinator) async fn maybe_surface_dangling_conflict_recovery(
        &self,
        storage_dir: &Path,
        store: &RepositoryStore,
        request_id: &str,
        target: &ReadTarget,
        run_state: &Mutex<ActionRunState>,
        build_stored: &impl Fn() -> Option<StoredActionSession>,
        raw_emit: &RawEventEmitFn,
        locale: i18n::LanguageKind,
    ) -> Option<ActionCommandReply> {
        let may_have_caused_conflict = run_state.lock().ok().is_some_and(|state| {
            state.wrote_repo
                || state
                    .recovery_handles
                    .values()
                    .any(|payload| matches!(payload, RecoveryHandlePayload::Conflict { .. }))
        });
        if !may_have_caused_conflict {
            return None;
        }
        let (live, snapshot) = store
            .inspect_live_remote_status(target, false, locale)
            .await
            .ok()?;
        let conflict = live.conflict?;
        if live.conflicted_files.is_empty() {
            return None;
        }
        let upstream = live
            .upstream
            .as_ref()
            .map(|u| u.display.as_str())
            .unwrap_or_else(|| i18n::repository::remote_branch_fallback(locale));
        let mut session = build_stored()?;
        enter_conflict_state(
            &mut session,
            conflict,
            upstream,
            &live.conflicted_files,
            None,
        );
        self.publish_outcome(storage_dir, &mut session).await.ok()?;
        let public = session.to_public();
        raw_emit(ActionProgressEvent {
            protocol_version: ACTION_PROTOCOL_VERSION,
            session: public.clone(),
            repository_snapshot: Some(snapshot.clone()),
        });
        Some(ActionCommandReply {
            protocol_version: ACTION_PROTOCOL_VERSION,
            kind: "action",
            request_id: request_id.to_owned(),
            session: public,
            repository_snapshot: Some(snapshot),
        })
    }
}
