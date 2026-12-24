//! Host-owned transitions. UI message IDs identify cards, not phases or permissions.
pub(super) mod step_fields;
#[cfg(test)]
mod tests;

use super::{
    policy::is_40_hex_sha,
    types::{
        ActionProfileKind, ActionSessionStatus, FirstRemotePush, SessionRecoveryAction,
        SessionRecoveryRequest, StoredActionSession,
    },
};
use crate::repository::{
    remote::{BoundRemotePush, RebaseConflict, UpstreamChoices},
    types::{RepositorySnapshot, WorktreeSnapshot},
};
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
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum SessionStep {
    Running(ActionPhase),
    Done(ActionOutcome),
    // Stored under a separate v4 key so older readers still recognize every `step` tag.
    #[serde(skip)]
    Awaiting(PendingDecision),
}

/// Private decision evidence stays out of UI snapshots.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum PendingDecision {
    SubmitCleanup,
    ChooseUpstream(UpstreamChoices),
    RemainingCommits,
    KeepLocal,
    ContinuePush,
    Rebase(RebaseConflict),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum HostDecision {
    SubmitCleanup,
    ChooseUpstream,
    RemainingCommits,
    KeepLocal,
    ContinuePush,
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
    NeedsDecision {
        decision: HostDecision,
    },
    Running {
        phase: ActionPhase,
        can_cancel: bool,
    },
    Done {
        outcome: ActionOutcome,
        clear_prompt: bool,
    },
}

impl StoredActionSession {
    // Only the operations below can replace a live step. Never reuse this for
    // follow-ups: those have a new run ID and start with a fresh live loop.
    fn transition(&mut self, status: ActionSessionStatus) {
        self.status = status;
        self.step = None;
        self.pending_call_id = None;
    }

    pub(super) fn begin_phase(&mut self, phase: ActionPhase) -> Result<(), String> {
        use ActionSessionStatus::*;
        let allowed = match self.status {
            Running => match self.step {
                None => true, // A legacy run may predate phase tracking.
                Some(SessionStep::Running(previous)) => match phase {
                    ActionPhase::Committing => {
                        matches!(previous, ActionPhase::Planning | ActionPhase::Committing)
                    }
                    ActionPhase::Pushing => matches!(
                        previous,
                        ActionPhase::Planning
                            | ActionPhase::Committing
                            | ActionPhase::ResolvingConflict
                    ),
                    ActionPhase::SubmitCleanup => matches!(
                        previous,
                        ActionPhase::Executing | ActionPhase::SubmitCleanup
                    ),
                    // Planning and execution start a new run; a resolver starts only from a conflict.
                    _ => false,
                },
                _ => false,
            },
            Conflict => phase == ActionPhase::ResolvingConflict && self.conflict().is_some(),
            PushFailed => phase == ActionPhase::Pushing && self.can_retry_push(),
            NeedsDecision => match phase {
                ActionPhase::Committing => self.can_retry_remaining(),
                ActionPhase::Pushing => {
                    matches!(
                        self.decision(),
                        Some(HostDecision::ChooseUpstream | HostDecision::ContinuePush)
                    ) || (self.step.is_none()
                        && matches!(self.first_remote_push, Some(FirstRemotePush::Approved(_)))
                        && self.can_retry_push())
                }
                ActionPhase::SubmitCleanup => {
                    self.awaits_submit_cleanup() && self.has_pending_cleanup()
                }
                _ => false,
            },
            _ => false,
        };
        if !allowed
            || self.pending_call_id.is_some()
            || (phase == ActionPhase::Pushing && !self.can_push())
        {
            return Err(
                crate::i18n::cpush::cpush_unsupported_reply_state_error(self.locale).into(),
            );
        }
        self.transition(Running);
        self.step = Some(SessionStep::Running(phase));
        Ok(())
    }

