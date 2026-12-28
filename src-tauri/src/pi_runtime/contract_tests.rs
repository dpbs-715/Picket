//! The sidecar consumes the same examples in agent/test/pi-contract.test.ts.
use super::*;
use crate::{
    actions::{
        message_user::MessageUserRequest,
        profile::{ActionProfileKind, GENERATE_ACTION_TOOLS},
    },
    error::{AppError, AppErrorCode},
    i18n::LanguageKind,
    models::types::ModelTemperature,
    runner::discover::DISCOVER_RUN_TOOLS,
};
use serde_json::{Value, json};
use std::collections::HashSet;

fn wire() -> Value {
    serde_json::from_str(include_str!("../../../shared/fixtures/pi-wire.json")).unwrap()
}

#[test]
fn host_command_and_result_match_the_sidecar_decoder() {
    let fixture = wire();
    let context = RequestContext {
        repository_id: "repo-a".into(),
        worktree_id: "tree-b".into(),
        session_id: "session-c".into(),
        scope_version: "scope-d".into(),
    };
    let command = PiCommand::RunCustomAction {
        mode: Some(CustomActionRunMode::Cpush),
        request_id: "wire-1".into(),
        context: Box::new(context.clone()),
        model: Box::new(PiProviderSpec {
            provider: "ollama",
            api_format: None,
            model_id: "local".into(),
            base_url: "http://127.0.0.1:11434/v1".into(),
            api_key: String::new(),
            context_window: None,
            max_output_tokens: None,
            thinking_level: None,
            temperature: Some(ModelTemperature::try_from(0.25).unwrap()),
        }),
        branch: "topic".into(),
        detached: false,
        remote_branches: vec!["origin/topic".into()],
        action_label: "C-Push".into(),
        action_prompt: String::new(),
        extra_prompt: "Commit locally only".into(),
        selected_files: vec![PiPlanFileEntry {
            file_id: "f1".into(),
            path: "src/main.ts".into(),
            previous_path: None,
            status: "M".into(),
            range_kind: "partial".into(),
            added: 1,
            removed: 0,
            ignored_for_review: false,
            binary: false,
            patch: Some("+example".into()),
            skip_reason: None,
        }],
        unselected_paths: vec!["draft.txt".into()],
        local_keep_paths: vec!["machine.local".into()],
        recent_commits: None,
        push_authorized: Some(false),
        upstream: None,
        commits: None,
        conflict_files: None,
        locale: LanguageKind::En,
        commit_language: LanguageKind::Zh,
        previous_checkpoint: None,
        follow_up_prompt: None,
        skill_overrides: Some(
            serde_json::from_value(fixture["command"]["skillOverrides"].clone()).unwrap(),
        ),
    };
    assert_eq!(json!(command), fixture["command"]);
    let event: PiEvent = serde_json::from_value(fixture["call"].clone()).unwrap();
    assert_eq!(event.envelope(), Some(("wire-1", &context)));
    let PiEvent::ToolCall {
        request_id,
        call_id,
        tool_name,
        args,
        ..
    } = event
    else {
        panic!()
    };
    assert_eq!(tool_name, PiToolName::CommitExactScope);
    assert!(tool_name.finish_before_cancel(&args));
    assert_eq!(args["push"], false);
    assert_eq!(args["groups"][0]["fileIds"], json!(["@1"]));
    let result = PiCommand::ToolResult {
        request_id,
        call_id,
        ok: true,
        is_error: Some(false),
        content: "Completed".into(),
        details: Some(json!({"stopAgent":true, "summary":"Completed locally", "links":[]})),
    };
    assert_eq!(json!(result), fixture["result"]);
}

#[test]
fn host_tool_sets_and_every_wire_name_match_the_reviewed_contract() {
    let tools: Value =
        serde_json::from_str(include_str!("../../../shared/fixtures/pi-tools.json")).unwrap();
    let profiles = &tools["profiles"];
    for (name, kind) in [
        ("cpush", ActionProfileKind::Cpush),
        ("customAction", ActionProfileKind::CustomAction),
        ("resolveConflict", ActionProfileKind::ResolveConflict),
        ("assistance", ActionProfileKind::Assistance),
    ] {
        let profile = kind.profile();
        assert_eq!(json!(profile.allowed_tools), profiles[name]);
        assert_eq!(
            profile.allowed_tools.iter().collect::<HashSet<_>>().len(),
            profile.allowed_tools.len()
        );
    }
    assert!(
        ActionProfileKind::PullRebase
            .profile()
            .allowed_tools
            .is_empty()
    );
    assert!(
        !ActionProfileKind::Assistance
            .profile()
            .allows_tool(PiToolName::CommitExactScope)
    );
    assert_eq!(json!(GENERATE_ACTION_TOOLS), profiles["generateAction"]);
    assert_eq!(json!(DISCOVER_RUN_TOOLS), profiles["discoverRunCommands"]);
    assert_eq!(
        PiToolName::ALL.len(),
        tools["args"].as_object().unwrap().len()
    );
    let mut call = wire()["call"].clone();
    for &tool in PiToolName::ALL {
        call["toolName"] = json!(tool.as_str());
        call["args"] = tools["args"][tool.as_str()].clone();
        let parsed: PiEvent = serde_json::from_value(call.clone()).unwrap();
        assert_eq!(json!(parsed), call);
        assert!(matches!(parsed, PiEvent::ToolCall {tool_name, ..} if tool_name == tool));
    }
    assert_eq!(
        RepoCommandPurpose::from_args(&tools["args"]["run_repo_command"]),
        Some(RepoCommandPurpose::Test)
    );
    call["toolName"] = json!(PiToolName::WriteConflictResolution);
    call["args"] = tools["transferResolution"].clone();
    let PiEvent::ToolCall {
        tool_name, args, ..
    } = serde_json::from_value(call).unwrap()
    else {
        panic!()
    };
    assert!(tool_name.finish_before_cancel(&args));
    assert_eq!(args["blocks"], json!(["resolved\n", ""]));
    MessageUserRequest::parse_and_validate(tools["args"]["message_user"].clone()).unwrap();
}

#[test]
fn invalid_tool_frames_do_not_reach_dispatch_and_failure_codes_cannot_claim_host_errors() {
    let fixture = wire();
    for (key, bad) in [
        ("toolName", json!("read_skill_doc")),
        ("args", json!([])),
        ("args", Value::Null),
    ] {
        let mut call = fixture["call"].clone();
        call[key] = bad;
        assert!(serde_json::from_value::<PiEvent>(call).is_err());
    }
    let mut failed = fixture["failed"].clone();
    for expected in [
        AppErrorCode::ModelRateLimited,
        AppErrorCode::ModelRequestFailed,
    ] {
        let PiEvent::Failed {
            error_code,
            message,
            ..
        } = serde_json::from_value(failed.clone()).unwrap()
        else {
            panic!()
        };
        assert_eq!(
            AppError::from_pi_error_code(error_code, message).code,
            expected
        );
        failed["errorCode"] = json!("actionPolicyDenied");
    }
}
