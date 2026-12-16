use super::*;
use crate::actions::session_store;

#[tokio::test]
async fn standalone_pull_never_pushes_or_reuses_a_decision_for_another_rebase() {
    let pair = BareRemotePair::new("origin", "topic");
    let data = tempfile::tempdir().unwrap();
    let dir = data.path();
    let root = &pair.clone_a;
    for (clone, text) in [(root, "local"), (&pair.clone_b, "remote")] {
        fs::write(clone.join("part.txt"), text).unwrap();
        git(clone, &["commit", "-am", text]).unwrap();
    }
    git(&pair.clone_b, &["push", "origin", "topic"]).unwrap();
    let remote = text_git(&pair.bare, &["rev-parse", "refs/heads/topic"]);
    let repo = RepositoryStore::default();
    let snapshot = repo.open(root).await.unwrap();
    let tree = &snapshot.worktrees[0];
    let target = ReadTarget {
        repository_id: tree.repository_id.clone(),
        worktree_id: tree.worktree_id.clone(),
        session_id: "pull-session".into(),
        scope_version: tree.status_version.clone(),
    };
    let coordinator = CustomActionCoordinator::default();
    let supervisor = PiSupervisor::default();
    let paths = PiPaths::development();
    let models = ModelStore::default();
    let mut request = SessionRecoveryRequest {
        target: target.clone(),
        request_id: "standalone-pull".into(),
        run_id: None,
        message_id: None,
        model_id: None,
        locale: None,
        action: SessionRecoveryAction::PullRebase,
    };
    let run = async |host: &CustomActionCoordinator, req: &SessionRecoveryRequest| {
        host.run_session_recovery(dir, &paths, &supervisor, &models, &repo, req, |_| Ok(()))
            .await
    };
    let conflict = run(&coordinator, &request).await.unwrap().session;
    assert_eq!(conflict.status, ActionSessionStatus::Conflict);
    let original = fs::read(root.join("part.txt")).unwrap();
    let index = text_git(root, &["ls-files", "-u"]);
    assert!(!index.is_empty());
    request.run_id = Some(conflict.run_id);
    request.message_id = Some(conflict.message.unwrap().id);
    request.request_id = "wrong-action".into();
    for action in [
        SessionRecoveryAction::RetryPush {
            set_upstream_remote: None,
        },
        SessionRecoveryAction::RetryRemainingCommits,
        SessionRecoveryAction::PullRebase,
        SessionRecoveryAction::DismissSession,
    ] {
        request.action = action;
        assert!(run(&coordinator, &request).await.is_err());
    }
    assert_eq!(fs::read(root.join("part.txt")).unwrap(), original);
    assert_eq!(text_git(root, &["ls-files", "-u"]), index);
    request.action = SessionRecoveryAction::ManualMerge;
    request.request_id = "manual".into();
    let waiting = run(&coordinator, &request).await.unwrap().session;
    assert_eq!(waiting.status, ActionSessionStatus::WaitingManual);
    let mut saved = session_store::load_all_sessions(dir).pop().unwrap();
    saved.message = None;
    session_store::upsert_session(dir, saved).unwrap();
    let cold = CustomActionCoordinator::default();
    let live = repo.refresh(&target).await.unwrap();
    let (active, _) = cold.restore_cpush(dir, &repo, &[live]).await.unwrap();
    let card = active[0].message.as_ref().unwrap();
    let actions = card.options.as_ref().unwrap();
    assert_eq!(actions.len(), 1);
    assert_eq!(
        actions[0].recovery_action,
        Some(SessionRecoveryAction::AbortRebase)
    );
    request.message_id = Some(card.id.clone());
    request.request_id = "manual-cannot-merge".into();
    request.action = SessionRecoveryAction::AgentConflictMerge { instruction: None };
    assert_eq!(
        run(&cold, &request).await.unwrap_err().code,
        crate::error::AppErrorCode::ActionInvalidInput
    );

    // Same checkout, same paths and same Git objects, but a different rebase.
    git(root, &["rebase", "--abort"]).unwrap();
    assert!(git(root, &["rebase", "origin/topic"]).is_err());
    request.action = SessionRecoveryAction::AbortRebase;
    request.request_id = "stale-abort".into();
    assert!(run(&cold, &request).await.is_err());
    assert_eq!(text_git(root, &["ls-files", "-u"]), index);
    assert_eq!(fs::read(root.join("part.txt")).unwrap(), original);
    fs::write(root.join("part.txt"), "handled in IDE").unwrap();
    git(root, &["add", "--", "part.txt"]).unwrap();
    git(root, &["-c", "core.editor=:", "rebase", "--continue"]).unwrap();
    let reconciled = cold
        .reconcile_worktree(
            dir,
            &repo,
            &ReconcileSessionRequest {
                request_id: "return-from-ide".into(),
                target,
                locale: None,
            },
        )
        .await
        .unwrap()
        .unwrap();
    assert!(matches!(
        reconciled.session.activity,
        Some(ActionActivity::Done {
            outcome: ActionOutcome::Rebased,
            clear_prompt: false
        })
    ));
    assert!(reconciled.session.message.unwrap().options.is_none());
    assert_ne!(text_git(root, &["rev-parse", "HEAD"]), remote);
    assert_eq!(
        text_git(&pair.bare, &["rev-parse", "refs/heads/topic"]),
        remote
    );
}
