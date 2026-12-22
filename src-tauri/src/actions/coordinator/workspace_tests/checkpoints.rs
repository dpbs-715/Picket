use super::*;
use crate::actions::coordinator::tools_submit::handle_record_action_checkpoint;

#[tokio::test]
async fn display_cards_stay_live_until_a_checkpoint_and_links_are_saved_immediately() {
    use crate::actions::coordinator::tools_cli::handle_message_user;
    let (_tmp, ctx) = file_and_shell::context().await;
    let card =
        json!({"title":"Checking", "blocks":[{"type":"markdown", "content":"Collecting files"}]});
    assert!(handle_message_user(&ctx, "info", card).await.ok);
    let path = ctx.storage_dir.join("action-sessions.json");
    assert!(!path.exists());
    assert_eq!(ctx.run_state.lock().unwrap().summary, "Checking");
    ctx.checkpoint().await.unwrap();
    let saved = || {
        find_session_by_run_id(
            &ctx.storage_dir,
            &ctx.target.repository_id,
            &ctx.target.worktree_id,
            &ctx.run_id,
        )
        .unwrap()
    };
    assert_eq!(saved().card.unwrap().title, "Checking");
    let linked = json!({"title":"Issue", "blocks":[{"type":"markdown", "content":"Opened"}],
        "links":[{"label":"Issue", "url":"https://example.com/team/project/issues/1"}]});
    assert!(handle_message_user(&ctx, "linked", linked).await.ok);
    assert_eq!(saved().links.len(), 1);
}

#[tokio::test]
async fn tool_settlement_is_bound_to_the_run_and_cannot_rewind_live_evidence() {
    let (_tmp, ctx) = file_and_shell::context().await;
    let mut session = ctx
        .run_state
        .lock()
        .unwrap()
        .to_stored_session(&ctx.persist_meta());
    session.finish(ActionOutcome::Completed);
    let reply = ActionCommandReply {
        protocol_version: ACTION_PROTOCOL_VERSION,
        kind: "action",
        request_id: ctx.request_id.clone(),
        session: session.to_public(),
        trusted_action_update: None,
        repository_snapshot: None,
    };
    let rejects = |change: fn(&mut ActionCommandReply)| {
        let mut stale = reply.clone();
        change(&mut stale);
        assert!(ctx.accept_tool_reply(stale).is_err());
    };
    rejects(|r| r.request_id.clear());
    rejects(|r| r.session.run_id.clear());
    rejects(|r| r.session.repository_id.clear());
    rejects(|r| r.session.worktree_id.clear());
    rejects(|r| r.session.session_id.clear());
    rejects(|r| r.session.frozen_scope_version.clear());
    rejects(|r| r.session.action_id.clear());
    rejects(|r| r.session.profile = ActionProfileKind::Cpush);
    {
        let mut state = ctx.run_state.lock().unwrap();
        state.qa_confirmed = true;
        assert!(state.apply_progress(
            ActionSessionStatus::NeedsDecision,
            Some("old-call".into()),
            None
        ));
        state.prompt_counts = Some(PromptCounts {
            agent_questions: 3,
            ..Default::default()
        });
        state.record_committed_file_id("landed-after-snapshot".into());
        state.submit_ledger.original_head = Some("verified".into());
    }
    ctx.accept_tool_reply(reply.clone()).unwrap();
    rejects(|r| r.session.status = ActionSessionStatus::Cancelled);
    let late = ctx.coordinator.progress_emitter(
        ctx.run_state.clone(),
        (&session).into(),
        None,
        Arc::new(|_| panic!("a settled run must not publish more progress")),
    );
    late(ActionSessionStatus::Running, None, None, None);
    assert!(ctx.checkpoint().await.unwrap_err().is_checkpoint_failure());
    assert!(!ctx.storage_dir.join("action-sessions.json").exists());
    let state = ctx.run_state.lock().unwrap();
    assert_eq!(state.settled_reply().unwrap().session, reply.session);
    assert_eq!(state.prompt_counts.unwrap().agent_questions, 3);
    assert_eq!(state.committed_file_order, ["landed-after-snapshot"]);
    assert_eq!(
        state.submit_ledger.original_head.as_deref(),
        Some("verified")
    );
    assert!(state.pending_call().is_none() && !state.qa_confirmed);
}

