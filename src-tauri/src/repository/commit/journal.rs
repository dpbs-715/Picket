//! Read-only verification of a specific commit attempt, never a request to repeat it.
use super::ExecutionRecord;
use crate::{
    i18n::LanguageKind,
    repository::{
        RepositoryStore, Result,
        types::{CommitResult, ReadTarget},
        validate_request_id_with_locale,
    },
};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub(super) fn directory(git_dir: &Path) -> PathBuf {
    git_dir.join("picket").join("commits")
}

pub(super) fn record_path(dir: &Path, request_id: &str, locale: LanguageKind) -> Result<PathBuf> {
    validate_request_id_with_locale(request_id, locale)?;
    Ok(dir.join(format!("{request_id}.json")))
}

pub(super) fn read(path: &Path) -> Result<Option<ExecutionRecord>> {
    let bytes = match fs::read(path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("Cannot read commit execution record".into()),
    };
    serde_json::from_slice(&bytes).map(Some).map_err(|_| {
        "Commit execution record is corrupted; inspect actual Git history first".into()
    })
}

#[derive(PartialEq, Eq)]
pub(crate) struct CommitStep {
    pub request_id: String,
    pub metadata_id: String,
    pub branch: String,
    pub parent: Option<String>,
    pub head: String,
    pub message: String,
    pub file_ids: Vec<String>,
}

impl RepositoryStore {
    pub(crate) async fn verify_completed_step(
        &self,
        target: &ReadTarget,
        step: &CommitStep,
        locale: LanguageKind,
    ) -> Result<Option<CommitResult>> {
        let _guard = self
            .lock_open_repository(&target.repository_id, locale)
            .await?;
        let (_, root) = self.registered_worktree_root(target, locale).await?;
        let metadata = self.checkout_metadata(&root, locale).await?;
        if metadata.id != step.metadata_id {
            return Ok(None);
        }
        let path = record_path(&directory(&metadata.git_dir), &step.request_id, locale)?;
        let Some(record) = read(&path)? else {
            return Ok(None);
        };
        let Some(commit) = &record.commit else {
            return Ok(None);
        };
        if record.repository_id != target.repository_id
            || record.worktree_id != target.worktree_id
            || record.branch != step.branch
            || commit.branch != step.branch
            || record.parent != step.parent
            || commit.parent != step.parent
            || record.raw_message != step.message
            || commit.oid != step.head
            || !record
                .selections
                .iter()
                .map(|item| &item.file_id)
                .eq(&step.file_ids)
        {
            return Ok(None);
        }
        self.verify_recorded_commit(&root, &record, commit).await?;
        let reader = self.inner.reader.with_locale(locale);
        if reader
            .text(&root, &["symbolic-ref", "--quiet", "HEAD"])
            .await?
            != format!("refs/heads/{}", step.branch)
            || reader.text(&root, &["rev-parse", "HEAD"]).await? != step.head
        {
            return Ok(None);
        }
        Ok(record.commit)
    }
}
