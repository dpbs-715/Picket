//! A preview describes a set, never a caller-supplied path or deletion list.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CleanupGroup {
    pub count: u32,
    revision: String,
}

impl CleanupGroup {
    pub(crate) fn of<T: Serialize>(entries: &[T]) -> Result<Self, String> {
        let mut digest = Sha256::new();
        serde_json::to_writer(&mut digest, entries).map_err(|e| e.to_string())?;
        Ok(Self {
            count: entries
                .len()
                .try_into()
                .map_err(|_| "Too many cleanup entries")?,
            revision: format!("{:x}", digest.finalize()),
        })
    }
}

// Sizes are display-only. The cleanup request still contains only set identities.
#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub(crate) struct CleanupEstimate {
    pub group: CleanupGroup,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub bytes: Option<u64>,
}

#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub(crate) struct BuildDirectorySize {
    pub directory: String,
    #[cfg_attr(test, ts(type = "number | null"))]
    pub bytes: Option<u64>,
}

#[derive(Debug, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
pub(crate) struct CleanupPreview {
    pub temporary: Option<CleanupEstimate>,
    pub history: Option<CleanupEstimate>,
    pub builds: Vec<BuildDirectorySize>,
}

#[derive(Debug, Default, Serialize, Deserialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CleanupSelection {
    pub temporary: Option<CleanupGroup>,
    pub history: Option<CleanupGroup>,
}

#[derive(Debug, Default, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(rename_all = "camelCase")]
pub(crate) struct CleanupReport {
    pub temporary_removed: u32,
    pub removed_run_ids: Vec<String>,
    pub skipped: u32,
    pub failed: bool,
}
