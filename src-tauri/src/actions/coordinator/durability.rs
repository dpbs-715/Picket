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
        let reason = i18n::actions::checkpoint_save_failed(session.locale);
        session.transition(ActionSessionStatus::Failed);
        session.summary = reason.into();
        session.message = Some(WorkflowUiMessage {
            id: format!("checkpoint-failed-{}", session.run_id),
            kind: "error".into(),
            title: session.action_label.clone(),
            description: reason.into(),
            scope: None,
            files: None,
            commits: (!session.commits.is_empty()).then(|| summarize_commits(&session.commits)),
            links: (!session.links.is_empty()).then(|| session.links.clone()),
            options: None,
            card: None,
            questionnaire: None,
            progress: None,
        });
        self.save_session_in_memory(session)?;
        Ok(ActionCommandReply {
            protocol_version: ACTION_PROTOCOL_VERSION,
            kind: "action",
            request_id: request_id.into(),
            session: session.to_public(),
            trusted_action_update: None,
            repository_snapshot: snapshot,
        })
    }
}

impl ActionToolContext {
    pub(super) async fn checkpoint(&self) -> Result<(), PiToolExecutionResult> {
        let mut session = {
            let mut state = self.run_state.lock().map_err(|_| {
                PiToolExecutionResult::checkpoint_failure("Action state is unavailable")
            })?;
            state.apply_progress(ActionSessionStatus::Running, None, None);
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
                .map_err(PiToolExecutionResult::error);
        }
        let snapshot = self
            .store
            .refresh_with_locale(&self.target, self.locale)
            .await
            .ok();
        let reply = self
            .coordinator
            .stop_after_checkpoint_failure(&mut session, &self.request_id, snapshot)
            .map_err(PiToolExecutionResult::error)?;
        if let Ok(mut state) = self.run_state.lock() {
            state.sync_from_stored(&session);
            state.settled_reply = Some(reply.clone());
        }
        (self.raw_emit)(ActionProgressEvent {
            protocol_version: ACTION_PROTOCOL_VERSION,
            session: reply.session,
            repository_snapshot: reply.repository_snapshot,
            trusted_action_update: None,
        });
        Err(PiToolExecutionResult::checkpoint_failure(
            i18n::actions::checkpoint_save_failed(self.locale),
        ))
    }
}
