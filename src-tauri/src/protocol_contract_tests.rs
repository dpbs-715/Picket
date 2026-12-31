//! Cross-language protocol contract tests verifying that Rust structs serialize to and
//! deserialize from the exact golden JSON fixtures validated by Vitest in
//! `shared/protocol-contracts.test.ts`.

use crate::{
    actions::{
        message_user::MessageBlock,
        types::{
            ActionProfileKind, ActionSessionSnapshot, ActionSessionStatus, BUILTIN_CPUSH_ACTION_ID,
            CPushLandedCommit, MessageQuestionItem, MessageQuestionOption, MessageTone,
            MessageUserCard, MessageUserRequest, SessionRecoveryAction, SessionRecoveryRequest,
            WorkflowLink, WorkflowMessageCommitSummary, WorkflowMessageFileChip,
            WorkflowMessageOption, WorkflowTimelineItem, WorkflowUiMessage,
        },
    },
    i18n::LanguageKind,
    models::types::ModelThinkingLevel,
    repository::history::types::{
        GitHistoryCommit, GitHistoryContext, GitHistoryDetail, GitHistoryFile, GitHistoryPage,
        GitHistoryRef, GitHistoryRefKind,
    },
    repository::types::{
        Branch, Change, EditorKind, OpenRepositoryInFinderRequest, Range, ReadReply, ReadTarget,
        Remote, RemoteBranch, RemoveRepositoryRequest, RepositoryInfo, RepositorySnapshot,
        WorktreeSnapshot,
    },
    tools_window::ToolsWindowSelection,
    tray::{TraySessionStatus, TrayStateSnapshot},
    workbench::types::{
        FinishWorkbenchRestoreRequest, ThemeKind, WorkbenchRepositoryBatch, WorkbenchSaveRequest,
    },
};
use serde_json::Value;

const CPUSH_SESSION_FIXTURE: &str = include_str!("../../shared/fixtures/cpush-session.json");
const ACTION_SESSION_FIXTURE: &str = include_str!("../../shared/fixtures/action-session.json");
const REPO_SNAPSHOT_FIXTURE: &str = include_str!("../../shared/fixtures/repository-snapshot.json");
const TRAY_STATE_FIXTURE: &str = include_str!("../../shared/fixtures/tray-state.json");
const WORKBENCH_SAVE_FIXTURE: &str = include_str!("../../shared/fixtures/workbench-save.json");

#[test]
fn local_cleanup_matches_shared_golden_contract() {
    use crate::storage::cleanup::{
        BuildDirectorySize, CleanupEstimate, CleanupPreview, CleanupReport, CleanupSelection,
    };
    let fixture: Value =
        serde_json::from_str(include_str!("../../shared/fixtures/local-cleanup.json")).unwrap();
    let mut selection = fixture["selection"].clone();
    let request: CleanupSelection = serde_json::from_value(selection.clone()).unwrap();
    assert_eq!(serde_json::to_value(&request).unwrap(), selection);
    let preview = CleanupPreview {
        temporary: Some(CleanupEstimate {
            group: request.temporary.unwrap(),
            bytes: Some(1_048_576),
        }),
        history: Some(CleanupEstimate {
            group: request.history.unwrap(),
            bytes: Some(524_288),
        }),
        builds: vec![
            BuildDirectorySize {
                directory: "target/debug".into(),
                bytes: Some(5_368_709_120),
            },
            BuildDirectorySize {
                directory: "target/release".into(),
                bytes: None,
            },
        ],
    };
    assert_eq!(serde_json::to_value(preview).unwrap(), fixture["preview"]);
    selection["builds"] = fixture["preview"]["builds"].clone();
    assert!(serde_json::from_value::<CleanupSelection>(selection).is_err());
    let mut selection = fixture["selection"].clone();
    selection["temporary"]["path"] = "forbidden".into();
    assert!(serde_json::from_value::<CleanupSelection>(selection).is_err());
    let report = CleanupReport {
        temporary_removed: 1,
        removed_run_ids: vec!["run-finished".into()],
        skipped: 1,
        failed: false,
    };
    assert_eq!(serde_json::to_value(report).unwrap(), fixture["report"]);
}

