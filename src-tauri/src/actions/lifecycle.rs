//! Host-owned transitions. UI message IDs identify cards, not phases or permissions.
#[cfg(test)]
mod tests;

use super::types::{ActionProfileKind, ActionSessionStatus, StoredActionSession};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum ActionPhase {
    Planning,
    Executing,
    Committing,
    Pushing,
    ResolvingConflict,
    SubmitCleanup,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum ActionOutcome {
    Pushed,
    CommittedOnly,
    Skipped,
    KeptLocal,
    Rebased,
    Completed,
}

/// The stored fact, without UI decisions. Older records can omit this field.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SessionStep {
    Running(ActionPhase),
    Done(ActionOutcome),
}

/// Only the host projects these hints. Cancellation and recovery still require
/// the original run ID and the usual host checks.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ActionActivity {
    Running {
        phase: ActionPhase,
        can_cancel: bool,
    },
    Done {
        outcome: ActionOutcome,
        clear_prompt: bool,
    },
}

impl SessionStep {
    pub(super) fn agent(
        profile: ActionProfileKind,
        status: ActionSessionStatus,
        phase: Option<ActionPhase>,
    ) -> Option<Self> {
        match status {
            ActionSessionStatus::Running => Some(Self::Running(phase.unwrap_or(match profile {
                ActionProfileKind::Cpush => ActionPhase::Planning,
                ActionProfileKind::ResolveConflict => ActionPhase::ResolvingConflict,
                _ => ActionPhase::Executing,
            }))),
            ActionSessionStatus::Done if profile == ActionProfileKind::CustomAction => {
                Some(Self::Done(ActionOutcome::Completed))
            }
            _ => None,
        }
    }
}

impl StoredActionSession {
    /// A transition out of a live tool call always consumes its question and retry flags.
    pub(super) fn transition(&mut self, status: ActionSessionStatus) {
        self.status = status;
        self.step = None;
        self.pending_call_id = None;
        self.can_retry_remaining = false;
    }

    pub(super) fn begin_phase(&mut self, phase: ActionPhase) {
        self.transition(ActionSessionStatus::Running);
        self.step = Some(SessionStep::Running(phase));
    }

    pub(super) fn finish(&mut self, outcome: ActionOutcome) {
        self.transition(ActionSessionStatus::Done);
        self.step = Some(SessionStep::Done(outcome));
    }

    pub(super) fn activity(&self) -> Option<ActionActivity> {
        match (self.status, self.step?) {
            (ActionSessionStatus::Running, SessionStep::Running(phase)) => {
                Some(ActionActivity::Running {
                    phase,
                    can_cancel: matches!(
                        phase,
                        ActionPhase::Planning
                            | ActionPhase::Executing
                            | ActionPhase::ResolvingConflict
                    ),
                })
            }
            (ActionSessionStatus::Done, SessionStep::Done(outcome)) => Some(ActionActivity::Done {
                outcome,
                clear_prompt: self.profile == ActionProfileKind::Cpush
                    && matches!(
                        outcome,
                        ActionOutcome::Pushed
                            | ActionOutcome::CommittedOnly
                            | ActionOutcome::Skipped
                    )
                    && (!self.commits.is_empty() || !self.skipped_file_ids.is_empty()),
            }),
            _ => None,
        }
    }
}
