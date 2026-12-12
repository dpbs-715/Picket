use crate::i18n::{LanguageKind, deserialize_language_or_default};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ReadTarget {
    pub repository_id: String,
    pub worktree_id: String,
    pub session_id: String,
    pub scope_version: String,
}
#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PickRepositoryRequest {
    pub request_id: String,
    #[serde(default, deserialize_with = "deserialize_language_or_default")]
    #[cfg_attr(test, ts(as = "Option<LanguageKind>", optional))]
    pub locale: LanguageKind,
}
#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RefreshRequest {
    pub request_id: String,
    pub target: ReadTarget,
    #[serde(default, deserialize_with = "deserialize_language_or_default")]
    #[cfg_attr(test, ts(as = "Option<LanguageKind>", optional))]
    pub locale: LanguageKind,
}
#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BindRepositoryRemoteRequest {
    pub request_id: String,
    pub target: ReadTarget,
    pub git_metadata_id: String,
    pub url: String,
    #[serde(default, deserialize_with = "deserialize_language_or_default")]
    #[cfg_attr(test, ts(as = "Option<LanguageKind>", optional))]
    pub locale: LanguageKind,
}
#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpenRepositoryInFinderRequest {
    pub target: ReadTarget,
    #[serde(default, deserialize_with = "deserialize_language_or_default")]
    #[cfg_attr(test, ts(as = "Option<LanguageKind>", optional))]
    pub locale: LanguageKind,
}
#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RemoveRepositoryRequest {
    pub repository_id: String,
    #[serde(default, deserialize_with = "deserialize_language_or_default")]
    #[cfg_attr(test, ts(as = "Option<LanguageKind>", optional))]
    pub locale: LanguageKind,
}
#[derive(Clone, Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LocalKeepRequest {
    pub request_id: String,
    pub target: ReadTarget,
    pub paths: Vec<String>,
    pub keep: bool,
    #[serde(default, deserialize_with = "deserialize_language_or_default")]
    #[cfg_attr(test, ts(as = "Option<LanguageKind>", optional))]
    pub locale: LanguageKind,
}
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct LocalKeepReply {
    #[cfg_attr(test, ts(type = "1"))]
    pub protocol_version: u8,
    #[cfg_attr(test, ts(type = "'localKeep'"))]
    pub kind: &'static str,
    pub request_id: String,
    pub target: ReadTarget,
    pub snapshot: RepositorySnapshot,
}
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum BranchAction {
    SwitchBranch,
    CheckoutRemoteBranch,
}
#[derive(Clone, Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BranchRequest {
    pub request_id: String,
    pub target: ReadTarget,
    pub action: BranchAction,
    pub branch: String,
    pub branch_token: String,
    #[serde(default, deserialize_with = "deserialize_language_or_default")]
    #[cfg_attr(test, ts(as = "Option<LanguageKind>", optional))]
    pub locale: LanguageKind,
}
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct BranchReply {
    #[cfg_attr(test, ts(type = "1"))]
    pub protocol_version: u8,
    #[cfg_attr(test, ts(type = "'branch'"))]
    pub kind: &'static str,
    pub request_id: String,
    pub target: ReadTarget,
    pub action: BranchAction,
    #[cfg_attr(test, ts(type = "'completed'"))]
    pub outcome: &'static str,
    #[cfg_attr(test, ts(as = "RepositorySnapshot"))]
    pub snapshot: Option<RepositorySnapshot>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CommitSelection {
    pub file_id: String,
    pub commit_token: String,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CommitRequest {
    pub request_id: String,
    pub target: ReadTarget,
    pub selections: Vec<CommitSelection>,
    pub message: String,
    pub push: bool,
    #[serde(default, deserialize_with = "deserialize_language_or_default")]
    pub locale: LanguageKind,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommitResult {
    pub oid: String,
    pub short_oid: String,
    pub title: String,
    pub branch: String,
    pub parent: Option<String>,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum EditorKind {
    Idea,
    Rustrover,
    Webstorm,
    Vscode,
    Cursor,
}
impl EditorKind {
    pub const ALL: [Self; 5] = [
        Self::Idea,
        Self::Rustrover,
        Self::Webstorm,
        Self::Vscode,
        Self::Cursor,
    ];
}
#[derive(Clone, Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpenFileRequest {
    pub request_id: String,
    pub target: ReadTarget,
    #[serde(default)]
    pub file_id: Option<String>,
    #[serde(default)]
    pub path: Option<String>,
    pub editor: EditorKind,
    pub line: Option<u32>,
    #[serde(default, deserialize_with = "deserialize_language_or_default")]
    #[cfg_attr(test, ts(as = "Option<LanguageKind>", optional))]
    pub locale: LanguageKind,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum OpenFileAction {
    Open,
    Goto,
    Diff,
    StagedDiff,
    Merge,
}
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct OpenFileReply {
    #[cfg_attr(test, ts(type = "1"))]
    pub protocol_version: u8,
    #[cfg_attr(test, ts(type = "'openFile'"))]
    pub kind: &'static str,
    pub request_id: String,
    pub target: ReadTarget,
    pub editor: EditorKind,
    pub file_path: String,
    pub action: OpenFileAction,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
}
#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct ReadReply {
    #[cfg_attr(test, ts(type = "1"))]
    pub protocol_version: u8,
    pub request_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub target: Option<ReadTarget>,
    pub snapshot: Option<RepositorySnapshot>,
}
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct RepositorySnapshot {
    pub repository: RepositoryInfo,
    pub worktrees: Vec<WorktreeSnapshot>,
    pub active_worktree_id: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub read_sequence: u64,
    // Present only on the fresh snapshot returned by a successful local commit.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub commit_selection: Option<Box<CommitSelectionEffect>>,
}
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct CommitSelectionEffect {
    pub worktree_id: String,
    pub remaining: Vec<CommittedRemainder>,
}
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct CommittedRemainder {
    pub file_id: String,
    pub content_version: String,
}
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct RepositoryInfo {
    pub id: String,
    // Identity of the shared Git metadata directory, independent of the path ID.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub git_metadata_id: Option<String>,
    pub name: String,
    pub branches: Vec<Branch>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub has_remotes: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub remotes: Option<Vec<String>>,
    #[cfg_attr(test, ts(as = "Option<Vec<RemoteBranch>>", optional))]
    pub remote_branches: Vec<RemoteBranch>,
    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]
    pub local_keep_paths: Vec<String>,
}
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct Branch {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub worktree_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub upstream: Option<String>,
}
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct RemoteBranch {
    pub name: String,
    pub remote: String,
    pub local_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head: Option<String>,
}
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct WorktreeSnapshot {
    pub repository_id: String,
    pub worktree_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub git_metadata_id: Option<String>,
    pub label: String,
    pub path: String,
    pub branch: String,
    pub detached: bool,
    pub head: Option<String>,
    pub status_version: String,
    pub branch_token: Option<String>,
    pub read_error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub can_remove: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub merge_in_progress: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub pending_merge: Option<super::local_git::types::PendingLocalMerge>,
    pub remote: Remote,
    pub files: Vec<Change>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[cfg_attr(test, ts(as = "Option<Vec<String>>", optional))]
    pub submodule_changes: Vec<String>,
}
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Remote {
    #[serde(rename_all = "camelCase")]
    Tracked {
        branch: String,
        #[cfg_attr(test, ts(type = "number"))]
        ahead: u64,
        #[cfg_attr(test, ts(type = "number"))]
        behind: u64,
        local_only: bool,
    },
    Missing {
        reason: String,
    },
    Error {
        reason: String,
    },
}
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct Change {
    pub id: String,
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub previous_path: Option<String>,
    #[cfg_attr(test, ts(type = "'A' | 'M' | 'D' | 'R' | 'U' | 'T' | 'C'"))]
    pub status: String,
    pub git_status: String,
    pub range: Range,
    pub binary: bool,
    pub ignored_for_review: bool,
    #[cfg_attr(test, ts(as = "Option<bool>", optional))]
    pub local_keep: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(test, ts(optional))]
    pub submodule: Option<bool>,
    pub content_version: String,
    pub commit_token: String,
}
#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub struct Range {
    #[cfg_attr(test, ts(type = "'partial' | 'staged' | 'unstaged'"))]
    pub kind: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub added: u64,
    #[cfg_attr(test, ts(type = "number"))]
    pub removed: u64,
}
