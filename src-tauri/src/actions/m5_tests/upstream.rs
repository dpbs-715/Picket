//! A saved upstream decision binds the original checkout, candidates and branch tip.
use super::*;
use crate::actions::session_store;
use serde_json::json;

#[tokio::test]
async fn upstream_choice_migrates_from_live_git_and_rechecks_after_progress() {
    let scratch = tempfile::tempdir().unwrap();
    let dir = scratch.path();
    let pair = BareRemotePair::new("corp", "main");
    let root = &pair.clone_a;
    let second = dir.join("second.git");
    git(dir, &["init", "--bare", second.to_str().unwrap()]).unwrap();
    git(
        root,
        &["remote", "add", "corp-other", second.to_str().unwrap()],
    )
    .unwrap();
    git(root, &["switch", "-c", "topic"]).unwrap();
    let store = RepositoryStore::default();
    let snapshot = store.open(root).await.unwrap();
    let tree = &snapshot.worktrees[0];
    let tip = tree.head.clone().unwrap();
    let old: StoredActionSession = serde_json::from_value(json!({
        "runId":"run-upstream", "repositoryId":tree.repository_id, "worktreeId":tree.worktree_id,
        "sessionId":"session", "frozenScopeVersion":tree.status_version, "gitMetadataId":tree.git_metadata_id,
        "actionId":"builtin:cpush", "actionLabel":"C-Push", "profile":"cpush", "status":"needsDecision",
        "branch":"topic", "pushAuthorized":true,
        "commits":[{"oid":tip, "shortOid":"short", "title":"Local", "branch":"topic", "fileIds":[]}],
        "message":{"id":"missing-upstream-run-upstream-1", "kind":"question", "title":"Choose", "description":"",
            "options":[{"id":"push-set-upstream:obsolete", "label":"Old destination"}]}
    })).unwrap();
    session_store::upsert_session(dir, old.clone()).unwrap();
    let (active, warning) = CustomActionCoordinator::default()
        .restore_cpush(dir, &store, &[snapshot])
        .await
        .unwrap();
    assert!(warning.is_none());
    let message = active[0].message.as_ref().unwrap();
    assert_ne!(message.id, old.message.unwrap().id);
    let mut saved = session_store::load_all_sessions(dir).remove(0);
    assert_eq!(
        saved
            .upstream_choices()
            .unwrap()
            .names()
            .map(String::as_str)
            .collect::<Vec<_>>(),
        ["corp", "corp-other"]
    );
    assert!(
        !serde_json::to_string(&saved)
            .unwrap()
            .contains(second.to_str().unwrap())
    );
    assert!(
        !serde_json::to_string(&active[0])
            .unwrap()
            .contains("hostDecision")
    );
    // Removing all rendered options cannot remove or retarget the stored proposal.
    let current = saved.message.as_mut().unwrap();
    current.id = "opaque-question".into();
    current.options = None;
    session_store::upsert_session(dir, saved.clone()).unwrap();
    let host = CustomActionCoordinator::default();
    let live = store.refresh(&saved.read_target()).await.unwrap();
    let (active, _) = host.restore_cpush(dir, &store, &[live]).await.unwrap();
    let message = active[0].message.as_ref().unwrap();
    assert_eq!(message.id, "opaque-question");
    assert_eq!(message.options.as_ref().unwrap().len(), 3);
    let mut request = SessionRecoveryRequest {
        request_id: "select-corp-other".into(),
        target: saved.read_target(),
        run_id: Some(saved.run_id.clone()),
        message_id: Some(message.id.clone()),
        action: SessionRecoveryAction::SetUpstreamFreeText {
            text: "corp-other".into(),
        },
        model_id: None,
        locale: None,
    };
    let paths = PiPaths::development();
    let models = ModelStore::default();
    let supervisor = PiSupervisor::default();
    let recover = async |req: &SessionRecoveryRequest| {
        host.run_session_recovery(dir, &paths, &supervisor, &models, &store, req, |_| Ok(()))
            .await
    };
    for input in ["corp and corp-other", "corp-other-extra", "", "obsolete"] {
        let invalid = SessionRecoveryRequest {
            action: SessionRecoveryAction::SetUpstreamFreeText { text: input.into() },
            ..request.clone()
        };
        assert!(recover(&invalid).await.is_err());
    }
    let mut stale = request.clone();
    stale.target.scope_version.clear();
    assert!(recover(&stale).await.is_err());
    git(root, &["switch", "-c", "different"]).unwrap();
    assert!(recover(&request).await.is_err());
    git(root, &["switch", "topic"]).unwrap();
    git(root, &["branch", "--set-upstream-to=corp/main"]).unwrap();
    assert!(recover(&request).await.is_err());
    git(root, &["branch", "--unset-upstream"]).unwrap();
    // Change only the push URL after the first validation but before the write.
    let mut before_push = None;
    let blocked = host
        .run_session_recovery(
            dir,
            &paths,
            &supervisor,
            &models,
            &store,
            &request,
            |event| {
                if event.session.status == ActionSessionStatus::Running {
                    before_push = session_store::load_all_sessions(dir).pop();
                    git(
                        root,
                        &[
                            "remote",
                            "set-url",
                            "--push",
                            "corp-other",
                            pair.bare.to_str().unwrap(),
                        ],
                    )
                    .unwrap();
                }
                Ok(())
            },
        )
        .await
        .unwrap();
    assert_eq!(blocked.session.status, ActionSessionStatus::NeedsDecision);
    assert!(
        blocked
            .session
            .message
            .as_ref()
            .unwrap()
            .description
            .contains("address has changed")
    );
    assert!(git(&pair.bare, &["rev-parse", "--verify", "refs/heads/topic"]).is_err());
    assert!(text_git(&second, &["for-each-ref"]).is_empty());
    git(
        root,
        &["config", "--unset-all", "remote.corp-other.pushurl"],
    )
    .unwrap();
    request.request_id = "choose-again".into();
    assert!(
        recover(&request).await.is_err(),
        "old card must stay consumed"
    );
    request.message_id = Some(blocked.session.message.unwrap().id);
    let done = recover(&request).await.unwrap();
    assert_eq!(done.session.status, ActionSessionStatus::Done);
    assert_eq!(text_git(&second, &["rev-parse", "refs/heads/topic"]), tip);
    assert_eq!(
        text_git(root, &["rev-parse", "--abbrev-ref", "@{u}"]),
        "corp-other/topic"
    );
    assert!(git(&pair.bare, &["rev-parse", "--verify", "refs/heads/topic"]).is_err());
    assert_eq!(text_git(root, &["rev-parse", "HEAD"]), tip);

    // Simulate exit after recording the choice, then advance only HEAD and reopen.
    let before_push = before_push.unwrap();
    assert!(before_push.upstream_choices().is_some());
    assert_ne!(before_push.message.as_ref().unwrap().id, "opaque-question");
    session_store::upsert_session(dir, before_push).unwrap();
    git(root, &["branch", "--unset-upstream"]).unwrap();
    git(
        root,
        &["commit", "--allow-empty", "-m", "another local commit"],
    )
    .unwrap();
    let cold = CustomActionCoordinator::default();
    let live = store.refresh(&request.target).await.unwrap();
    let (active, _) = cold.restore_cpush(dir, &store, &[live]).await.unwrap();
    request.request_id = "after-restart".into();
    request.message_id = Some(active[0].message.as_ref().unwrap().id.clone());
    assert!(
        cold.run_session_recovery(
            dir,
            &paths,
            &supervisor,
            &models,
            &store,
            &request,
            |_| panic!("a changed branch tip must be rejected before starting a push"),
        )
        .await
        .is_err()
    );
    assert_eq!(text_git(&second, &["rev-parse", "refs/heads/topic"]), tip);
    assert!(git(root, &["rev-parse", "@{u}"]).is_err());
}