#[test]
fn repository_clone_matches_shared_golden_contract() {
    use crate::repository::clone::types::*;
    let fixture: Value =
        serde_json::from_str(include_str!("../../shared/fixtures/repository-clone.json")).unwrap();
    let request: CloneRepositoryRequest =
        serde_json::from_value(fixture["request"].clone()).unwrap();
    assert_eq!(request.locale, LanguageKind::Zh);
    assert_eq!(request.folder_name, "project");
    let pick = CloneDestinationReply {
        protocol_version: 1,
        request_id: "pick-1".into(),
        destination: Some(CloneDestination {
            token: request.destination_token,
            path: "/projects".into(),
        }),
    };
    assert_eq!(serde_json::to_value(pick).unwrap(), fixture["pick"]);
    let progress = CloneProgress {
        phase: ClonePhase::Receiving,
        percent: Some(42),
    };
    assert_eq!(serde_json::to_value(progress).unwrap(), fixture["progress"]);
    for (outcome, key) in [
        (CloneOutcome::Cancelled, "cancelled"),
        (
            CloneOutcome::Cloned {
                path: "/projects/project".into(),
                snapshot: None,
            },
            "cloned",
        ),
    ] {
        assert_eq!(
            serde_json::to_value(CloneRepositoryReply {
                protocol_version: 1,
                request_id: "clone-1".into(),
                outcome
            })
            .unwrap(),
            fixture[key]
        );
    }
    let mut request = fixture["request"].clone();
    request["path"] = Value::String("/not-native-picked".into());
    assert!(serde_json::from_value::<CloneRepositoryRequest>(request).is_err());
}

#[test]
fn repository_menu_accepts_only_scoped_request_fields() {
    let fixture: Value =
        serde_json::from_str(include_str!("../../shared/fixtures/repository-menu.json")).unwrap();
    let finder: OpenRepositoryInFinderRequest =
        serde_json::from_value(fixture["openInFinder"].clone()).unwrap();
    let remove: RemoveRepositoryRequest =
        serde_json::from_value(fixture["remove"].clone()).unwrap();
    assert_eq!(finder.target.repository_id, remove.repository_id);
    assert_eq!(finder.target.worktree_id, "fix-tree");
    assert_eq!(finder.locale, LanguageKind::Zh);
    assert_eq!(remove.locale, LanguageKind::Zh);
    let mut finder = fixture["openInFinder"].clone();
    finder["path"] = Value::String("/unused".into());
    assert!(serde_json::from_value::<OpenRepositoryInFinderRequest>(finder).is_err());
    let mut remove = fixture["remove"].clone();
    remove["deleteFiles"] = Value::Bool(true);
    assert!(serde_json::from_value::<RemoveRepositoryRequest>(remove).is_err());
}

#[test]
fn git_history_matches_shared_golden_contract() {
    let expected: Value =
        serde_json::from_str(include_str!("../../shared/fixtures/git-history.json")).unwrap();
    let target = ReadTarget {
        repository_id: "repo-orders".into(),
        worktree_id: "wt-orders".into(),
        session_id: "session-orders".into(),
        scope_version: "v1".into(),
    };
    let oid = |number: u8| number.to_string().repeat(40);
    let commit = |number, parents: &[u8], author: &str, time, subject: &str| GitHistoryCommit {
        oid: oid(number),
        parents: parents.iter().map(|&parent| oid(parent)).collect(),
        author: author.into(),
        authored_at: time,
        subject: subject.into(),
    };
    let merge = commit(
        1,
        &[2, 3],
        "Lee Chen",
        1796112000,
        "Merge retry policy into main",
    );
    let reference = |kind, prefix: &str, name: &str, number| GitHistoryRef {
        kind,
        full_name: format!("refs/{prefix}/{name}"),
        name: name.into(),
        oid: oid(number),
    };
    let page = GitHistoryPage {
        request_id: "history-list".into(),
        target: target.clone(),
        snapshot_id: "a".repeat(64),
        head_oid: Some(oid(1)),
        head_ref: Some("refs/heads/main".into()),
        refs: vec![
            reference(GitHistoryRefKind::Local, "heads", "main", 1),
            reference(GitHistoryRefKind::Local, "heads", "retry", 3),
            reference(GitHistoryRefKind::Remote, "remotes", "origin/main", 2),
            reference(GitHistoryRefKind::Tag, "tags", "v1.4.0", 4),
        ],
        commits: vec![
            merge.clone(),
            commit(
                3,
                &[4],
                "Alex Wu",
                1796110800,
                "fix: bound payment retry timeouts",
            ),
            commit(
                2,
                &[4],
                "Lee Chen",
                1796110500,
                "feat: include order status in responses",
            ),
            commit(
                4,
                &[],
                "Morgan Lin",
                1796100000,
                "chore: set up the orders service",
            ),
        ],
        next_offset: None,
    };
    let detail = GitHistoryDetail {
        request_id: "history-detail".into(), target: target.clone(), commit: merge,
        message: "Merge retry policy into main\n\nKeep payment retries bounded and add a regression test.\n".into(),
        comparison_parent: Some(oid(2)), files: vec![
            GitHistoryFile { path: "src/payment/retry.ts".into(), previous_path: None, status: "M".into() },
            GitHistoryFile { path: "test/payment/retry.test.ts".into(), previous_path: None, status: "A".into() },
        ],
    };
    let selection = ToolsWindowSelection::GitHistory {
        context: GitHistoryContext {
            target,
            repository_name: "orders".into(),
            worktree_label: "payments".into(),
            editor: EditorKind::Idea,
        },
    };
    assert_eq!(serde_json::to_value(page).unwrap(), expected["page"]);
    assert_eq!(serde_json::to_value(detail).unwrap(), expected["detail"]);
    assert_eq!(
        serde_json::to_value(selection).unwrap(),
        expected["selection"]
    );
}

