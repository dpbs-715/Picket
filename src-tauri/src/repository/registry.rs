//! Registry operations used by workbench restore and removal. A reserved position
//! is not a registration: Git commands can only resolve validated, open worktrees.
use super::{RepositoryStore, Result};
use crate::i18n::LanguageKind;
use std::{collections::HashSet, path::Path};

impl RepositoryStore {
    pub(crate) fn registered_worktrees(&self, repository_id: &str) -> Result<HashSet<String>> {
        let registry = self
            .inner
            .repositories
            .lock()
            .map_err(|_| "Repository registry is unavailable")?;
        let registered = registry
            .get(repository_id)
            .ok_or("Repository is not registered")?;
        Ok(registered.paths.keys().cloned().collect())
    }

    /// The caller holds the repository gate across both the disk write and removal.
    pub(crate) fn unregister_locked(&self, repository_id: &str) -> Result<()> {
        let mut order = self
            .inner
            .opened_order
            .lock()
            .map_err(|_| "Repository order registry is unavailable")?;
        let mut repositories = self
            .inner
            .repositories
            .lock()
            .map_err(|_| "Repository registry is unavailable")?;
        repositories.remove(repository_id);
        order.retain(|id| id != repository_id);
        Ok(())
    }

    pub(crate) fn reserve_open_order(&self, ids: impl Iterator<Item = String>) -> Result<()> {
        let mut order = self
            .inner
            .opened_order
            .lock()
            .map_err(|_| "Repository order registry is unavailable")?;
        for id in ids {
            if !order.contains(&id) {
                order.push(id);
            }
        }
        Ok(())
    }

    pub(crate) async fn restore_reserved(
        &self,
        id: &str,
        root: &Path,
        locale: LanguageKind,
    ) -> Result<()> {
        let _guard = self.repository_gate(id)?.lock_owned().await;
        // A manual open wins. If the user also removed it, the reservation is gone.
        if !self
            .inner
            .opened_order
            .lock()
            .map_err(|_| "Repository order registry is unavailable")?
            .iter()
            .any(|entry| entry == id)
            || self
                .inner
                .repositories
                .lock()
                .map_err(|_| "Repository registry is unavailable")?
                .contains_key(id)
        {
            return Ok(());
        }
        let root = std::fs::canonicalize(root).map_err(|_| "Worktree directory is inaccessible")?;
        let metadata = self.checkout_metadata(&root, locale).await?;
        if super::identity("repo", &metadata.common) != id {
            return Err("The saved repository no longer matches this checkout".into());
        }
        self.read_reserved_repository(&root, locale, id)
            .await
            .map(|_| ())
    }
}
