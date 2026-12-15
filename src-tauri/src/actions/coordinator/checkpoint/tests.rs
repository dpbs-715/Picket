use super::*;
use crate::{
    actions::{
        profile::ActionProfileKind,
        session_store::{SubmitCleanupRecord, SubmitGroupCheckpoint, upsert_session},
    },
    i18n::LanguageKind,
};
use serde_json::json;

use super::super::{
    context::{ActionRunState, SessionPersistMeta},
    tools_workspace::sha256_hex,
};

fn file(path: &str, version: &str) -> FrozenCPushFile {
    FrozenCPushFile {
        file_id: path.into(),
        path: path.into(),
        previous_path: None,
        status: "M".into(),
        range_kind: "unstaged".into(),
        added: 1,
        removed: 1,
        ignored_for_review: false,
        binary: false,
        content_version: version.into(),
        patch: None,
        skip_reason: None,
    }
}

fn request(file_id: &str) -> StartActionRequest {
    serde_json::from_value(json!({
        "requestId": "new-run", "modelId": "test-model", "profile": "customAction",
        "target": {"repositoryId": "repo", "worktreeId": "same-worktree", "sessionId": "new-session", "scopeVersion": "current"},
        "action": {"id": "submit-to-test", "label": "MR to test", "prompt": "submit to main then test"},
        "selections": [{"fileId": file_id, "commitToken": "validated"}]
    })).unwrap()
}

fn saved_submit(dir: &Path, status: ActionSessionStatus) -> StoredActionSession {
    std::fs::write(dir.join("generated.txt"), "draft\n").unwrap();
    let finished = status == ActionSessionStatus::Done;
    let session = ActionRunState {
        branch: "old-branch".into(),
        initial_head: Some("old-head".into()),
        status,
        frozen_files: vec![file("old.ts", "old-version")],
        action_edited_hashes: [("generated.txt".into(), sha256_hex(b"draft\n"))].into(),
        submit_ledger: SubmitSessionLedger {
            workflow_kind: "submitPromote".into(),
            original_branch: Some("old-branch".into()),
            original_head: Some("old-head".into()),
            groups: vec![serde_json::from_value::<SubmitGroupCheckpoint>(json!({
                "groupId": "group-1", "worktreePath": "/isolated/old", "worktreeRemoved": finished,
            }))
            .unwrap()],
            cleanup: finished.then(|| SubmitCleanupRecord {
                backup_dir: Some("/backup/old".into()),
                sync: None,
                cleaned_paths: vec!["old.ts".into()],
                retained_paths: vec![],
            }),
            ..Default::default()
        },
        ..Default::default()
    }
    .to_stored_session(&SessionPersistMeta {
        run_id: "old-run",
        repository_id: "repo",
        worktree_id: "same-worktree",
        session_id: "old-session",
        action_id: "submit-to-test",
        action_label: "MR to test",
        profile: ActionProfileKind::CustomAction,
        action_prompt_hash: "same-action",
        frozen_scope_version: "old",
        locale: LanguageKind::En,
        commit_language: LanguageKind::En,
    });
    upsert_session(dir, session.clone()).unwrap();
    session
}

fn checkpoint(
    dir: &Path,
    request: &StartActionRequest,
    branch: &str,
    head: &str,
    files: &[FrozenCPushFile],
) -> PreparedCheckpoint {
    load(
        dir,
        request,
        "same-action",
        CheckoutScope {
            git_metadata_id: None,
            branch,
            head: Some(head),
            files,
            clean: files.is_empty(),
        },
        dir,
        &HashSet::new(),
    )
    .prepare()
}

#[test]
fn new_submit_does_not_inherit_completed_run_even_with_an_edited_file_hash() {
    let dir = tempfile::tempdir().unwrap();
    let previous = saved_submit(dir.path(), ActionSessionStatus::Done);
    let current = request("new.ts");
    let new_files = [file("new.ts", "new-version")];
    for (branch, head) in [("main", "current-head"), ("old-branch", "old-head")] {
        let next = checkpoint(dir.path(), &current, branch, head, &new_files);
        assert!(next.summary.is_none());
        assert_eq!(next.ledger, SubmitSessionLedger::default());
        assert!(next.edited_hashes.is_empty());
    }
    let same_files = checkpoint(
        dir.path(),
        &request("old.ts"),
        "old-branch",
        "old-head",
        &previous.frozen_files,
    );
    assert!(
        same_files.summary.is_none(),
        "completed runs are not implicitly resumed"
    );
    // The prior run stays available as history. Following up on it from the
    // new checkout cannot restore its cleanup record or previous write scope.
    let mut follow_up = current;
    follow_up.resume_from_run_id = Some(previous.run_id);
    follow_up.follow_up_prompt = Some("What was submitted?".into());
    let next = checkpoint(dir.path(), &follow_up, "main", "current-head", &new_files);
    assert!(next.summary.unwrap().contains("Historical context only"));
    assert_eq!(next.ledger, SubmitSessionLedger::default());
    assert!(next.edited_hashes.is_empty());
}

