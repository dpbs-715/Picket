//! M5 end-to-end integration tests using disposable local bare remotes + two test clones
//! (`clone_a` and `clone_b`) + bundled Pi Core, verifying R02–R06, C04, and W04
//! on the unified `CustomActionCoordinator` and tool-driven conflict engine.

use super::{CustomActionCoordinator, types::*};
use crate::{
    i18n::LanguageKind,
    models::{
        smoke::LocalModelSseServer,
        store::ModelStore,
        types::{CreateProviderConnectionInput, ProviderKind},
    },
    pi_runtime::{PiPaths, PiSupervisor},
    repository::{
        RepositoryStore,
        remote::RebaseSyncOutcome,
        smoke::git,
        types::{CommitSelection, ReadTarget, Remote},
    },
};
use std::{
    fs,
    os::unix::fs::PermissionsExt,
    path::{Path, PathBuf},
};

mod recovery;
mod submodule_rebase;
mod upstream;

struct BareRemotePair {
    _dir: tempfile::TempDir,
    bare: PathBuf,
    clone_a: PathBuf,
    clone_b: PathBuf,
}

fn text_git(root: &Path, args: &[&str]) -> String {
    String::from_utf8(git(root, args).unwrap())
        .unwrap()
        .trim()
        .to_owned()
}

fn cpush_req(
    request_id: &str,
    target: ReadTarget,
    model_id: &str,
    selections: Vec<CommitSelection>,
) -> StartActionRequest {
    StartActionRequest {
        request_id: request_id.into(),
        target,
        model_id: model_id.into(),
        profile: ActionProfileKind::Cpush,
        action: None,
        selections,
        extra_prompt: String::new(),
        push: None,
        follow_up_prompt: None,
        resume_from_run_id: None,
        locale: LanguageKind::En,
        commit_language: LanguageKind::En,
        approval_mode: ActionApprovalMode::Auto,
    }
}

impl BareRemotePair {
    fn new(remote_name: &str, branch: &str) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let bare = dir.path().join("remote.git");
        let clone_a = dir.path().join("clone-a");
        let clone_b = dir.path().join("clone-b");

        git(dir.path(), &["init", "--bare", bare.to_str().unwrap()]).unwrap();
        git(
            dir.path(),
            &["init", "-b", branch, clone_a.to_str().unwrap()],
        )
        .unwrap();
        for (k, v) in [
            ("user.name", "Clone A"),
            ("user.email", "a@picket.invalid"),
            ("commit.gpgSign", "false"),
        ] {
            git(&clone_a, &["config", k, v]).unwrap();
        }
        fs::create_dir_all(clone_a.join("src/service")).unwrap();
        fs::write(
            clone_a.join("src/service/Order.ts"),
            "export function handleOrder() {\n  return 'v1';\n}\n",
        )
        .unwrap();
        fs::write(clone_a.join("part.txt"), "first=1\nsecond=1\n").unwrap();
        git(&clone_a, &["add", "--", "src/service/Order.ts", "part.txt"]).unwrap();
        git(&clone_a, &["commit", "-m", "feat: initial seed"]).unwrap();
        git(
            &clone_a,
            &["remote", "add", remote_name, bare.to_str().unwrap()],
        )
        .unwrap();
        git(&clone_a, &["push", "-u", remote_name, branch]).unwrap();
        git(
            &bare,
            &["symbolic-ref", "HEAD", &format!("refs/heads/{branch}")],
        )
        .unwrap();

        git(
            dir.path(),
            &[
                "clone",
                "--origin",
                remote_name,
                "-b",
                branch,
                bare.to_str().unwrap(),
                clone_b.to_str().unwrap(),
            ],
        )
        .unwrap();
        for (k, v) in [
            ("user.name", "Clone B"),
            ("user.email", "b@picket.invalid"),
            ("commit.gpgSign", "false"),
        ] {
            git(&clone_b, &["config", k, v]).unwrap();
        }

        Self {
            _dir: dir,
            bare,
            clone_a,
            clone_b,
        }
    }
}

