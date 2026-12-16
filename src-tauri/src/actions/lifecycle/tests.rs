use super::*;
use crate::actions::{
    coordinator::submit_recovery::offer_submit_cleanup, types::ActionSessionSnapshot,
};
use serde_json::{Value, json};

fn session() -> StoredActionSession {
    serde_json::from_value(json!({
        "runId":"run-1", "repositoryId":"repo-1", "worktreeId":"wt-1", "sessionId":"session-1",
        "profile":"cpush", "actionId":"builtin:cpush", "actionLabel":"C-Push", "status":"needsDecision",
        "pendingCallId":"pending", "canRetryRemaining":true,
        "commits":[{"oid":"12345678", "shortOid":"1234567", "branch":"work", "title":"docs: test", "fileIds":["docs"]}]
    })).unwrap()
}

fn interrupted_submission() -> StoredActionSession {
    serde_json::from_value(json!({
        "runId":"run-cleanup", "repositoryId":"repo-orders", "worktreeId":"wt-orders",
        "sessionId":"session-orders", "gitMetadataId":"checkout-orders", "frozenScopeVersion":"scope-orders",
        "profile":"customAction", "actionId":"submit", "actionLabel":"Submit", "status":"interrupted",
        "submitLedger": {
            "promotion":{"sourceBranch":"release", "targetBranch":"test", "prState":"merged"},
            "groups":[{"groupId":"g1", "worktreePath":"/isolated/topic", "remote":"origin", "branch":"topic",
                "prState":"merged", "issueClosed":true, "verifiedHeadSha":"a".repeat(40)}]
        }
    })).unwrap()
}

#[test]
fn submit_cleanup_contract_uses_actions_not_card_or_option_names() {
    let mut session = interrupted_submission();
    assert!(offer_submit_cleanup(&mut session, "Cleanup pending"));
    let message = session.message.as_mut().unwrap();
    message.id = "card-47".into();
    let options = message.options.as_mut().unwrap();
    options[0].id = "choice-x".into();
    options[1].id = "choice-y".into();
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../../shared/fixtures/submit-cleanup.json"
    ))
    .unwrap();
    assert_eq!(serde_json::to_value(session.to_public()).unwrap(), fixture);
    let saved = serde_json::to_value(&session).unwrap();
    assert_eq!(saved["hostDecision"], "submitCleanup");
    assert!(saved.get("step").is_none());
    let mut restored: StoredActionSession = serde_json::from_value(saved).unwrap();
    assert!(restored.awaits_submit_cleanup());
    assert_eq!(restored.to_public(), session.to_public());
    restored.begin_phase(ActionPhase::SubmitCleanup).unwrap();
    assert!(!restored.awaits_submit_cleanup());
    let running = serde_json::to_value(&restored).unwrap();
    assert_eq!(running["step"], json!({"running":"submitCleanup"}));
    assert!(running.get("hostDecision").is_none());
    restored.finish(ActionOutcome::Completed);
    assert_eq!(
        serde_json::to_value(&restored).unwrap()["step"],
        json!({"done":"completed"})
    );
}

#[test]
fn upstream_contract_projects_choices_without_exposing_address_fingerprints() {
    use crate::actions::coordinator::session_helpers::offer_upstream_choices;
    let mut session: StoredActionSession = serde_json::from_value(json!({
        "runId":"run-upstream", "repositoryId":"repo-orders", "worktreeId":"wt-orders",
        "sessionId":"session-orders", "gitMetadataId":"checkout-orders", "frozenScopeVersion":"scope-orders",
        "profile":"cpush", "actionId":"builtin:cpush", "actionLabel":"C-Push", "status":"running",
        "pushAuthorized":true, "branch":"topic"
    })).unwrap();
    let choices: UpstreamChoices = serde_json::from_value(json!({
        "head":"a".repeat(40), "remotes":{"corp":"first-digest", "corp-other":"second-digest"}
    }))
    .unwrap();
    offer_upstream_choices(&mut session, choices);
    let message = session.message.as_mut().unwrap();
    message.id = "question-17".into();
    for (option, id) in message
        .options
        .as_mut()
        .unwrap()
        .iter_mut()
        .zip(["choice-a", "choice-b", "choice-c"])
    {
        option.id = id.into();
    }
    let fixture: Value = serde_json::from_str(include_str!(
        "../../../../shared/fixtures/upstream-choice.json"
    ))
    .unwrap();
    assert_eq!(serde_json::to_value(session.to_public()).unwrap(), fixture);
    let restored: StoredActionSession =
        serde_json::from_slice(&serde_json::to_vec(&session).unwrap()).unwrap();
    assert_eq!(restored.upstream_choices(), session.upstream_choices());
    assert_eq!(restored.to_public(), session.to_public());
}