#[test]
fn interrupted_submit_resumes_only_the_same_checkout_and_selected_changes() {
    let dir = tempfile::tempdir().unwrap();
    let prior = saved_submit(dir.path(), ActionSessionStatus::Interrupted);
    let mut current = request("old.ts");
    let next = checkpoint(
        dir.path(),
        &current,
        "old-branch",
        "old-head",
        &prior.frozen_files,
    );
    assert!(next.summary.unwrap().contains("old-run"));
    assert_eq!(next.ledger, prior.submit_ledger);
    assert!(next.edited_hashes.contains_key("generated.txt"));

    let changed = [file("old.ts", "new-bytes")];
    for (branch, head, files) in [
        ("old-branch", "old-head", changed.as_slice()),
        ("old-branch", "new-head", prior.frozen_files.as_slice()),
        ("other-branch", "old-head", prior.frozen_files.as_slice()),
        ("old-branch", "old-head", &[]), // A requested selection failed validation.
    ] {
        let next = checkpoint(dir.path(), &current, branch, head, files);
        assert!(next.summary.is_none());
        assert_eq!(next.ledger, SubmitSessionLedger::default());
    }

    current.extra_prompt = "Promote to another target instead".into();
    let next = checkpoint(
        dir.path(),
        &current,
        "old-branch",
        "old-head",
        &prior.frozen_files,
    );
    assert!(
        next.summary.is_none(),
        "a new instruction must not reuse the old target"
    );
    current.extra_prompt.clear();
    current.selections.clear();
    let next = checkpoint(dir.path(), &current, "old-branch", "old-head", &[]);
    assert_eq!(
        next.ledger, prior.submit_ledger,
        "allow clean-checkout resume"
    );
    current.resume_from_run_id = Some("missing-run".into());
    let next = checkpoint(dir.path(), &current, "old-branch", "old-head", &[]);
    assert!(
        next.summary.is_none(),
        "do not retarget an explicit follow-up"
    );
}

#[tokio::test]
async fn a_resumed_action_passes_the_live_mr_state_to_the_model_not_the_saved_open_state() {
    use crate::actions::cli_env::parse_remote_url;
    use std::{fs, os::unix::fs::PermissionsExt};

    let dir = tempfile::tempdir().unwrap();
    let mut previous = saved_submit(dir.path(), ActionSessionStatus::Failed);
    let project = "https://gitlab.example.test/team/orders";
    let url = format!("{project}/-/merge_requests/51");
    let group = &mut previous.submit_ledger.groups[0];
    group.pr_number = Some("51".into());
    group.pr_url = Some(url);
    group.pr_state = Some("open".into());
    upsert_session(dir.path(), previous.clone()).unwrap();
    let glab = dir.path().join("glab");
    fs::write(
        &glab,
        format!(
            r#"#!/bin/sh
[ "$*" = 'mr view 51 --repo {project} --output json' ] || exit 99
printf '%s\n' '{{"iid":51,"state":"merged","source_branch":"dev","target_branch":"main"}}'
"#
        ),
    )
    .unwrap();
    fs::set_permissions(&glab, fs::Permissions::from_mode(0o700)).unwrap();
    let current = request("old.ts");
    let mut checkpoint = load(
        dir.path(),
        &current,
        "same-action",
        CheckoutScope {
            git_metadata_id: None,
            branch: "old-branch",
            head: Some("old-head"),
            files: &previous.frozen_files,
            clean: false,
        },
        dir.path(),
        &HashSet::new(),
    );
    let remotes = [parse_remote_url("origin", project).unwrap()];
    let cli_dirs = [dir.path().to_owned()];
    assert_eq!(
        checkpoint
            .recheck_recorded_gitlab_mrs(dir.path(), &remotes, Some(&cli_dirs), LanguageKind::En)
            .await
            .unwrap(),
        1
    );
    let prepared = checkpoint.prepare();
    let summary = prepared.summary.unwrap();
    assert!(summary.contains("state=Some(\"merged\")"));
    assert!(!summary.contains("state=Some(\"open\")"));
    assert_eq!(
        prepared.ledger.groups[0].pr_state.as_deref(),
        Some("merged")
    );
    assert_eq!(
        session_store::find_session_by_run_id(dir.path(), "repo", "same-worktree", "old-run")
            .unwrap()
            .submit_ledger
            .groups[0]
            .pr_state
            .as_deref(),
        Some("open"),
        "a new run must not rewrite the prior session",
    );
}
