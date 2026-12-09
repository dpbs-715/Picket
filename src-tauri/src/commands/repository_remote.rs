//! Explicit local remote settings from the main workbench.

use crate::{
    error::{AppError, AppErrorCode},
    i18n,
    repository::{
        RepositoryStore,
        types::{BindRepositoryRemoteRequest, ReadReply},
        validate_request_id_with_locale,
    },
};
use tauri::{Manager, State};

#[tauri::command]
pub async fn bind_repository_remote(
    window: tauri::WebviewWindow,
    store: State<'_, RepositoryStore>,
    request: BindRepositoryRemoteRequest,
) -> Result<ReadReply, AppError> {
    if window.label() != "main" {
        return Err(AppError::repository(
            AppErrorCode::RepoInvalidTarget,
            i18n::desktop::main_window_unavailable(request.locale),
        ));
    }
    validate_request_id_with_locale(&request.request_id, request.locale)
        .map_err(|message| AppError::repository(AppErrorCode::RepoInvalidTarget, message))?;
    let snapshot = store
        .bind_repository_remote(
            &request.target,
            &request.git_metadata_id,
            &request.url,
            request.locale,
        )
        .await?;
    let app = window.app_handle();
    app.state::<crate::tray::TrayCoordinator>()
        .refresh_from_app(app);
    Ok(ReadReply {
        protocol_version: 1,
        request_id: request.request_id,
        target: Some(request.target),
        snapshot,
    })
}
