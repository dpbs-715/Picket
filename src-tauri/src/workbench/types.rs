//! Workbench IPC and saved preferences. Repository paths and write tokens are never save inputs.
use crate::{
    actions::types::{
        ActionApprovalMode, PersistedCustomAction, deserialize_approval_mode_or_default,
    },
    i18n::{LanguageKind, deserialize_language_or_default},
    repository::types::{EditorKind, RepositorySnapshot},
};
use serde::{Deserialize, Deserializer, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum ThemeKind {
    #[default]
    System,
    Dark,
    Light,
}

pub fn deserialize_theme_or_default<'de, D>(deserializer: D) -> Result<ThemeKind, D::Error>
where
    D: Deserializer<'de>,
{
    Ok(Option::<ThemeKind>::deserialize(deserializer)?.unwrap_or_default())
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum WorkbenchTab {
    Commit,
    Review,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WindowSize {
    pub width: u32,
    pub height: u32,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WindowPosition {
    pub x: i32,
    pub y: i32,
}
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct PersistedWindowPreferences {
    pub pinned: bool,
    pub compact_mode: bool,
    pub pinned_expanded: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub full_size: Option<WindowSize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub full_position: Option<WindowPosition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compact_position: Option<WindowPosition>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct PersistedRepositorySettings {
    pub repository_id: String,
    pub editor: EditorKind,
    pub commit_language: LanguageKind,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]
    pub local_keep_paths: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(as = "Option<Vec<PersistedCustomAction>>", optional))]
    pub custom_actions: Vec<PersistedCustomAction>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional = nullable))]
    pub active_action_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(
        test,
        ts(as = "Option<Vec<crate::runner::PersistedRunCommand>>", optional)
    )]
    pub run_commands: Vec<crate::runner::PersistedRunCommand>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(as = "Option<Vec<crate::runner::RunEnvEntry>>", optional))]
    pub run_shared_env: Vec<crate::runner::RunEnvEntry>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct PersistedWorktreeState {
    pub repository_id: String,
    pub worktree_id: String,
    pub prompt_text: String,
    pub selected_ids: Vec<String>,
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]
    pub unselected_ids: Vec<String>,
    pub scope_version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub run_discovery: Option<crate::runner::types::RunDiscoveryCache>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub tab: Option<WorkbenchTab>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct PersistedBranchUsage {
    pub name: String,
    pub visits: u32,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct PersistedRunCommandUsage {
    pub command_id: String,
    pub starts: u32,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct PersistedRepositoryUsage {
    pub repository_id: String,
    pub visits: u32,
    pub branches: Vec<PersistedBranchUsage>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(as = "Option<Vec<PersistedRunCommandUsage>>", optional))]
    pub run_commands: Vec<PersistedRunCommandUsage>,
}
#[derive(Clone, Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkbenchSaveRequest {
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<u32>", optional))]
    pub writer_id: u32,
    #[cfg_attr(test, ts(type = "number"))]
    pub revision: u64,
    #[serde(default, deserialize_with = "deserialize_language_or_default")]
    #[cfg_attr(test, ts(as = "Option<LanguageKind>", optional))]
    pub locale: LanguageKind,
    #[serde(default, deserialize_with = "deserialize_theme_or_default")]
    #[cfg_attr(test, ts(as = "Option<ThemeKind>", optional))]
    pub theme: ThemeKind,
    #[serde(default, deserialize_with = "deserialize_approval_mode_or_default")]
    #[cfg_attr(test, ts(as = "Option<ActionApprovalMode>", optional))]
    pub action_approval_mode: ActionApprovalMode,
    pub editor: EditorKind,
    #[serde(default, deserialize_with = "deserialize_language_or_default")]
    #[cfg_attr(test, ts(as = "Option<LanguageKind>", optional))]
    pub default_commit_language: LanguageKind,
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<Vec<PersistedRepositorySettings>>", optional))]
    pub repository_settings: Vec<PersistedRepositorySettings>,
    #[serde(default)]
    #[cfg_attr(test, ts(optional))]
    pub window_preferences: Option<PersistedWindowPreferences>,
    #[serde(default)]
    #[cfg_attr(test, ts(as = "Option<Vec<PersistedRepositoryUsage>>", optional))]
    pub navigation_usage: Vec<PersistedRepositoryUsage>,
    pub active_worktree_id: Option<String>,
    pub empty_prompt: String,
    pub worktrees: Vec<PersistedWorktreeState>,
}
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchRestoreReply {
    // Per-window save generation; never persisted and never authorizes Git operations.
    #[cfg_attr(test, ts(as = "Option<u32>", optional))]
    pub writer_id: u32,
    #[cfg_attr(test, ts(type = "2"))]
    pub protocol_version: u8,
    #[cfg_attr(test, ts(as = "Option<LanguageKind>", optional))]
    pub locale: LanguageKind,
    #[cfg_attr(test, ts(as = "Option<ThemeKind>", optional))]
    pub theme: ThemeKind,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub liquid_glass: Option<bool>,
    #[cfg_attr(test, ts(as = "Option<ActionApprovalMode>", optional))]
    pub action_approval_mode: ActionApprovalMode,
    pub editor: EditorKind,
    #[cfg_attr(test, ts(as = "Option<LanguageKind>", optional))]
    pub default_commit_language: LanguageKind,
    #[cfg_attr(test, ts(as = "Option<Vec<PersistedRepositorySettings>>", optional))]
    pub repository_settings: Vec<PersistedRepositorySettings>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub window_preferences: Option<PersistedWindowPreferences>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(as = "Option<Vec<EditorKind>>", optional))]
    pub installed_editors: Option<Vec<EditorKind>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(as = "Option<Vec<PersistedRepositoryUsage>>", optional))]
    pub navigation_usage: Vec<PersistedRepositoryUsage>,
    pub active_worktree_id: Option<String>,
    pub empty_prompt: String,
    pub worktrees: Vec<PersistedWorktreeState>,
    pub snapshots: Vec<RepositorySnapshot>,
    // Present only when additional saved repositories still need to be scanned.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]
    pub repository_order: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub connections: Option<Vec<crate::models::types::SavedProviderConnection>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub models: Option<Vec<crate::models::types::SavedModelConfiguration>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional = nullable, type = "string | null"))]
    pub active_model_id: Option<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub action_sessions: Option<Vec<crate::actions::types::ActionSessionSnapshot>>,
    pub warning: Option<String>,
}

#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FinishWorkbenchRestoreRequest {
    pub writer_id: u32,
    pub locale: LanguageKind,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct WorkbenchRepositoryBatch {
    pub writer_id: u32,
    pub snapshots: Vec<RepositorySnapshot>,
    pub action_sessions: Vec<crate::actions::types::ActionSessionSnapshot>,
    pub warning: Option<String>,
}
