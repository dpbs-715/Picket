//! Push or verify an explicitly confirmed first destination without resolving its Git alias twice.

use super::{
    BoundRemotePush, PushOutcome,
    binding::{FIRST_REMOTE, add_origin, matches_branch_tip},
    helpers::format_git_error_without_address,
    push::is_non_fast_forward,
};
use crate::{
    i18n::{self, LanguageKind},
    repository::{
        Registration, RepositoryStore, Result, hash,
        runner::{GitReader, PinnedAddress},
        types::{ReadTarget, RepositorySnapshot},
    },
};
use std::path::Path;

struct TrackingRef {
    name: String,
    previous: Option<String>,
}

impl RepositoryStore {
    /// Use the verified URL and OID, not a mutable Git alias or source ref.
    pub(super) async fn push_configured_locked(
        &self,
        root: &Path,
        target: &ReadTarget,
        choice: &BoundRemotePush,
        locale: LanguageKind,
    ) -> Result<PushOutcome> {
        let reader = self.inner.reader.with_locale(locale);
        let tracking = self.first_push_tracking(root, choice).await;
        let address = if choice.upstream_branch.is_some() {
            self.resolve_tracked_push(target, choice, locale).await?
        } else {
            self.resolve_upstream_choice(target, choice, locale).await?
        };
        let output = reader
            .push_at(
                root,
                PinnedAddress::Configured(&address),
                &choice.remote_name,
                &choice.branch_ref(),
                &choice.destination_ref(),
                &choice.head,
            )
            .await?;
        if !output.success {
            self.clear_remote_verified(&target.repository_id, &choice.remote_name);
            return Ok(PushOutcome::Failed {
                remote_branch: choice.display(),
                non_fast_forward: is_non_fast_forward(&output),
                reason: format_git_error_without_address(&output, Some(&address)),
                snapshot: self.read_repository_locked(root, locale).await?,
            });
        }
        self.record_first_push(target, root, choice, tracking, &choice.head, locale)
            .await;
        Ok(PushOutcome::Pushed {
            remote_branch: choice.display(),
            snapshot: self.read_repository_locked(root, locale).await.ok(),
        })
    }

    pub(super) async fn push_first_destination_locked(
        &self,
        registered: &Registration,
        root: &Path,
        target: &ReadTarget,
        approval: &BoundRemotePush,
        create_address: Option<&str>,
        locale: LanguageKind,
    ) -> Result<PushOutcome> {
        let reader = self.inner.reader.with_locale(locale);
        if !approval.matches_checkout(registered, target) {
            return Err(i18n::repository::repo_identity_changed_error(locale).into());
        }
        let mut bind_error = None;
        if let Some(address) = create_address
            && approval.remote_name == FIRST_REMOTE
            && hash(address) == approval.address_hash
            && self.list_remotes_unlocked(root).await?.is_empty()
        {
            bind_error = add_origin(&reader, root, &registered.common_dir, address, locale)
                .await
                .err();
        }
        let Some(address) = approval.address(&reader, root, locale).await else {
            self.clear_remote_verified(&target.repository_id, &approval.remote_name);
            return Ok(PushOutcome::DestinationNeedsConfirmation {
                reason: bind_error.map_or_else(
                    || i18n::repository::remote_push_address_changed(locale).into(),
                    |error| error.message,
                ),
                snapshot: self.read_repository_locked(root, locale).await.ok(),
            });
        };
        let tracking = self.first_push_tracking(root, approval).await;
        // Retry only after checking whether the previous upload already landed.
        let observed = if create_address.is_none() {
            self.remote_containing_tip(&reader, root, &address, approval, locale)
                .await?
        } else {
            None
        };
        let remote_tip = if let Some(tip) = observed {
            tip
        } else {
            self.registered_worktree_root(target, locale).await?;
            if !matches_branch_tip(&reader, root, &approval.branch, &approval.head).await {
                return Err(i18n::repository::remote_push_scope_changed(locale).into());
            }
            let output = reader
                .push_at(
                    root,
                    PinnedAddress::Confirmed(&address),
                    &approval.remote_name,
                    &approval.branch_ref(),
                    &approval.branch_ref(),
                    &approval.head,
                )
                .await?;
            if output.success {
                approval.head.clone()
            } else {
                let non_fast_forward = is_non_fast_forward(&output);
                let already_landed = if non_fast_forward {
                    self.remote_containing_tip(&reader, root, &address, approval, locale)
                        .await
                        .ok()
                        .flatten()
                } else {
                    None
                };
                if let Some(tip) = already_landed {
                    tip
                } else {
                    self.clear_remote_verified(&target.repository_id, &approval.remote_name);
                    return Ok(PushOutcome::Failed {
                        remote_branch: approval.display(),
                        non_fast_forward,
                        reason: format_git_error_without_address(&output, Some(&address)),
                        snapshot: self.read_repository_locked(root, locale).await?,
                    });
                }
            }
        };
        self.record_first_push(target, root, approval, tracking, &remote_tip, locale)
            .await;
        Ok(PushOutcome::Pushed {
            remote_branch: approval.display(),
            snapshot: self.read_repository_locked(root, locale).await.ok(),
        })
    }

