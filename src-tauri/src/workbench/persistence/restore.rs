//! Cold start reads the selected checkout and any repositories required for
//! session recovery first. A window reconnect reuses the already validated registry.
use super::{
    STORAGE_FILE, STORAGE_VERSION, StoredRepository, StoredWorkbenchFile, WorkbenchPersistence,
    WorkbenchWriter, empty_restore_reply, parse_workbench_bytes, sanitize_navigation_usage,
    sanitize_repository_settings,
};
use crate::{
    actions::session_store,
    i18n::{self, LanguageKind},
    repository::RepositoryStore,
    storage,
    workbench::types::{WorkbenchRepositoryBatch, WorkbenchRestoreReply},
};
use std::{collections::HashSet, fs, path::Path};
use tokio::task::JoinSet;

// Each repository scan runs several Git subprocesses. Limit fan-out across repositories;
// worktrees sharing a Git common directory remain protected by the same repository gate.
const MAX_PARALLEL_RESTORES: usize = 3;

async fn open_repositories(
    store: &RepositoryStore,
    repositories: Vec<StoredRepository>,
    locale: LanguageKind,
) -> usize {
    let mut tasks = JoinSet::new();
    let mut pending = repositories.into_iter();
    let mut skipped = 0;
    loop {
        while tasks.len() < MAX_PARALLEL_RESTORES {
            let Some(repo) = pending.next() else { break };
            let store = store.clone();
            tasks.spawn(async move {
                store
                    .restore_reserved(&repo.repository_id, Path::new(&repo.root_path), locale)
                    .await
            });
        }
        let Some(result) = tasks.join_next().await else {
            break;
        };
        if !matches!(result, Ok(Ok(()))) {
            skipped += 1;
        }
    }
    skipped
}

fn warning(locale: LanguageKind, count: usize) -> Option<String> {
    (count > 0).then(|| i18n::repository::persistence_unavailable_repos_warning(locale, count))
}

impl WorkbenchWriter {
    async fn start(
        &mut self,
        storage_dir: &Path,
        store: &RepositoryStore,
        saved: &StoredWorkbenchFile,
    ) -> Result<usize, String> {
        let keep = saved
            .local_keep
            .iter()
            .map(|entry| (entry.common_dir.clone(), entry.paths.clone()))
            .collect::<Vec<_>>();
        store.import_persisted_local_keep(&keep)?;
        store.reserve_open_order(
            saved
                .repositories
                .iter()
                .map(|repo| repo.repository_id.clone()),
        )?;
        let active = saved
            .active_worktree_id
            .as_ref()
            .and_then(|id| saved.worktrees.iter().find(|tree| &tree.worktree_id == id));
        let preferred = active.map(|tree| &tree.repository_id);
        let mut pending = saved.repositories.clone();
        let mut skipped = 0;
        // If the last checkout went offline, fall back to the first accessible saved root.
        let mut index = pending
            .iter()
            .position(|repo| Some(&repo.repository_id) == preferred)
            .unwrap_or_default();
        while !pending.is_empty() {
            let repo = pending.remove(index);
            if store
                .restore_reserved(
                    &repo.repository_id,
                    Path::new(&repo.root_path),
                    saved.locale,
                )
                .await
                .is_ok()
            {
                break;
            }
            skipped += 1;
            index = 0;
        }
        if !pending.is_empty() {
            // Never reconcile an unfinished write against an incomplete set of live trees.
            let required = session_store::repositories_needing_recovery(storage_dir).await?;
            let (urgent, deferred) = pending
                .into_iter()
                .partition(|repo| required.contains(&repo.repository_id));
            skipped += open_repositories(store, urgent, saved.locale).await;
            self.deferred = deferred;
        }
        Ok(skipped)
    }
}

