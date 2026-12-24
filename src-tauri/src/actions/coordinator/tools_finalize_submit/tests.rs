use super::*;
use crate::{
    actions::{
        coordinator::{CustomActionCoordinator, SessionAuthGrants, context::ActionRunState},
        profile::ActionProfileKind,
        session_store::{
            SubmitGroupCheckpoint, SubmitPathPreflightSnapshot, SubmitPromotionCheckpoint,
            SubmitWorktreeEntryState,
        },
        submit_worktree::sha256_hex,
        types::*,
    },
    i18n::LanguageKind,
    models::store::ModelStore,
    pi_runtime::{PiPaths, PiSupervisor},
    repository::{RepositoryStore, types::ReadTarget},
    skills::RuntimeSkillSnapshot,
};
use serde_json::{Value, json};
use std::{
    path::Path,
    process::Command,
    sync::{Arc, Mutex},
};

fn git(root: &Path, args: &[&str]) -> String {
    let output = Command::new("/usr/bin/git")
        .current_dir(root)
        .args(args)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().into()
}

#[tokio::test]
async fn cleanup_runs_without_prompt_and_protects_drafts_and_advancing_branches() {
    let temp = tempfile::tempdir().unwrap();
    let root_dir = temp.path().join("repo");
    std::fs::create_dir(&root_dir).unwrap();
    let root = root_dir.as_path();
    git(root, &["init", "-b", "release"]);
    git(root, &["config", "user.name", "Picket Test"]);
    git(root, &["config", "user.email", "picket@example.test"]);
    git(root, &["commit", "--allow-empty", "-m", "Base"]);
    let original_head = git(root, &["rev-parse", "HEAD"]);
    let worktree = temp.path().join("topic");
    let worktree_path = worktree.to_str().unwrap();
    git(root, &["worktree", "add", "-b", "topic", worktree_path]);
    let duplicate = b"Verified duplicate.";
    std::fs::write(worktree.join("duplicate.txt"), duplicate).unwrap();
    git(&worktree, &["add", "duplicate.txt"]);
    git(&worktree, &["commit", "-m", "Promoted feature"]);
    let sha = git(&worktree, &["rev-parse", "HEAD"]);
    git(root, &["init", "--bare", "remote.git"]);
    git(root, &["remote", "add", "origin", "remote.git"]);
    git(
        root,
        &[
            "push",
            "origin",
            "topic:refs/heads/release",
            "topic:refs/heads/test",
            "topic:refs/heads/topic",
        ],
    );
    std::fs::write(root.join("draft.txt"), "Keep this edit.").unwrap();
    std::fs::write(root.join("duplicate.txt"), duplicate).unwrap();
    let store = RepositoryStore::default();
    let snapshot = store.open(root).await.unwrap();
    let tree = &snapshot.worktrees[0];

    for advance_topic in [true, false] {
        let coordinator = CustomActionCoordinator::default();
        let run_id = format!("submit-{advance_topic}");
        if advance_topic {
            let advanced = git(
                root,
                &[
                    "commit-tree",
                    "topic^{tree}",
                    "-p",
                    &sha,
                    "-m",
                    "Concurrent commit",
                ],
            );
            git(
                root,
                &["push", "origin", &format!("{advanced}:refs/heads/topic")],
            );
        }
        let run_state = Arc::new(Mutex::new(ActionRunState {
            submit_ledger: SubmitSessionLedger {
                original_branch: Some("release".into()),
                original_head: Some(original_head.clone()),
                groups: vec![SubmitGroupCheckpoint {
                    group_id: "group-1".into(),
                    title: "Promoted feature".into(),
                    issue_url: None,
                    issue_number: Some("42".into()),
                    issue_closed: true,
                    branch: Some("topic".into()),
                    base_ref: Some("origin/release".into()),
                    remote: Some("origin".into()),
                    verified_head_sha: Some(sha.clone()),
                    worktree_path: Some(worktree_path.into()),
                    worktree_removed: false,
                    pr_url: Some("https://example.test/test/picket/pull/101".into()),
                    pr_number: Some("101".into()),
                    pr_state: Some("merged".into()),
                    review_base: None,
                    resolved_base: None,
                    commit_receipts: vec![],
                    transferred_paths: vec!["duplicate.txt".into()],
                    preflight_snapshots: vec![SubmitPathPreflightSnapshot {
                        path: "duplicate.txt".into(),
                        previous_path: None,
                        range_kind: "untracked".into(),
                        head_oid: None,
                        index_mode: None,
                        index_oid: None,
                        index_sha256: None,
                        worktree_state: SubmitWorktreeEntryState::File {
                            mode: 0o644,
                            sha256: sha256_hex(duplicate),
                        },
                        submitted_state: SubmitWorktreeEntryState::File {
                            mode: 0o644,
                            sha256: sha256_hex(duplicate),
                        },
                    }],
                }],
                promotion: Some(SubmitPromotionCheckpoint {
                    source_branch: "release".into(),
                    target_branch: "test".into(),
                    pr_url: None,
                    pr_number: Some("102".into()),
                    pr_state: Some("merged".into()),
                    verified_head_sha: Some(sha.clone()),
                }),
                ..Default::default()
            },
            prompt_counts: Some(PromptCounts {
                ..Default::default()
            }),
            ..Default::default()
        }));
        let ctx = ActionToolContext {
            coordinator,
            store: store.clone(),
            profile: ActionProfileKind::CustomAction.profile(),
            emit: Arc::new(|status, _, _, _| {
                assert_ne!(status, ActionSessionStatus::NeedsDecision)
            }),
            raw_emit: Arc::new(|_| {}),
            run_state: Arc::clone(&run_state),
            grants: Arc::new(Mutex::new(SessionAuthGrants::default())),
            skills: Arc::new(RuntimeSkillSnapshot::load_from_data_dir(root)),
            root: root.to_owned(),
            storage_dir: root.join("storage"),
            bundled_node_path: root.join("picket-node"),
            remotes: vec![RemoteRepoIdentity {
                remote: "origin".into(),
                platform: "github",
                host: "example.test".into(),
                repo_path: "test/picket".into(),
                url: "remote.git".into(),
            }],
            frozen_selections: Vec::new(),
            live_changes: Vec::new(),
            local_keep_paths: Default::default(),
            target: ReadTarget {
                repository_id: tree.repository_id.clone(),
                worktree_id: tree.worktree_id.clone(),
                session_id: "submit-cleanup-session".into(),
                scope_version: tree.status_version.clone(),
            },
            request_id: "request-cleanup".into(),
            run_id,
            action_id: "submit".into(),
            action_label: "Submit".into(),
            expected_hash: String::new(),
            locale: LanguageKind::En,
            commit_language: LanguageKind::En,
        };
        let result = finalize_submit_cleanup(&ctx, "finish", "Cleanup".into()).await;
        assert!(result.ok && !result.is_error, "{}", result.content);
        let outcome: Value = serde_json::from_str(&result.content).unwrap();
        assert_eq!(outcome["available"], true, "{outcome}");
        assert_eq!(outcome["cancelled"], false);
        {
            assert_eq!(outcome["remote"], "attempted");
            assert_eq!(outcome["remoteResults"].as_array().unwrap().len(), 1);
            let branch = &outcome["remoteResults"][0];
            assert_eq!(branch["remote"], "origin");
            assert_eq!(branch["branch"], "topic");
            assert_eq!(branch["deleted"], !advance_topic);
            assert_eq!(branch["error"].is_string(), advance_topic);
        }
        {
            assert_eq!(
                outcome["local"]["cleanedPaths"],
                json!(["duplicate.txt"]),
                "{outcome}"
            );
            let backup = Path::new(outcome["local"]["backupDir"].as_str().unwrap());
            let manifest: Value =
                serde_json::from_slice(&std::fs::read(backup.join("manifest.json")).unwrap())
                    .unwrap();
            let saved = manifest["entries"][0]["worktreeCopyFile"].as_str().unwrap();
            assert_eq!(std::fs::read(backup.join(saved)).unwrap(), duplicate);
            assert!(!root.join("duplicate.txt").exists());
        }
        assert_eq!(
            std::fs::read_to_string(root.join("draft.txt")).unwrap(),
            "Keep this edit."
        );
        assert_eq!(
            run_state
                .lock()
                .unwrap()
                .prompt_counts
                .unwrap()
                .host_execution_confirmations,
            0
        );
        assert_eq!(
            git(root, &["ls-remote", "origin", "refs/heads/topic"]).is_empty(),
            !advance_topic
        );
        let repeated = finalize_submit_cleanup(&ctx, "repeat", "Cleanup".into()).await;
        assert_eq!(
            serde_json::from_str::<Value>(&repeated.content).unwrap()["alreadyHandled"],
            true
        );
        if advance_topic {
            std::fs::write(root.join("duplicate.txt"), duplicate).unwrap();
            git(
                &root.join("remote.git"),
                &["update-ref", "refs/heads/topic", &sha],
            );
        } else {
            // The model stopped after the merge and remote deletion, before removing the worktree.
            // A restored action uses native recovery, even with no usable model or sidecar.
            let mut interrupted = run_state
                .lock()
                .unwrap()
                .to_stored_session(&ctx.persist_meta());
            interrupted.status = ActionSessionStatus::Failed;
            interrupted.summary = "Task model wait limit reached".into();
            ctx.coordinator
                .persist_session(&ctx.storage_dir, &interrupted)
                .await
                .unwrap();
            let restored = CustomActionCoordinator::default();
            let (sessions, _) = restored
                .restore_all_sessions_async(
                    &ctx.storage_dir,
                    &ctx.store,
                    std::slice::from_ref(&snapshot),
                    LanguageKind::En,
                )
                .await
                .unwrap();
            let pending = sessions
                .iter()
                .find(|session| session.run_id == interrupted.run_id)
                .unwrap();
            assert_eq!(pending.status, ActionSessionStatus::NeedsDecision);
            assert!(
                pending
                    .message
                    .as_ref()
                    .unwrap()
                    .title
                    .contains("Cleanup pending")
            );
            // Neither the card naming convention nor the button IDs identify a decision.
            let mut renamed = crate::actions::session_store::find_session_by_run_id(
                &ctx.storage_dir,
                &pending.repository_id,
                &pending.worktree_id,
                &pending.run_id,
            )
            .unwrap();
            let card = renamed.message.as_mut().unwrap();
            card.id = "another-current-card".into();
            for (index, option) in card.options.as_mut().unwrap().iter_mut().enumerate() {
                option.id = format!("button-{index}");
            }
            restored.save_session_in_memory(&renamed).unwrap();
            let paths = PiPaths {
                node: root.join("unused-node"),
                script: root.join("unused-sidecar"),
            };
            let supervisor = PiSupervisor::default();
            let models = ModelStore::default();
            let request = SessionRecoveryRequest {
                request_id: "resume-promoted-cleanup".into(),
                target: interrupted.read_target(),
                run_id: Some(pending.run_id.clone()),
                message_id: Some("another-current-card".into()),
                action: SessionRecoveryAction::ContinueSubmitCleanup,
                model_id: None,
                locale: None,
            };
            let mut stale_scope = request.clone();
            stale_scope.target.scope_version = "old-scope".into();
            let mut stale_card = request.clone();
            stale_card.message_id = pending.message.as_ref().map(|message| message.id.clone());
            let mut stale_dismiss = request.clone();
            stale_dismiss.target.session_id = "old-session".into();
            stale_dismiss.action = SessionRecoveryAction::DismissSession;
            let mut unrelated = request.clone();
            unrelated.action = SessionRecoveryAction::RetryPush {
                set_upstream_remote: None,
            };
            let saved = std::fs::read(ctx.storage_dir.join("action-sessions.json")).unwrap();
            for stale in [stale_scope, stale_card, stale_dismiss, unrelated] {
                assert_eq!(
                    restored
                        .run_session_recovery(
                            &ctx.storage_dir,
                            &paths,
                            &supervisor,
                            &models,
                            &store,
                            &stale,
                            |_| panic!("a stale decision must not run"),
                        )
                        .await
                        .unwrap_err()
                        .code,
                    crate::error::AppErrorCode::ActionInvalidInput
                );
                assert!(worktree.exists());
                assert_eq!(git(root, &["rev-parse", "HEAD"]), original_head);
                assert!(
                    std::fs::read(ctx.storage_dir.join("action-sessions.json")).unwrap() == saved
                );
            }
            let done = restored
                .run_session_recovery(
                    &ctx.storage_dir,
                    &paths,
                    &supervisor,
                    &models,
                    &store,
                    &request,
                    |_| Ok(()),
                )
                .await
                .unwrap();
            assert_eq!(
                done.session.status,
                ActionSessionStatus::Done,
                "{}",
                done.session.summary
            );
            assert!(!worktree.exists());
            assert!(
                done.session
                    .timeline
                    .iter()
                    .any(|entry| entry.label.contains("Kept local branch `topic`"))
            );
            assert_eq!(git(root, &["rev-parse", "refs/heads/topic"]), sha);
            assert!(git(root, &["ls-remote", "origin", "refs/heads/topic"]).is_empty());
            assert_eq!(git(root, &["rev-parse", "HEAD"]), original_head);
            assert_eq!(
                std::fs::read_to_string(root.join("draft.txt")).unwrap(),
                "Keep this edit."
            );
            let replay = restored
                .run_session_recovery(
                    &ctx.storage_dir,
                    &paths,
                    &supervisor,
                    &models,
                    &store,
                    &request,
                    |_| Ok(()),
                )
                .await
                .unwrap();
            assert_eq!(replay.session.status, ActionSessionStatus::Done);
        }
    }
}
