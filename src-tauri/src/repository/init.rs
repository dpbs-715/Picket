//! Opens and initializes folders explicitly selected in the native repository picker.

use super::{
    RepositoryStore, display_with_locale, identity, runner::GitReader, snapshot::OpenDirectory,
    types::RepositorySnapshot,
};
use crate::{
    error::{AppError, AppErrorCode},
    i18n::{self, LanguageKind},
    repo_lock::RepoWriteKind,
};
use std::{
    fs,
    future::Future,
    io::ErrorKind,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
};

struct InitFolder {
    root: PathBuf,
    identity: (u64, u64),
}

impl InitFolder {
    fn capture(directory: &Path, locale: LanguageKind) -> Result<Self, AppError> {
        let inaccessible =
            |_| invalid_target(i18n::repository::repo_directory_inaccessible(locale));
        let root = fs::canonicalize(directory).map_err(inaccessible)?;
        let metadata = fs::metadata(&root).map_err(inaccessible)?;
        if !metadata.is_dir() {
            return Err(invalid_target(
                i18n::repository::repo_must_select_directory(locale),
            ));
        }
        display_with_locale(&root, locale).map_err(invalid_target)?;
        Ok(Self {
            root,
            identity: (metadata.dev(), metadata.ino()),
        })
    }

    fn ensure_unchanged(&self, locale: LanguageKind) -> Result<(), AppError> {
        if fs::canonicalize(&self.root).is_ok_and(|path| path == self.root)
            && fs::metadata(&self.root).is_ok_and(|metadata| {
                metadata.is_dir() && (metadata.dev(), metadata.ino()) == self.identity
            })
        {
            Ok(())
        } else {
            Err(invalid_target(i18n::repository::initialize_folder_changed(
                locale,
            )))
        }
    }
}

impl RepositoryStore {
    pub(crate) async fn open_picked_repository<F>(
        &self,
        directory: &Path,
        locale: LanguageKind,
        confirm_init: impl FnOnce(PathBuf) -> F,
    ) -> Result<Option<RepositorySnapshot>, AppError>
    where
        F: Future<Output = Result<bool, AppError>>,
    {
        match self
            .open_if_initialized(directory, locale)
            .await
            .map_err(|message| AppError::repository(AppErrorCode::GitFailed, message))?
        {
            OpenDirectory::Opened(snapshot) => Ok(Some(*snapshot)),
            OpenDirectory::NoRepositoryFound(path) => {
                let folder = InitFolder::capture(&path, locale)?;
                let reader = self.inner.reader.with_locale(locale);
                check_init_target(&reader, &folder.root, locale).await?;
                if !confirm_init(folder.root.clone()).await? {
                    return Ok(None);
                }
                self.initialize_local_repository(folder, locale)
                    .await
                    .map(Some)
            }
        }
    }

    pub(crate) async fn create_local_repository(
        &self,
        directory: &Path,
        locale: LanguageKind,
    ) -> Result<RepositorySnapshot, AppError> {
        let folder = InitFolder::capture(directory, locale)?;
        self.initialize_local_repository(folder, locale).await
    }

    async fn initialize_local_repository(
        &self,
        folder: InitFolder,
        locale: LanguageKind,
    ) -> Result<RepositorySnapshot, AppError> {
        folder.ensure_unchanged(locale)?;
        let root = &folder.root;
        let destination = root.join(".git");
        let _lease = self.inner.write_coordinator.try_acquire(
            &identity("repo", &destination),
            RepoWriteKind::CreateLocalRepository,
            locale,
        )?;
        let _write = self.track_write();
        let reader = self.inner.reader.with_locale(locale);
        check_init_target(&reader, root, locale).await?;

        // Prepare the metadata without copying templates or hooks. A failed Git
        // command never leaves a half-initialized .git in the chosen folder.
        let staging = tempfile::Builder::new()
            .prefix(".picket-init-")
            .tempdir_in(root)
            .map_err(|error| init_error(locale, error))?;
        let output = reader
            .write(staging.path(), &["init", "--quiet", "--template="])
            .await
            .map_err(|error| init_error(locale, error))?;
        if !output.success {
            let detail: String = String::from_utf8_lossy(&output.stderr)
                .trim()
                .chars()
                .take(280)
                .collect();
            return Err(init_error(locale, detail));
        }
        check_init_target(&reader, root, locale).await?;
        folder.ensure_unchanged(locale)?;
        // Reserve the exact destination without replacing a .git created since
        // the check. The rename replaces only our own empty directory.
        fs::create_dir(&destination).map_err(|error| {
            if error.kind() == ErrorKind::AlreadyExists {
                existing_repository(locale, true)
            } else {
                init_error(locale, error)
            }
        })?;
        if let Err(error) = fs::rename(staging.path().join(".git"), &destination) {
            let _ = fs::remove_dir(&destination);
            return Err(init_error(locale, error));
        }
        drop(staging);

        self.open_with_locale(root, locale).await.map_err(|error| {
            AppError::git(
                AppErrorCode::GitFailed,
                format!(
                    "{} {error}",
                    i18n::repository::initialized_repository_open_failed(locale)
                ),
            )
        })
    }
}

pub(super) async fn check_init_target(
    reader: &GitReader,
    root: &Path,
    locale: LanguageKind,
) -> Result<(), AppError> {
    // Git discovery can ignore a broken .git file, a dangling symlink, or a
    // repository on the other side of a mount boundary. Never initialize over
    // (or inside) any such marker.
    let cannot_verify = || invalid_target(i18n::repository::initialize_folder_check_failed(locale));
    for directory in root.ancestors() {
        match fs::symlink_metadata(directory.join(".git")) {
            Ok(_) => return Err(existing_repository(locale, directory == root)),
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(_) => return Err(cannot_verify()),
        }
    }
    // Bare repositories have no .git marker; distinguish them from an ordinary
    // folder. Fail closed on any other Git error (e.g. unavailable permissions).
    let found = reader
        .run_typed(root, &["rev-parse", "--absolute-git-dir"])
        .await?;
    if found.success {
        let git_dir = String::from_utf8_lossy(&found.bytes);
        return Err(existing_repository(
            locale,
            Path::new(git_dir.trim_end_matches('\n')) == root,
        ));
    }
    if !found.is_not_repository() {
        return Err(cannot_verify());
    }
    Ok(())
}

fn invalid_target(message: impl Into<String>) -> AppError {
    AppError::repository(AppErrorCode::RepoInvalidTarget, message)
}

fn existing_repository(locale: LanguageKind, folder_is_root: bool) -> AppError {
    invalid_target(i18n::repository::initialize_existing_repository_error(
        locale,
        folder_is_root,
    ))
}

fn init_error(locale: LanguageKind, detail: impl std::fmt::Display) -> AppError {
    AppError::git(
        AppErrorCode::GitFailed,
        format!(
            "{}: {detail}",
            i18n::repository::initialize_repository_failed(locale)
        ),
    )
}

#[cfg(test)]
#[path = "init_tests.rs"]
mod tests;
