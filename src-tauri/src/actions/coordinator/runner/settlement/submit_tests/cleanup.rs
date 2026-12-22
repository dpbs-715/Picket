//! Exercise the same verified split submission through the tool and native recovery.
use super::*;

fn remote_tip(root: &Path, branch: &str) -> String {
    git(
        root,
        &["ls-remote", "origin", &format!("refs/heads/{branch}")],
    )
}

#[tokio::test]
async fn submit_cleanup_keep_ends_only_the_matching_decision_without_writing_git() {
    use crate::{
        models::store::ModelStore,
        pi_runtime::{PiPaths, PiSupervisor},
    };
    let (_dir, ctx, _) = split_submission().await;
    let mut pending = ctx.stored().unwrap();
    pending.fail();
    assert!(submit_recovery::offer_submit_cleanup(
        &mut pending,
        "Interrupted"
    ));
    let card = pending.message.as_mut().unwrap();
    card.id = "current-question".into();
    card.options.as_mut().unwrap()[1].id = "choice-y".into();
    ctx.coordinator.save_session_in_memory(&pending).unwrap();
    let mut request = SessionRecoveryRequest {
        request_id: "choose-keep".into(),
        target: pending.read_target(),
        run_id: Some(pending.run_id.clone()),
        message_id: Some("current-question".into()),
        action: SessionRecoveryAction::DismissSession,
        model_id: None,
        locale: None,
    };
    let recover = async |request: &SessionRecoveryRequest| {
        ctx.coordinator
            .run_session_recovery(
                &ctx.storage_dir,
                &PiPaths::development(),
                &PiSupervisor::default(),
                &ModelStore::default(),
                &ctx.store,
                request,
                |_| Ok(()),
            )
            .await
    };
    let refs = git(&ctx.root, &["show-ref"]);
    let index = fs::read(ctx.root.join(".git/index")).unwrap();
    let done = recover(&request).await.unwrap();
    assert_eq!(done.session.status, ActionSessionStatus::Done);
    assert_eq!(
        done.session.activity,
        Some(ActionActivity::Done {
            outcome: ActionOutcome::Completed,
            clear_prompt: false
        })
    );
    assert_eq!(
        done.session.message.as_ref().unwrap().description,
        i18n::actions::submit_cleanup_keeping_work(ctx.locale)
    );
    assert_eq!(recover(&request).await.unwrap().session, done.session);
    request.action = SessionRecoveryAction::ContinueSubmitCleanup;
    assert_eq!(
        recover(&request).await.unwrap_err().code,
        AppErrorCode::ActionInvalidInput,
        "a request ID cannot replay a different answer"
    );
    request.request_id = "late-continue".into();
    assert_eq!(
        recover(&request).await.unwrap_err().code,
        AppErrorCode::ActionInvalidInput
    );
    let saved = session_store::load_all_sessions(&ctx.storage_dir).remove(0);
    assert_eq!(saved.to_public(), done.session);
    assert_eq!(saved.submit_ledger, pending.submit_ledger);
    assert_eq!(git(&ctx.root, &["show-ref"]), refs);
    assert_eq!(fs::read(ctx.root.join(".git/index")).unwrap(), index);
    assert_eq!(fs::read_to_string(ctx.root.join(PATH)).unwrap(), COMBINED);
    for group in &pending.submit_ledger.groups {
        assert!(Path::new(group.worktree_path.as_ref().unwrap()).exists());
        assert!(
            remote_tip(&ctx.root, group.branch.as_ref().unwrap())
                .starts_with(group.verified_head_sha.as_ref().unwrap())
        );
    }
}

#[tokio::test]
async fn submit_cleanup_refusals_do_not_remove_remote_branches() {
    let (_dir, mut ctx, _) = split_submission().await;
    let promotion = ctx.run_state.lock().unwrap().submit_ledger.promotion.take();
    let unavailable = finalize_submit_cleanup(&ctx, "unverified", "Finish".into()).await;
    assert!(unavailable.ok && !unavailable.is_error);
    assert_eq!(
        serde_json::from_str::<Value>(&unavailable.content).unwrap(),
        json!({
            "available": false, "reason": "No verified two-stage promotion is recorded."
        })
    );
    ctx.run_state.lock().unwrap().submit_ledger.promotion = promotion;
    ctx.local_keep_paths.insert(PATH.to_owned());
    let blocked = finalize_submit_cleanup(&ctx, "protected", "Finish".into()).await;
    assert!(blocked.ok && !blocked.is_error);
    assert_eq!(
        serde_json::from_str::<Value>(&blocked.content).unwrap(),
        json!({
            "available": true, "localError": i18n::actions::submit_cleanup_local_keep(ctx.locale), "remote": "kept"
        })
    );
    assert_eq!(fs::read_to_string(ctx.root.join(PATH)).unwrap(), COMBINED);
    for branch in ["first", "second"] {
        assert!(!remote_tip(&ctx.root, branch).is_empty());
    }
}

