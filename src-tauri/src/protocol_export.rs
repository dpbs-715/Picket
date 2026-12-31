//! Rust -> TypeScript protocol codegen and drift verification via `ts-rs`.
//!
//! - Running with `PICKET_TS_EXPORT_DIR=<dir>` writes all generated bindings and an `index.ts`
//!   barrel into `<dir>` (used by `pnpm protocol:sync` and `pnpm protocol:check`).
//! - Running plain `cargo test` exports into an isolated temporary directory and verifies
//!   byte-for-byte parity against `../shared/generated/` without mutating the working tree.

mod serde_compat;

use crate::{
    actions::types::PersistedCustomAction,
    actions::{
        message_user::{
            MessageBlock, MessageCalloutTone, MessageChecklistItem, MessageChecklistStatus,
            MessageFactItem, MessageFactTone, MessageFileChipItem, MessageFindingItem,
            MessageFindingSeverity, MessageQuestionContext, MessageQuestionItem,
            MessageQuestionOption, MessageSkippedFileItem, MessageTone, MessageUserAnswer,
            MessageUserCard, MessageUserRequest, MessageUserResponse,
        },
        types::{
            ActionCommandReply, ActionProfileKind, ActionProgressEvent, ActionSessionSnapshot,
            ActionSessionStatus, CPushLandedCommit, CPushQaItem, CustomActionDraft,
            DismissSessionDoneRequest, GenerateCustomActionProgressEvent,
            GenerateCustomActionReply, GenerateCustomActionRequest, OpenActionLinkRequest,
            ReconcileSessionRequest, RespondActionQuestionRequest, SessionRecoveryAction,
            SessionRecoveryRequest, StartActionRequest, WorkflowLink, WorkflowMessageCommitSummary,
            WorkflowMessageFileChip, WorkflowMessageOption, WorkflowMessageProgress,
            WorkflowTimelineItem, WorkflowUiMessage,
        },
    },
    error::{AppError, AppErrorCode, ErrorCategory},
    i18n::LanguageKind,
    models::types::{
        ApiFormatKind, CreateProviderConnectionInput, ListModelsInput, ModelListReply,
        ModelMutateReply, ModelSaveReply, ModelTestReply, ModelThinkingLevel, ProviderKind,
        ProviderRevealKeyOutcome, ProviderRevealKeyReply, ProviderSaveReply, ProviderUpdateReply,
        RemoteModelOption, SaveModelInput, SavedModelConfiguration, SavedProviderConnection,
        TestConnectionInput, UpdateProviderConnectionInput,
    },
    pi_runtime::{self, PiCommand, PiEvent},
    repository::clone::types::{
        CloneDestinationReply, CloneProgress, CloneRepositoryReply, CloneRepositoryRequest,
    },
    repository::history::types::{
        GitHistoryDetail, GitHistoryDetailRequest, GitHistoryListRequest, GitHistoryPage,
        OpenGitHistoryDiffRequest, OpenGitHistoryRequest,
    },
    repository::local_git::types::{LocalGitReply, LocalGitRequest, WorktreeParentReply},
    repository::types::{
        BindRepositoryRemoteRequest, Branch, BranchAction, BranchReply, BranchRequest, Change,
        CommitSelection, EditorKind, LocalKeepReply, LocalKeepRequest, OpenFileAction,
        OpenFileReply, OpenFileRequest, OpenRepositoryInFinderRequest, PickRepositoryRequest,
        Range, ReadReply, ReadTarget, RefreshRequest, Remote, RemoteBranch,
        RemoveRepositoryRequest, RepositoryInfo, RepositorySnapshot, WorktreeSnapshot,
    },
    runner::{
        ClearRunLogsRequest, DiscoverRunCommandsProgressEvent, DiscoverRunCommandsReply,
        DiscoverRunCommandsRequest, DiscoveredRunCommand, GetRunLogsRequest,
        OpenRunLocalUrlRequest, OpenRunLogsWindowRequest, PersistedRunCommand,
        RestartRunCommandRequest, RunEnvEntry, RunLogBatchEvent, RunLogLine, RunLogStream,
        RunProcessLogsReply, RunProcessSnapshot, RunProcessStatus, StartRunCommandRequest,
        StopRunCommandRequest, UserEnvSummary,
    },
    skills::sync::{
        GetSkillsStateRequest, ResetSkillsRequest, SkillCatalogItem, SkillsStateSnapshot,
        SyncSkillsRequest, UpdateEnabledSkillsRequest,
    },
    storage::cleanup::{CleanupPreview, CleanupReport, CleanupSelection},
    tools_window::ToolsWindowSelection,
    tray::state::{
        TrayMainWindowAction, TrayRepositorySummary, TrayRunningServiceSummary, TraySessionStatus,
        TrayStateSnapshot, TrayUiContextUpdate,
    },
    updater::types::{
        CancelUpdateRequest, CheckUpdateRequest, InstallUpdateRequest, OpenReleasePageRequest,
        UpdateInstallBlocker, UpdatePhase, UpdateStateSnapshot,
    },
    window_motion::AnimateWindowFrameRequest,
    workbench::types::{
        FinishWorkbenchRestoreRequest, PersistedRepositorySettings, PersistedWindowPreferences,
        PersistedWorktreeState, ThemeKind, WindowPosition, WindowSize, WorkbenchRepositoryBatch,
        WorkbenchRestoreReply, WorkbenchSaveRequest, WorkbenchTab,
    },
};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};
use ts_rs::{Config, TS};

