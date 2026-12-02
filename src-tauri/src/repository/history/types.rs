use crate::{
    i18n::LanguageKind,
    repository::types::{EditorKind, ReadTarget},
};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpenGitHistoryRequest {
    pub request_id: String,
    pub target: ReadTarget,
    pub editor: EditorKind,
    pub locale: LanguageKind,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct GitHistoryContext {
    pub target: ReadTarget,
    pub repository_name: String,
    pub worktree_label: String,
    pub editor: EditorKind,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum GitHistoryScope {
    Head,
    Branch { name: String },
}

#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS), ts(optional_fields))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GitHistoryListRequest {
    pub request_id: String,
    pub target: ReadTarget,
    pub scope: GitHistoryScope,
    pub query: String,
    pub offset: u32,
    pub snapshot_id: Option<String>,
    pub locale: LanguageKind,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub enum GitHistoryRefKind {
    Local,
    Remote,
    Tag,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct GitHistoryRef {
    pub kind: GitHistoryRefKind,
    pub full_name: String,
    pub name: String,
    pub oid: String,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct GitHistoryCommit {
    pub oid: String,
    pub parents: Vec<String>,
    pub author: String,
    #[cfg_attr(test, ts(type = "number"))]
    pub authored_at: i64,
    pub subject: String,
}

#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct GitHistoryPage {
    pub request_id: String,
    pub target: ReadTarget,
    pub snapshot_id: String,
    pub head_oid: Option<String>,
    pub head_ref: Option<String>,
    pub refs: Vec<GitHistoryRef>,
    pub commits: Vec<GitHistoryCommit>,
    pub next_offset: Option<u32>,
}

#[derive(Clone, Debug, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct GitHistoryDetailRequest {
    pub request_id: String,
    pub target: ReadTarget,
    pub oid: String,
    pub locale: LanguageKind,
}

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct GitHistoryFile {
    pub path: String,
    pub previous_path: Option<String>,
    pub status: String,
}

#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub struct GitHistoryDetail {
    pub request_id: String,
    pub target: ReadTarget,
    pub commit: GitHistoryCommit,
    pub message: String,
    pub comparison_parent: Option<String>,
    pub files: Vec<GitHistoryFile>,
}

#[derive(Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpenGitHistoryDiffRequest {
    pub request_id: String,
    pub target: ReadTarget,
    pub oid: String,
    pub path: String,
    pub editor: EditorKind,
    pub locale: LanguageKind,
}