#[test]
fn only_the_matching_cleanup_decision_can_resume_or_keep_files() {
    use SessionRecoveryAction::*;
    let mut session = interrupted_submission();
    let mut request = SessionRecoveryRequest {
        request_id: "answer".into(),
        target: session.read_target(),
        run_id: Some(session.run_id.clone()),
        message_id: None,
        action: ContinueSubmitCleanup,
        model_id: None,
        locale: None,
    };
    for status in [
        ActionSessionStatus::Done,
        ActionSessionStatus::Cancelled,
        ActionSessionStatus::NeedsDecision,
        ActionSessionStatus::Running,
        ActionSessionStatus::PushFailed,
    ] {
        session.transition(status);
        assert!(!session.await_submit_cleanup());
        assert!(!session.permits_recovery(&request));
    }
    session.transition(ActionSessionStatus::Failed);
    assert!(session.await_submit_cleanup());
    assert!(session.permits_recovery(&request));
    for action in [
        RetryPush {
            set_upstream_remote: None,
        },
        RetryRemainingCommits,
        AgentConflictMerge { instruction: None },
        AbortRebase,
        ManualMerge,
        PullRebase,
        BindRemoteAndPush {
            url: "example".into(),
        },
        SetUpstreamFreeText {
            text: "origin".into(),
        },
    ] {
        request.action = action;
        assert!(!session.permits_recovery(&request));
    }
    request.action = DismissSession;
    assert!(session.permits_recovery(&request));
    request.target.scope_version.clear();
    assert!(!session.permits_recovery(&request));
    request.target = session.read_target();
    request.action = ContinueSubmitCleanup;
    let check = |invalidate: fn(&mut StoredActionSession)| {
        let mut invalid = session.clone();
        invalidate(&mut invalid);
        assert!(!invalid.permits_recovery(&request));
        invalid.transition(ActionSessionStatus::Interrupted);
        assert!(!invalid.await_submit_cleanup());
    };
    check(|s| s.submit_ledger.groups[0].issue_closed = false);
    check(|s| s.submit_ledger.groups[0].verified_head_sha = Some("invalid".into()));
    check(|s| s.submit_ledger.groups[0].worktree_removed = true);
    check(|s| s.submit_ledger.groups[0].pr_state = None);
    check(|s| s.submit_ledger.promotion.as_mut().unwrap().pr_state = Some("open".into()));
    check(|s| s.submit_ledger.promotion = None);
    check(|s| s.profile = ActionProfileKind::Cpush);
    session.pending_call_id = Some("live-approval".into());
    assert!(!session.permits_recovery(&request));
}

#[test]
fn recovery_never_infers_permission_from_an_interactive_status() {
    use SessionRecoveryAction::*;
    let mut session = session();
    session.pending_call_id = None;
    session.step = None;
    session.profile = ActionProfileKind::PullRebase;
    session.frozen_scope_version = "scope".into();
    session.push_authorized = false;
    let mut request = SessionRecoveryRequest {
        request_id: "answer".into(),
        target: session.read_target(),
        run_id: Some(session.run_id.clone()),
        message_id: None,
        action: RetryPush {
            set_upstream_remote: None,
        },
        model_id: None,
        locale: None,
    };
    for status in [
        ActionSessionStatus::Conflict,
        ActionSessionStatus::WaitingManual,
        ActionSessionStatus::NeedsDecision,
        ActionSessionStatus::PushFailed,
    ] {
        session.status = status;
        assert!(
            !session.permits_recovery(&request),
            "standalone pull must never push: {status:?}"
        );
        session.push_authorized = true;
        assert!(
            !session.permits_recovery(&request),
            "a stale flag cannot turn Pull into Push"
        );
        session.push_authorized = false;
    }
    session.profile = ActionProfileKind::Cpush;
    session.branch = "work".into();
    assert!(!session.permits_recovery(&request));
    session.push_authorized = true;
    assert!(
        !session.permits_recovery(&request),
        "legacy failures have no verified destination"
    );
    session.tracked_push = Some(tracked_push());
    assert!(session.permits_recovery(&request));
    for action in [
        AbortRebase,
        ManualMerge,
        AgentConflictMerge { instruction: None },
        RetryRemainingCommits,
    ] {
        request.action = action;
        assert!(!session.permits_recovery(&request));
    }
    for action in [
        DismissSession,
        RetryPush {
            set_upstream_remote: None,
        },
    ] {
        request.action = action;
        request.target = session.read_target();
        request.target.session_id = "other".into();
        assert!(!session.permits_recovery(&request));
        request.target = session.read_target();
        request.target.scope_version = "other".into();
        assert!(!session.permits_recovery(&request));
    }
}

