use crate::{
    i18n::{LanguageKind, deserialize_language_or_default},
    repository::types::{ReadTarget, RepositorySnapshot},
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BranchTip {
    pub name: String,
    pub head: String,
}

#[derive(Clone, Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum LocalBranchStart {
    CurrentHead,
    Branch { tip: BranchTip },
    RemoteBranch { tip: BranchTip },
}

#[derive(Clone, Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum WorktreeBranch {
    Existing {
        tip: BranchTip,
    },
    New {
        name: String,
        start: LocalBranchStart,
    },
}

#[derive(Clone, Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum LocalGitOperation {
    CreateBranch {
        name: String,
        start: LocalBranchStart,
        checkout: bool,
    },
    DeleteBranch {
        tip: BranchTip,
    },
    CreateWorktree {
        branch: WorktreeBranch,
        parent_id: String,
        folder: String,
    },
    RemoveWorktree {
        worktree_id: String,
        worktree_token: String,
        worktree_metadata_id: String,
    },
    MergeBranch {
        source: BranchTip,
    },
    MergeRemoteBranch {
        source: BranchTip,
    },
    FetchRemote {
        remote: String,
    },
    FetchUpstream {
        upstream: String,
    },
    FetchBranchList {
        remote: String,
    },
    ContinueMerge {
        merge_id: String,
    },
    AbortMerge {
        merge_id: String,
    },
}

#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LocalGitRequest {
    pub request_id: String,
    pub target: ReadTarget,
    pub branch_token: String,
    pub git_metadata_id: String,
    pub operation: LocalGitOperation,
    #[serde(default, deserialize_with = "deserialize_language_or_default")]
    #[cfg_attr(test, ts(as = "Option<LanguageKind>", optional))]
    pub locale: LanguageKind,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum LocalGitOutcome {
    Completed,
    AlreadyMerged,
    FastForwarded,
    Merged,
    MergePending,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase")]
pub struct LocalGitReply {
    #[cfg_attr(test, ts(type = "1"))]
    pub protocol_version: u8,
    #[cfg_attr(test, ts(type = "'localGit'"))]
    pub kind: &'static str,
    pub request_id: String,
    pub target: ReadTarget,
    pub outcome: LocalGitOutcome,
    pub snapshot: RepositorySnapshot,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub removed_worktree_id: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct PendingLocalMerge {
    pub id: String,
    pub source: String,
    pub can_continue: bool,
    pub can_abort: bool,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct WorktreeParent {
    pub id: String,
    pub path: String,
}

#[derive(Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct WorktreeParentReply {
    #[cfg_attr(test, ts(type = "1"))]
    pub protocol_version: u8,
    pub request_id: String,
    pub target: ReadTarget,
    pub parent: Option<WorktreeParent>,
}