#[tokio::test]
async fn submit_cleanup_checkpoint_failure_stops_before_the_next_write() {
    for after_remote in [false, true] {
        let (dir, mut ctx, _) = split_submission().await;
        if after_remote {
            let reply =
                handle_cleanup_submit_duplicates(&ctx, "local", &json!({}), "Local".into()).await;
            assert!(reply.ok);
        }
        ctx.storage_dir = dir.path().join("blocked");
        fs::write(&ctx.storage_dir, "not a directory").unwrap();
        let original = git(&ctx.root, &["rev-parse", "HEAD"]);
        let reply = finalize_submit_cleanup(&ctx, "finish", "Finish".into()).await;
        assert!(reply.is_checkpoint_failure(), "{}", reply.content);
        let done = ctx.settle(completed()).await.unwrap();
        assert_eq!(done.session.status, ActionSessionStatus::Failed);
        // Receiving the reply must not reopen the run for late Pi callbacks.
        let late = ctx.settle(Ok(PiTaskOutcome::Cancelled)).await.unwrap();
        assert_eq!(late.session, done.session);
        assert!(ctx.run_state.lock().unwrap().pending_upstream.is_none());
        assert_eq!(git(&ctx.root, &["rev-parse", "HEAD"]), original);
        let ledger = ctx.stored().unwrap().submit_ledger;
        assert_eq!(ledger.cleanup.unwrap().cleaned_paths, [PATH]);
        for group in ledger.groups {
            assert!(Path::new(group.worktree_path.as_ref().unwrap()).exists());
            let branch = group.branch.unwrap();
            let tip = remote_tip(&ctx.root, &branch);
            if after_remote && branch == "first" {
                assert!(tip.is_empty());
            } else {
                assert!(tip.starts_with(&group.verified_head_sha.unwrap()));
            }
        }
    }
}

#[tokio::test]
async fn submit_cleanup_rechecks_the_destination_after_local_backup() {
    let (dir, mut ctx, _) = split_submission().await;
    let root = ctx.root.clone();
    let other = dir.path().join("peer");
    ctx.emit = Arc::new(move |_, _, _, _| {
        // The push target changes after local backup, before any deletion.
        git(
            &root,
            &[
                "remote",
                "set-url",
                "--push",
                "origin",
                other.to_str().unwrap(),
            ],
        );
    });
    let reply = finalize_submit_cleanup(&ctx, "changed", "Finish".into()).await;
    let body: Value = serde_json::from_str(&reply.content).unwrap();
    assert_eq!(body["local"]["cleanedPaths"], json!([PATH]));
    assert_eq!(body["remote"], "kept");
    assert_eq!(
        body["remoteError"],
        "The push destination changed during cleanup."
    );
    assert!(ctx.run_state.lock().unwrap().pending_upstream.is_none());
    assert!(!remote_tip(&ctx.root, "first").is_empty());
    assert!(!remote_tip(&ctx.root, "second").is_empty());
}

#[tokio::test]
async fn submit_cleanup_distinguishes_absent_refs_from_successful_deletions() {
    let (dir, ctx, _) = split_submission().await;
    let local = handle_cleanup_submit_duplicates(&ctx, "local", &json!({}), "Local".into()).await;
    assert!(local.ok);
    git(
        &dir.path().join("remote.git"),
        &["update-ref", "-d", "refs/heads/first"],
    );
    let reply = finalize_submit_cleanup(&ctx, "finish", "Finish".into()).await;
    let body: Value = serde_json::from_str(&reply.content).unwrap();
    assert_eq!(body["local"], "alreadyCleaned");
    assert_eq!(
        body["remoteResults"],
        json!([
            {"remote":"origin", "branch":"first", "deleted":true},
            {"remote":"origin", "branch":"second", "deleted":true, "error":null}
        ])
    );
    assert!(
        !ctx.stored()
            .unwrap()
            .timeline
            .iter()
            .any(|entry| entry.label.contains("push origin :refs/heads/first"))
    );
}