// Runtime values are generated alongside the wire types. Do not rely on a Pi
// client reporting an allowed profile: Rust always selects and enforces it.
fn export_pi_runtime(dir: &Path) {
    use crate::{
        actions::profile::GENERATE_ACTION_TOOLS, pi_runtime::RepoCommandPurpose,
        runner::discover::DISCOVER_RUN_TOOLS,
    };
    let contract = serde_json::json!({
        "version": pi_runtime::PROTOCOL_VERSION,
        "maxLineBytes": pi_runtime::MAX_LINE_BYTES,
        "repoCommandPurposes": [
            RepoCommandPurpose::Inspect, RepoCommandPurpose::Test, RepoCommandPurpose::Simulate,
            RepoCommandPurpose::Typecheck, RepoCommandPurpose::Lint, RepoCommandPurpose::Format,
            RepoCommandPurpose::Build, RepoCommandPurpose::Diagnose, RepoCommandPurpose::Verify,
        ],
        "tools": {
            "cpush": ActionProfileKind::Cpush.profile().allowed_tools,
            "customAction": ActionProfileKind::CustomAction.profile().allowed_tools,
            "resolveConflict": ActionProfileKind::ResolveConflict.profile().allowed_tools,
            "assistance": ActionProfileKind::Assistance.profile().allowed_tools,
            "generateAction": GENERATE_ACTION_TOOLS,
            "discoverRunCommands": DISCOVER_RUN_TOOLS,
            "testConnection": [],
        },
    });
    let json = serde_json::to_string_pretty(&contract).unwrap();
    fs::write(dir.join("PiRuntime.ts"), format!(
        "// Generated by Rust via `pnpm protocol:sync`. Do not edit manually.\n\nexport const PI_RUNTIME = {json} as const;\nexport type PiRuntime = typeof PI_RUNTIME;\n"
    )).unwrap();
}

