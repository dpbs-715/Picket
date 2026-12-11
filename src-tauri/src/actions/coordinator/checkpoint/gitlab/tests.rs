use super::*;
use crate::actions::{
    cli_env::parse_remote_url,
    session_store::{SubmitGroupCheckpoint, SubmitPromotionCheckpoint},
};
use serde_json::json;
use std::{fs, os::unix::fs::PermissionsExt};

const HEAD: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const PROJECT: &str = "http://192.0.2.24:8807/team/subgroup/orders";

fn remotes() -> Vec<RemoteRepoIdentity> {
    vec![parse_remote_url("origin", &format!("{PROJECT}.git")).unwrap()]
}

fn saved_submission() -> SubmitSessionLedger {
    SubmitSessionLedger {
        first_target: Some("release/stable".into()),
        groups: vec![SubmitGroupCheckpoint {
            group_id: "group-1".into(),
            branch: Some("issue-branch".into()),
            remote: Some("origin".into()),
            verified_head_sha: Some(HEAD.into()),
            pr_number: Some("51".into()),
            pr_url: Some("http://gitlab/team/subgroup/orders/-/merge_requests/51#note_1".into()),
            pr_state: Some("open".into()),
            ..serde_json::from_value(json!({"groupId": "group-1"})).unwrap()
        }],
        ..Default::default()
    }
}

fn mock_glab(root: &Path, primary: &str, promotion: &str) -> [PathBuf; 1] {
    let glab = root.join("glab");
    fs::write(
        &glab,
        format!(
            "#!/bin/sh\nprintf '%s\\n' \"$*\" >> calls\ncase \"$*\" in\n'mr view 51 --repo {PROJECT} --output json') {primary} ;;\n'mr view 52 --repo {PROJECT} --output json') {promotion} ;;\n*) exit 99 ;;\nesac\n"
        ),
    )
    .unwrap();
    fs::set_permissions(&glab, fs::Permissions::from_mode(0o700)).unwrap();
    [root.to_owned()]
}

fn json_response(iid: u64, state: &str, source: &str, target: &str, head: &str) -> String {
    let json = json!({"iid": iid, "state": state, "source_branch": source, "target_branch": target, "sha": head});
    format!("printf '%s\\n' '{json}'")
}

#[tokio::test]
async fn reconciles_both_recorded_mrs_with_read_only_queries_to_the_configured_remote() {
    let dir = tempfile::tempdir().unwrap();
    let dirs = mock_glab(
        dir.path(),
        &json_response(51, "merged", "issue-branch", "release/stable", HEAD),
        &json_response(52, "opened", "release/stable", "qa", HEAD),
    );
    let mut ledger = saved_submission();
    ledger.promotion = Some(SubmitPromotionCheckpoint {
        source_branch: "release/stable".into(),
        target_branch: "qa".into(),
        pr_url: Some(format!("{PROJECT}/-/merge_requests/52")),
        pr_number: Some("52".into()),
        pr_state: None,
        verified_head_sha: Some(HEAD.into()),
    });
    assert_eq!(
        refresh_recorded_mrs(&mut ledger, dir.path(), &remotes(), Some(&dirs)).await,
        Ok(2)
    );
    assert_eq!(ledger.groups[0].pr_state.as_deref(), Some("merged"));
    assert_eq!(ledger.promotion.unwrap().pr_state.as_deref(), Some("open"));
    assert_eq!(
        fs::read_to_string(dir.path().join("calls")).unwrap(),
        format!(
            "mr view 51 --repo {PROJECT} --output json\nmr view 52 --repo {PROJECT} --output json\n"
        )
    );
}

#[tokio::test]
async fn cannot_treat_an_unavailable_or_different_mr_as_the_saved_submission() {
    let dir = tempfile::tempdir().unwrap();
    for (response, reason) in [
        ("exit 1".to_owned(), UnverifiedGitLabMr::Lookup(51)),
        (
            json_response(51, "locked", "issue-branch", "release/stable", HEAD),
            UnverifiedGitLabMr::Lookup(51),
        ),
        (
            format!(
                "printf '%s\\n' '{{\"iid\":51,\"state\":\"opened\",\"source_branch\":\"issue-branch\",\"target_branch\":\"release/stable\",\"sha\":\"{HEAD}\",\"merge_when_pipeline_succeeds\":true}}'"
            ),
            UnverifiedGitLabMr::AutoMergePending(51),
        ),
        (
            json_response(51, "merged", "issue-branch", "qa", HEAD),
            UnverifiedGitLabMr::Changed(51),
        ),
        (
            json_response(51, "merged", "issue-branch", "release/stable", "bbbb"),
            UnverifiedGitLabMr::Changed(51),
        ),
    ] {
        let dirs = mock_glab(dir.path(), &response, "exit 99");
        let mut ledger = saved_submission();
        assert_eq!(
            refresh_recorded_mrs(&mut ledger, dir.path(), &remotes(), Some(&dirs)).await,
            Err(reason)
        );
        assert_eq!(ledger.groups[0].pr_state.as_deref(), Some("open"));
    }
}

#[tokio::test]
async fn refuses_unmatched_projects_conflicting_ids_and_ambiguous_aliases_without_a_cli_call() {
    let dir = tempfile::tempdir().unwrap();
    let dirs = mock_glab(dir.path(), "exit 99", "exit 99");
    for url in [
        "https://outside.example.test/team/subgroup/orders/-/merge_requests/51",
        "http://gitlab/team/subgroup/another-project/-/merge_requests/51",
        "http://gitlab/team/subgroup/orders/-/merge_requests/99",
    ] {
        let mut ledger = saved_submission();
        ledger.groups[0].pr_url = Some(url.into());
        assert_eq!(
            refresh_recorded_mrs(&mut ledger, dir.path(), &remotes(), Some(&dirs)).await,
            Err(UnverifiedGitLabMr::Project(Some(51)))
        );
    }
    let mut remotes = remotes();
    remotes.push(
        parse_remote_url("mirror", "https://mirror.example.test/team/subgroup/orders").unwrap(),
    );
    assert_eq!(
        refresh_recorded_mrs(&mut saved_submission(), dir.path(), &remotes, Some(&dirs)).await,
        Err(UnverifiedGitLabMr::Project(Some(51)))
    );
    assert!(!dir.path().join("calls").exists());
}

#[tokio::test]
async fn leaves_github_prs_and_submissions_without_a_recorded_mr_alone() {
    let dir = tempfile::tempdir().unwrap();
    let dirs = mock_glab(dir.path(), "exit 99", "exit 99");
    let mut ledger = saved_submission();
    ledger.groups[0].pr_url = Some("https://github.com/team/orders/pull/51".into());
    assert_eq!(
        refresh_recorded_mrs(&mut ledger, dir.path(), &remotes(), Some(&dirs)).await,
        Ok(0)
    );
    ledger.groups[0].pr_url = None;
    ledger.groups[0].pr_number = None;
    assert_eq!(
        refresh_recorded_mrs(&mut ledger, dir.path(), &remotes(), Some(&dirs)).await,
        Ok(0)
    );
    assert!(!dir.path().join("calls").exists());
}