#[test]
fn transitions_reset_pending_state_and_report_only_the_current_activity() {
    let mut session = session();
    assert_eq!(session.to_public().activity, None);
    assert!(session.begin_phase(ActionPhase::Committing).is_err());
    assert!(session.pending_call_id.is_some());
    session.push_authorized = true;
    for (phase, can_cancel) in [
        (ActionPhase::Planning, true),
        (ActionPhase::Executing, true),
        (ActionPhase::Committing, false),
        (ActionPhase::Pushing, false),
        (ActionPhase::ResolvingConflict, true),
        (ActionPhase::SubmitCleanup, false),
    ] {
        session.transition(ActionSessionStatus::Running);
        session.begin_phase(phase).unwrap();
        let snapshot = session.to_public();
        assert_eq!(snapshot.status, ActionSessionStatus::Running);
        assert_eq!(
            snapshot.activity,
            Some(ActionActivity::Running { phase, can_cancel })
        );
        assert!(snapshot.pending_call_id.is_none() && !snapshot.can_retry_remaining);
        assert!(session.begin_phase(ActionPhase::Planning).is_err());
        assert!(session.begin_phase(ActionPhase::Executing).is_err());
        if phase == ActionPhase::Pushing {
            assert!(session.begin_phase(ActionPhase::Committing).is_err());
        }
        assert_eq!(session.to_public(), snapshot);
        session.transition(ActionSessionStatus::PushFailed);
        assert_eq!(session.to_public().activity, None);
    }
}