fn export_all_bindings(dir: &Path) {
    fs::create_dir_all(dir).expect("Failed to create ts-rs export directory");
    let cfg = Config::from_env().with_out_dir(dir);

    PiCommand::export_all(&cfg).unwrap();
    PiEvent::export_all(&cfg).unwrap();
    export_pi_runtime(dir);
    AppError::export_all(&cfg).unwrap();
    AppErrorCode::export_all(&cfg).unwrap();
    ErrorCategory::export_all(&cfg).unwrap();
    LanguageKind::export_all(&cfg).unwrap();
    ThemeKind::export_all(&cfg).unwrap();
    EditorKind::export_all(&cfg).unwrap();
    WindowSize::export_all(&cfg).unwrap();
    WindowPosition::export_all(&cfg).unwrap();
    AnimateWindowFrameRequest::export_all(&cfg).unwrap();
    PersistedWindowPreferences::export_all(&cfg).unwrap();
    ReadTarget::export_all(&cfg).unwrap();
    PickRepositoryRequest::export_all(&cfg).unwrap();
    CloneDestinationReply::export_all(&cfg).unwrap();
    CloneProgress::export_all(&cfg).unwrap();
    CloneRepositoryReply::export_all(&cfg).unwrap();
    CloneRepositoryRequest::export_all(&cfg).unwrap();
    OpenRepositoryInFinderRequest::export_all(&cfg).unwrap();
    RemoveRepositoryRequest::export_all(&cfg).unwrap();
    RefreshRequest::export_all(&cfg).unwrap();
    BindRepositoryRemoteRequest::export_all(&cfg).unwrap();
    LocalKeepRequest::export_all(&cfg).unwrap();
    LocalKeepReply::export_all(&cfg).unwrap();
    BranchAction::export_all(&cfg).unwrap();
    BranchRequest::export_all(&cfg).unwrap();
    BranchReply::export_all(&cfg).unwrap();
    LocalGitRequest::export_all(&cfg).unwrap();
    LocalGitReply::export_all(&cfg).unwrap();
    WorktreeParentReply::export_all(&cfg).unwrap();
    CommitSelection::export_all(&cfg).unwrap();
    OpenFileRequest::export_all(&cfg).unwrap();
    OpenFileAction::export_all(&cfg).unwrap();
    OpenFileReply::export_all(&cfg).unwrap();
    OpenGitHistoryRequest::export_all(&cfg).unwrap();
    GitHistoryListRequest::export_all(&cfg).unwrap();
    GitHistoryPage::export_all(&cfg).unwrap();
    GitHistoryDetailRequest::export_all(&cfg).unwrap();
    GitHistoryDetail::export_all(&cfg).unwrap();
    OpenGitHistoryDiffRequest::export_all(&cfg).unwrap();
    ToolsWindowSelection::export_all(&cfg).unwrap();
    WorkbenchTab::export_all(&cfg).unwrap();
    CleanupPreview::export_all(&cfg).unwrap();
    CleanupSelection::export_all(&cfg).unwrap();
    CleanupReport::export_all(&cfg).unwrap();
    PersistedCustomAction::export_all(&cfg).unwrap();
    PersistedRepositorySettings::export_all(&cfg).unwrap();
    PersistedWorktreeState::export_all(&cfg).unwrap();
    WorkbenchSaveRequest::export_all(&cfg).unwrap();
    WorkbenchRestoreReply::export_all(&cfg).unwrap();
    WorkbenchRepositoryBatch::export_all(&cfg).unwrap();
    FinishWorkbenchRestoreRequest::export_all(&cfg).unwrap();
    ReadReply::export_all(&cfg).unwrap();
    RepositorySnapshot::export_all(&cfg).unwrap();
    RepositoryInfo::export_all(&cfg).unwrap();
    Branch::export_all(&cfg).unwrap();
    RemoteBranch::export_all(&cfg).unwrap();
    WorktreeSnapshot::export_all(&cfg).unwrap();
    Remote::export_all(&cfg).unwrap();
    Change::export_all(&cfg).unwrap();
    Range::export_all(&cfg).unwrap();
    ApiFormatKind::export_all(&cfg).unwrap();
    ProviderKind::export_all(&cfg).unwrap();
    ModelThinkingLevel::export_all(&cfg).unwrap();
    SavedProviderConnection::export_all(&cfg).unwrap();
    SavedModelConfiguration::export_all(&cfg).unwrap();
    CreateProviderConnectionInput::export_all(&cfg).unwrap();
    UpdateProviderConnectionInput::export_all(&cfg).unwrap();
    SaveModelInput::export_all(&cfg).unwrap();
    TestConnectionInput::export_all(&cfg).unwrap();
    ModelTestReply::export_all(&cfg).unwrap();
    RemoteModelOption::export_all(&cfg).unwrap();
    ListModelsInput::export_all(&cfg).unwrap();
    ModelListReply::export_all(&cfg).unwrap();
    ProviderSaveReply::export_all(&cfg).unwrap();
    ProviderUpdateReply::export_all(&cfg).unwrap();
    ModelSaveReply::export_all(&cfg).unwrap();
    ProviderRevealKeyOutcome::export_all(&cfg).unwrap();
    ProviderRevealKeyReply::export_all(&cfg).unwrap();
    ModelMutateReply::export_all(&cfg).unwrap();
    SkillCatalogItem::export_all(&cfg).unwrap();
    SkillsStateSnapshot::export_all(&cfg).unwrap();
    GetSkillsStateRequest::export_all(&cfg).unwrap();
    SyncSkillsRequest::export_all(&cfg).unwrap();
    UpdateEnabledSkillsRequest::export_all(&cfg).unwrap();
    ResetSkillsRequest::export_all(&cfg).unwrap();
    UpdatePhase::export_all(&cfg).unwrap();
    UpdateInstallBlocker::export_all(&cfg).unwrap();
    UpdateStateSnapshot::export_all(&cfg).unwrap();
    CheckUpdateRequest::export_all(&cfg).unwrap();
    InstallUpdateRequest::export_all(&cfg).unwrap();
    CancelUpdateRequest::export_all(&cfg).unwrap();
    OpenReleasePageRequest::export_all(&cfg).unwrap();
    TraySessionStatus::export_all(&cfg).unwrap();
    TrayRepositorySummary::export_all(&cfg).unwrap();
    TrayRunningServiceSummary::export_all(&cfg).unwrap();
    TrayStateSnapshot::export_all(&cfg).unwrap();
    TrayUiContextUpdate::export_all(&cfg).unwrap();
    TrayMainWindowAction::export_all(&cfg).unwrap();
    RunEnvEntry::export_all(&cfg).unwrap();
    PersistedRunCommand::export_all(&cfg).unwrap();
    RunProcessStatus::export_all(&cfg).unwrap();
    RunLogStream::export_all(&cfg).unwrap();
    RunLogLine::export_all(&cfg).unwrap();
    RunProcessSnapshot::export_all(&cfg).unwrap();
    RunLogBatchEvent::export_all(&cfg).unwrap();
    UserEnvSummary::export_all(&cfg).unwrap();
    StartRunCommandRequest::export_all(&cfg).unwrap();
    StopRunCommandRequest::export_all(&cfg).unwrap();
    RestartRunCommandRequest::export_all(&cfg).unwrap();
    GetRunLogsRequest::export_all(&cfg).unwrap();
    RunProcessLogsReply::export_all(&cfg).unwrap();
    ClearRunLogsRequest::export_all(&cfg).unwrap();
    OpenRunLogsWindowRequest::export_all(&cfg).unwrap();
    OpenRunLocalUrlRequest::export_all(&cfg).unwrap();
    DiscoveredRunCommand::export_all(&cfg).unwrap();
    DiscoverRunCommandsRequest::export_all(&cfg).unwrap();
    DiscoverRunCommandsProgressEvent::export_all(&cfg).unwrap();
    DiscoverRunCommandsReply::export_all(&cfg).unwrap();
    MessageTone::export_all(&cfg).unwrap();
    MessageCalloutTone::export_all(&cfg).unwrap();
    MessageFactTone::export_all(&cfg).unwrap();
    MessageFindingSeverity::export_all(&cfg).unwrap();
    MessageChecklistStatus::export_all(&cfg).unwrap();
    MessageFactItem::export_all(&cfg).unwrap();
    MessageFindingItem::export_all(&cfg).unwrap();
    MessageSkippedFileItem::export_all(&cfg).unwrap();
    MessageChecklistItem::export_all(&cfg).unwrap();
    MessageFileChipItem::export_all(&cfg).unwrap();
    MessageBlock::export_all(&cfg).unwrap();
    MessageUserCard::export_all(&cfg).unwrap();
    MessageQuestionOption::export_all(&cfg).unwrap();
    MessageQuestionItem::export_all(&cfg).unwrap();
    MessageQuestionContext::export_all(&cfg).unwrap();
    MessageUserRequest::export_all(&cfg).unwrap();
    MessageUserAnswer::export_all(&cfg).unwrap();
    MessageUserResponse::export_all(&cfg).unwrap();
    ActionProfileKind::export_all(&cfg).unwrap();
    ActionSessionStatus::export_all(&cfg).unwrap();
    CPushQaItem::export_all(&cfg).unwrap();
    CPushLandedCommit::export_all(&cfg).unwrap();
    WorkflowMessageOption::export_all(&cfg).unwrap();
    WorkflowLink::export_all(&cfg).unwrap();
    WorkflowTimelineItem::export_all(&cfg).unwrap();
    WorkflowMessageFileChip::export_all(&cfg).unwrap();
    WorkflowMessageCommitSummary::export_all(&cfg).unwrap();
    WorkflowMessageProgress::export_all(&cfg).unwrap();
    WorkflowUiMessage::export_all(&cfg).unwrap();
    CustomActionDraft::export_all(&cfg).unwrap();
    StartActionRequest::export_all(&cfg).unwrap();
    RespondActionQuestionRequest::export_all(&cfg).unwrap();
    SessionRecoveryAction::export_all(&cfg).unwrap();
    SessionRecoveryRequest::export_all(&cfg).unwrap();
    ReconcileSessionRequest::export_all(&cfg).unwrap();
    ActionSessionSnapshot::export_all(&cfg).unwrap();
    ActionProgressEvent::export_all(&cfg).unwrap();
    ActionCommandReply::export_all(&cfg).unwrap();
    GenerateCustomActionRequest::export_all(&cfg).unwrap();
    GenerateCustomActionProgressEvent::export_all(&cfg).unwrap();
    GenerateCustomActionReply::export_all(&cfg).unwrap();
    DismissSessionDoneRequest::export_all(&cfg).unwrap();
    OpenActionLinkRequest::export_all(&cfg).unwrap();

    // Generate deterministic barrel file for convenient imports:
    let mut names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name == "index.ts" || !name.ends_with(".ts") {
                None
            } else {
                Some(name.trim_end_matches(".ts").to_owned())
            }
        })
        .collect();
    names.sort();
    let mut index_lines = vec![
        "// This file was generated by Rust `ts-rs` via `pnpm protocol:sync`. Do not edit manually."
            .to_owned(),
    ];
    for name in names {
        index_lines.push(format!("export type {{ {name} }} from './{name}';"));
    }
    index_lines.push(String::new());
    fs::write(dir.join("index.ts"), index_lines.join("\n")).unwrap();
}

