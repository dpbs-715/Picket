//! User-authorized first remote configuration. Only the push path can send commits.

use super::helpers::validate_remote_name;
use crate::{
    error::{AppError, AppErrorCode},
    i18n::{self, LanguageKind},
    repo_lock::RepoWriteKind,
    repository::{
        RepositoryStore, hash,
        runner::GitReader,
        types::{ReadTarget, RepositorySnapshot},
    },
};
use serde::{Deserialize, Serialize};
use std::{fs, path::Path};
use tauri::Url;

pub(super) const FIRST_REMOTE: &str = "origin";

fn first_remote_name() -> String {
    FIRST_REMOTE.into()
}

/// Persists the approved destination identity, not a second copy of the URL.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct BoundRemotePush {
    #[serde(default = "first_remote_name")]
    pub(super) remote_name: String,
    pub(super) address_hash: String,
    pub(super) branch: String,
    // Set only for an existing upstream. Its branch need not have the same
    // name as the local branch, and a retry must not configure a new upstream.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) upstream_branch: Option<String>,
    pub(super) head: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) git_metadata_id: Option<String>,
}

pub(crate) struct FirstPushApproval {
    pub binding: BoundRemotePush,
    /// Supplied only on explicit confirmation, never from a saved session.
    pub create_address: Option<String>,
}

impl RepositoryStore {
    /// Bind an in-flight operation to a single configured fetch/push destination, never its raw URL.
    pub(crate) async fn remote_address_hash(
        &self,
        target: &ReadTarget,
        remote: &str,
        locale: LanguageKind,
    ) -> Option<String> {
        let (_, root) = self.registered_worktree_root(target, locale).await.ok()?;
        current_remote_address(&self.inner.reader, &root, remote)
            .await
            .filter(|url| !url.is_empty())
            .map(hash)
    }

    pub(crate) async fn bind_repository_remote(
        &self,
        target: &ReadTarget,
        git_metadata_id: &str,
        raw_url: &str,
        locale: LanguageKind,
    ) -> Result<Option<RepositorySnapshot>, AppError> {
        let url = validated_url(raw_url, locale)?;
        let _lease = self.inner.write_coordinator.try_acquire(
            &target.repository_id,
            RepoWriteKind::BindRemote,
            locale,
        )?;
        let _guard = self
            .lock_open_repository(&target.repository_id, locale)
            .await
            .map_err(invalid_target)?;
        let (registered, root) = self
            .registered_worktree_root(target, locale)
            .await
            .map_err(invalid_target)?;
        if registered.metadata_id_for(&target.worktree_id) != Some(git_metadata_id) {
            return Err(invalid_target(
                i18n::repository::repo_identity_changed_error(locale),
            ));
        }
        if !self
            .configured_remotes_for_binding(&root, locale)
            .await?
            .is_empty()
        {
            return Err(invalid_target(i18n::repository::remote_already_configured(
                locale,
            )));
        }
        let _write_guard = self.track_write();
        let reader = self.inner.reader.with_locale(locale);
        add_origin(&reader, &root, &registered.common_dir, &url, locale).await?;
        // The configuration write already succeeded. A missing snapshot must not
        // turn this acknowledgement into an invitation to write again.
        Ok(self
            .read_repository_locked(&root, locale)
            .await
            .ok()
            .filter(|snapshot| {
                snapshot.repository.id == target.repository_id
                    && snapshot.repository.has_remotes == Some(true)
                    && snapshot.worktrees.iter().any(|tree| {
                        tree.worktree_id == target.worktree_id
                            && tree.git_metadata_id.as_deref() == Some(git_metadata_id)
                    })
            }))
    }

    /// Resolve a user's exact address, without writing config or opening a connection.
    /// A remote added since the decision was shown can be confirmed, but never replaced.
    pub(crate) async fn prepare_first_push(
        &self,
        target: &ReadTarget,
        raw_url: &str,
        branch: &str,
        head: &str,
        expected_metadata_id: Option<&str>,
        locale: LanguageKind,
    ) -> Result<FirstPushApproval, AppError> {
        let address = validated_url(raw_url, locale)?;
        let _guard = self
            .lock_open_repository(&target.repository_id, locale)
            .await
            .map_err(invalid_target)?;
        let (root, git_metadata_id) = self
            .worktree_checkout(target, locale)
            .await
            .map_err(invalid_target)?;
        if expected_metadata_id != Some(git_metadata_id.as_str()) {
            return Err(invalid_target(
                i18n::repository::repo_identity_changed_error(locale),
            ));
        }
        let reader = self.inner.reader.with_locale(locale);
        if !matches_branch_tip(&reader, &root, branch, head).await {
            return Err(invalid_target(i18n::repository::remote_push_scope_changed(
                locale,
            )));
        }
        let remotes = self.configured_remotes_for_binding(&root, locale).await?;
        let (remote_name, create_address) = if remotes.is_empty() {
            (first_remote_name(), Some(address.clone()))
        } else {
            let mismatch =
                || invalid_target(i18n::repository::remote_confirm_existing_address(locale));
            let mut matching = None;
            for remote in remotes {
                if current_remote_address(&reader, &root, &remote)
                    .await
                    .as_deref()
                    != Some(address.as_str())
                {
                    continue;
                }
                if matching.replace(remote).is_some() {
                    return Err(mismatch());
                }
            }
            (matching.ok_or_else(mismatch)?, None)
        };
        Ok(FirstPushApproval {
            binding: BoundRemotePush {
                remote_name,
                address_hash: hash(address),
                branch: branch.into(),
                upstream_branch: None,
                head: head.into(),
                git_metadata_id: Some(git_metadata_id),
            },
            create_address,
        })
    }