#[tokio::test]
async fn cpush_confirmed_plan_handles_missing_upstream_push_failure_and_retry_without_recommit() {
    let temp = tempfile::tempdir().unwrap();
    let models = ModelStore::default();
    let server = LocalModelSseServer::start().unwrap();
    let saved = models
        .create_provider_connection(
            temp.path(),
            &CreateProviderConnectionInput {
                provider: ProviderKind::Ollama,
                connection_name: "Local Ollama".into(),
                base_url: format!("{}/v1", server.base_url),
                api_key: String::new(),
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
    let repo_store = RepositoryStore::default();
    let coordinator = CustomActionCoordinator::default();

    // 1. R05: C-Push on a branch without upstream and non-`origin` remote (`corp`):
    let pair = BareRemotePair::new("corp", "feat/pay");
    git(&pair.clone_a, &["switch", "-c", "feat/no-upstream"]).unwrap();
    fs::write(pair.clone_a.join("part.txt"), "first=2\nsecond=1\n").unwrap();

    let snap = repo_store.open(&pair.clone_a).await.unwrap();
    let wt = &snap.worktrees[0];
    assert!(matches!(wt.remote, Remote::Missing { .. }));
    let part = wt.files.iter().find(|f| f.path == "part.txt").unwrap();
    let target = ReadTarget {
        repository_id: wt.repository_id.clone(),
        worktree_id: wt.worktree_id.clone(),
        session_id: "sess-r05".into(),
        scope_version: wt.status_version.clone(),
    };

    let asked = coordinator
        .start_action(
            temp.path(),
            &paths,
            &supervisor,
            &models,
            &repo_store,
            &cpush_req(
                "cp-no-upstream-1",
                target.clone(),
                &saved.model.id,
                vec![CommitSelection {
                    file_id: part.id.clone(),
                    commit_token: part.commit_token.clone(),
                }],
            ),
            |_| {},
        )
        .await
        .unwrap();

    assert_eq!(asked.session.status, ActionSessionStatus::NeedsDecision);
    assert_eq!(asked.session.commits.len(), 1);
    assert_eq!(
        text_git(&pair.clone_a, &["rev-list", "--count", "HEAD"]),
        "2"
    );
    let opts = asked
        .session
        .message
        .as_ref()
        .unwrap()
        .options
        .as_ref()
        .unwrap();
    assert!(
        opts.iter()
            .any(|o| o.id == "push-set-upstream:corp" && o.label.contains("corp/feat/no-upstream"))
    );
    assert!(!opts.iter().any(|o| o.label.contains("origin")));

    let mut choice = SessionRecoveryRequest {
        request_id: "cp-confirm-corp".into(),
        target: target.clone(),
        run_id: Some(asked.session.run_id.clone()),
        message_id: Some(asked.session.message.unwrap().id),
        action: SessionRecoveryAction::RetryPush {
            set_upstream_remote: Some("corp".into()),
        },
        model_id: None,
        locale: None,
    };
    let recover = async |request: &SessionRecoveryRequest| {
        coordinator
            .run_session_recovery(
                temp.path(),
                &paths,
                &supervisor,
                &models,
                &repo_store,
                request,
                |_| Ok(()),
            )
            .await
    };
    // A real but newly added remote was never offered. Neither input path can select it.
    let other = temp.path().join("other.git");
    git(temp.path(), &["init", "--bare", other.to_str().unwrap()]).unwrap();
    git(
        &pair.clone_a,
        &["remote", "add", "corp-other", other.to_str().unwrap()],
    )
    .unwrap();
    for action in [
        SessionRecoveryAction::RetryPush {
            set_upstream_remote: Some("corp-other".into()),
        },
        SessionRecoveryAction::SetUpstreamFreeText {
            text: "corp-other".into(),
        },
        SessionRecoveryAction::RetryPush {
            set_upstream_remote: None,
        },
    ] {
        let wrong = SessionRecoveryRequest {
            action,
            ..choice.clone()
        };
        assert!(
            recover(&wrong).await.is_err(),
            "must reject unoffered destinations"
        );
    }
    let corp_url = pair.bare.to_str().unwrap();
    git(
        &pair.clone_a,
        &["remote", "set-url", "corp", other.to_str().unwrap()],
    )
    .unwrap();
    assert!(recover(&choice).await.is_err());
    choice.action = SessionRecoveryAction::SetUpstreamFreeText {
        text: "corp".into(),
    };
    assert!(recover(&choice).await.is_err());
    assert!(text_git(&other, &["for-each-ref"]).is_empty());
    assert!(git(&pair.clone_a, &["rev-parse", "@{u}"]).is_err());
    git(&pair.clone_a, &["remote", "set-url", "corp", corp_url]).unwrap();
    choice.action = SessionRecoveryAction::RetryPush {
        set_upstream_remote: Some("corp".into()),
    };
    let pushed = recover(&choice).await.unwrap();
    assert_eq!(pushed.session.status, ActionSessionStatus::Done);
    assert_eq!(
        text_git(&pair.bare, &["rev-parse", "refs/heads/feat/no-upstream"]),
        pushed.session.commits[0].oid
    );

    // 2. R02: Local commit succeeds, push fails (remote pre-receive hook / outage), `retry-push` ONLY pushes!
    let pre_receive = pair.bare.join("hooks/pre-receive");
    fs::write(
        &pre_receive,
        "#!/bin/sh\necho 'simulated network / pre-receive outage' >&2\nexit 1\n",
    )
    .unwrap();
    fs::set_permissions(&pre_receive, fs::Permissions::from_mode(0o755)).unwrap();

    fs::write(pair.clone_a.join("part.txt"), "first=3\nsecond=1\n").unwrap();
    let snap2 = repo_store.refresh(&target).await.unwrap();
    let wt2 = &snap2.worktrees[0];
    let part2 = wt2.files.iter().find(|f| f.path == "part.txt").unwrap();
    let target2 = ReadTarget {
        scope_version: wt2.status_version.clone(),
        ..target.clone()
    };

    let failed = coordinator
        .start_action(
            temp.path(),
            &paths,
            &supervisor,
            &models,
            &repo_store,
            &cpush_req(
                "cp-push-fail-1",
                target2.clone(),
                &saved.model.id,
                vec![CommitSelection {
                    file_id: part2.id.clone(),
                    commit_token: part2.commit_token.clone(),
                }],
            ),
            |_| {},
        )
        .await
        .unwrap();

    assert_eq!(failed.session.status, ActionSessionStatus::PushFailed);
    assert_eq!(
        failed.session.message.as_ref().unwrap().title,
        "Committed locally, push failed"
    );
    let committed_oid = failed.session.commits[0].oid.clone();
    assert_eq!(
        text_git(&pair.clone_a, &["rev-list", "--count", "HEAD"]),
        "3"
    );

    fs::remove_file(&pre_receive).unwrap();
    let mut retry = SessionRecoveryRequest {
        request_id: "retry-late-switch".into(),
        target: target2.clone(),
        run_id: Some(failed.session.run_id.clone()),
        message_id: Some(failed.session.message.as_ref().unwrap().id.clone()),
        action: SessionRecoveryAction::RetryPush {
            set_upstream_remote: None,
        },
        model_id: None,
        locale: None,
    };
    let stopped = coordinator
        .run_session_recovery(
            temp.path(),
            &paths,
            &supervisor,
            &models,
            &repo_store,
            &retry,
            |event| {
                if event.session.status == ActionSessionStatus::Running {
                    git(&pair.clone_a, &["switch", "-c", "not-authorized"]).unwrap();
                }
                Ok(())
            },
        )
        .await
        .unwrap();
    assert_eq!(stopped.session.status, ActionSessionStatus::PushFailed);
    let new_id = stopped.session.message.unwrap().id;
    assert_ne!(retry.message_id.as_ref().unwrap(), &new_id);
    assert!(
        git(
            &pair.bare,
            &["rev-parse", "--verify", "refs/heads/not-authorized"]
        )
        .is_err()
    );
    git(&pair.clone_a, &["switch", "feat/no-upstream"]).unwrap();
    retry.request_id = "retired-retry".into();
    assert!(
        coordinator
            .run_session_recovery(
                temp.path(),
                &paths,
                &supervisor,
                &models,
                &repo_store,
                &retry,
                |_| panic!("a retired retry card must not write")
            )
            .await
            .is_err()
    );
    // A changed push URL must not silently retarget an ordinary retry, even
    // when the remote name, local branch, HEAD and tracking ref are unchanged.
    let branch_ref = "refs/heads/feat/no-upstream";
    let original = text_git(&pair.bare, &["rev-parse", branch_ref]);
    git(
        &pair.clone_a,
        &[
            "remote",
            "set-url",
            "--push",
            "corp",
            other.to_str().unwrap(),
        ],
    )
    .unwrap();
    let cold = CustomActionCoordinator::default();
    let live = repo_store.refresh(&target2).await.unwrap();
    let (active, _) = cold
        .restore_cpush(temp.path(), &repo_store, &[live])
        .await
        .unwrap();
    assert_eq!(active[0].message.as_ref().unwrap().id, new_id);
    retry.message_id = Some(new_id);
    retry.request_id = "retargeted-push".into();
    let blocked = cold
        .run_session_recovery(
            temp.path(),
            &paths,
            &supervisor,
            &models,
            &repo_store,
            &retry,
            |_| Ok(()),
        )
        .await
        .unwrap();
    assert!(
        text_git(&other, &["for-each-ref"]).is_empty(),
        "retry uploaded to the replacement remote"
    );
    assert_eq!(text_git(&pair.bare, &["rev-parse", branch_ref]), original);
    assert_eq!(blocked.session.status, ActionSessionStatus::PushFailed);
    assert_eq!(blocked.session.commits, failed.session.commits);
    let new_id = blocked.session.message.unwrap().id;
    git(
        &pair.clone_a,
        &["config", "--unset-all", "remote.corp.pushurl"],
    )
    .unwrap();
    let retried = cold
        .run_session_recovery(
            temp.path(),
            &paths,
            &supervisor,
            &models,
            &repo_store,
            &SessionRecoveryRequest {
                request_id: "cp-push-retry-1".into(),
                target: target2.clone(),
                run_id: Some(failed.session.run_id.clone()),
                message_id: Some(new_id),
                action: SessionRecoveryAction::RetryPush {
                    set_upstream_remote: None,
                },
                model_id: None,
                locale: None,
            },
            |_| Ok(()),
        )
        .await
        .unwrap();

    assert_eq!(retried.session.status, ActionSessionStatus::Done);
    assert_eq!(
        text_git(&pair.clone_a, &["rev-list", "--count", "HEAD"]),
        "3"
    );
    assert_eq!(
        text_git(&pair.clone_a, &["rev-parse", "HEAD"]),
        committed_oid
    );
    assert_eq!(
        text_git(&pair.bare, &["rev-parse", "refs/heads/feat/no-upstream"]),
        committed_oid
    );
}

#[tokio::test]
async fn dirty_worktree_pull_rebase_preserves_partial_staging_pauses_on_overlap_and_guards_published_history()
 {
    let temp = tempfile::tempdir().unwrap();
    let repo_store = RepositoryStore::default();
    let coordinator = CustomActionCoordinator::default();
    let pair = BareRemotePair::new("origin", "feat/sync");

    fs::write(pair.clone_b.join("remote-only.txt"), "from clone B\n").unwrap();
    git(&pair.clone_b, &["add", "--", "remote-only.txt"]).unwrap();
    git(
        &pair.clone_b,
        &["commit", "-m", "feat: add remote-only file"],
    )
    .unwrap();
    git(&pair.clone_b, &["push", "origin", "feat/sync"]).unwrap();

    fs::write(pair.clone_a.join("local-committed.txt"), "local ahead\n").unwrap();
    git(&pair.clone_a, &["add", "--", "local-committed.txt"]).unwrap();
    git(&pair.clone_a, &["commit", "-m", "feat: local ahead commit"]).unwrap();

    fs::write(pair.clone_a.join("part.txt"), "first=staged\nsecond=1\n").unwrap();
    git(&pair.clone_a, &["add", "--", "part.txt"]).unwrap();
    fs::write(
        pair.clone_a.join("part.txt"),
        "first=staged\nsecond=unstaged-draft\n",
    )
    .unwrap();
    fs::write(pair.clone_a.join("notes.md"), "untracked draft\n").unwrap();

    let snap = repo_store.open(&pair.clone_a).await.unwrap();
    let wt = &snap.worktrees[0];
    let target = ReadTarget {
        repository_id: wt.repository_id.clone(),
        worktree_id: wt.worktree_id.clone(),
        session_id: "sess-r06".into(),
        scope_version: wt.status_version.clone(),
    };

    let paths = PiPaths::development();
    let supervisor = PiSupervisor::default();
    let models = ModelStore::default();
    let pulled = coordinator
        .run_session_recovery(
            temp.path(),
            &paths,
            &supervisor,
            &models,
            &repo_store,
            &SessionRecoveryRequest {
                request_id: "pull-disjoint-1".into(),
                target: target.clone(),
                run_id: None,
                message_id: None,
                action: SessionRecoveryAction::PullRebase,
                model_id: None,
                locale: None,
            },
            |_| Ok(()),
        )
        .await
        .unwrap();

    assert_eq!(pulled.session.status, ActionSessionStatus::Idle);
    let updated_wt = &pulled.repository_snapshot.as_ref().unwrap().worktrees[0];
    match &updated_wt.remote {
        Remote::Tracked {
            ahead,
            behind,
            local_only,
            ..
        } => {
            assert_eq!(*ahead, 1);
            assert_eq!(*behind, 0);
            assert!(!local_only);
        }
        other => panic!("Expected Tracked remote, got {other:?}"),
    }
    assert_eq!(
        text_git(&pair.clone_a, &["show", ":part.txt"]),
        "first=staged\nsecond=1"
    );
    assert_eq!(
        fs::read(pair.clone_a.join("part.txt")).unwrap(),
        b"first=staged\nsecond=unstaged-draft\n"
    );
    assert_eq!(
        fs::read(pair.clone_a.join("notes.md")).unwrap(),
        b"untracked draft\n"
    );
    assert!(pair.clone_a.join("remote-only.txt").exists());

    git(&pair.clone_b, &["pull", "--rebase", "origin", "feat/sync"]).unwrap();
    fs::write(
        pair.clone_b.join("part.txt"),
        "first=remote-conflict\nsecond=1\n",
    )
    .unwrap();
    git(&pair.clone_b, &["add", "--", "part.txt"]).unwrap();
    git(
        &pair.clone_b,
        &["commit", "-m", "feat: remote edits part.txt"],
    )
    .unwrap();
    git(&pair.clone_b, &["push", "origin", "feat/sync"]).unwrap();

    let overlap_err = coordinator
        .run_session_recovery(
            temp.path(),
            &paths,
            &supervisor,
            &models,
            &repo_store,
            &SessionRecoveryRequest {
                request_id: "pull-overlap-1".into(),
                target: target.clone(),
                run_id: None,
                message_id: None,
                action: SessionRecoveryAction::PullRebase,
                model_id: None,
                locale: None,
            },
            |_| Ok(()),
        )
        .await
        .unwrap_err();
    assert!(overlap_err.message.contains("part.txt"), "{overlap_err}");
    assert_eq!(
        text_git(&pair.clone_a, &["show", ":part.txt"]),
        "first=staged\nsecond=1"
    );
    assert_eq!(
        fs::read(pair.clone_a.join("part.txt")).unwrap(),
        b"first=staged\nsecond=unstaged-draft\n"
    );

    let root_oid = text_git(&pair.clone_b, &["rev-list", "--max-parents=0", "HEAD"]);
    git(&pair.clone_b, &["reset", "--hard", &root_oid]).unwrap();
    fs::write(pair.clone_b.join("rewound.txt"), "force-pushed history\n").unwrap();
    git(&pair.clone_b, &["add", "--", "rewound.txt"]).unwrap();
    git(
        &pair.clone_b,
        &["commit", "-m", "chore: rewritten upstream"],
    )
    .unwrap();
    git(&pair.clone_b, &["push", "--force", "origin", "feat/sync"]).unwrap();

    let rewind_outcome = repo_store.sync_rebase_onto_upstream(&target).await.unwrap();
    assert!(matches!(
        rewind_outcome,
        RebaseSyncOutcome::UnsafePublishedHistory { .. }
    ));
}

#[tokio::test]
async fn conflict_agent_merge_validation_manual_ide_return_and_crash_recovery_work_end_to_end() {
    let temp = tempfile::tempdir().unwrap();
    let models = ModelStore::default();
    let server = LocalModelSseServer::start().unwrap();
    let saved = models
        .create_provider_connection(
            temp.path(),
            &CreateProviderConnectionInput {
                provider: ProviderKind::Custom,
                connection_name: "M5 Gateway".into(),
                base_url: format!("{}/v1", server.base_url),
                api_key: "sk-m5-secret-7788".into(),
                model_name: "M5 Resolver".into(),
                model_id: "resolver-v1".into(),
                locale: LanguageKind::En,
                ..Default::default()
            },
        )
        .await
        .unwrap();

    let paths = PiPaths::development();
    let supervisor = PiSupervisor::default();
    let repo_store = RepositoryStore::default();
    let coordinator = CustomActionCoordinator::default();
    let pair = BareRemotePair::new("origin", "feat/order");

    // 1. R03: Clone B pushes conflicting edit to `src/service/Order.ts`:
    fs::write(
        pair.clone_b.join("src/service/Order.ts"),
        "export function handleOrder() {\n  logRemoteTrace();\n  return 'remote-v2';\n}\n",
    )
    .unwrap();
    git(&pair.clone_b, &["add", "--", "src/service/Order.ts"]).unwrap();
    git(
        &pair.clone_b,
        &["commit", "-m", "feat(order): add remote trace"],
    )
    .unwrap();
    git(&pair.clone_b, &["push", "origin", "feat/order"]).unwrap();

    fs::write(
        pair.clone_a.join("src/service/Order.ts"),
        "export function handleOrder() {\n  acquireIdempotentLock();\n  return 'local-v2';\n}\n",
    )
    .unwrap();
    fs::write(pair.clone_a.join("notes.txt"), "keep my scratch note\n").unwrap();

    let snap = repo_store.open(&pair.clone_a).await.unwrap();
    let wt = &snap.worktrees[0];
    let order_file = wt
        .files
        .iter()
        .find(|f| f.path == "src/service/Order.ts")
        .unwrap();
    let target = ReadTarget {
        repository_id: wt.repository_id.clone(),
        worktree_id: wt.worktree_id.clone(),
        session_id: "sess-r03".into(),
        scope_version: wt.status_version.clone(),
    };

    let conflicted = coordinator
        .start_action(
            temp.path(),
            &paths,
            &supervisor,
            &models,
            &repo_store,
            &cpush_req(
                "cpush-conflict-1",
                target.clone(),
                &saved.model.id,
                vec![CommitSelection {
                    file_id: order_file.id.clone(),
                    commit_token: order_file.commit_token.clone(),
                }],
            ),
            |_| {},
        )
        .await
        .unwrap();

    assert_eq!(conflicted.session.status, ActionSessionStatus::Conflict);
    let c_msg = conflicted.session.message.as_ref().unwrap();
    assert_eq!(c_msg.kind, "conflict");
    assert_eq!(
        c_msg.files.as_ref().unwrap()[0].label,
        "src/service/Order.ts"
    );

    // R03 validation failure guard: leftover conflict markers are rejected and pause back in `Conflict`!
    let marker_rejected = coordinator
        .run_session_recovery(
            temp.path(),
            &paths,
            &supervisor,
            &models,
            &repo_store,
            &SessionRecoveryRequest {
                request_id: "cpush-merge-bad-markers".into(),
                target: target.clone(),
                run_id: Some(conflicted.session.run_id.clone()),
                message_id: Some(c_msg.id.clone()),
                action: SessionRecoveryAction::AgentConflictMerge {
                    instruction: Some("simulate leftover conflict markers".into()),
                },
                model_id: Some(saved.model.id.clone()),
                locale: None,
            },
            |_| Ok(()),
        )
        .await
        .unwrap();
    assert_eq!(
        marker_rejected.session.status,
        ActionSessionStatus::Conflict
    );
    assert_ne!(
        marker_rejected.session.message.as_ref().unwrap().id,
        c_msg.id
    );
    let rej_desc = &marker_rejected
        .session
        .message
        .as_ref()
        .unwrap()
        .description;
    assert!(rej_desc.contains("conflict markers"), "got: {rej_desc}");

    // R03 authorized Agent merge with custom requirement -> tool-driven read_conflict_file + write_conflict_resolution -> merges & pushes!
    let merged_and_pushed = coordinator
        .run_session_recovery(
            temp.path(),
            &paths,
            &supervisor,
            &models,
            &repo_store,
            &SessionRecoveryRequest {
                request_id: "cpush-merge-good".into(),
                target: target.clone(),
                run_id: Some(conflicted.session.run_id.clone()),
                message_id: Some(marker_rejected.session.message.unwrap().id),
                action: SessionRecoveryAction::AgentConflictMerge {
                    instruction: Some("append merge note comment".into()),
                },
                model_id: Some(saved.model.id.clone()),
                locale: None,
            },
            |_| Ok(()),
        )
        .await
        .unwrap();

    assert_eq!(merged_and_pushed.session.status, ActionSessionStatus::Done);
    let head_order = text_git(&pair.clone_a, &["show", "HEAD:src/service/Order.ts"]);
    assert!(head_order.contains("logRemoteTrace()"));
    assert!(head_order.contains("acquireIdempotentLock()"));
    assert!(head_order.contains("// merged: append merge note comment"));
    assert!(!head_order.contains("<<<<<<<"));
    assert_eq!(
        text_git(&pair.bare, &["rev-parse", "refs/heads/feat/order"]),
        text_git(&pair.clone_a, &["rev-parse", "HEAD"])
    );
    assert_eq!(
        fs::read(pair.clone_a.join("notes.txt")).unwrap(),
        b"keep my scratch note\n"
    );

    // 2. R04: Manual IDE merge + return reconciliation:
    git(&pair.clone_b, &["pull", "--rebase", "origin", "feat/order"]).unwrap();
    fs::write(
        pair.clone_b.join("src/service/Order.ts"),
        "export function handleOrder() {\n  return 'remote-v3';\n}\n",
    )
    .unwrap();
    git(&pair.clone_b, &["add", "--", "src/service/Order.ts"]).unwrap();
    git(&pair.clone_b, &["commit", "-m", "feat(order): remote v3"]).unwrap();
    git(&pair.clone_b, &["push", "origin", "feat/order"]).unwrap();

    fs::write(
        pair.clone_a.join("src/service/Order.ts"),
        "export function handleOrder() {\n  return 'local-v3';\n}\n",
    )
    .unwrap();
    let snap2 = repo_store.refresh(&target).await.unwrap();
    let wt2 = &snap2.worktrees[0];
    let order2 = wt2
        .files
        .iter()
        .find(|f| f.path == "src/service/Order.ts")
        .unwrap();
    let target2 = ReadTarget {
        scope_version: wt2.status_version.clone(),
        ..target.clone()
    };

    let conf2 = coordinator
        .start_action(
            temp.path(),
            &paths,
            &supervisor,
            &models,
            &repo_store,
            &cpush_req(
                "cpush-manual-1",
                target2.clone(),
                &saved.model.id,
                vec![CommitSelection {
                    file_id: order2.id.clone(),
                    commit_token: order2.commit_token.clone(),
                }],
            ),
            |_| {},
        )
        .await
        .unwrap();
    assert_eq!(conf2.session.status, ActionSessionStatus::Conflict);

    let waiting = coordinator
        .run_session_recovery(
            temp.path(),
            &paths,
            &supervisor,
            &models,
            &repo_store,
            &SessionRecoveryRequest {
                request_id: "cpush-choose-manual".into(),
                target: target2.clone(),
                run_id: Some(conf2.session.run_id.clone()),
                message_id: Some(conf2.session.message.unwrap().id),
                action: SessionRecoveryAction::ManualMerge,
                model_id: None,
                locale: None,
            },
            |_| Ok(()),
        )
        .await
        .unwrap();
    assert_eq!(waiting.session.status, ActionSessionStatus::WaitingManual);

    let still_waiting = coordinator
        .reconcile_worktree(
            temp.path(),
            &repo_store,
            &ReconcileSessionRequest {
                request_id: "reconcile-still-conflicted".into(),
                target: target2.clone(),
                locale: None,
            },
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        still_waiting.session.status,
        ActionSessionStatus::WaitingManual
    );

    fs::write(
        pair.clone_a.join("src/service/Order.ts"),
        "export function handleOrder() {\n  return 'manual-merged-v3';\n}\n",
    )
    .unwrap();
    git(&pair.clone_a, &["add", "--", "src/service/Order.ts"]).unwrap();
    git(
        &pair.clone_a,
        &["-c", "core.editor=:", "rebase", "--continue"],
    )
    .unwrap();

    let resolved_unpushed = coordinator
        .reconcile_worktree(
            temp.path(),
            &repo_store,
            &ReconcileSessionRequest {
                request_id: "reconcile-resolved-unpushed".into(),
                target: target2.clone(),
                locale: None,
            },
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        resolved_unpushed.session.status,
        ActionSessionStatus::NeedsDecision
    );
    assert_eq!(
        resolved_unpushed.session.message.as_ref().unwrap().kind,
        "resolved"
    );
    assert_eq!(resolved_unpushed.session.auto_collapse, None);

    git(&pair.clone_a, &["push", "origin", "feat/order"]).unwrap();
    let mut raw_file: serde_json::Value = serde_json::from_str(
        &fs::read_to_string(temp.path().join("action-sessions.json")).unwrap(),
    )
    .unwrap();
    raw_file["sessions"][0]["status"] = serde_json::json!("waitingManual");
    fs::write(
        temp.path().join("action-sessions.json"),
        serde_json::to_vec_pretty(&raw_file).unwrap(),
    )
    .unwrap();
    let cold_for_ext = CustomActionCoordinator::default();
    let live_snap = repo_store.refresh(&target2).await.unwrap();
    cold_for_ext
        .restore_cpush(temp.path(), &repo_store, &[live_snap])
        .await
        .unwrap();

    let ext_pushed = cold_for_ext
        .reconcile_worktree(
            temp.path(),
            &repo_store,
            &ReconcileSessionRequest {
                request_id: "reconcile-terminal-pushed".into(),
                target: target2.clone(),
                locale: None,
            },
        )
        .await
        .unwrap()
        .unwrap();
    assert_eq!(ext_pushed.session.status, ActionSessionStatus::Done);
    assert_eq!(ext_pushed.session.auto_collapse, Some(true));
    assert!(
        ext_pushed
            .session
            .message
            .as_ref()
            .unwrap()
            .title
            .contains("completed in terminal")
    );

    // 3. W04: Simulated app crash during `Running` push phase restores as `PushFailed`, NEVER auto-pushing!
    raw_file["sessions"][0]["status"] = serde_json::json!("running");
    raw_file["sessions"][0]["pushAuthorized"] = serde_json::json!(true);
    fs::write(
        temp.path().join("action-sessions.json"),
        serde_json::to_vec_pretty(&raw_file).unwrap(),
    )
    .unwrap();
    let crash_recovery = CustomActionCoordinator::default();
    let latest_snap = repo_store.refresh(&target2).await.unwrap();
    let (recovered_list, warn) = crash_recovery
        .restore_cpush(temp.path(), &repo_store, &[latest_snap])
        .await
        .unwrap();
    assert_eq!(warn, None);
    assert_eq!(recovered_list[0].status, ActionSessionStatus::PushFailed);
    assert!(
        recovered_list[0]
            .message
            .as_ref()
            .unwrap()
            .title
            .contains("interrupted")
    );
}

#[tokio::test]
async fn rebase_succeeds_with_untouched_submodule_and_refuses_upstream_submodule_pointer_change() {
    let pair = BareRemotePair::new("origin", "main");

    let sub_a = pair.clone_a.join("vendor/skill-sub");
    fs::create_dir_all(&sub_a).unwrap();
    git(&sub_a, &["init", "-b", "main"]).unwrap();
    git(&sub_a, &["config", "user.name", "Sub"]).unwrap();
    git(&sub_a, &["config", "user.email", "sub@picket.invalid"]).unwrap();
    git(&sub_a, &["config", "commit.gpgSign", "false"]).unwrap();
    fs::write(sub_a.join("SKILL.md"), "# sub v1\n").unwrap();
    git(&sub_a, &["add", "SKILL.md"]).unwrap();
    git(&sub_a, &["commit", "-m", "feat: sub v1"]).unwrap();
    let sub_v1 = text_git(&sub_a, &["rev-parse", "HEAD"]);

    git(
        &pair.clone_a,
        &[
            "update-index",
            "--add",
            "--cacheinfo",
            &format!("160000,{sub_v1},vendor/skill-sub"),
        ],
    )
    .unwrap();
    git(&pair.clone_a, &["commit", "-m", "chore: seed submodule"]).unwrap();
    git(&pair.clone_a, &["push", "origin", "main"]).unwrap();

    git(&pair.clone_b, &["pull", "--ff-only", "origin", "main"]).unwrap();

    fs::write(pair.clone_b.join("REMOTE.md"), "# remote\n").unwrap();
    git(&pair.clone_b, &["add", "REMOTE.md"]).unwrap();
    git(&pair.clone_b, &["commit", "-m", "docs: remote change"]).unwrap();
    git(&pair.clone_b, &["push", "origin", "main"]).unwrap();

    fs::write(pair.clone_a.join("LOCAL.md"), "# local\n").unwrap();
    git(&pair.clone_a, &["add", "LOCAL.md"]).unwrap();
    git(&pair.clone_a, &["commit", "-m", "docs: local change"]).unwrap();

    let repo_store = RepositoryStore::default();
    let snap = repo_store.open(&pair.clone_a).await.unwrap();
    let tree = &snap.worktrees[0];
    let target = ReadTarget {
        repository_id: tree.repository_id.clone(),
        worktree_id: tree.worktree_id.clone(),
        session_id: "sess-rebase-sub".into(),
        scope_version: tree.status_version.clone(),
    };
    let outcome = repo_store.sync_rebase_onto_upstream(&target).await.unwrap();
    assert!(
        matches!(outcome, RebaseSyncOutcome::Completed { .. }),
        "expected Completed rebase with untouched submodule"
    );
    assert_eq!(
        text_git(&pair.clone_a, &["show", "HEAD:REMOTE.md"]),
        "# remote"
    );
    assert_eq!(
        text_git(&pair.clone_a, &["show", "HEAD:LOCAL.md"]),
        "# local"
    );
    assert!(
        text_git(&pair.clone_a, &["ls-tree", "HEAD", "vendor/skill-sub"])
            .contains(&format!("160000 commit {sub_v1}"))
    );

    fs::write(sub_a.join("SKILL.md"), "# sub v2\n").unwrap();
    git(&sub_a, &["commit", "-am", "feat: sub v2"]).unwrap();
    let sub_v2 = text_git(&sub_a, &["rev-parse", "HEAD"]);
    git(&sub_a, &["checkout", &sub_v1]).unwrap();

    git(
        &pair.clone_b,
        &[
            "update-index",
            "--cacheinfo",
            &format!("160000,{sub_v2},vendor/skill-sub"),
        ],
    )
    .unwrap();
    git(&pair.clone_b, &["commit", "-m", "chore: bump submodule"]).unwrap();
    git(&pair.clone_b, &["push", "origin", "main"]).unwrap();

    let head_before = text_git(&pair.clone_a, &["rev-parse", "HEAD"]);
    let err = repo_store
        .sync_rebase_onto_upstream(&target)
        .await
        .unwrap_err();
    assert!(err.contains("submodule"), "{err}");
    assert_eq!(text_git(&pair.clone_a, &["rev-parse", "HEAD"]), head_before);
}
