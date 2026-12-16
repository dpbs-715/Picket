//! A choice of existing Git remotes is scoped to the checkout and tip shown by
//! the host. A remote name alone does not identify a destination across restarts.
use super::{
    BoundRemotePush,
    binding::{matches_branch_tip, remote_addresses},
};
use crate::{
    i18n::{self, LanguageKind},
    repository::{
        RepositoryStore, Result, hash,
        runner::GitReader,
        types::{ReadTarget, WorktreeSnapshot},
    },
};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::Path};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UpstreamChoices {
    head: String,
    // Never persist or expose fetch or push addresses.
    remotes: BTreeMap<String, String>,
}

impl UpstreamChoices {
    pub(crate) fn names(&self) -> impl ExactSizeIterator<Item = &String> {
        self.remotes.keys()
    }

    pub(crate) fn head(&self) -> &str {
        &self.head
    }

    pub(crate) fn select(
        &self,
        name: &str,
        branch: &str,
        metadata_id: &str,
    ) -> Option<BoundRemotePush> {
        let (remote, digest) = self.remotes.get_key_value(name)?;
        Some(BoundRemotePush {
            remote_name: remote.clone(),
            address_hash: digest.clone(),
            branch: branch.into(),
            head: self.head.clone(),
            git_metadata_id: Some(metadata_id.into()),
        })
    }
}

// A configured push URL can legitimately differ from the fetch address.
async fn configured_destination(
    reader: &GitReader,
    root: &Path,
    name: &str,
) -> Option<(String, String)> {
    let (fetch, push) = remote_addresses(reader, root, name).await?;
    let digest = if fetch == push {
        hash(&push)
    } else {
        hash(format!("{fetch}\0{push}"))
    };
    Some((push, digest))
}

impl BoundRemotePush {
    pub(super) async fn configured_address(
        &self,
        reader: &GitReader,
        root: &Path,
    ) -> Option<String> {
        let (address, digest) = configured_destination(reader, root, &self.remote_name).await?;
        (digest == self.address_hash).then_some(address)
    }
}

impl RepositoryStore {
    pub(crate) async fn upstream_choices(
        &self,
        target: &ReadTarget,
        tree: &WorktreeSnapshot,
        remotes: &[String],
        locale: LanguageKind,
    ) -> Result<UpstreamChoices> {
        let _guard = self
            .lock_open_repository(&target.repository_id, locale)
            .await?;
        let (root, metadata_id) = self.worktree_checkout(target, locale).await?;
        let reader = self.inner.reader.with_locale(locale);
        let changed = || i18n::repository::remote_push_scope_changed(locale).to_owned();
        let head = tree.head.as_deref().ok_or_else(changed)?;
        if tree.worktree_id != target.worktree_id
            || tree.repository_id != target.repository_id
            || tree.git_metadata_id.as_ref() != Some(&metadata_id)
            || tree.detached
            || tree.read_error.is_some()
            || !matches_branch_tip(&reader, &root, &tree.branch, head).await
            || self
                .branch_upstream_spec(&root, &tree.branch)
                .await?
                .is_some()
        {
            return Err(changed());
        }
        let mut candidates = BTreeMap::new();
        for remote in remotes {
            if let Some((_, digest)) = configured_destination(&reader, &root, remote).await {
                candidates.insert(remote.clone(), digest);
            }
        }
        if candidates.is_empty() {
            return Err(i18n::repository::remote_list_unavailable(locale).into());
        }
        Ok(UpstreamChoices {
            head: head.into(),
            remotes: candidates,
        })
    }

    /// Check once before consuming the decision and again under the Git write gate.
    pub(crate) async fn verify_upstream_choice(
        &self,
        target: &ReadTarget,
        choice: &BoundRemotePush,
        locale: LanguageKind,
    ) -> Result<()> {
        self.resolve_upstream_choice(target, choice, locale)
            .await
            .map(drop)
    }

    pub(super) async fn resolve_upstream_choice(
        &self,
        target: &ReadTarget,
        choice: &BoundRemotePush,
        locale: LanguageKind,
    ) -> Result<String> {
        let (root, metadata_id) = self.worktree_checkout(target, locale).await?;
        let reader = self.inner.reader.with_locale(locale);
        if choice.git_metadata_id.as_ref() != Some(&metadata_id)
            || !matches_branch_tip(&reader, &root, &choice.branch, &choice.head).await
            || self
                .branch_upstream_spec(&root, &choice.branch)
                .await?
                .is_some()
        {
            return Err(i18n::repository::remote_push_scope_changed(locale).into());
        }
        choice
            .configured_address(&reader, &root)
            .await
            .ok_or_else(|| i18n::repository::remote_push_address_changed(locale).into())
    }
}