    async fn configured_remotes_for_binding(
        &self,
        root: &Path,
        locale: LanguageKind,
    ) -> Result<Vec<String>, AppError> {
        self.list_remotes_unlocked(root)
            .await
            .map_err(|_| invalid_target(i18n::repository::remote_list_unavailable(locale)))
    }
}

pub(super) async fn add_origin(
    reader: &GitReader,
    root: &Path,
    common_dir: &Path,
    url: &str,
    locale: LanguageKind,
) -> Result<(), AppError> {
    let failed = || {
        AppError::git(
            AppErrorCode::GitFailed,
            i18n::repository::remote_bind_failed(locale),
        )
    };
    if !fs::symlink_metadata(common_dir.join("config")).is_ok_and(|metadata| metadata.is_file()) {
        return Err(failed());
    }
    // No fetch or upstream change. Git's config lock and duplicate-name check
    // also protect an origin created outside the app.
    let output = reader
        .write(root, &["remote", "add", "--", FIRST_REMOTE, url])
        .await
        .map_err(|_| failed())?;
    if !output.success {
        return Err(failed());
    }
    Ok(())
}

/// Resolve each direction exactly once. A choice of one remote must not upload
/// to multiple push URLs, even when the fetch address is unambiguous.
pub(super) async fn remote_addresses(
    reader: &GitReader,
    root: &Path,
    name: &str,
) -> Option<(String, String)> {
    validate_remote_name(name).ok()?;
    let push_url = reader
        .text(root, &["remote", "get-url", "--push", "--all", name])
        .await
        .ok()?;
    let fetch_url = reader
        .text(root, &["remote", "get-url", "--all", name])
        .await
        .ok()?;
    if [&fetch_url, &push_url]
        .iter()
        .any(|url| url.is_empty() || url.contains(['\n', '\r']))
    {
        return None;
    }
    Some((fetch_url, push_url))
}

async fn current_remote_address(reader: &GitReader, root: &Path, name: &str) -> Option<String> {
    let (fetch_url, push_url) = remote_addresses(reader, root, name).await?;
    (push_url == fetch_url).then_some(push_url)
}

impl BoundRemotePush {
    pub(crate) fn matches_tip(&self, branch: &str, head: &str) -> bool {
        self.branch == branch && self.head == head
    }

    pub(super) async fn address(
        &self,
        reader: &GitReader,
        root: &Path,
        locale: LanguageKind,
    ) -> Option<String> {
        let address = current_remote_address(reader, root, &self.remote_name).await?;
        if hash(&address) != self.address_hash {
            return None;
        }
        validated_url(&address, locale).ok()
    }
}

pub(super) async fn matches_branch_tip(
    reader: &GitReader,
    root: &Path,
    branch: &str,
    head: &str,
) -> bool {
    reader
        .text(root, &["symbolic-ref", "--quiet", "HEAD"])
        .await
        .is_ok_and(|value| value == format!("refs/heads/{branch}"))
        && reader
            .text(root, &["rev-parse", "--verify", "HEAD"])
            .await
            .is_ok_and(|value| value == head)
}

fn invalid_target(message: impl Into<String>) -> AppError {
    AppError::repository(AppErrorCode::RepoInvalidTarget, message)
}

fn valid_ssh_part(part: &str) -> bool {
    !part.is_empty()
        && !part.starts_with('-')
        && part
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

pub(in crate::repository) fn validated_url(
    raw: &str,
    locale: LanguageKind,
) -> Result<String, AppError> {
    let value = raw.trim();
    let invalid = || invalid_target(i18n::repository::remote_invalid_binding_url(locale));
    if value.is_empty()
        || value.len() > 2048
        || value.contains(['\\', '?', '#'])
        || value
            .chars()
            .any(|ch| ch.is_control() || ch.is_whitespace())
    {
        return Err(invalid());
    }
    if let Some((_, rest)) = value.split_once("://") {
        let url = Url::parse(value).map_err(|_| invalid())?;
        let authority = rest.split('/').next().unwrap_or_default();
        let host = url.host_str().ok_or_else(invalid)?;
        if authority.is_empty()
            || host.starts_with('-')
            || url.path().trim_matches('/').is_empty()
            || url.password().is_some()
            || match url.scheme() {
                "https" => authority.contains('@'),
                "ssh" => !url.username().is_empty() && !valid_ssh_part(url.username()),
                _ => true,
            }
        {
            return Err(invalid());
        }
    } else {
        // Git's SCP-style SSH syntax (e.g. git@example.com:team/project.git).
        let (authority, path) = value.split_once(':').ok_or_else(invalid)?;
        let valid_authority = authority.split_once('@').map_or_else(
            || valid_ssh_part(authority),
            |(user, host)| valid_ssh_part(user) && valid_ssh_part(host),
        );
        if !valid_authority || path.trim_matches('/').is_empty() || path.starts_with(':') {
            return Err(invalid());
        }
    }
    Ok(value.to_owned())
}

#[cfg(test)]
#[path = "binding_tests.rs"]
mod tests;