#[test]
fn cpush_session_matches_shared_golden_contract() {
    let expected: Value = serde_json::from_str(CPUSH_SESSION_FIXTURE).unwrap();
    let sample = ActionSessionSnapshot {
        run_id: "run-contract-cpush-1".into(),
        repository_id: "repo-orders".into(),
        worktree_id: "wt-orders-main".into(),
        session_id: "sess-orders-1".into(),
        git_metadata_id: None,
        action_id: BUILTIN_CPUSH_ACTION_ID.into(),
        action_label: "C-Push".into(),
        profile: ActionProfileKind::Cpush,
        extra_prompt: None,
        frozen_scope_version: "sv-101".into(),
        model_id: "model-claude-sonnet".into(),
        frozen_file_ids: vec!["file-order".into(), "file-notes".into()],
        committed_file_ids: vec!["file-order".into()],
        skipped_file_ids: vec![],
        status: ActionSessionStatus::NeedsDecision,
        activity: None,
        pending_call_id: Some("tc-1".into()),
        summary: String::new(),
        message: Some(WorkflowUiMessage {
            id: "q-run-contract-cpush-1-1".into(),
            kind: "question".into(),
            title: "Include release notes in this commit?".into(),
            description: "Confirm how to group RELEASE_NOTES.md".into(),
            scope: Some("Affects commit 2/2 (docs)".into()),
            files: Some(vec![WorkflowMessageFileChip {
                id: "file-notes".into(),
                label: "RELEASE_NOTES.md".into(),
                badge: Some("Confirm".into()),
            }]),
            commits: Some(vec![WorkflowMessageCommitSummary {
                hash: "a1b2c3d".into(),
                title: "feat(order): validate retry window".into(),
            }]),
            options: None,
            links: Some(vec![WorkflowLink {
                label: "PR #101".into(),
                url: "https://github.com/acme/orders/pull/101".into(),
            }]),
            card: Some(MessageUserCard {
                title: "Include release notes in this commit?".into(),
                subtitle: Some("Affects commit 2/2 (docs)".into()),
                tone: Some(MessageTone::Info),
                blocks: Some(vec![MessageBlock::Markdown {
                    content: "Code and release notes are both selected.".into(),
                }]),
                links: None,
            }),
            questionnaire: Some(MessageUserRequest {
                title: Some("Include release notes in this commit?".into()),
                subtitle: Some("Affects commit 2/2 (docs)".into()),
                tone: Some(MessageTone::Info),
                blocks: None,
                links: None,
                questions: Some(vec![MessageQuestionItem {
                    id: "doc-grouping".into(),
                    header: "Release notes".into(),
                    question: "How should RELEASE_NOTES.md be handled?".into(),
                    multi_select: None,
                    options: vec![
                        MessageQuestionOption {
                            id: "split".into(),
                            label: "Commit separately and push together".into(),
                            description: "Create two commits and push together".into(),
                            recommended: Some(true),
                            preview: None,
                        },
                        MessageQuestionOption {
                            id: "skip".into(),
                            label: "Skip for now".into(),
                            description: "Keep RELEASE_NOTES.md in working tree".into(),
                            recommended: None,
                            preview: None,
                        },
                    ],
                }]),
                context: None,
            }),
            progress: None,
        }),
        timeline: vec![
            WorkflowTimelineItem {
                state: "done".into(),
                label: "Frozen scope of 2 selected files".into(),
            },
            WorkflowTimelineItem {
                state: "active".into(),
                label: "Waiting for decision: Include release notes in this commit?".into(),
            },
        ],
        qa_log: vec![],
        commits: vec![CPushLandedCommit {
            oid: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2".into(),
            short_oid: "a1b2c3d".into(),
            title: "feat(order): validate retry window".into(),
            branch: "feat/pay".into(),
            file_ids: vec!["file-order".into()],
        }],
        links: vec![],
        can_retry_remaining: false,
        first_push_branch: None,
        auto_collapse: None,
    };

    assert_eq!(serde_json::to_value(&sample).unwrap(), expected);

    let first_push: Value =
        serde_json::from_str(include_str!("../../shared/fixtures/first-push.json")).unwrap();
    let pending = ActionSessionSnapshot {
        pending_call_id: None,
        summary: "Confirm where to push".into(),
        message: Some(WorkflowUiMessage {
            id: "first-push-ready".into(),
            kind: "question".into(),
            title: "Confirm where to push".into(),
            description: "Your commit is saved locally.".into(),
            scope: None,
            files: None,
            commits: None,
            options: Some(vec![WorkflowMessageOption {
                id: "dismiss-session".into(),
                recovery_action: Some(SessionRecoveryAction::DismissSession),
                label: "Keep Local Commits".into(),
                recommended: None,
            }]),
            links: None,
            card: None,
            questionnaire: None,
            progress: None,
        }),
        timeline: Vec::new(),
        first_push_branch: Some("feat/pay".into()),
        ..sample
    };
    assert_eq!(
        serde_json::to_value(&pending).unwrap(),
        first_push["session"]
    );
    let raw = first_push["request"].clone();
    let request: SessionRecoveryRequest = serde_json::from_value(raw.clone()).unwrap();
    assert_eq!(request.run_id.as_deref(), Some(pending.run_id.as_str()));
    assert_eq!(request.target.scope_version, pending.frozen_scope_version);
    assert!(
        matches!(request.action, SessionRecoveryAction::BindRemoteAndPush { url } if url == "git@example.test:orders.git")
    );
    let mut invalid = raw;
    invalid["action"]["branch"] = Value::String("another-branch".into());
    assert!(serde_json::from_value::<SessionRecoveryRequest>(invalid).is_err());
}