    pub(super) fn finish(&mut self, outcome: ActionOutcome) -> bool {
        use ActionSessionStatus::*;
        let allowed = match self.status {
            Running => true,
            Conflict | WaitingManual => {
                matches!(outcome, ActionOutcome::Rebased | ActionOutcome::Pushed)
            }
            PushFailed => matches!(outcome, ActionOutcome::Pushed | ActionOutcome::KeptLocal),
            NeedsDecision => {
                outcome == ActionOutcome::KeptLocal
                    || (outcome == ActionOutcome::Completed && self.awaits_submit_cleanup())
            }
            _ => false,
        };
        // Reconciliation may observe a push that the user performed outside
        // Picket. Reporting it never grants this session permission to push.
        if !allowed
            || (outcome == ActionOutcome::Pushed
                && !self.can_push()
                && !matches!(self.status, Conflict | WaitingManual))
        {
            return false;
        }
        self.transition(Done);
        self.step = Some(SessionStep::Done(outcome));
        self.first_remote_push = None;
        self.tracked_push = None;
        true
    }

    pub(super) fn fail(&mut self) {
        if self.status == ActionSessionStatus::Running {
            self.transition(ActionSessionStatus::Failed);
        }
    }

    pub(super) fn cancel(&mut self) {
        if self.status == ActionSessionStatus::Running {
            self.transition(ActionSessionStatus::Cancelled);
        }
    }

    pub(super) fn close(&mut self) {
        if self.status.is_active() {
            self.transition(ActionSessionStatus::Idle);
            self.first_remote_push = None;
            self.tracked_push = None;
            self.message = None;
        }
    }

    pub(super) fn interrupt(&mut self) {
        if self.status.is_active() {
            self.transition(ActionSessionStatus::Interrupted);
        }
    }

    pub(super) fn push_failed(&mut self) {
        if matches!(
            self.status,
            ActionSessionStatus::Running
                | ActionSessionStatus::Conflict
                | ActionSessionStatus::WaitingManual
        ) {
            self.transition(ActionSessionStatus::PushFailed);
        }
    }

    pub(super) fn await_first_push(&mut self) {
        if matches!(
            self.status,
            ActionSessionStatus::Running | ActionSessionStatus::NeedsDecision
        ) && self.first_push_tip().is_some()
            && self.pending_call_id.is_none()
            && !matches!(self.step, Some(SessionStep::Awaiting(_)))
        {
            self.transition(ActionSessionStatus::NeedsDecision);
            self.first_remote_push = Some(FirstRemotePush::AwaitingDestination);
        }
    }

    pub(super) fn forget_dead_call(&mut self) {
        self.pending_call_id = None;
    }

    /// Recorded evidence can justify offering recovery, never a Git write by itself.
    pub(super) fn has_pending_cleanup(&self) -> bool {
        let ledger = &self.submit_ledger;
        let Some(promotion) = &ledger.promotion else {
            return false;
        };
        self.profile == ActionProfileKind::CustomAction
            && !self.session_id.is_empty()
            && !self.frozen_scope_version.is_empty()
            && self.first_remote_push.is_none()
            && promotion.pr_state.as_deref() == Some("merged")
            && !promotion.source_branch.trim().is_empty()
            && !promotion.target_branch.trim().is_empty()
            && promotion.source_branch != promotion.target_branch
            && ledger.groups.iter().any(|g| {
                !g.worktree_removed
                    || ledger
                        .pending_local_cleanup
                        .get(&g.group_id)
                        .is_some_and(|pending| {
                            pending.run_id == self.run_id && pending.delete_branch == Some(true)
                        })
            })
            && ledger.groups.iter().all(|g| {
                g.issue_closed
                    && g.pr_state.as_deref() == Some("merged")
                    && g.verified_head_sha.as_deref().is_some_and(is_40_hex_sha)
                    && (g
                        .worktree_path
                        .as_ref()
                        .is_some_and(|s| !s.trim().is_empty())
                        || (ledger.cleanup.is_none()
                            && self.git_metadata_id.is_some()
                            && !self.frozen_files.is_empty()
                            && g.pr_number.is_some()))
                    && [&g.remote, &g.branch]
                        .iter()
                        .all(|field| field.as_deref().is_some_and(|s| !s.trim().is_empty()))
            })
    }