#[test]
fn finishing_without_a_message_id_preserves_dismissed_and_unrelated_drafts() {
    let mut session = session();
    session.push_authorized = true;
    for (outcome, clear_prompt) in [
        (ActionOutcome::KeptLocal, false),
        (ActionOutcome::Rebased, false),
        (ActionOutcome::Pushed, true),
        (ActionOutcome::CommittedOnly, true),
    ] {
        session.transition(ActionSessionStatus::Running);
        assert!(session.finish(outcome));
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
    session.transition(ActionSessionStatus::Running);
    session.commits.clear();
    assert!(session.finish(ActionOutcome::Skipped));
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
    session.transition(ActionSessionStatus::Running);
    session.profile = ActionProfileKind::CustomAction;
    assert!(session.finish(ActionOutcome::Pushed));
    assert!(!clears(session.to_public()));
}

fn tracked_push() -> BoundRemotePush {
    serde_json::from_value(
        json!({"remoteName":"origin", "addressHash":"digest", "branch":"work",
        "upstreamBranch":"topic", "head":"12345678", "gitMetadataId":"checkout"}),
    )
    .unwrap()
}

#[test]
fn recovery_options_match_the_host_contract_and_round_trip_without_any_message() {
    use crate::actions::coordinator::recovery_options::{
        commit_options, conflict_options, push_options,
    };
    use crate::actions::types::{CPushCommitGroup, WorkflowMessageOption};
    use SessionRecoveryAction::*;
    let mut session = session();
    session.transition(ActionSessionStatus::Running);
    session.frozen_scope_version = "frozen".into();
    session.push_authorized = true;
    session.model_id = "resolver".into();
    session.branch = "work".into();
    let mut cases = Vec::new();
    let mut check = |session: &StoredActionSession,
                     kind: &str,
                     options: Vec<WorkflowMessageOption>| {
        let restored: StoredActionSession =
            serde_json::from_slice(&serde_json::to_vec(session).unwrap()).unwrap();
        assert!(restored.message.is_none());
        let actions: Vec<_> = options
            .into_iter()
            .map(|o| o.recovery_action.unwrap())
            .collect();
        let snapshot = restored.to_public();
        let mut sample = json!({"kind":kind, "status":snapshot.status, "canRetryRemaining":snapshot.can_retry_remaining, "actions":actions});
        if let Some(activity) = snapshot.activity {
            sample["activity"] = json!(activity);
        }
        cases.push(sample);
        for action in [
            RetryRemainingCommits,
            RetryPush {
                set_upstream_remote: None,
            },
            RetryPush {
                set_upstream_remote: Some("wrong".into()),
            },
            AbortRebase,
            ManualMerge,
            AgentConflictMerge { instruction: None },
            DismissSession,
            ContinueSubmitCleanup,
            PullRebase,
        ] {
            let request = SessionRecoveryRequest {
                request_id: "request".into(),
                target: session.read_target(),
                run_id: Some(session.run_id.clone()),
                message_id: None,
                action: action.clone(),
                model_id: None,
                locale: None,
            };
            assert_eq!(
                restored.permits_recovery(&request),
                actions.contains(&action),
                "{kind}: {action:?}"
            );
        }
    };
    let mut paused = session.clone();
    paused.next_step_index = 1;
    paused.planned_groups = ["docs", "app"]
        .into_iter()
        .map(|id| CPushCommitGroup {
            id: id.into(),
            file_ids: vec![id.into()],
            message: id.into(),
            step_request_id: None,
        })
        .collect();
    paused.pause_commits(true);
    check(&paused, "error", commit_options(&paused, false));
    let mut invalid = paused.clone();
    invalid.commits.clear();
    assert!(!invalid.can_retry_remaining());
    assert!(invalid.begin_phase(ActionPhase::Committing).is_err());
    paused.pause_commits(false);
    check(&paused, "error", commit_options(&paused, true));
    session.tracked_push = Some(tracked_push());
    let mut failed = session.clone();
    failed.push_failed();
    check(&failed, "pushFailed", push_options(&failed));
    session.await_conflict(
        serde_json::from_value(json!({"operation":"rebase", "stages":"stages"})).unwrap(),
    );
    check(&session, "conflict", conflict_options(&session));
    session.wait_for_manual_merge();
    check(&session, "waitingManual", conflict_options(&session));
    session.await_continue_push();
    check(&session, "resolved", push_options(&session));
    assert_eq!(
        Value::Array(cases),
        serde_json::from_str::<Value>(include_str!(
            "../../../../shared/fixtures/recovery-decisions.json"
        ))
        .unwrap()
    );
}

#[test]
fn terminal_runs_cannot_restart_or_accept_late_success() {
    for terminal in [
        ActionSessionStatus::Done,
        ActionSessionStatus::Cancelled,
        ActionSessionStatus::Failed,
        ActionSessionStatus::Interrupted,
        ActionSessionStatus::Idle,
    ] {
        let mut closed = session();
        closed.transition(terminal);
        closed.push_authorized = true;
        let before = serde_json::to_value(&closed).unwrap();
        for phase in [
            ActionPhase::Planning,
            ActionPhase::Executing,
            ActionPhase::Committing,
            ActionPhase::Pushing,
            ActionPhase::ResolvingConflict,
            ActionPhase::SubmitCleanup,
        ] {
            assert!(closed.begin_phase(phase).is_err());
        }
        assert!(!closed.finish(ActionOutcome::Pushed));
        closed.wait_for_manual_merge();
        closed.await_continue_push();
        closed.pause_commits(true);
        closed.push_failed();
        assert_eq!(serde_json::to_value(closed).unwrap(), before);
    }
    let mut resumable = interrupted_submission();
    assert!(resumable.await_submit_cleanup());
    assert!(resumable.begin_phase(ActionPhase::Pushing).is_err());
    resumable.begin_phase(ActionPhase::SubmitCleanup).unwrap();
    assert!(resumable.finish(ActionOutcome::Completed));
    assert!(!resumable.await_submit_cleanup());
}