#[test]
fn action_session_matches_shared_golden_contract() {
    let expected: Value = serde_json::from_str(ACTION_SESSION_FIXTURE).unwrap();
    let sample = ActionSessionSnapshot {
        run_id: "run-contract-action-1".into(),
        repository_id: "repo-orders".into(),
        worktree_id: "wt-orders-main".into(),
        session_id: "sess-orders-1".into(),
        git_metadata_id: None,
        action_id: "act-submit".into(),
        action_label: "Submit -> main".into(),
        profile: ActionProfileKind::CustomAction,
        extra_prompt: Some("Keep the release notes separate.".into()),
        frozen_scope_version: "sv-101".into(),
        model_id: "model-claude-sonnet".into(),
        frozen_file_ids: vec!["file-order".into()],
        committed_file_ids: vec!["file-order".into()],
        skipped_file_ids: vec![],
        status: ActionSessionStatus::Done,
        activity: Some(crate::actions::types::ActionActivity::Done {
            outcome: crate::actions::types::ActionOutcome::Completed,
            clear_prompt: false,
        }),
        pending_call_id: None,
        summary: "Created Issue #42 and opened PR #101".into(),
        message: Some(WorkflowUiMessage {
            id: "done-action-run-contract-action-1".into(),
            kind: "done".into(),
            title: "Submit -> main".into(),
            description: "Created Issue #42 and opened PR #101".into(),
            scope: None,
            files: None,
            commits: Some(vec![WorkflowMessageCommitSummary {
                hash: "a1b2c3d".into(),
                title: "feat(order): validate retry window".into(),
            }]),
            options: None,
            links: Some(vec![
                WorkflowLink {
                    label: "Issue #42".into(),
                    url: "https://github.com/acme/orders/issues/42".into(),
                },
                WorkflowLink {
                    label: "PR #101".into(),
                    url: "https://github.com/acme/orders/pull/101".into(),
                },
            ]),
            card: None,
            questionnaire: None,
            progress: None,
        }),
        timeline: vec![
            WorkflowTimelineItem {
                state: "done".into(),
                label: "Checked GitHub CLI login".into(),
            },
            WorkflowTimelineItem {
                state: "done".into(),
                label: "Created PR #101".into(),
            },
        ],
        qa_log: vec![],
        commits: vec![CPushLandedCommit {
            oid: "a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2".into(),
            short_oid: "a1b2c3d".into(),
            title: "feat(order): validate retry window".into(),
            branch: "fix/issue-42".into(),
            file_ids: vec!["file-order".into()],
        }],
        links: vec![
            WorkflowLink {
                label: "Issue #42".into(),
                url: "https://github.com/acme/orders/issues/42".into(),
            },
            WorkflowLink {
                label: "PR #101".into(),
                url: "https://github.com/acme/orders/pull/101".into(),
            },
        ],
        can_retry_remaining: false,
        first_push_branch: None,
        auto_collapse: None,
    };

    assert_eq!(serde_json::to_value(&sample).unwrap(), expected);
}

