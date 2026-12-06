use super::{STORAGE_FILE, WorkbenchPersistence, parse_workbench_bytes};
use crate::{
    error::{AppError, AppErrorCode},
    i18n::{self, LanguageKind},
    repository::RepositoryStore,
    storage,
};
use std::{collections::HashSet, fs, path::Path};

impl WorkbenchPersistence {
    pub(crate) async fn remove_opened_repository(
        &self,
        storage_dir: &Path,
        store: &RepositoryStore,
        repository_id: &str,
        locale: LanguageKind,
        confirm_idle: impl FnOnce() -> Result<(), AppError>,
    ) -> Result<(), AppError> {
        // Like startup restore, take the save lock before the repository lock. Neither a save nor a
        // refresh may re-register this repository between forgetting it on disk and closing it.
        let _save_guard = self.last_revision.lock().await;
        let _registration_guard = store
            .lock_open_repository(repository_id, locale)
            .await
            .map_err(|msg| AppError::repository(AppErrorCode::RepoInvalidTarget, msg))?;
        let worktree_ids: HashSet<String> = store
            .inner
            .repositories
            .lock()
            .map_err(|_| AppError::internal("Repository registry is unavailable"))?
            .get(repository_id)
            .ok_or_else(|| {
                AppError::repository(
                    AppErrorCode::RepoInvalidTarget,
                    i18n::repository::repo_not_opened_error(locale),
                )
            })?
            .paths
            .keys()
            .cloned()
            .collect();
        confirm_idle()?;

        let storage_dir = storage_dir.to_owned();
        let file_path = storage_dir.join(STORAGE_FILE);
        let removed_id = repository_id.to_owned();
        storage::run_blocking_locked(file_path.clone(), move || {
            let bytes = match fs::read(&file_path) {
                Ok(bytes) => bytes,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
                Err(error) => return Err(error.to_string()),
            };
            let mut stored = parse_workbench_bytes(&bytes).ok_or_else(|| {
                i18n::repository::remove_saved_state_unreadable(locale).to_owned()
            })?;
            stored
                .repositories
                .retain(|repo| repo.repository_id != removed_id);
            stored
                .navigation_usage
                .retain(|entry| entry.repository_id != removed_id);
            if stored.active_worktree_id.as_ref().is_some_and(|id| {
                worktree_ids.contains(id)
                    || stored
                        .worktrees
                        .iter()
                        .any(|tree| &tree.worktree_id == id && tree.repository_id == removed_id)
            }) {
                stored.active_worktree_id = None;
            }
            storage::write_json_atomic(&storage_dir, &file_path, &stored, false)
        })
        .await
        .map_err(AppError::storage)?;

        let mut order = store
            .inner
            .opened_order
            .lock()
            .map_err(|_| AppError::internal("Repository order registry is unavailable"))?;
        let mut repositories = store
            .inner
            .repositories
            .lock()
            .map_err(|_| AppError::internal("Repository registry is unavailable"))?;
        repositories.remove(repository_id);
        order.retain(|id| id != repository_id);
        Ok(())
    }
}
