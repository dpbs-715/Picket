//! Repository switcher commands that never modify the working directory or Git state.

use super::picket_data_dir;
use crate::{
    actions::CustomActionCoordinator,
    error::{AppError, AppErrorCode},
    i18n::repository as copy,
    repo_lock::{RepoWriteCoordinator, RepoWriteKind},
    repository::{
        RepositoryStore,
        persistence::WorkbenchPersistence,
        types::{OpenRepositoryInFinderRequest, RemoveRepositoryRequest},
    },
    runner::RunProcessManager,
    tray::TrayCoordinator,
};
use tauri::{Manager, State};

#[tauri::command]
pub async fn open_repository_in_finder(
    store: State<'_, RepositoryStore>,
    request: OpenRepositoryInFinderRequest,
) -> Result<(), AppError> {
    let root = store
        .worktree_root_for_target(&request.target, request.locale)
        .await
        .map_err(|msg| AppError::repository(AppErrorCode::RepoInvalidTarget, msg))?;
    let status = tokio::process::Command::new("/usr/bin/open")
        .args(["-b", "com.apple.finder", "--"])
        .arg(root)
        .status()
        .await;
    if !status.is_ok_and(|status| status.success()) {
        return Err(AppError::repository(
            AppErrorCode::RepoInvalidTarget,
            copy::open_in_finder_failed(request.locale),
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn remove_repository(
    app: tauri::AppHandle,
    store: State<'_, RepositoryStore>,
    writes: State<'_, RepoWriteCoordinator>,
    persistence: State<'_, WorkbenchPersistence>,
    actions: State<'_, CustomActionCoordinator>,
    runner: State<'_, RunProcessManager>,
    request: RemoveRepositoryRequest,
) -> Result<(), AppError> {
    let repository_id = &request.repository_id;
    let locale = request.locale;
    let _lease = writes.try_acquire(repository_id, RepoWriteKind::RemoveRepository, locale)?;
    let data_dir = picket_data_dir().map_err(AppError::storage)?;
    persistence
        .remove_opened_repository(&data_dir, &store, repository_id, locale, || {
            if actions.has_active_session_for_repository(repository_id)? {
                return Err(AppError::repository(
                    AppErrorCode::RepoBusy,
                    copy::remove_busy_git(locale),
                ));
            }
            if runner.has_active_process_for_repository(repository_id)? {
                return Err(AppError::repository(
                    AppErrorCode::RepoBusy,
                    copy::remove_busy_services(locale),
                ));
            }
            Ok(())
        })
        .await?;
    app.state::<TrayCoordinator>().refresh_from_app(&app);
    Ok(())
}