#[test]
fn repository_read_reply_matches_shared_golden_contract() {
    let expected: Value = serde_json::from_str(REPO_SNAPSHOT_FIXTURE).unwrap();
    let sample = ReadReply {
        protocol_version: 1,
        request_id: "req-contract-read-1".into(),
        target: Some(ReadTarget {
            repository_id: "repo-orders".into(),
            worktree_id: "wt-orders-main".into(),
            session_id: "sess-orders-1".into(),
            scope_version: "sv-101".into(),
        }),
        snapshot: Some(RepositorySnapshot {
            repository: RepositoryInfo {
                id: "repo-orders".into(),
                git_metadata_id: Some("fixture-common-dir".into()),
                name: "orders".into(),
                has_remotes: Some(true),
                remotes: Some(vec!["origin".into(), "mirror".into()]),
                branches: vec![
                    Branch {
                        name: "feat/pay".into(),
                        worktree_id: Some("wt-orders-main".into()),
                        head: None,
                        upstream: Some("origin/feat/pay".into()),
                    },
                    Branch {
                        name: "main".into(),
                        worktree_id: None,
                        head: None,
                        upstream: None,
                    },
                ],
                remote_branches: vec![RemoteBranch {
                    name: "origin/main".into(),
                    remote: "origin".into(),
                    local_name: "main".into(),
                    head: Some("1".repeat(40)),
                }],
                local_keep_paths: vec!["config/local.dev.yaml".into()],
            },
            worktrees: vec![WorktreeSnapshot {
                repository_id: "repo-orders".into(),
                worktree_id: "wt-orders-main".into(),
                git_metadata_id: Some("fixture-checkout".into()),
                label: "orders".into(),
                path: "/tmp/orders".into(),
                branch: "feat/pay".into(),
                detached: false,
                head: Some("a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2".into()),
                status_version: "sv-101".into(),
                branch_token: Some("bt-contract-1".into()),
                read_error: None,
                can_remove: None,
                merge_in_progress: None,
                pending_merge: None,
                remote: Remote::Tracked {
                    branch: "origin/feat/pay".into(),
                    ahead: 1,
                    behind: 0,
                    local_only: false,
                },
                files: vec![
                    Change {
                        id: "file-order".into(),
                        path: "src/order.ts".into(),
                        previous_path: None,
                        status: "M".into(),
                        git_status: "MM".into(),
                        range: Range {
                            kind: "partial".into(),
                            added: 12,
                            removed: 3,
                        },
                        ignored_for_review: false,
                        local_keep: false,
                        submodule: None,
                        binary: false,
                        content_version: "cv-1".into(),
                        commit_token: "ct-contract-1".into(),
                    },
                    Change {
                        id: "file-vendor-skill".into(),
                        path: "vendor/skill".into(),
                        previous_path: None,
                        status: "A".into(),
                        git_status: "A.".into(),
                        range: Range {
                            kind: "staged".into(),
                            added: 1,
                            removed: 0,
                        },
                        ignored_for_review: false,
                        local_keep: false,
                        submodule: Some(true),
                        binary: false,
                        content_version: "cv-submodule".into(),
                        commit_token: "ct-submodule".into(),
                    },
                ],
                submodule_changes: vec!["vendor/unstaged".into()],
            }],
            active_worktree_id: "wt-orders-main".into(),
            read_sequence: 4,
            commit_selection: Some(Box::new(crate::repository::types::CommitSelectionEffect {
                worktree_id: "wt-orders-main".into(),
                remaining: vec![crate::repository::types::CommittedRemainder {
                    file_id: "file-order".into(),
                    content_version: "cv-1".into(),
                }],
            })),
        }),
    };

    assert_eq!(serde_json::to_value(&sample).unwrap(), expected);
    let mut request = serde_json::json!({"writerId":2, "locale":"zh"});
    let decoded: FinishWorkbenchRestoreRequest = serde_json::from_value(request.clone()).unwrap();
    assert_eq!(decoded.locale, LanguageKind::Zh);
    request["rootPath"] = "/tmp/untrusted".into();
    assert!(serde_json::from_value::<FinishWorkbenchRestoreRequest>(request).is_err());
    let batch = WorkbenchRepositoryBatch {
        writer_id: decoded.writer_id,
        snapshots: vec![sample.snapshot.unwrap()],
        action_sessions: vec![serde_json::from_str(ACTION_SESSION_FIXTURE).unwrap()],
        warning: None,
    };
    assert_eq!(
        serde_json::to_value(batch).unwrap(),
        serde_json::json!({
            "writerId":2, "snapshots":[expected["snapshot"]],
            "actionSessions":[serde_json::from_str::<Value>(ACTION_SESSION_FIXTURE).unwrap()], "warning":null
        })
    );
}