    pub(super) fn await_submit_cleanup(&mut self) -> bool {
        if !matches!(
            self.status,
            ActionSessionStatus::Failed | ActionSessionStatus::Interrupted
        ) || self.pending_call_id.is_some()
            || !self.has_pending_cleanup()
        {
            return false;
        }
        self.transition(ActionSessionStatus::NeedsDecision);
        self.step = Some(SessionStep::Awaiting(PendingDecision::SubmitCleanup));
        true
    }

    pub(super) fn awaits_submit_cleanup(&self) -> bool {
        self.step == Some(SessionStep::Awaiting(PendingDecision::SubmitCleanup))
            && self.status == ActionSessionStatus::NeedsDecision
            && self.profile == ActionProfileKind::CustomAction
            && self.pending_call_id.is_none()
    }

    fn can_choose_upstream(&self, choices: &UpstreamChoices) -> bool {
        self.pending_call_id.is_none()
            && self.git_metadata_id.is_some()
            && !self.session_id.is_empty()
            && !self.frozen_scope_version.is_empty()
            && choices.names().next().is_some()
            && self.first_remote_push.is_none()
            && self.can_push()
            && match self.profile {
                ActionProfileKind::CustomAction => true,
                ActionProfileKind::Cpush => self.commits.last().is_none_or(|commit| {
                    commit.branch == self.branch && commit.oid == choices.head()
                }),
                _ => false,
            }
    }

    pub(super) fn await_upstream(&mut self, choices: UpstreamChoices) -> bool {
        if !matches!(
            self.status,
            ActionSessionStatus::Running | ActionSessionStatus::NeedsDecision
        ) || self
            .step
            .as_ref()
            .is_some_and(|step| !matches!(step, SessionStep::Running(_)))
            || !self.can_choose_upstream(&choices)
        {
            return false;
        }
        self.transition(ActionSessionStatus::NeedsDecision);
        self.step = Some(SessionStep::Awaiting(PendingDecision::ChooseUpstream(
            choices,
        )));
        true
    }

    pub(super) fn upstream_choices(&self) -> Option<&UpstreamChoices> {
        match &self.step {
            Some(SessionStep::Awaiting(PendingDecision::ChooseUpstream(choices)))
                if self.status == ActionSessionStatus::NeedsDecision
                    && self.can_choose_upstream(choices) =>
            {
                Some(choices)
            }
            _ => None,
        }
    }

    pub(super) fn can_push(&self) -> bool {
        matches!(
            self.profile,
            ActionProfileKind::Cpush | ActionProfileKind::CustomAction
        ) && self.push_authorized
            && self.next_step_index == self.planned_groups.len()
    }

    pub(super) fn expected_tip(&self) -> Option<&str> {
        match self.commits.last() {
            Some(commit) => (commit.branch == self.branch).then_some(commit.oid.as_str()),
            None => self.initial_head.as_deref(),
        }
    }

    fn plan_progress_matches(&self) -> bool {
        self.profile == ActionProfileKind::Cpush
            && self.first_remote_push.is_none()
            && self.next_step_index < self.planned_groups.len()
            && self.commits.len() == self.next_step_index
            && self
                .commits
                .iter()
                .zip(&self.planned_groups)
                .all(|(commit, group)| {
                    commit.branch == self.branch
                        && commit.file_ids == group.file_ids
                        && !commit.oid.is_empty()
                })
    }

    pub(super) fn plan_matches_tree(&self, tree: &WorktreeSnapshot) -> bool {
        self.plan_progress_matches()
            && tree.worktree_id == self.worktree_id
            && self.matches_checkout(&tree.repository_id, tree.git_metadata_id.as_deref())
            && tree.read_error.is_none()
            && !tree.detached
            && tree.branch == self.branch
            && !tree.files.iter().any(|file| file.status == "U")
            && tree.head.as_deref() == self.expected_tip()
    }

