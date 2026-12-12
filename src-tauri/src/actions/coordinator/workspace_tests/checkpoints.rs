use super::*;
use crate::actions::coordinator::tools_submit::handle_record_action_checkpoint;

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