    /// Verify the approved commit against the approved branch (not just its current tip).
    pub(crate) async fn verify_first_push(
        &self,
        target: &ReadTarget,
        approval: &BoundRemotePush,
        locale: LanguageKind,
    ) -> Result<Option<(String, Option<RepositorySnapshot>)>> {
        let _guard = self
            .lock_open_repository(&target.repository_id, locale)
            .await?;
        let (registered, root) = self.registered_worktree_root(target, locale).await?;
        let reader = self.inner.reader.with_locale(locale);
        if !approval.matches_checkout(&registered, target)
            || self.rebase_in_progress(&root).await?
            || self.other_git_op_in_progress(&root).await?.is_some()
            || !self.list_unmerged_files(&root).await?.is_empty()
        {
            return Ok(None);
        }
        let Some(address) = approval.address(&reader, &root, locale).await else {
            return Ok(None);
        };
        let tracking = self.first_push_tracking(&root, approval).await;
        // Verification can fetch objects and repair tracking, so keep the caller's
        // write lease and this repository gate for the entire check.
        let _write_guard = self.track_write();
        let Some(remote_tip) = self
            .remote_containing_tip(&reader, &root, &address, approval, locale)
            .await?
        else {
            return Ok(None);
        };
        self.registered_worktree_root(target, locale).await?;
        self.record_first_push(target, &root, approval, tracking, &remote_tip, locale)
            .await;
        Ok(Some((
            approval.display(),
            self.read_repository_locked(&root, locale).await.ok(),
        )))
    }

    async fn first_push_tracking(
        &self,
        root: &Path,
        approval: &BoundRemotePush,
    ) -> Option<TrackingRef> {
        let name = self.first_push_tracking_name(root, approval).await?;
        let previous = self.ref_oid(root, &name).await;
        Some(TrackingRef { name, previous })
    }

    async fn first_push_tracking_name(
        &self,
        root: &Path,
        approval: &BoundRemotePush,
    ) -> Option<String> {
        let reader = &self.inner.reader;
        let key = format!("remote.{}.fetch", approval.remote_name);
        let mappings = reader
            .text(root, &["config", "--null", "--get-all", &key])
            .await
            .ok()?;
        let tracking = tracking_destination(&approval.destination_ref(), &mappings)?;
        // Respect custom tracking namespaces, but never treat a local branch,
        // tag, symbolic ref, or Git's special refs as a tracking record to write.
        let namespace = tracking.strip_prefix("refs/")?.split_once('/')?.0;
        if matches!(
            namespace,
            "heads" | "tags" | "replace" | "notes" | "bisect" | "worktree" | "rewritten"
        ) || !reader
            .run(root, &["check-ref-format", &tracking])
            .await
            .ok()?
            .success
            || reader
                .run(root, &["symbolic-ref", "--quiet", &tracking])
                .await
                .ok()?
                .code
                != Some(1)
        {
            return None;
        }
        Some(tracking)
    }

    async fn record_first_push(
        &self,
        target: &ReadTarget,
        root: &Path,
        approval: &BoundRemotePush,
        tracking: Option<TrackingRef>,
        remote_tip: &str,
        locale: LanguageKind,
    ) {
        let reader = self.inner.reader.with_locale(locale);
        self.clear_remote_verified(&target.repository_id, &approval.remote_name);
        if self.registered_worktree_root(target, locale).await.is_err()
            || approval.configured_address(&reader, root).await.is_none()
        {
            return;
        }
        let Some(tracking) = tracking else { return };
        if self
            .first_push_tracking_name(root, approval)
            .await
            .as_deref()
            != Some(&tracking.name)
        {
            return;
        }
        // Don't overwrite a tracking ref changed by a concurrent fetch.
        let previous = tracking
            .previous
            .unwrap_or_else(|| "0".repeat(remote_tip.len()));
        if previous != remote_tip
            && !reader
                .write(
                    root,
                    &[
                        "update-ref",
                        "--no-deref",
                        &tracking.name,
                        remote_tip,
                        &previous,
                    ],
                )
                .await
                .is_ok_and(|output| output.success)
        {
            return;
        }
        if self.ref_oid(root, &tracking.name).await.as_deref() != Some(remote_tip) {
            return;
        }
        self.mark_remote_verified(&target.repository_id, &approval.remote_name);
        if approval.upstream_branch.is_none()
            && matches_branch_tip(&reader, root, &approval.branch, &approval.head).await
            && matches!(
                self.branch_upstream_spec(root, &approval.branch).await,
                Ok(None)
            )
        {
            // Git resolves the owning remote and merge branch from the actual ref.
            let _ = reader
                .write(
                    root,
                    &[
                        "branch",
                        "--set-upstream-to",
                        &tracking.name,
                        "--",
                        &approval.branch,
                    ],
                )
                .await;
        }
    }