    pub(super) fn pause_commits(&mut self, retryable: bool) {
        if !matches!(
            self.status,
            ActionSessionStatus::Running | ActionSessionStatus::NeedsDecision
        ) || self.pending_call_id.is_some()
            || self.first_remote_push.is_some()
            || (self.status == ActionSessionStatus::NeedsDecision
                && !matches!(
                    self.step,
                    None | Some(SessionStep::Awaiting(PendingDecision::RemainingCommits))
                ))
        {
            return;
        }
        // A contradictory execution/completion record may be closed but cannot
        // grant permission to retry a write.
        let decision = if retryable
            && self.plan_progress_matches()
            && !matches!(self.step, Some(SessionStep::Done(_)))
        {
            PendingDecision::RemainingCommits
        } else {
            PendingDecision::KeepLocal
        };
        self.transition(ActionSessionStatus::NeedsDecision);
        self.step = Some(SessionStep::Awaiting(decision));
    }

    pub(super) fn matches_recovery_tree(&self, tree: &WorktreeSnapshot) -> bool {
        tree.worktree_id == self.worktree_id
            && self.matches_checkout(&tree.repository_id, tree.git_metadata_id.as_deref())
            && tree.read_error.is_none()
            && !tree.detached
            && tree.branch == self.branch
            && tree.head.is_some()
            && !tree.files.iter().any(|f| f.status == "U")
            && (self.status != ActionSessionStatus::PushFailed
                || tree.head.as_deref() == self.expected_tip())
    }

    pub(super) fn await_continue_push(&mut self) {
        if !(matches!(
            self.status,
            ActionSessionStatus::Conflict | ActionSessionStatus::WaitingManual
        ) || (self.status == ActionSessionStatus::NeedsDecision && self.step.is_none()))
            || !self.can_retry_push()
            || self.first_remote_push.is_some()
            || self.pending_call_id.is_some()
        {
            return;
        }
        self.transition(ActionSessionStatus::NeedsDecision);
        self.step = Some(SessionStep::Awaiting(PendingDecision::ContinuePush));
    }

    pub(super) fn await_conflict(&mut self, conflict: RebaseConflict) {
        if !matches!(
            self.status,
            ActionSessionStatus::Running
                | ActionSessionStatus::Conflict
                | ActionSessionStatus::WaitingManual
        ) || self.first_remote_push.is_some()
            || self.next_step_index != self.planned_groups.len()
        {
            return;
        }
        self.transition(ActionSessionStatus::Conflict);
        self.step = Some(SessionStep::Awaiting(PendingDecision::Rebase(conflict)));
    }

    pub(super) fn wait_for_manual_merge(&mut self) {
        if self.status == ActionSessionStatus::Conflict && self.conflict().is_some() {
            self.status = ActionSessionStatus::WaitingManual;
        }
    }

    pub(super) fn conflict(&self) -> Option<&RebaseConflict> {
        match &self.step {
            Some(SessionStep::Awaiting(PendingDecision::Rebase(conflict)))
                if matches!(
                    self.status,
                    ActionSessionStatus::Conflict | ActionSessionStatus::WaitingManual
                ) && self.first_remote_push.is_none()
                    && self.next_step_index == self.planned_groups.len() =>
            {
                Some(conflict)
            }
            _ => None,
        }
    }

    pub(super) fn decision(&self) -> Option<HostDecision> {
        if self.status != ActionSessionStatus::NeedsDecision
            || self.pending_call_id.is_some()
            || self.first_remote_push.is_some()
        {
            return None;
        }
        let Some(SessionStep::Awaiting(decision)) = &self.step else {
            return None;
        };
        match decision {
            PendingDecision::SubmitCleanup if self.awaits_submit_cleanup() => {
                Some(HostDecision::SubmitCleanup)
            }
            PendingDecision::ChooseUpstream(_) if self.upstream_choices().is_some() => {
                Some(HostDecision::ChooseUpstream)
            }
            PendingDecision::RemainingCommits if self.plan_progress_matches() => {
                Some(HostDecision::RemainingCommits)
            }
            PendingDecision::KeepLocal => Some(HostDecision::KeepLocal),
            PendingDecision::ContinuePush if self.can_retry_push() => {
                Some(HostDecision::ContinuePush)
            }
            _ => None,
        }
    }

