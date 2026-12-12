//! Real C-Push recovery against a disposable bare remote through a local SSH fixture.

use super::{CustomActionCoordinator, session_store, types::*};
use crate::{
    i18n::LanguageKind,
    models::{
        smoke::LocalModelSseServer,
        store::ModelStore,
        types::{CreateProviderConnectionInput, ProviderKind},
    },
    pi_runtime::{PiPaths, PiSupervisor},
    repo_lock::{RepoWriteCoordinator, RepoWriteKind},
    repository::{
        RepositoryStore,
        smoke::git,
        types::{CommitSelection, ReadTarget, Remote},
    },
};
use std::{fs, os::unix::fs::PermissionsExt, path::Path};

fn text(root: &Path, args: &[&str]) -> String {
    String::from_utf8(git(root, args).unwrap())
        .unwrap()
        .trim()
        .to_owned()
}

#[tokio::test]
async fn missing_remote_waits_then_binds_and_retries_only_the_approved_push() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().join("project");
    let bare = scratch.path().join("remote.git");
    fs::create_dir(&root).unwrap();
    fs::create_dir(&bare).unwrap();
    git(&root, &["init", "-b", "main"]).unwrap();
    git(&bare, &["init", "--bare"]).unwrap();
    for (name, value) in [
        ("user.name", "Remote Test"),
        ("user.email", "remote@picket.invalid"),
        ("commit.gpgSign", "false"),
    ] {
        git(&root, &["config", name, value]).unwrap();
    }
    fs::write(root.join("part.txt"), b"first=1\nsecond=1\n").unwrap();
    git(&root, &["add", "--", "part.txt"]).unwrap();
    git(&root, &["commit", "-m", "test: seed local branch"]).unwrap();
    // An orphaned upstream name is not a configured remote or a permissible push path.
    git(&root, &["config", "branch.main.remote", "old-remote"]).unwrap();
    git(&root, &["config", "branch.main.merge", "refs/heads/main"]).unwrap();
    fs::write(root.join("part.txt"), b"first=2\nsecond=1\n").unwrap();
    let ssh = scratch.path().join("local-ssh");
    let transport_log = scratch.path().join("ssh.log");
    fs::write(
        &ssh,
        format!(
            "#!/bin/sh\n[ \"$1\" = git@example.test ] || exit 2\nprintf '%s\\n' \"$2\" >> '{}'\ncase \"$2\" in\n  git-upload-pack*) exec /usr/bin/git upload-pack '{}' ;;\n  git-receive-pack*) exec /usr/bin/git receive-pack '{}' ;;\nesac\nexit 2\n",
            transport_log.display(), bare.display(), bare.display(),
        ),
    )
    .unwrap();
    fs::set_permissions(&ssh, fs::Permissions::from_mode(0o700)).unwrap();
    git(&root, &["config", "core.sshCommand", ssh.to_str().unwrap()]).unwrap();
    git(&root, &["config", "ssh.variant", "simple"]).unwrap();
    let reject = bare.join("hooks/pre-receive");
    fs::write(&reject, b"#!/bin/sh\nexit 1\n").unwrap();
    fs::set_permissions(&reject, fs::Permissions::from_mode(0o700)).unwrap();

    let models = ModelStore::default();
    let server = LocalModelSseServer::start().unwrap();
    let model = models
        .create_provider_connection(
            scratch.path(),
            &CreateProviderConnectionInput {
                provider: ProviderKind::Ollama,
                connection_name: "Local Planner".into(),
                base_url: format!("{}/v1", server.base_url),
                model_name: "Local Planner".into(),
                model_id: "qwen2.5-coder:14b".into(),
                locale: LanguageKind::En,
                ..Default::default()
            },
        )
        .await
        .unwrap();
    let paths = PiPaths::development();
    let supervisor = PiSupervisor::default();
    let writes = RepoWriteCoordinator::default();
    let repo = RepositoryStore::with_write_coordinator(writes.clone());
    let actions = CustomActionCoordinator::new(writes.clone(), Default::default());
    let snapshot = repo.open(&root).await.unwrap();
    let tree = &snapshot.worktrees[0];
    let target = ReadTarget {
        repository_id: tree.repository_id.clone(),
        worktree_id: tree.worktree_id.clone(),
        session_id: "first-push-session".into(),
        scope_version: tree.status_version.clone(),
    };
    let waiting = actions
        .start_action(
            scratch.path(),
            &paths,
            &supervisor,
            &models,
            &repo,
            &StartActionRequest {
                request_id: "first-push".into(),
                target: target.clone(),
                model_id: model.model.id,
                profile: ActionProfileKind::Cpush,
                action: None,
                selections: vec![CommitSelection {
                    file_id: tree.files[0].id.clone(),
                    commit_token: tree.files[0].commit_token.clone(),
                }],
                extra_prompt: String::new(),
                push: None,
                follow_up_prompt: None,
                resume_from_run_id: None,
                locale: LanguageKind::En,
                commit_language: LanguageKind::En,
                approval_mode: ActionApprovalMode::Auto,
            },
            |_| {},
        )
        .await
        .unwrap();
    assert_eq!(waiting.session.status, ActionSessionStatus::NeedsDecision);
    let tip = text(&root, &["rev-parse", "HEAD"]);
    assert_eq!(waiting.session.commits[0].oid, tip);
    assert_eq!(text(&root, &["rev-list", "--count", "HEAD"]), "2");
    assert_eq!(waiting.session.first_push_branch.as_deref(), Some("main"));
    let message = waiting.session.message.unwrap();
    assert_eq!(message.options.unwrap()[0].id, "dismiss-session");
    assert!(text(&root, &["remote"]).is_empty());

    let url = "ssh://git@example.test/team/project.git";
    let binding_request = SessionRecoveryRequest {
        request_id: "bind-for-first-push".into(),
        target,
        run_id: Some(waiting.session.run_id),
        message_id: Some(message.id),
        action: SessionRecoveryAction::BindRemoteAndPush { url: url.into() },
        model_id: None,
        locale: None,
    };
    let mut stale = binding_request.clone();
    stale.target.scope_version = "stale-scope".into();
    assert!(
        actions
            .run_session_recovery(
                scratch.path(),
                &paths,
                &supervisor,
                &models,
                &repo,
                &stale,
                |_| Ok(())
            )
            .await
            .is_err()
    );
    git(&root, &["remote", "add", "already-connected", url]).unwrap();
    // Even with a real, selectable remote, this decision cannot be answered by RetryPush.
    for set_upstream_remote in [None, Some("already-connected".into())] {
        let wrong_action = SessionRecoveryRequest {
            action: SessionRecoveryAction::RetryPush {
                set_upstream_remote,
            },
            ..binding_request.clone()
        };
        let error = actions
            .run_session_recovery(
                scratch.path(),
                &paths,
                &supervisor,
                &models,
                &repo,
                &wrong_action,
                |_| Ok(()),
            )
            .await
            .unwrap_err();
        assert_eq!(error.code, crate::error::AppErrorCode::ActionInvalidInput);
    }
    assert!(
        !transport_log.exists(),
        "unconfirmed destination must never reach Git transport"
    );
    git(&root, &["remote", "remove", "already-connected"]).unwrap();
    let bad_storage = scratch.path().join("not-a-storage-directory");
    fs::write(&bad_storage, b"blocked").unwrap();
    assert!(
        actions
            .run_session_recovery(
                &bad_storage,
                &paths,
                &supervisor,
                &models,
                &repo,
                &binding_request,
                |_| Ok(()),
            )
            .await
            .is_err()
    );
    assert!(text(&root, &["remote"]).is_empty());
    assert!(
        !transport_log.exists(),
        "save the approval before touching Git"
    );

    let mut interrupted = None;
    let failed = actions
        .run_session_recovery(
            scratch.path(),
            &paths,
            &supervisor,
            &models,
            &repo,
            &binding_request,
            |event| {
                if event.session.status == ActionSessionStatus::Running {
                    assert!(text(&root, &["remote"]).is_empty());
                    let saved = session_store::load_all_sessions(scratch.path()).remove(0);
                    assert!(matches!(
                        saved.first_remote_push,
                        Some(FirstRemotePush::Approved(_))
                    ));
                    assert!(!serde_json::to_string(&saved).unwrap().contains(url));
                    interrupted = Some(saved);
                }
                Ok(())
            },
        )
        .await
        .unwrap();
    assert_eq!(failed.session.status, ActionSessionStatus::PushFailed);
    assert_eq!(
        failed.repository_snapshot.unwrap().repository.has_remotes,
        Some(true)
    );
    assert_eq!(text(&root, &["remote", "get-url", "origin"]), url);
    assert_eq!(text(&root, &["rev-parse", "HEAD"]), tip);
    assert!(
        !fs::read_to_string(scratch.path().join("action-sessions.json"))
            .unwrap()
            .contains(url)
    );

    fs::remove_file(reject).unwrap();
    let interrupted = interrupted.unwrap();
    // Restore the journal as if the app quit immediately after the config write.
    session_store::upsert_session(scratch.path(), interrupted.clone()).unwrap();
    let resumed = CustomActionCoordinator::new(writes.clone(), Default::default());
    let (restored, warning) = resumed
        .restore_cpush(scratch.path(), &repo, &repo.cached_snapshots_in_order())
        .await
        .unwrap();
    assert!(warning.is_none());
    assert_eq!(restored[0].status, ActionSessionStatus::PushFailed);
    let retry = SessionRecoveryRequest {
        request_id: "retry-first-push".into(),
        message_id: Some(restored[0].message.as_ref().unwrap().id.clone()),
        action: SessionRecoveryAction::RetryPush {
            set_upstream_remote: None,
        },
        ..binding_request.clone()
    };
    let tracking_ref = "refs/picket-tracking/confirmed/main";
    git(
        &root,
        &[
            "config",
            "remote.origin.fetch",
            "+refs/heads/*:refs/picket-tracking/confirmed/*",
        ],
    )
    .unwrap();
    let pushed = resumed
        .run_session_recovery(
            scratch.path(),
            &paths,
            &supervisor,
            &models,
            &repo,
            &retry,
            |_| Ok(()),
        )
        .await
        .unwrap();
    assert_eq!(pushed.session.status, ActionSessionStatus::Done);
    assert_eq!(text(&bare, &["rev-parse", "refs/heads/main"]), tip);
    assert_eq!(
        text(&root, &["rev-parse", "--symbolic-full-name", "@{upstream}"]),
        tracking_ref
    );
    assert_eq!(text(&root, &["rev-parse", tracking_ref]), tip);
    assert!(
        git(
            &root,
            &["rev-parse", "--verify", "refs/remotes/origin/main"]
        )
        .is_err()
    );
    assert_eq!(text(&root, &["rev-list", "--count", "HEAD"]), "2");

    // Another developer advances the remote after our push. Its new tip is not
    // present locally; reconciliation must prove ancestry without re-pushing.
    let collaborator = scratch.path().join("collaborator");
    git(
        scratch.path(),
        &[
            "clone",
            "-b",
            "main",
            bare.to_str().unwrap(),
            collaborator.to_str().unwrap(),
        ],
    )
    .unwrap();
    git(
        &collaborator,
        &[
            "-c",
            "user.name=Other",
            "-c",
            "user.email=other@picket.invalid",
            "-c",
            "commit.gpgSign=false",
            "commit",
            "--allow-empty",
            "-m",
            "test: remote advanced",
        ],
    )
    .unwrap();
    git(&collaborator, &["push", "origin", "main"]).unwrap();
    let advanced = text(&bare, &["rev-parse", "refs/heads/main"]);
    assert_ne!(advanced, tip);
    assert!(git(&root, &["cat-file", "-e", &advanced]).is_err());

    // Simulate a quit after the server accepted the push, before local tracking
    // and the finished session were recorded. Reconcile without running receive-pack again.
    let receives = |log: &str| {
        log.lines()
            .filter(|line| line.starts_with("git-receive-pack"))
            .count()
    };
    let before = receives(&fs::read_to_string(&transport_log).unwrap());
    session_store::upsert_session(scratch.path(), interrupted.clone()).unwrap();
    let resumed = CustomActionCoordinator::new(writes.clone(), Default::default());
    let (active, _) = resumed
        .restore_cpush(scratch.path(), &repo, &repo.cached_snapshots_in_order())
        .await
        .unwrap();
    let retry_advanced = SessionRecoveryRequest {
        request_id: "retry-already-landed".into(),
        message_id: Some(active[0].message.as_ref().unwrap().id.clone()),
        ..retry.clone()
    };
    let already_landed = resumed
        .run_session_recovery(
            scratch.path(),
            &paths,
            &supervisor,
            &models,
            &repo,
            &retry_advanced,
            |_| Ok(()),
        )
        .await
        .unwrap();
    assert_eq!(already_landed.session.status, ActionSessionStatus::Done);
    assert_eq!(
        receives(&fs::read_to_string(&transport_log).unwrap()),
        before
    );
    assert_eq!(text(&root, &["rev-parse", tracking_ref]), advanced);

    git(&root, &["branch", "--unset-upstream"]).unwrap();
    git(&root, &["update-ref", "-d", tracking_ref]).unwrap();
    session_store::upsert_session(scratch.path(), interrupted.clone()).unwrap();
    let reconciler = CustomActionCoordinator::new(writes.clone(), Default::default());
    let (restored, _) = reconciler
        .restore_cpush(scratch.path(), &repo, &repo.cached_snapshots_in_order())
        .await
        .unwrap();
    assert_eq!(restored[0].status, ActionSessionStatus::PushFailed);
    let reconcile = ReconcileSessionRequest {
        request_id: "reconcile-first-push".into(),
        target: binding_request.target.clone(),
        locale: None,
    };
    let other = repo.open(&collaborator).await.unwrap();
    let mut wrong = reconcile.clone();
    wrong.target.repository_id = other.repository.id;
    let log_before = fs::read(&transport_log).unwrap();
    assert!(
        reconciler
            .reconcile_worktree(scratch.path(), &repo, &wrong)
            .await
            .unwrap()
            .is_none()
    );
    let lease = writes
        .try_acquire(
            &reconcile.target.repository_id,
            RepoWriteKind::BindRemote,
            LanguageKind::En,
        )
        .unwrap();
    assert!(
        reconciler
            .reconcile_worktree(scratch.path(), &repo, &reconcile)
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(fs::read(&transport_log).unwrap(), log_before);
    drop(lease);
    let reconciled = reconciler
        .reconcile_worktree(scratch.path(), &repo, &reconcile)
        .await
        .unwrap()
        .expect("recognize a landed first push without an upstream");
    assert_eq!(reconciled.session.status, ActionSessionStatus::Done);
    assert_eq!(
        receives(&fs::read_to_string(&transport_log).unwrap()),
        before
    );
    assert_eq!(
        text(&root, &["rev-parse", "--symbolic-full-name", "@{upstream}"]),
        tracking_ref
    );
    assert_eq!(text(&root, &["rev-parse", tracking_ref]), advanced);
    assert!(matches!(
        reconciled.repository_snapshot.unwrap().worktrees[0].remote,
        Remote::Tracked {
            ahead: 0,
            behind: 1,
            local_only: false,
            ..
        }
    ));
    assert!(!root.join(".git/FETCH_HEAD").exists());

    // A replacement .git at the same path retains path IDs, not this approval.
    session_store::upsert_session(scratch.path(), interrupted).unwrap();
    let reconciler = CustomActionCoordinator::new(writes.clone(), Default::default());
    let (active, _) = reconciler
        .restore_cpush(scratch.path(), &repo, &repo.cached_snapshots_in_order())
        .await
        .unwrap();
    let stale_message_id = active[0].message.as_ref().unwrap().id.clone();
    fs::rename(root.join(".git"), scratch.path().join("old-git")).unwrap();
    git(&root, &["init", "-b", "main"]).unwrap();
    let recreated = repo.open(&root).await.unwrap();
    assert_eq!(recreated.repository.id, reconcile.target.repository_id);
    assert_ne!(
        recreated.worktrees[0].git_metadata_id,
        active[0].git_metadata_id
    );
    let log_before = fs::read(&transport_log).unwrap();
    assert!(
        reconciler
            .reconcile_worktree(scratch.path(), &repo, &reconcile)
            .await
            .is_err()
    );
    let stale_retry = SessionRecoveryRequest {
        request_id: "stale-first-push".into(),
        message_id: Some(stale_message_id),
        ..retry
    };
    assert!(
        reconciler
            .run_session_recovery(
                scratch.path(),
                &paths,
                &supervisor,
                &models,
                &repo,
                &stale_retry,
                |_| Ok(())
            )
            .await
            .is_err()
    );
    assert_eq!(fs::read(&transport_log).unwrap(), log_before);
    let cold = CustomActionCoordinator::new(writes, Default::default());
    let (restored, _) = cold
        .restore_cpush(scratch.path(), &repo, &repo.cached_snapshots_in_order())
        .await
        .unwrap();
    assert!(restored.is_empty());
}
