//! Clone an explicitly approved remote into a new local checkout, with a separate read-back step.

pub(super) mod destination;
mod operations;
mod process;
pub(crate) mod types;

use super::{
    RepositoryStore, display_with_locale, hash, identity, init::check_init_target,
    remote::validated_remote_url, runner::GitReader,
};
use crate::{
    error::{AppError, AppErrorCode},
    i18n::{self, LanguageKind},
    repo_lock::RepoWriteKind,
};
use destination::{PublishedClone, SelectedDirectory, invalid, write_failed};
pub(super) use operations::CloneOperations;
use process::CloneProcessError;
use std::path::Path;
use tokio::sync::watch;
use types::{CloneDestination, CloneOutcome, ClonePhase, CloneProgress, CloneRepositoryRequest};

const STAGING_PREFIX: &str = ".picket-clone-";

fn nonce() -> Result<String, AppError> {
    let mut random = [0; 16];
    rustls::crypto::ring::default_provider()
        .secure_random
        .fill(&mut random)
        .map_err(|_| AppError::internal("Cannot create a repository clone identity"))?;
    Ok(hash(random))
}

impl RepositoryStore {
    pub(crate) fn pick_clone_parent(
        &self,
        path: &Path,
        locale: LanguageKind,
    ) -> Result<CloneDestination, AppError> {
        let parent = SelectedDirectory::capture(path)
            .map_err(|_| invalid(i18n::repository::clone_choose_parent(locale)))?;
        let path = display_with_locale(&parent.path, locale).map_err(invalid)?;
        let token = nonce()?;
        self.inner
            .cloning
            .remember_parent(token.clone(), parent, locale)?;
        Ok(CloneDestination { token, path })
    }

    pub(crate) async fn clone_remote(
        &self,
        request: &CloneRepositoryRequest,
        mut report: impl FnMut(CloneProgress) + Send,
    ) -> Result<CloneOutcome, AppError> {
        let locale = request.locale;
        let url = validated_remote_url(&request.url, locale)?;
        let name = destination::folder_name(&request.folder_name, locale)?;
        let (lease, parent, mut cancelled) =
            self.inner
                .cloning
                .begin(&request.request_id, &request.destination_token, locale)?;
        let repository_id = identity("repo", &parent.path.join(name).join(".git"));
        let _write_lease = self.inner.write_coordinator.try_acquire(
            &repository_id,
            RepoWriteKind::CloneRepository,
            locale,
        )?;
        let _busy = self.track_write();
        let reader = self.inner.reader.with_locale(locale);
        report(phase(ClonePhase::Connecting));
        let install = async {
            parent.verify(locale)?;
            destination::require_absent(&parent.path.join(name), locale)?;
            check_init_target(&reader, &parent.path, locale).await?;
            parent.verify(locale)?;
            let temporary = tempfile::Builder::new()
                .prefix(STAGING_PREFIX)
                .tempdir_in(&parent.path)
                .map_err(|_| write_failed(locale))?;
            let stage =
                SelectedDirectory::capture(temporary.path()).map_err(|_| write_failed(locale))?;
            parent.verify(locale)?;
            let marker = format!("picket-clone-{}://", nonce()?);
            let download = process::clone_command(&stage.path, &reader, &url, &marker);
            process::run(download, &mut cancelled, &mut report)
                .await
                .map_err(|error| download_error(error, locale))?;
            if *cancelled.borrow() {
                return Ok(None);
            }
            report(phase(ClonePhase::CheckingOut));
            prepare_checkout(
                &reader,
                &stage.path.join("checkout"),
                &url,
                &mut cancelled,
                &mut report,
                locale,
            )
            .await?;
            check_init_target(&reader, &parent.path, locale).await?;
            lease.publish(|| destination::publish(&parent, &stage, name, locale))
        }
        .await;
        let published = match install {
            Ok(Some(published)) => published,
            Ok(None) => return Ok(CloneOutcome::Cancelled),
            Err(_) if *cancelled.borrow() => return Ok(CloneOutcome::Cancelled),
            Err(error) => return Err(error),
        };
        report(phase(ClonePhase::Opening));
        self.read_cloned(&published, locale).await
    }

    pub(crate) fn cancel_clone(&self, request_id: &str) -> Result<bool, AppError> {
        self.inner.cloning.cancel(request_id)
    }

    pub(crate) async fn reopen_clone(
        &self,
        request_id: &str,
        locale: LanguageKind,
    ) -> Result<CloneOutcome, AppError> {
        let published = self.inner.cloning.published(request_id, locale)?;
        if !published.is_current() {
            return Err(invalid(i18n::repository::clone_open_target_changed(locale)));
        }
        self.read_cloned(&published, locale).await
    }

    async fn read_cloned(
        &self,
        published: &PublishedClone,
        locale: LanguageKind,
    ) -> Result<CloneOutcome, AppError> {
        let path = display_with_locale(&published.path, locale).map_err(invalid)?;
        let snapshot = if published.is_current() {
            self.open_with_locale(&published.path, locale)
                .await
                .ok()
                .filter(|snapshot| {
                    published.is_current()
                        && snapshot.repository.id == identity("repo", &published.path.join(".git"))
                })
        } else {
            None
        };
        // A completed clone on disk must not turn a read error into a retry of the download.
        Ok(CloneOutcome::Cloned {
            path,
            snapshot: snapshot.map(Box::new),
        })
    }
}

async fn prepare_checkout(
    reader: &GitReader,
    root: &Path,
    url: &str,
    cancelled: &mut watch::Receiver<bool>,
    report: &mut (impl FnMut(CloneProgress) + Send),
    locale: LanguageKind,
) -> Result<(), AppError> {
    let failed = || {
        AppError::git(
            AppErrorCode::GitFailed,
            i18n::repository::clone_checkout_failed(locale),
        )
    };
    // Replace the one-use transport marker before publishing or handing the checkout to other Git operations.
    let saved = reader
        .write(
            root,
            &[
                "config",
                "--local",
                "--replace-all",
                "remote.origin.url",
                url,
            ],
        )
        .await
        .map_err(|_| failed())?;
    if !saved.success {
        return Err(failed());
    }
    let head = reader
        .run(root, &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])
        .await
        .map_err(|_| failed())?;
    if !head.success {
        let refs = reader
            .bytes(root, &["for-each-ref", "--count=1", "refs/remotes/origin"])
            .await
            .map_err(|_| failed())?;
        // An empty remote is valid; a nonempty one with a missing default branch is not an empty checkout.
        return if head.code == Some(1) && refs.is_empty() {
            Ok(())
        } else {
            Err(failed())
        };
    }
    let checkout_reader = reader.for_checkout(root).await.map_err(|_| failed())?;
    process::run(
        process::checkout_command(root, &checkout_reader),
        cancelled,
        report,
    )
    .await
    .map_err(|_| failed())
}

fn phase(phase: ClonePhase) -> CloneProgress {
    CloneProgress {
        phase,
        percent: None,
    }
}

fn download_error(error: CloneProcessError, locale: LanguageKind) -> AppError {
    let message = match error {
        CloneProcessError::TimedOut => i18n::repository::clone_timed_out(locale),
        CloneProcessError::Access => i18n::repository::clone_access_failed(locale),
        _ => i18n::repository::clone_download_failed(locale),
    };
    AppError::git(AppErrorCode::GitFailed, message).with_retryable(true)
}

#[cfg(test)]
mod tests;
