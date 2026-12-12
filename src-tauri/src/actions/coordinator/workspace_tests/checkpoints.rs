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
    let settled = state.settled_reply.as_ref().unwrap();
    assert_eq!(settled.session.status, ActionSessionStatus::Failed);
    assert_eq!(settled.session.run_id, ctx.run_id);
    assert!(settled.session.message.is_some());
}