fn read_ts_tree(dir: &Path) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    if !dir.exists() {
        return out;
    }
    for entry in fs::read_dir(dir).unwrap().filter_map(Result::ok) {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.ends_with(".ts") {
            let content = fs::read_to_string(entry.path()).unwrap();
            out.insert(name, content);
        }
    }
    out
}

#[test]
fn export_ts_protocol_bindings() {
    // Validate before a sync can replace any existing binding.
    serde_compat::check_sources(&Path::new(env!("CARGO_MANIFEST_DIR")).join("src"));
    if let Ok(target) = std::env::var("PICKET_TS_EXPORT_DIR")
        && !target.trim().is_empty()
    {
        let out_dir = PathBuf::from(target);
        if out_dir.exists() {
            for entry in fs::read_dir(&out_dir).unwrap().filter_map(Result::ok) {
                if entry.file_name().to_string_lossy().ends_with(".ts") {
                    let _ = fs::remove_file(entry.path());
                }
            }
        }
        export_all_bindings(&out_dir);
        return;
    }

    // Default test mode: export into an isolated tempdir and verify parity against `shared/generated`.
    let temp = tempfile::tempdir().unwrap();
    export_all_bindings(temp.path());
    let expected = read_ts_tree(temp.path());
    let committed_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../shared/generated");
    let actual = read_ts_tree(&committed_dir);

    let expected_keys: Vec<&String> = expected.keys().collect();
    let actual_keys: Vec<&String> = actual.keys().collect();
    assert_eq!(
        actual_keys, expected_keys,
        "shared/generated file list drifted from Rust ts-rs types; run `pnpm protocol:sync`"
    );
    for (file, expected_content) in &expected {
        let actual_content = actual.get(file).map(String::as_str).unwrap_or("");
        assert_eq!(
            actual_content, expected_content,
            "shared/generated/{file} drifted from Rust ts-rs types; run `pnpm protocol:sync`"
        );
    }
}
