//! Repository refresh, branch, editor and Local Keep IPC commands.
use super::picket_data_dir;
use crate::{
    error::{AppError, AppErrorCode},
    repository::{
        self, RepositoryStore,
        editor::EditorLauncher,
        types::{
            BranchReply, BranchRequest, LocalKeepReply, LocalKeepRequest, OpenFileReply,
            OpenFileRequest, ReadReply, RefreshRequest,
        },
    },
    workbench::WorkbenchPersistence,
};
use tauri::{Manager, State};

#[tauri::command]
pub async fn refresh_repository(
    app: tauri::AppHandle,
    store: State<'_, RepositoryStore>,
    request: RefreshRequest,
) -> Result<ReadReply, AppError> {
    repository::validate_request_id_with_locale(&request.request_id, request.locale)
        .map_err(|msg| AppError::repository(AppErrorCode::RepoInvalidTarget, msg))?;
    let snapshot = store
        .refresh_with_locale(&request.target, request.locale)
        .await?;
    app.state::<crate::tray::TrayCoordinator>()
        .refresh_from_app(&app);
    Ok(ReadReply {
        protocol_version: 1,
        request_id: request.request_id,
        target: Some(request.target),
        snapshot: Some(snapshot),
    })
}

#[tauri::command]
pub async fn set_repository_local_keep(
    app: tauri::AppHandle,
    store: State<'_, RepositoryStore>,
    persistence: State<'_, WorkbenchPersistence>,
    request: LocalKeepRequest,
) -> Result<LocalKeepReply, AppError> {
    repository::validate_request_id_with_locale(&request.request_id, request.locale)
        .map_err(|msg| AppError::repository(AppErrorCode::RepoInvalidTarget, msg))?;
    let snapshot = store
        .set_local_keep(
            &request.target,
            &request.paths,
            request.keep,
            request.locale,
        )
        .await
        .map_err(|msg| AppError::repository(AppErrorCode::RepoInvalidTarget, msg))?;
    let data_dir = picket_data_dir().map_err(AppError::storage)?;
    let removed_selection_paths = if request.keep {
        request.paths.as_slice()
    } else {
        &[]
    };
    persistence
        .sync_local_keep(
            &data_dir,
            &store,
            &request.target.repository_id,
            removed_selection_paths,
            request.locale,
        )
        .await
        .map_err(AppError::storage)?;
    app.state::<crate::tray::TrayCoordinator>()
        .refresh_from_app(&app);
    Ok(LocalKeepReply {
        protocol_version: 1,
        kind: "localKeep",
        request_id: request.request_id,
        target: request.target,
        snapshot,
    })
}

#[tauri::command]
pub async fn change_repository_branch(
    app: tauri::AppHandle,
    store: State<'_, RepositoryStore>,
    request: BranchRequest,
) -> Result<BranchReply, AppError> {
    repository::validate_request_id_with_locale(&request.request_id, request.locale)
        .map_err(|msg| AppError::repository(AppErrorCode::RepoInvalidTarget, msg))?;
    let snapshot = store
        .change_branch(&request)
        .await
        .map_err(|msg| AppError::git(AppErrorCode::BranchSwitchFailed, msg))?;
    app.state::<crate::tray::TrayCoordinator>()
        .refresh_from_app(&app);
    Ok(BranchReply {
        protocol_version: 1,
        kind: "branch",
        request_id: request.request_id,
        target: request.target,
        action: request.action,
        outcome: "completed",
        snapshot: Some(snapshot),
    })
}

#[tauri::command]
pub async fn open_in_editor(
    store: State<'_, RepositoryStore>,
    launcher: State<'_, EditorLauncher>,
    request: OpenFileRequest,
) -> Result<OpenFileReply, AppError> {
    repository::validate_request_id_with_locale(&request.request_id, request.locale)
        .map_err(|msg| AppError::repository(AppErrorCode::RepoInvalidTarget, msg))?;
    let outcome = store
        .open_in_editor(&launcher, &request)
        .await
        .map_err(|msg| AppError::repository(AppErrorCode::RepoInvalidTarget, msg))?;
    Ok(OpenFileReply {
        protocol_version: 1,
        kind: "openFile",
        request_id: request.request_id,
        target: request.target,
        editor: request.editor,
        file_path: outcome.file_path,
        action: outcome.action,
        line: outcome.line,
    })
}
