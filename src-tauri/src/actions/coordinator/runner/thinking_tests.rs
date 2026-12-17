use super::*;
use crate::{
    models::{
        smoke::LocalModelSseServer,
        types::{CreateProviderConnectionInput, ModelThinkingLevel, ProviderKind},
    },
    repository::smoke::Fixture,
};
use serde_json::{Value, json};

#[tokio::test]
async fn action_thinking_overrides_only_the_requested_run() {
    let temp = tempfile::tempdir().unwrap();
    let server = LocalModelSseServer::start().unwrap();
    let models = ModelStore::default();
    let saved = models
        .create_provider_connection(
            temp.path(),
            &CreateProviderConnectionInput {
                provider: ProviderKind::Ollama,
                connection_name: "Local".into(),
                base_url: format!("{}/v1", server.base_url),
                model_name: "Review".into(),
                model_id: "review-v1".into(),
                thinking_level: Some(ModelThinkingLevel::Low),
                ..Default::default()
            },
        )
        .await
        .unwrap();
    let fixture = Fixture::new().unwrap();
    let store = RepositoryStore::default();
    let snapshot = store.open(&fixture.root).await.unwrap();
    let tree = &snapshot.worktrees[0];
    let part = tree.files.iter().find(|f| f.path == "part.txt").unwrap();
    let coordinator = CustomActionCoordinator::default();
    let paths = PiPaths::development();
    let supervisor = PiSupervisor::default();

    for (profile, level, expected) in [
        ("customAction", Some("high"), Some("high")),
        ("customAction", Some("off"), None),
        ("customAction", None, Some("low")),
        // Even a stray custom action payload cannot override the built-in profile.
        ("cpush", Some("high"), Some("low")),
    ] {
        let id = format!("thinking-{profile}-{}", level.unwrap_or("inherit"));
        let mut action = json!({"id": "review", "label": "Review", "prompt": "Review changes"});
        if let Some(level) = level {
            action["thinkingLevel"] = level.into();
        }
        let request = serde_json::from_value(json!({
            "requestId": id, "modelId": saved.model.id, "profile": profile, "action": action,
            "target": {"repositoryId": tree.repository_id, "worktreeId": tree.worktree_id,
                       "sessionId": id, "scopeVersion": tree.status_version},
            "selections": [{"fileId": part.id, "commitToken": part.commit_token}],
            "push": false, "extraPrompt": "local only"
        }))
        .unwrap();
        let before = server.requests().len();
        let reply = coordinator
            .start_action(
                temp.path(),
                &paths,
                &supervisor,
                &models,
                &store,
                &request,
                |_| {},
            )
            .await
            .unwrap();
        assert_eq!(reply.session.status, ActionSessionStatus::Done, "{id}");
        let requests = server.requests();
        let body: Value = serde_json::from_str(&requests[before].body).unwrap();
        assert_eq!(
            body.get("reasoning_effort"),
            expected.map(Value::from).as_ref(),
            "{id}"
        );
    }
}