    async fn remote_containing_tip(
        &self,
        reader: &GitReader,
        root: &Path,
        address: &str,
        approval: &BoundRemotePush,
        locale: LanguageKind,
    ) -> Result<Option<String>> {
        let branch = approval.branch_ref();
        let mut tip =
            remote_branch_tip(reader, root, address, &branch, approval.head.len(), locale).await?;
        if let Some(oid) = &tip
            && oid != &approval.head
            && self.ref_oid(root, oid).await.is_none()
        {
            // Get the branch's objects but don't touch FETCH_HEAD, tags, or configured refmaps.
            let output = reader
                .remote_at(
                    root,
                    address,
                    &[
                        "fetch",
                        "--no-write-fetch-head",
                        "--no-auto-maintenance",
                        "--no-tags",
                        "--no-recurse-submodules",
                        "--refmap=",
                    ],
                    &[&branch],
                )
                .await?;
            if !output.success {
                return Err(i18n::repository::remote_first_push_verify_failed(locale).into());
            }
            tip = remote_branch_tip(reader, root, address, &branch, approval.head.len(), locale)
                .await?;
        }
        let Some(tip) = tip else { return Ok(None) };
        if tip == approval.head {
            return Ok(Some(tip));
        }
        if self.git_marker_exists(root, "info/grafts").await? {
            return Err(i18n::repository::remote_first_push_verify_failed(locale).into());
        }
        let ancestry = reader
            .run(
                root,
                &[
                    "--no-replace-objects",
                    "merge-base",
                    "--is-ancestor",
                    &approval.head,
                    &tip,
                ],
            )
            .await?;
        match ancestry.code {
            Some(0) => Ok(Some(tip)),
            Some(1) => Ok(None),
            _ => Err(i18n::repository::remote_first_push_verify_failed(locale).into()),
        }
    }
}

async fn remote_branch_tip(
    reader: &GitReader,
    root: &Path,
    address: &str,
    branch: &str,
    oid_len: usize,
    locale: LanguageKind,
) -> Result<Option<String>> {
    let output = reader
        .remote_at(
            root,
            address,
            &["ls-remote", "--refs", "--exit-code"],
            &[branch],
        )
        .await?;
    if output.code == Some(2) {
        return Ok(None);
    }
    let invalid = || i18n::repository::remote_first_push_verify_failed(locale).to_owned();
    let text = std::str::from_utf8(&output.bytes).map_err(|_| invalid())?;
    let (oid, reference) = text.split_once('\t').ok_or_else(invalid)?;
    if output.success
        && reference.strip_suffix('\n') == Some(branch)
        && oid.len() == oid_len
        && oid.bytes().all(|byte| byte.is_ascii_hexdigit())
    {
        Ok(Some(oid.into()))
    } else {
        Err(invalid())
    }
}

/// Resolve the one explicit branch against its configured fetch refspecs. Skip
/// exclusions and ambiguous destinations rather than inventing a tracking ref.
pub(in crate::repository) fn tracking_destination(branch: &str, mappings: &str) -> Option<String> {
    fn substitute<'a>(pattern: &str, branch: &'a str) -> Option<&'a str> {
        match pattern.split_once('*') {
            Some((prefix, suffix)) => branch.strip_prefix(prefix)?.strip_suffix(suffix),
            None => (branch == pattern).then_some(""),
        }
    }
    let mut matched = None;
    for mapping in mappings.split_terminator('\0') {
        if let Some(negative) = mapping.strip_prefix('^') {
            if substitute(negative, branch).is_some() {
                return None;
            }
            continue;
        }
        let Some((source, dest)) = mapping.trim_start_matches('+').split_once(':') else {
            continue;
        };
        let Some(substitution) = substitute(source, branch) else {
            continue;
        };
        if source.contains('*') != dest.contains('*') || dest.matches('*').count() > 1 {
            return None;
        }
        let dest = dest.replace('*', substitution);
        if matched.as_ref().is_some_and(|existing| existing != &dest) {
            return None;
        }
        matched = Some(dest);
    }
    matched
}

impl BoundRemotePush {
    fn matches_checkout(&self, registered: &Registration, target: &ReadTarget) -> bool {
        self.git_metadata_id
            .as_deref()
            .is_some_and(|id| registered.metadata_id_for(&target.worktree_id) == Some(id))
    }

    fn destination_branch(&self) -> &str {
        self.upstream_branch.as_deref().unwrap_or(&self.branch)
    }

    fn destination_ref(&self) -> String {
        format!("refs/heads/{}", self.destination_branch())
    }

    pub(crate) fn display(&self) -> String {
        format!("{}/{}", self.remote_name, self.destination_branch())
    }

    fn branch_ref(&self) -> String {
        format!("refs/heads/{}", self.branch)
    }
}

#[cfg(test)]
#[path = "first_push_tests.rs"]
mod tests;