#[test]
fn run_instance_requests_require_the_rendered_generation() {
    use crate::runner::{
        ClearRunLogsRequest, GetRunLogsRequest, RestartRunCommandRequest, RunLogBatchEvent,
        RunProcessSnapshot, StopRunCommandRequest,
    };
    let mut fixture: Value =
        serde_json::from_str(include_str!("../../shared/fixtures/run-instance.json")).unwrap();
    let snapshot: RunProcessSnapshot = serde_json::from_value(fixture["snapshot"].clone()).unwrap();
    let batch: RunLogBatchEvent = serde_json::from_value(fixture["batch"].clone()).unwrap();
    assert_eq!(batch.generation, snapshot.generation);
    assert_eq!(
        serde_json::to_value(&snapshot).unwrap(),
        fixture["snapshot"]
    );
    assert_eq!(serde_json::to_value(batch).unwrap(), fixture["batch"]);
    let target = &fixture["target"];
    // The tools window subscribes to an exact instance or detaches with null.
    let stream = serde_json::from_value::<Option<GetRunLogsRequest>>(target.clone())
        .unwrap()
        .unwrap();
    assert_eq!(
        (stream.process_id, stream.generation),
        (snapshot.process_id.clone(), snapshot.generation)
    );
    assert!(
        serde_json::from_value::<Option<GetRunLogsRequest>>(Value::Null)
            .unwrap()
            .is_none()
    );
    assert_eq!(
        serde_json::to_value([&snapshot]).unwrap(),
        serde_json::json!([fixture["snapshot"]])
    );
    assert_eq!(
        serde_json::from_value::<StopRunCommandRequest>(target.clone())
            .unwrap()
            .generation,
        snapshot.generation
    );
    assert_eq!(
        serde_json::from_value::<GetRunLogsRequest>(target.clone())
            .unwrap()
            .generation,
        snapshot.generation
    );
    assert_eq!(
        serde_json::from_value::<ClearRunLogsRequest>(target.clone())
            .unwrap()
            .generation,
        snapshot.generation
    );
    assert_eq!(
        serde_json::from_value::<RestartRunCommandRequest>(fixture["restart"].clone())
            .unwrap()
            .generation,
        snapshot.generation
    );
    fixture["target"]
        .as_object_mut()
        .unwrap()
        .remove("generation");
    fixture["restart"]
        .as_object_mut()
        .unwrap()
        .remove("generation");
    assert!(serde_json::from_value::<StopRunCommandRequest>(fixture["target"].clone()).is_err());
    assert!(serde_json::from_value::<GetRunLogsRequest>(fixture["target"].clone()).is_err());
    assert!(serde_json::from_value::<ClearRunLogsRequest>(fixture["target"].clone()).is_err());
    assert!(
        serde_json::from_value::<RestartRunCommandRequest>(fixture["restart"].clone()).is_err()
    );
}

