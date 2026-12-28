use super::*;
use crate::{
    actions::submit_tests::{git, setup_repo_with_bare_remote},
    i18n::LanguageKind,
    models::{
        smoke::LocalModelSseServer,
        types::{CreateProviderConnectionInput, ProviderKind},
    },
};
use serde_json::json;
use std::{
    fs,
    sync::atomic::{AtomicUsize, Ordering},
};

#[tokio::test]
async fn assistance_uses_pi_and_only_a_current_confirmed_tool_call_can_pull() {
    let (dir, bare, root) = setup_repo_with_bare_remote();
    let initial = git(&root, &["rev-parse", "HEAD"]);
    let other = dir.path().join("other");
    git(dir.path(), &["clone", bare.to_str().unwrap(), "other"]);
    fs::write(other.join("billing.ts"), "incoming\n").unwrap();
    git(&other, &["commit", "-am", "incoming"]);
    git(&other, &["push", "origin", "main"]);
    let upstream = git(&bare, &["rev-parse", "main"]);
    let data = dir.path().join("data");
    let server = LocalModelSseServer::start().unwrap();
    let models = ModelStore::default();
    let model = models
        .create_provider_connection(
            &data,
            &CreateProviderConnectionInput {
                provider: ProviderKind::Ollama,
                connection_name: "Local".into(),
                base_url: format!("{}/v1", server.base_url),
                model_name: "Assistant".into(),
                model_id: "local-test".into(),
                ..Default::default()
            },
        )
        .await
        .unwrap()
        .model;
    let store = RepositoryStore::default();
    let coordinator = CustomActionCoordinator::default();
    let supervisor = PiSupervisor::default();
    for case in ["inspect", "decline", "stale", "approve"] {
        let snapshot = store.open(&root).await.unwrap();
        let tree = &snapshot.worktrees[0];
        let problem = if case == "inspect" {
            "draft overlap: billing.ts"
        } else {
            "temporarily offline: simulate-sync-request"
        };
        let request = serde_json::from_value(json!({
            "requestId": format!("assist-{case}"), "modelId":model.id, "profile":"assistance",
            "action":{"id":"builtin:assistance", "label":"Assistance", "prompt":problem},
            "target":{"repositoryId":tree.repository_id,"worktreeId":tree.worktree_id,"sessionId":"session","scopeVersion":tree.status_version}
        })).unwrap();
        let count = Arc::new(AtomicUsize::new(0));
        let prompts = count.clone();
        let answer = coordinator.clone();
        let checkout = root.clone();
        let before = server.requests().len();
        let reply = coordinator
            .start_action(
                &data,
                &PiPaths::development(),
                &supervisor,
                &models,
                &store,
                &request,
                move |event| {
                    let Some(call_id) = event.session.pending_call_id else {
                        return;
                    };
                    assert_eq!(prompts.fetch_add(1, Ordering::SeqCst), 0);
                    let q = event
                        .session
                        .message
                        .unwrap()
                        .questionnaire
                        .unwrap()
                        .questions
                        .unwrap()
                        .remove(0);
                    assert!(q.question.contains("origin/main"));
                    if case == "stale" {
                        fs::write(checkout.join("auth.ts"), "new draft\n").unwrap();
                    }
                    let choice = if case == "decline" {
                        "decline-pull"
                    } else {
                        "confirm-pull"
                    };
                    answer
                        .respond_question(&RespondActionQuestionRequest {
                            request_id: format!("answer-{case}"),
                            run_id: event.session.run_id,
                            call_id,
                            locale: LanguageKind::En,
                            response: MessageUserResponse {
                                cancelled: false,
                                answers: vec![MessageUserAnswer {
                                    question_index: 0,
                                    question_id: q.id,
                                    header: q.header,
                                    selected_option_ids: vec![choice.into()],
                                    selected_labels: vec![],
                                    custom_text: None,
                                }],
                                unanswered: vec![],
                                global_note: None,
                                dont_ask_again: None,
                            },
                        })
                        .unwrap();
                },
            )
            .await
            .unwrap();
        assert_eq!(reply.session.profile, ActionProfileKind::Assistance);
        assert_eq!(reply.session.status, ActionSessionStatus::Done);
        assert_eq!(count.load(Ordering::SeqCst), usize::from(case != "inspect"));
        let requests = server.requests();
        let first = &requests[before].body;
        assert!(first.contains(problem) && first.contains("origin/main"));
        assert!(!first.contains("commit_exact_scope") && !first.contains("Previous runId="));
        assert!(
            requests.len() >= before + 2 && requests[before + 1].body.contains("inspect-checkout")
        );
        assert_eq!(
            git(&root, &["rev-parse", "HEAD"]),
            if case == "approve" {
                &upstream
            } else {
                &initial
            }
            .as_str()
        );
        assert_eq!(git(&bare, &["rev-parse", "main"]), upstream);
    }
    assert_eq!(fs::read(root.join("auth.ts")).unwrap(), b"new draft\n");
}