#[test]
fn a_live_question_cannot_be_consumed_by_progress_or_another_call() {
    let mut state = ActionRunState::default();
    assert!(!state.apply_progress(ActionSessionStatus::Done, None, None));
    assert!(!state.apply_progress(ActionSessionStatus::NeedsDecision, None, None));
    assert!(state.apply_progress(
        ActionSessionStatus::NeedsDecision,
        Some("live".into()),
        None
    ));
    assert!(!state.apply_progress(ActionSessionStatus::Running, None, None));
    state.answer_call("expired");
    assert_eq!(state.pending_call(), Some("live"));
    state.answer_call("live");
    assert!(state.running());
    state.cancel();
    assert!(!state.apply_progress(ActionSessionStatus::Running, None, None));
    assert!(matches!(
        state.begin_settlement(),
        std::ops::ControlFlow::Continue(true)
    ));
    assert!(state.begin_settlement().is_break());
    assert!(!state.apply_progress(
        ActionSessionStatus::NeedsDecision,
        Some("late".into()),
        None
    ));
}

#[tokio::test]
async fn promotion_plan_can_be_corrected_without_retargeting_an_existing_request() {
    let (_tmp, ctx) = file_and_shell::context().await;
    let record = async |args: serde_json::Value| {
        handle_record_action_checkpoint(&ctx, &args, "Plan".into()).await
    };
    assert!(
        record(
            json!({"workflowKind":"submitPromote", "firstTarget":"release", "finalTarget":"test"})
        )
        .await
        .ok
    );
    assert!(record(json!({"finalTarget":"qa"})).await.ok);
    assert!(record(json!({"promotion":{"sourceBranch":"release", "targetBranch":"qa", "prNumber":"42", "prState":"open"}})).await.ok);
    assert!(record(json!({"finalTarget":"test"})).await.is_error);
    assert!(record(json!({"promotion":{"sourceBranch":"release", "targetBranch":"test", "prState":"merged"}})).await.is_error);
    let saved = find_session_by_run_id(
        &ctx.storage_dir,
        &ctx.target.repository_id,
        &ctx.target.worktree_id,
        &ctx.run_id,
    )
    .unwrap();
    assert_eq!(saved.submit_ledger.final_target.as_deref(), Some("qa"));
    assert_eq!(
        saved.submit_ledger.promotion.unwrap().pr_state.as_deref(),
        Some("open")
    );
}

#[tokio::test]
async fn checkpoint_reports_success_only_after_the_record_is_durable() {
    let (_tmp, mut ctx) = file_and_shell::context().await;
    let group = json!({"workflowKind":"submit", "group":{"groupId":"g1", "title":"docs"}});
    let result = handle_record_action_checkpoint(&ctx, &group, "record".into()).await;
    assert!(result.ok);
    let saved = find_session_by_run_id(
        &ctx.storage_dir,
        &ctx.target.repository_id,
        &ctx.target.worktree_id,
        &ctx.run_id,
    )
    .unwrap();
    assert_eq!(saved.submit_ledger.groups[0].group_id, "g1");

    ctx.storage_dir = ctx.root.join("invalid-data-dir");
    fs::write(&ctx.storage_dir, "regular file, not directory").unwrap();
    let result = handle_record_action_checkpoint(&ctx, &group, "record".into()).await;
    assert!(!result.ok && result.is_checkpoint_failure());
    assert!(!result.content.contains("\"saved\":true"));
    assert!(!ctx.storage_dir.join("action-sessions.json").exists());
    let state = ctx.run_state.lock().unwrap();
    let settled = state.settled_reply().unwrap();
    assert_eq!(settled.session.status, ActionSessionStatus::Failed);
    assert_eq!(settled.session.run_id, ctx.run_id);
    assert!(settled.session.message.is_some());
}
