use super::*;
use crate::actions::types::ActionSessionSnapshot;
use serde_json::json;

fn session() -> StoredActionSession {
    serde_json::from_value(json!({
        "runId":"run-1", "repositoryId":"repo-1", "worktreeId":"wt-1", "sessionId":"session-1",
        "profile":"cpush", "actionId":"builtin:cpush", "actionLabel":"C-Push", "status":"needsDecision",
        "pendingCallId":"pending", "canRetryRemaining":true,
        "commits":[{"oid":"12345678", "shortOid":"1234567", "branch":"work", "title":"docs: test", "fileIds":["docs"]}]
    })).unwrap()
}

#[test]
fn transitions_reset_pending_state_and_report_only_the_current_activity() {
    let mut session = session();
    assert_eq!(session.to_public().activity, None);
    for (phase, can_cancel) in [
        (ActionPhase::Planning, true),
        (ActionPhase::Executing, true),
        (ActionPhase::Committing, false),
        (ActionPhase::Pushing, false),
        (ActionPhase::ResolvingConflict, true),
        (ActionPhase::SubmitCleanup, false),
    ] {
        session.begin_phase(phase);
        let snapshot = session.to_public();
        assert_eq!(snapshot.status, ActionSessionStatus::Running);
        assert_eq!(
            snapshot.activity,
            Some(ActionActivity::Running { phase, can_cancel })
        );
        assert!(snapshot.pending_call_id.is_none() && !snapshot.can_retry_remaining);
        session.transition(ActionSessionStatus::PushFailed);
        assert_eq!(session.to_public().activity, None);
    }
}

#[test]
fn finishing_without_a_message_id_preserves_dismissed_and_unrelated_drafts() {
    let mut session = session();
    for (outcome, clear_prompt) in [
        (ActionOutcome::KeptLocal, false),
        (ActionOutcome::Rebased, false),
        (ActionOutcome::Pushed, true),
        (ActionOutcome::CommittedOnly, true),
    ] {
        session.finish(outcome);
        let restored: StoredActionSession =
            serde_json::from_slice(&serde_json::to_vec(&session).unwrap()).unwrap();
        assert_eq!(
            restored.to_public().activity,
            Some(ActionActivity::Done {
                outcome,
                clear_prompt
            })
        );
    }
    session.commits.clear();
    session.finish(ActionOutcome::Skipped);
    let clears = |snapshot: ActionSessionSnapshot| {
        matches!(
            snapshot.activity,
            Some(ActionActivity::Done {
                clear_prompt: true,
                ..
            })
        )
    };
    assert!(!clears(session.to_public()));
    session.skipped_file_ids.push("docs".into());
    assert!(clears(session.to_public()));
    session.profile = ActionProfileKind::CustomAction;
    session.finish(ActionOutcome::Pushed);
    assert!(!clears(session.to_public()));
}
