//! Render the same host decisions on the first attempt and after a restart.
use crate::{
    actions::{lifecycle::HostDecision, types::*},
    i18n::cpush as copy,
};

fn option(
    id: &str,
    action: SessionRecoveryAction,
    label: &str,
    recommended: bool,
) -> WorkflowMessageOption {
    WorkflowMessageOption {
        id: id.into(),
        recovery_action: Some(action),
        label: label.into(),
        recommended: recommended.then_some(true),
    }
}

pub(in crate::actions) fn commit_options(
    session: &StoredActionSession,
    interrupted: bool,
) -> Vec<WorkflowMessageOption> {
    let locale = session.locale;
    let landed = !session.commits.is_empty();
    let retry = session.can_retry_remaining();
    let mut options = Vec::new();
    if retry {
        let label = if interrupted {
            copy::cpush_option_confirm_continue_remaining(locale)
        } else {
            copy::cpush_option_retry_remaining(locale)
        };
        options.push(option(
            "retry-remaining",
            SessionRecoveryAction::RetryRemainingCommits,
            label,
            true,
        ));
    }
    let dismiss = if interrupted {
        copy::cpush_option_dismiss_interrupted(locale, landed)
    } else {
        copy::cpush_option_close_or_keep_completed(locale, landed)
    };
    options.push(option(
        "dismiss-session",
        SessionRecoveryAction::DismissSession,
        dismiss,
        !retry,
    ));
    options
}

pub(in crate::actions) fn push_options(
    session: &StoredActionSession,
) -> Vec<WorkflowMessageOption> {
    let locale = session.locale;
    let resolved = session.decision() == Some(HostDecision::ContinuePush);
    let mut options = Vec::new();
    if resolved || session.can_retry_push() {
        let (id, label) = if resolved {
            ("continue-push", copy::cpush_option_continue_push(locale))
        } else {
            ("retry-push", copy::cpush_option_retry_push(locale))
        };
        options.push(option(
            id,
            SessionRecoveryAction::RetryPush {
                set_upstream_remote: None,
            },
            label,
            true,
        ));
    }
    let dismiss = if resolved {
        copy::cpush_option_skip_push_keep_local(locale)
    } else {
        copy::cpush_option_keep_local_end(locale)
    };
    options.push(option(
        "dismiss-session",
        SessionRecoveryAction::DismissSession,
        dismiss,
        false,
    ));
    options
}

pub(in crate::actions) fn conflict_options(
    session: &StoredActionSession,
) -> Vec<WorkflowMessageOption> {
    let locale = session.locale;
    let mut options = Vec::new();
    if session.conflict().is_none() {
        return options;
    }
    if session.status == ActionSessionStatus::Conflict {
        let has_model = !session.model_id.is_empty();
        if has_model {
            options.push(option(
                "agent-merge",
                SessionRecoveryAction::AgentConflictMerge { instruction: None },
                copy::cpush_option_agent_merge(locale),
                true,
            ));
        }
        options.push(option(
            "manual-merge",
            SessionRecoveryAction::ManualMerge,
            copy::cpush_option_manual_merge(locale),
            !has_model,
        ));
    }
    options.push(option(
        "abort-rebase",
        SessionRecoveryAction::AbortRebase,
        copy::cpush_option_abort_rebase(locale, !session.commits.is_empty()),
        false,
    ));
    options
}