#[tokio::test]
async fn submit_cleanup_partial_remote_result_resumes_only_the_remaining_work() {
    let (dir, ctx, _) = split_submission().await;
    let original = git(&ctx.root, &["rev-parse", "HEAD"]);
    let blocked = dir.path().join("remote.git/refs/heads/second.lock");
    fs::write(&blocked, "busy").unwrap();
    let reply = finalize_submit_cleanup(&ctx, "finish", "Finish".into()).await;
    assert!(reply.ok && !reply.is_error, "{}", reply.content);
    let body: Value = serde_json::from_str(&reply.content).unwrap();
    assert_eq!(body["remote"], "attempted");
    let branches = body["remoteResults"].as_array().unwrap();
    assert_eq!(branches.len(), 2);
    assert_eq!(
        branches[0],
        json!({"remote":"origin", "branch":"first", "deleted":true, "error":null})
    );
    assert_eq!(branches[1]["branch"], "second");
    assert_eq!(branches[1]["deleted"], false);
    assert!(branches[1]["error"].as_str().unwrap().contains("exitCode"));
    assert!(remote_tip(&ctx.root, "first").is_empty());
    assert!(!remote_tip(&ctx.root, "second").is_empty());
    assert!(ctx.run_state.lock().unwrap().pending_upstream.is_none());

    let mut pending = ctx.stored().unwrap();
    pending.interrupt();
    let local = pending.submit_ledger.cleanup.clone();
    pending.prompt_counts = Some(PromptCounts {
        approval_mode: ctx.approval_mode,
        ..Default::default()
    });
    assert!(submit_recovery::offer_submit_cleanup(
        &mut pending,
        "Interrupted"
    ));
    for again in [true, false] {
        if !again {
            fs::remove_file(&blocked).unwrap();
        }
        let previous_message = pending.message.as_ref().unwrap().id.clone();
        let reply = ctx
            .coordinator
            .execute_submit_cleanup(
                &ctx.storage_dir,
                &ctx.store,
                if again { "blocked" } else { "retry" },
                &pending,
                &mut |_| Ok(()),
            )
            .await
            .unwrap();
        pending = session_store::load_all_sessions(&ctx.storage_dir).remove(0);
        assert_ne!(pending.message.as_ref().unwrap().id, previous_message);
        assert_eq!(
            pending.awaits_submit_cleanup(),
            again,
            "{}: {:?}",
            pending.summary,
            pending.timeline.last()
        );
        assert_eq!(pending.submit_ledger.cleanup, local);
        assert_eq!(git(&ctx.root, &["rev-parse", "HEAD"]), original);
        assert_eq!(
            pending
                .timeline
                .iter()
                .filter(|s| s.label.contains("push origin :refs/heads/first"))
                .count(),
            1
        );
        assert_eq!(remote_tip(&ctx.root, "second").is_empty(), !again);
        assert_eq!(
            reply.session.status,
            if again {
                ActionSessionStatus::NeedsDecision
            } else {
                ActionSessionStatus::Done
            }
        );
        for group in &pending.submit_ledger.groups {
            assert_eq!(group.worktree_removed, !again);
            let branch = group.branch.as_ref().unwrap();
            assert_eq!(
                git(&ctx.root, &["branch", "--list", branch]).is_empty(),
                !again
            );
            assert_eq!(
                Path::new(group.worktree_path.as_ref().unwrap()).exists(),
                again
            );
        }
    }
    assert_eq!(
        fs::read_dir(ctx.root.join(".git/submit-backup"))
            .unwrap()
            .count(),
        1
    );
}

