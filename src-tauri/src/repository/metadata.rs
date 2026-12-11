//! Stable path IDs own user drafts; live Git metadata owns write and recovery scope.

use super::{RepositoryStore, Result, hash, runner::GitReader};
use crate::i18n::{self, LanguageKind};
use std::{
    fs,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct WorkspaceRevision {
    pub(crate) root: PathBuf,
    pub(crate) metadata_id: String,
    pub(crate) branch: String,
    pub(crate) head: Option<String>,
}

pub(super) struct CheckoutMetadata {
    pub common: PathBuf,
    pub git_dir: PathBuf,
    pub id: String,
}

impl RepositoryStore {
    pub(crate) async fn workspace_revision(
        &self,
        target: &super::types::ReadTarget,
        path: &str,
        locale: LanguageKind,
    ) -> Result<WorkspaceRevision> {
        let (registered, root) = self.registered_worktree_root(target, locale).await?;
        let metadata_id = registered
            .metadata_id_for(&target.worktree_id)
            .ok_or_else(|| i18n::repository::repo_identity_changed_error(locale))?
            .to_owned();
        if self
            .resolve_keep_set_for_common(&registered.common_dir)?
            .contains(path)
        {
            return Err(format!(
                "Refused to write `{path}` because it is in Local Keep."
            ));
        }
        let bytes = self
            .inner
            .reader
            .with_locale(locale)
            .bytes(
                &root,
                &[
                    "status",
                    "--porcelain=v2",
                    "--branch",
                    "-z",
                    "--untracked-files=no",
                    "--ignore-submodules=all",
                    "--",
                    path,
                ],
            )
            .await?;
        let status = super::parse::status_with_locale(&bytes, locale)?;
        if status.branch.is_empty()
            || !bytes
                .split(|byte| *byte == 0)
                .any(|line| line.starts_with(b"# branch.oid "))
        {
            return Err("Cannot verify the worktree branch and HEAD before writing.".into());
        }
        Ok(WorkspaceRevision {
            root,
            metadata_id,
            branch: status.branch,
            head: status.head,
        })
    }

    pub(super) async fn checkout_metadata(
        &self,
        root: &Path,
        locale: LanguageKind,
    ) -> Result<CheckoutMetadata> {
        let reader = self.inner.reader.with_locale(locale);
        let paths = reader
            .text(
                root,
                &[
                    "rev-parse",
                    "--path-format=absolute",
                    "--git-common-dir",
                    "--absolute-git-dir",
                    "--show-toplevel",
                ],
            )
            .await?;
        let mut lines = paths.split('\n');
        let (common, git_dir, toplevel) =
            match (lines.next(), lines.next(), lines.next(), lines.next()) {
                (Some(common), Some(git_dir), Some(toplevel), None) => {
                    (common.into(), git_dir.into(), toplevel.into())
                }
                // Paths can contain newlines. Git prints one path per invocation in that case.
                _ => (
                    git_path(&reader, root, "--git-common-dir").await?,
                    git_path(&reader, root, "--absolute-git-dir").await?,
                    git_path(&reader, root, "--show-toplevel").await?,
                ),
            };
        let canonical = |path| {
            fs::canonicalize(path)
                .map_err(|_| i18n::repository::repo_identity_changed_error(locale).to_owned())
        };
        if canonical(toplevel)? != root {
            return Err(i18n::repository::repo_identity_changed_error(locale).into());
        }
        let common = canonical(common)?;
        let git_dir = canonical(git_dir)?;
        let common_id = git_directory_id(&common)?;
        let id = if common == git_dir {
            common_id
        } else {
            hash(format!("{common_id}\0{}", git_directory_id(&git_dir)?))
        };
        Ok(CheckoutMetadata {
            common,
            git_dir,
            id,
        })
    }
}

async fn git_path(reader: &GitReader, root: &Path, arg: &str) -> Result<String> {
    reader
        .text(root, &["rev-parse", "--path-format=absolute", arg])
        .await
}

pub(super) fn git_directory_id(path: &Path) -> Result<String> {
    let metadata = fs::metadata(path).map_err(|_| "Git metadata is inaccessible")?;
    if !metadata.is_dir() {
        return Err("Git metadata is not a directory".into());
    }
    // Birth time makes a replacement distinct even if the filesystem reuses its inode.
    serde_json::to_vec(&(
        path,
        metadata.dev(),
        metadata.ino(),
        metadata.created().ok(),
    ))
    .map(hash)
    .map_err(|error| error.to_string())
}