impl WorkbenchPersistence {
    pub async fn restore(
        &self,
        storage_dir: &Path,
        store: &RepositoryStore,
    ) -> Result<WorkbenchRestoreReply, String> {
        let mut writer = self.writer.lock().await;
        let path = storage_dir.join(STORAGE_FILE);
        let saved = storage::run_blocking_locked(path.clone(), move || {
            // Missing, unreadable and incompatible documents have different recovery behavior.
            match fs::read(&path) {
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(Ok(None)),
                Err(_) => Ok(Err(i18n::repository::persistence_unreadable_warning(
                    LanguageKind::En,
                ))),
                Ok(bytes) => Ok(parse_workbench_bytes(&bytes).map(Some).ok_or_else(|| {
                    storage::backup_corrupt_copy(&path, &bytes);
                    i18n::repository::persistence_incompatible_warning(LanguageKind::En)
                })),
            }
        })
        .await?;
        let mut reply = match saved {
            Ok(Some(saved)) => {
                let skipped = if writer.id == 0 {
                    writer.start(storage_dir, store, &saved).await?
                } else {
                    0
                };
                project_saved(saved, store, skipped)
            }
            Ok(None) => empty_restore_reply(None),
            Err(problem) => empty_restore_reply(Some(problem.into())),
        };
        // Read and rotate under the same lock as saves, so an old window cannot overtake the snapshot.
        writer.id = writer
            .id
            .checked_add(1)
            .ok_or("Too many workbench connections")?;
        writer.revision = 0;
        reply.writer_id = writer.id;
        if reply.snapshots.is_empty() {
            reply.snapshots = store.cached_snapshots_in_order();
        }
        if writer.deferred.is_empty() {
            reply.repository_order.clear();
        }
        Ok(reply)
    }

    pub(crate) async fn finish_restore(
        &self,
        store: &RepositoryStore,
        writer_id: u32,
        locale: LanguageKind,
    ) -> Result<WorkbenchRepositoryBatch, String> {
        // Do not block autosave, Local Keep, window replacement or removal on background Git reads.
        let _batch = self.restore_gate.lock().await;
        let pending = {
            let writer = self.writer.lock().await;
            writer.ensure_current(writer_id)?;
            writer.deferred.clone()
        };
        let skipped = open_repositories(store, pending, locale).await;
        let mut writer = self.writer.lock().await;
        writer.ensure_current(writer_id)?;
        let ids: HashSet<_> = writer
            .deferred
            .drain(..)
            .map(|repo| repo.repository_id)
            .collect();
        let snapshots = store
            .cached_snapshots_in_order()
            .into_iter()
            .filter(|repo| ids.contains(&repo.repository.id))
            .collect();
        Ok(WorkbenchRepositoryBatch {
            writer_id,
            snapshots,
            action_sessions: vec![],
            warning: warning(locale, skipped),
        })
    }
}

fn project_saved(
    saved: StoredWorkbenchFile,
    store: &RepositoryStore,
    skipped: usize,
) -> WorkbenchRestoreReply {
    let snapshots = store.cached_snapshots_in_order();
    let mut settings = sanitize_repository_settings(saved.repository_settings);
    for setting in &mut settings {
        if let Some(snap) = snapshots
            .iter()
            .find(|snap| snap.repository.id == setting.repository_id)
        {
            setting.local_keep_paths = snap.repository.local_keep_paths.clone();
        } else if let Some(paths) = store.offline_local_keep_for_repo_id(&setting.repository_id) {
            setting.local_keep_paths = paths;
        }
    }
    let navigation_usage =
        sanitize_navigation_usage(saved.navigation_usage, &saved.repositories, &settings);
    WorkbenchRestoreReply {
        writer_id: 0,
        protocol_version: STORAGE_VERSION,
        locale: saved.locale,
        theme: saved.theme,
        liquid_glass: None,
        action_approval_mode: saved.action_approval_mode,
        editor: saved.editor,
        default_commit_language: saved.default_commit_language,
        repository_settings: settings,
        window_preferences: saved.window_preferences,
        installed_editors: None,
        navigation_usage,
        active_worktree_id: saved.active_worktree_id,
        empty_prompt: saved.empty_prompt,
        worktrees: saved.worktrees,
        repository_order: saved
            .repositories
            .into_iter()
            .map(|repo| repo.repository_id)
            .collect(),
        snapshots,
        connections: None,
        models: None,
        active_model_id: None,
        action_sessions: None,
        warning: warning(saved.locale, skipped),
    }
}