    pub(super) fn can_retry_remaining(&self) -> bool {
        self.decision() == Some(HostDecision::RemainingCommits)
    }

    /// An interactive status by itself never grants a write or a new operation.
    pub(super) fn permits_recovery(&self, request: &SessionRecoveryRequest) -> bool {
        use SessionRecoveryAction::*;
        if self.pending_call_id.is_some()
            || self.session_id != request.target.session_id
            || self.frozen_scope_version != request.target.scope_version
            || self.repository_id != request.target.repository_id
            || self.worktree_id != request.target.worktree_id
            || request.run_id.as_deref() != Some(&self.run_id)
        {
            return false;
        }
        match self.status {
            ActionSessionStatus::PushFailed if self.step.is_none() => match &request.action {
                DismissSession => true,
                RetryPush {
                    set_upstream_remote: None,
                } => self.can_retry_push(),
                _ => false,
            },
            ActionSessionStatus::Conflict | ActionSessionStatus::WaitingManual
                if self.conflict().is_some() =>
            {
                match request.action {
                    AbortRebase => true,
                    ManualMerge | AgentConflictMerge { .. } => {
                        self.status == ActionSessionStatus::Conflict
                    }
                    _ => false,
                }
            }
            ActionSessionStatus::NeedsDecision
                if self.step.is_none() && self.awaiting_first_push_tip().is_some() =>
            {
                matches!(request.action, BindRemoteAndPush { .. } | DismissSession)
            }
            ActionSessionStatus::NeedsDecision => match (self.decision(), &request.action) {
                (Some(_), DismissSession) => true,
                (Some(HostDecision::SubmitCleanup), ContinueSubmitCleanup) => {
                    self.has_pending_cleanup()
                }
                (Some(HostDecision::RemainingCommits), RetryRemainingCommits)
                | (
                    Some(HostDecision::ContinuePush),
                    RetryPush {
                        set_upstream_remote: None,
                    },
                )
                | (
                    Some(HostDecision::ChooseUpstream),
                    SetUpstreamFreeText { .. }
                    | RetryPush {
                        set_upstream_remote: Some(_),
                    },
                ) => true,
                _ => false,
            },
            _ => false,
        }
    }

    pub(super) fn retry_binding(&self) -> Option<&BoundRemotePush> {
        if !self.can_push() {
            return None;
        }
        match (&self.first_remote_push, &self.tracked_push) {
            (None, Some(binding))
                if binding.tracks_branch(&self.branch)
                    && binding.matches_tip(&self.branch, self.expected_tip()?) =>
            {
                Some(binding)
            }
            (Some(FirstRemotePush::Approved(approval)), None)
                if self
                    .first_push_tip()
                    .is_some_and(|tip| approval.matches_tip(&tip.branch, &tip.oid)) =>
            {
                Some(approval)
            }
            _ => None,
        }
    }

    pub(super) fn can_retry_push(&self) -> bool {
        self.retry_binding().is_some()
    }

    pub(super) fn update_rebased_push(&mut self, snapshot: &RepositorySnapshot) {
        if let Some(binding) = &self.tracked_push
            && let Some(tree) = snapshot.worktrees.iter().find(|tree| {
                tree.worktree_id == self.worktree_id && tree.repository_id == self.repository_id
            })
            && let Some(rebased) = binding.after_rebase(tree)
        {
            self.tracked_push = Some(rebased);
        }
    }

    pub(super) fn activity(&self) -> Option<ActionActivity> {
        match (self.status, self.step.as_ref()?) {
            (ActionSessionStatus::NeedsDecision, _) => self
                .decision()
                .map(|decision| ActionActivity::NeedsDecision { decision }),
            (ActionSessionStatus::Running, SessionStep::Running(phase)) => {
                Some(ActionActivity::Running {
                    phase: *phase,
                    can_cancel: matches!(
                        phase,
                        ActionPhase::Planning
                            | ActionPhase::Executing
                            | ActionPhase::ResolvingConflict
                    ),
                })
            }
            (ActionSessionStatus::Done, SessionStep::Done(outcome)) => Some(ActionActivity::Done {
                outcome: *outcome,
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
