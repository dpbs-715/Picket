use crate::{
    i18n::{LanguageKind, deserialize_language_or_default},
    repository::types::RepositorySnapshot,
};
use serde::{Deserialize, Serialize};
#[cfg(test)]
use ts_rs::TS;

#[derive(Clone, Debug, Serialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloneDestination {
    pub token: String,
    pub path: String,
}

#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloneDestinationReply {
    pub protocol_version: u32,
    pub request_id: String,
    pub destination: Option<CloneDestination>,
}

#[derive(Deserialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CloneRepositoryRequest {
    pub request_id: String,
    pub destination_token: String,
    pub url: String,
    pub folder_name: String,
    #[serde(default, deserialize_with = "deserialize_language_or_default")]
    #[cfg_attr(test, ts(as = "Option<LanguageKind>", optional))]
    pub locale: LanguageKind,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub(crate) enum ClonePhase {
    Connecting,
    Receiving,
    Resolving,
    CheckingOut,
    Opening,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloneProgress {
    pub phase: ClonePhase,
    pub percent: Option<u8>,
}

#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(TS))]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum CloneOutcome {
    Cancelled,
    Cloned {
        path: String,
        snapshot: Option<Box<RepositorySnapshot>>,
    },
}

#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(TS))]
#[serde(rename_all = "camelCase")]
pub(crate) struct CloneRepositoryReply {
    pub protocol_version: u32,
    pub request_id: String,
    pub outcome: CloneOutcome,
}
