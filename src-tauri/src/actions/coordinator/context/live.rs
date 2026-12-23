//! One live tool loop. A user reply resumes exactly one call; a model result
//! or a host handoff closes the loop. A follow-up always gets a new loop.
use super::ActionRunState;
use crate::{actions::types::*, error::AppError};

use std::ops::ControlFlow;

type RunResult = Result<ActionCommandReply, AppError>;

#[derive(Default)]
pub(in crate::actions::coordinator) enum LiveRun {
    #[default]
    Running,
    Question(String),
    Cancelled,
    Settling,
    Finished(Box<RunResult>),
}

impl ActionRunState {
    pub(in crate::actions::coordinator) fn running(&self) -> bool {
        matches!(self.live, LiveRun::Running)
    }

    pub(in crate::actions::coordinator) fn accepts_progress(&self) -> bool {
        matches!(self.live, LiveRun::Running | LiveRun::Question(_))
    }

    pub(in crate::actions::coordinator) fn pending_call(&self) -> Option<&str> {
        match &self.live {
            LiveRun::Question(id) => Some(id),
            _ => None,
        }
    }

    pub(in crate::actions::coordinator) fn apply_progress(
        &mut self,
        status: ActionSessionStatus,
        call: Option<String>,
        message: Option<WorkflowUiMessage>,
    ) -> bool {
        if !self.running() {
            return false;
        }
        match (status, call) {
            (ActionSessionStatus::NeedsDecision, Some(id)) if !id.trim().is_empty() => {
                self.live = LiveRun::Question(id)
            }
            (ActionSessionStatus::Running, None) => {}
            _ => return false,
        }
        if message.is_some() {
            self.message = message;
        }
        true
    }

    pub(in crate::actions::coordinator) fn answer_call(&mut self, call_id: &str) {
        if self.pending_call() == Some(call_id) {
            self.live = LiveRun::Running;
            self.message = None;
        }
    }

    pub(in crate::actions::coordinator) fn cancel(&mut self) {
        if self.accepts_progress() {
            self.transfer_conflict = None;
            self.pending_upstream = None;
            self.outputs.close();
            self.live = LiveRun::Cancelled;
        }
    }

    #[cfg(test)]
    pub(in crate::actions::coordinator) fn settled_reply(&self) -> Option<&ActionCommandReply> {
        match &self.live {
            LiveRun::Finished(result) => result.as_ref().as_ref().ok(),
            _ => None,
        }
    }

    /// Claim settlement before the first await. Concurrent completions must not
    /// perform a second Git check, branch update or publication.
    pub(in crate::actions::coordinator) fn begin_settlement(
        &mut self,
    ) -> ControlFlow<Box<RunResult>, bool> {
        let cancelled = match &self.live {
            LiveRun::Finished(result) => return ControlFlow::Break(result.clone()),
            LiveRun::Settling => {
                return ControlFlow::Break(Box::new(Err(AppError::internal(
                    "Action settlement already in progress.",
                ))));
            }
            LiveRun::Cancelled => true,
            LiveRun::Running | LiveRun::Question(_) => false,
        };
        self.live = LiveRun::Settling;
        ControlFlow::Continue(cancelled)
    }

    pub(in crate::actions::coordinator) fn may_finish_update(&self) -> bool {
        matches!(self.live, LiveRun::Running | LiveRun::Settling)
    }

    pub(in crate::actions::coordinator) fn finish_run(&mut self, result: RunResult) {
        if matches!(self.live, LiveRun::Finished(_) | LiveRun::Cancelled) {
            return;
        }
        self.pending_upstream = None;
        self.qa_confirmed = false;
        self.recovery_handles.clear();
        self.transfer_conflict = None;
        self.outputs.close();
        self.live = LiveRun::Finished(Box::new(result));
    }

    pub(super) fn project_run(
        &self,
        profile: ActionProfileKind,
    ) -> (ActionSessionStatus, Option<SessionStep>) {
        match &self.live {
            LiveRun::Question(_) => (ActionSessionStatus::NeedsDecision, None),
            LiveRun::Cancelled => (ActionSessionStatus::Cancelled, None),
            LiveRun::Finished(result) => (
                result
                    .as_ref()
                    .as_ref()
                    .map_or(ActionSessionStatus::Failed, |r| r.session.status),
                None,
            ),
            LiveRun::Running | LiveRun::Settling => {
                let phase = self.running_phase.unwrap_or(match profile {
                    ActionProfileKind::Cpush => ActionPhase::Planning,
                    ActionProfileKind::ResolveConflict => ActionPhase::ResolvingConflict,
                    _ => ActionPhase::Executing,
                });
                (
                    ActionSessionStatus::Running,
                    Some(SessionStep::Running(phase)),
                )
            }
        }
    }
}
