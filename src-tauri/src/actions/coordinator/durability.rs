//! A recovery checkpoint is a promise to the next process, not just a progress event.
#[cfg(test)]
mod tests;

use super::{
    CustomActionCoordinator, context::ActionToolContext, session_helpers::summarize_commits,
};
use crate::{
    actions::types::*, i18n, pi_runtime::PiToolExecutionResult,
    repository::types::RepositorySnapshot,
};
use std::path::Path;

impl CustomActionCoordinator {
    /// A completed external operation cannot be undone by a failed session save.
    /// Preserve its actual result and tell the user that restart recovery is uncertain.
    pub(super) async fn publish_outcome(
        &self,
        dir: &Path,
        session: &mut StoredActionSession,
    ) -> Result<(), String> {
        if self.persist_session(dir, session).await.is_err() {
            let warning = i18n::actions::checkpoint_save_failed(session.locale);
            if let Some(message) = &mut session.message {
                message.description.push_str("\n\n");
                message.description.push_str(warning);
            }
            session.summary.push_str("\n\n");
            session.summary.push_str(warning);
        }
        self.save_session_in_memory(session)
    }

    /// Do not ask the model to repeat a tool whose effects may already be visible.
    pub(super) fn stop_after_checkpoint_failure(
        &self,
        session: &mut StoredActionSession,
        request_id: &str,
        snapshot: Option<RepositorySnapshot>,
    ) -> Result<ActionCommandReply, String> {
        let mut reason = i18n::actions::checkpoint_save_failed(session.locale).to_owned();
        session.fail();
        super::submit_sync::apply_sync_notice(session, &mut reason);
        session.summary = reason.clone();
        session.message = Some(WorkflowUiMessage {
            id: format!("checkpoint-failed-{}", session.run_id),
            kind: "error".into(),
            title: session.action_label.clone(),
            description: reason.clone(),
            scope: None,
            files: None,
            commits: (!session.commits.is_empty()).then(|| summarize_commits(&session.commits)),
            links: (!session.links.is_empty()).then(|| session.links.clone()),
            options: None,
            card: None,
            questionnaire: None,
            progress: None,
        });
        if !session.submit_ledger.pending_local_cleanup.is_empty() {
            super::submit_recovery::offer_submit_cleanup(session, &reason);
        }
        self.save_session_in_memory(session)?;
        Ok(ActionCommandReply {
            protocol_version: ACTION_PROTOCOL_VERSION,
            kind: "action",
            request_id: request_id.into(),
            session: session.to_public(),
            repository_snapshot: snapshot,
        })
    }
}

/// A failed checkpoint after a write must stop the workflow, not become a
/// recoverable per-file or per-branch error.
#[derive(Debug)]
pub(super) enum StepError {
    Failed(String),
    Checkpoint(String),
}

impl From<String> for StepError {
    fn from(reason: String) -> Self {
        Self::Failed(reason)
    }
}

impl From<StepError> for PiToolExecutionResult {
    fn from(error: StepError) -> Self {
        match error {
            StepError::Failed(reason) => Self::error(reason),
            StepError::Checkpoint(reason) => Self::checkpoint_failure(&reason),
        }
    }
}

impl ActionToolContext {
    /// Pi tool entry points only. Host operations propagate the typed failure.
    pub(super) async fn checkpoint(&self) -> Result<(), PiToolExecutionResult> {
        self.save_checkpoint().await.map_err(Into::into)
    }

    pub(super) async fn save_checkpoint(&self) -> Result<(), StepError> {
        let mut session = {
            let state = self
                .run_state
                .lock()
                .map_err(|_| StepError::Checkpoint("Action state is unavailable".into()))?;
            if !state.running() {
                return Err(StepError::Checkpoint("Action is not running.".into()));
            }
            state.to_stored_session(&self.persist_meta())
        };
        if self
            .coordinator
            .persist_session(&self.storage_dir, &session)
            .await
            .is_ok()
        {
            return self
                .coordinator
                .save_session_in_memory(&session)
                .map_err(StepError::Checkpoint);
        }
        let snapshot = self
            .store
            .refresh_with_locale(&self.target, self.locale)
            .await
            .ok();
        let reply = self
            .coordinator
            .stop_after_checkpoint_failure(&mut session, &self.request_id, snapshot)
            .map_err(StepError::Checkpoint)?;
        self.accept_tool_reply(reply.clone())
            .map_err(StepError::Checkpoint)?;
        (self.raw_emit)(ActionProgressEvent {
            protocol_version: ACTION_PROTOCOL_VERSION,
            session: reply.session,
            repository_snapshot: reply.repository_snapshot,
        });
        Err(StepError::Checkpoint(
            i18n::actions::checkpoint_save_failed(self.locale).into(),
        ))
    }
}
