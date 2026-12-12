//! Application-level boot and reconnect. Domain stores own their data; the
//! workbench joins their public projections without reading provider secrets.
use super::{
    WorkbenchPersistence,
    types::{WorkbenchRepositoryBatch, WorkbenchRestoreReply},
};
use crate::{
    actions::CustomActionCoordinator,
    i18n::LanguageKind,
    models::store::ModelStore,
    repository::{RepositoryStore, editor::EditorLauncher},
};
use std::path::Path;

pub(crate) struct WorkbenchBootstrap<'a> {
    pub persistence: &'a WorkbenchPersistence,
    pub repositories: &'a RepositoryStore,
    pub actions: &'a CustomActionCoordinator,
}

impl WorkbenchBootstrap<'_> {
    pub async fn connect(
        &self,
        dir: &Path,
        launcher: &EditorLauncher,
        models: &ModelStore,
        attach: impl FnOnce(&WorkbenchRestoreReply) -> Result<(), String>,
    ) -> Result<WorkbenchRestoreReply, String> {
        let mut restored = self.persistence.restore(dir, self.repositories).await?;
        // Subscribe first so a task finishing during reconnection is never missed.
        attach(&restored)?;
        let installed = launcher.detect_installed_editors();
        if let Some(first) = installed.first() {
            if !installed.contains(&restored.editor) {
                restored.editor = *first;
            }
            for setting in &mut restored.repository_settings {
                if !installed.contains(&setting.editor) {
                    setting.editor = *first;
                }
            }
        }
        restored.installed_editors = Some(installed);
        let catalog = models.restore_with_locale(dir, restored.locale).await?;
        restored.connections = Some(catalog.connections);
        restored.models = Some(catalog.models);
        restored.active_model_id = Some(catalog.active_model_id);
        let (sessions, warning) = self
            .actions
            .restore_all_sessions_async(
                dir,
                self.repositories,
                &restored.snapshots,
                restored.locale,
            )
            .await?;
        // Completed history for deferred checkouts stays in Rust until its live
        // repository and metadata identity are available.
        restored.action_sessions = Some(
            sessions
                .into_iter()
                .filter(|session| {
                    restored.snapshots.iter().any(|repo| {
                        repo.repository.id == session.repository_id
                            && repo
                                .worktrees
                                .iter()
                                .any(|tree| tree.worktree_id == session.worktree_id)
                    })
                })
                .collect(),
        );
        let warnings: Vec<_> = [restored.warning, catalog.warning, warning]
            .into_iter()
            .flatten()
            .collect();
        restored.warning = (!warnings.is_empty()).then(|| warnings.join("\n"));
        Ok(restored)
    }

    pub async fn finish(
        &self,
        writer_id: u32,
        locale: LanguageKind,
    ) -> Result<WorkbenchRepositoryBatch, String> {
        let mut batch = self
            .persistence
            .finish_restore(self.repositories, writer_id, locale)
            .await?;
        batch.action_sessions = self.actions.connected_sessions(&batch.snapshots, locale)?;
        Ok(batch)
    }
}