#[tokio::test]
async fn submit_cleanup_keep_remote_has_the_same_effect_with_or_without_pi() {
    for native in [true, false] {
        let (_dir, mut ctx, merged) = split_submission().await;
        ctx.approval_mode = ActionApprovalMode::Ask;
        let coordinator = ctx.coordinator.clone();
        let run_id = ctx.run_id.clone();
        let answer = move |call_id: String, message: WorkflowUiMessage| {
            let questions = message.questionnaire.unwrap().questions.unwrap();
            assert_eq!(questions.len(), 2);
            let answers = questions
                .into_iter()
                .enumerate()
                .map(|(index, question)| {
                    let choice = match question.id.as_str() {
                        "clean-local-duplicates" => "approve",
                        "delete-remote-branches" => "keep",
                        _ => panic!("unexpected cleanup question"),
                    };
                    MessageUserAnswer {
                        question_index: index,
                        question_id: question.id,
                        header: question.header,
                        selected_option_ids: vec![choice.into()],
                        selected_labels: Vec::new(),
                        custom_text: None,
                    }
                })
                .collect();
            coordinator
                .respond_question(&RespondActionQuestionRequest {
                    request_id: "clean-local-only".into(),
                    run_id: run_id.clone(),
                    call_id,
                    response: MessageUserResponse {
                        cancelled: false,
                        answers,
                        unanswered: Vec::new(),
                        global_note: None,
                        dont_ask_again: None,
                    },
                    locale: ctx.locale,
                })
                .unwrap();
        };
        if native {
            let mut pending = ctx.stored().unwrap();
            pending.interrupt();
            pending.prompt_counts = Some(PromptCounts {
                approval_mode: ActionApprovalMode::Ask,
                host_execution_confirmations: 2,
                agent_questions: 1,
            });
            assert!(submit_recovery::offer_submit_cleanup(
                &mut pending,
                "Interrupted"
            ));
            let done = ctx
                .coordinator
                .execute_submit_cleanup(
                    &ctx.storage_dir,
                    &ctx.store,
                    "recover",
                    &pending,
                    &mut |event| {
                        if let Some(call_id) = event.session.pending_call_id.clone() {
                            let cached = ctx
                                .coordinator
                                .inner
                                .active_sessions
                                .lock()
                                .unwrap()
                                .get(&ctx.target.worktree_id)
                                .unwrap()
                                .clone();
                            assert_eq!(cached.to_public(), event.session);
                            assert_eq!(
                                cached.prompt_counts.unwrap().host_execution_confirmations,
                                3,
                                "the live cleanup snapshot must include the new confirmation"
                            );
                            answer(call_id, event.session.message.unwrap());
                        }
                        Ok(())
                    },
                )
                .await
                .unwrap();
            assert_eq!(done.session.status, ActionSessionStatus::Done);
            assert!(
                done.session
                    .message
                    .unwrap()
                    .description
                    .contains("Kept the remaining files and branches")
            );
        } else {
            ctx.emit = Arc::new(move |_, call, message, _| {
                if let Some(id) = call {
                    answer(id, message.unwrap());
                }
            });
            let reply = finalize_submit_cleanup(&ctx, "finish", "Finish".into()).await;
            let body: Value = serde_json::from_str(&reply.content).unwrap();
            assert_eq!(body["local"]["cleanedPaths"], json!([PATH]));
            assert_eq!(body["remote"], "kept");
            assert_eq!(body["remoteResults"], json!([]));
            ctx.settle(completed()).await.unwrap();
        }
        let ledger = session_store::load_all_sessions(&ctx.storage_dir)
            .remove(0)
            .submit_ledger;
        let cleanup = ledger.cleanup.unwrap();
        assert_eq!(cleanup.cleaned_paths, [PATH]);
        assert_eq!(git(&ctx.root, &["rev-parse", "HEAD"]), merged);
        assert_eq!(fs::read_to_string(ctx.root.join(PATH)).unwrap(), COMBINED);
        for group in ledger.groups {
            assert!(Path::new(group.worktree_path.as_ref().unwrap()).exists());
            assert!(
                remote_tip(&ctx.root, group.branch.as_ref().unwrap())
                    .starts_with(&group.verified_head_sha.unwrap())
            );
        }
    }
}

#[tokio::test]
async fn submit_cleanup_remove_tool_checks_ownership_head_and_absence() {
    let (_dir, ctx, _) = split_submission().await;
    let group = ctx.stored().unwrap().submit_ledger.groups.remove(0);
    let path = Path::new(group.worktree_path.as_ref().unwrap());
    let mut request = json!({"op":"remove", "groupId":"not-owned"});
    let remove =
        async |args: &Value| handle_manage_submit_worktree(&ctx, args, "Remove".into()).await;
    assert!(remove(&request).await.is_error);
    request["groupId"] = json!(group.group_id);
    request["expectedHeadSha"] = json!("0".repeat(40));
    assert!(remove(&request).await.is_error);
    assert!(path.exists());
    request["expectedHeadSha"] = json!(group.verified_head_sha);
    for already_absent in [false, true] {
        let reply = remove(&request).await;
        assert!(reply.ok && !reply.is_error, "{}", reply.content);
        let result: Value = serde_json::from_str(&reply.content).unwrap();
        assert_eq!(result["removed"], !already_absent);
        assert_eq!(result["alreadyAbsent"], already_absent);
        assert_eq!(result["branchDeleted"], false);
        assert!(result.get("branchNote").is_none());
        assert!(!path.exists());
    }
    let session = session_store::load_all_sessions(&ctx.storage_dir).remove(0);
    assert!(session.submit_ledger.groups[0].worktree_removed);
    assert!(!session.submit_ledger.groups[1].worktree_removed);
}