#[test]
fn decoder_only_serde_rules_keep_defaults_and_strict_tagged_inputs() {
    use serde_json::json;

    let mut input: Value = serde_json::from_str(WORKBENCH_SAVE_FIXTURE).unwrap();
    for key in ["locale", "theme", "defaultCommitLanguage"] {
        input[key] = Value::Null;
    }
    let decoded: WorkbenchSaveRequest = serde_json::from_value(input.clone()).unwrap();
    assert_eq!(decoded.locale, LanguageKind::En);
    assert_eq!(decoded.default_commit_language, LanguageKind::En);
    assert_eq!(decoded.theme, ThemeKind::System);
    let mut stale = input.clone();
    stale["actionApprovalMode"] = json!("ask");
    assert!(serde_json::from_value::<WorkbenchSaveRequest>(stale).is_err());
    input["locale"] = json!("unsupported");
    assert!(serde_json::from_value::<WorkbenchSaveRequest>(input).is_err());

    let mut action = json!({"kind": "retryPush", "setUpstreamRemote": "origin"});
    assert!(serde_json::from_value::<SessionRecoveryAction>(action.clone()).is_ok());
    action["extra"] = json!(true);
    assert!(serde_json::from_value::<SessionRecoveryAction>(action).is_err());
}

#[test]
fn tray_state_and_workbench_save_roundtrip_shared_golden_contracts() {
    let tray: TrayStateSnapshot = serde_json::from_str(TRAY_STATE_FIXTURE).unwrap();
    assert_eq!(tray.protocol_version, 1);
    assert_eq!(tray.locale, LanguageKind::En);
    assert_eq!(tray.theme, ThemeKind::Dark);
    assert_eq!(tray.liquid_glass, Some(true));
    assert!(tray.has_update);
    assert_eq!(tray.running_services[0].generation, 3);
    assert_eq!(tray.repositories.len(), 1);
    assert_eq!(
        tray.repositories[0].session_status,
        TraySessionStatus::NeedsDecision
    );
    assert_eq!(
        serde_json::to_value(&tray).unwrap(),
        serde_json::from_str::<Value>(TRAY_STATE_FIXTURE).unwrap()
    );

    let save_req: WorkbenchSaveRequest = serde_json::from_str(WORKBENCH_SAVE_FIXTURE).unwrap();
    assert_eq!(save_req.revision, 7);
    assert_eq!(save_req.writer_id, 0);
    let mut connected = serde_json::from_str::<Value>(WORKBENCH_SAVE_FIXTURE).unwrap();
    connected["writerId"] = 2.into();
    assert_eq!(
        serde_json::from_value::<WorkbenchSaveRequest>(connected.clone())
            .unwrap()
            .writer_id,
        2
    );
    connected["writerId"] = (-1).into();
    assert!(serde_json::from_value::<WorkbenchSaveRequest>(connected).is_err());
    assert_eq!(save_req.locale, LanguageKind::Zh);
    assert_eq!(save_req.theme, ThemeKind::System);
    assert_eq!(save_req.editor, EditorKind::Rustrover);
    assert_eq!(save_req.default_commit_language, LanguageKind::En);
    assert_eq!(save_req.repository_settings.len(), 1);
    assert_eq!(save_req.repository_settings[0].custom_actions.len(), 1);
    assert_eq!(
        save_req.repository_settings[0].custom_actions[0].thinking_level,
        Some(ModelThinkingLevel::High)
    );
    assert_eq!(save_req.worktrees.len(), 1);
    assert_eq!(save_req.navigation_usage[0].repository_id, "repo-orders");
    assert_eq!(save_req.navigation_usage[0].visits, 8);
    assert_eq!(
        save_req.navigation_usage[0].branches[0].name,
        "feat/invoice"
    );
    assert_eq!(save_req.navigation_usage[0].branches[1].visits, 5);
    let run_usage = &save_req.navigation_usage[0].run_commands[0];
    assert_eq!(run_usage.command_id, "run-dev");
    assert_eq!(run_usage.starts, 4);
}
