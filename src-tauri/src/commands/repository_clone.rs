//! Select a native destination and run or cancel a clone from the main workbench only.

use super::{RepositoryPicker, repository_picker::pick_local_folder};
use crate::{
    error::{AppError, AppErrorCode},
    i18n::{self, LanguageKind},
    repository::{
        RepositoryStore,
        clone::types::{
            CloneDestinationReply, CloneOutcome, CloneProgress, CloneRepositoryReply,
            CloneRepositoryRequest,
        },
        types::PickRepositoryRequest,
        validate_request_id_with_locale,
    },
};
use tauri::{Manager, State, WebviewWindow, ipc::Channel};

fn validate(
    window: &WebviewWindow,
    request_id: &str,
    locale: LanguageKind,
) -> Result<(), AppError> {
    let invalid = |message| AppError::repository(AppErrorCode::RepoInvalidTarget, message);
    if window.label() != "main" {
        return Err(invalid(
            i18n::desktop::main_window_unavailable(locale).to_owned(),
        ));
    }
    validate_request_id_with_locale(request_id, locale).map_err(invalid)
}

fn picker_busy(locale: LanguageKind) -> AppError {
    AppError::repository(AppErrorCode::RepoBusy, i18n::desktop::picker_busy(locale))
}

#[tauri::command]
pub async fn pick_clone_destination(
    window: WebviewWindow,
    picker: State<'_, RepositoryPicker>,
    store: State<'_, RepositoryStore>,
    request: PickRepositoryRequest,
) -> Result<CloneDestinationReply, AppError> {
    let locale = request.locale;
    validate(&window, &request.request_id, locale)?;
    let _picker = picker.0.try_lock().map_err(|_| picker_busy(locale))?;
    let destination = pick_local_folder(
        &window,
        i18n::repository::clone_picker_title(locale),
        locale,
    )
    .await?
    .map(|path| store.pick_clone_parent(&path, locale))
    .transpose()?;
    Ok(CloneDestinationReply {
        protocol_version: 1,
        request_id: request.request_id,
        destination,
    })
}

#[tauri::command]
pub async fn clone_remote_repository(
    window: WebviewWindow,
    picker: State<'_, RepositoryPicker>,
    store: State<'_, RepositoryStore>,
    request: CloneRepositoryRequest,
    on_progress: Channel<CloneProgress>,
) -> Result<CloneRepositoryReply, AppError> {
    validate(&window, &request.request_id, request.locale)?;
    let _picker = picker
        .0
        .try_lock()
        .map_err(|_| picker_busy(request.locale))?;
    let outcome = store
        .clone_remote(&request, move |event| {
            let _ = on_progress.send(event);
        })
        .await?;
    Ok(reply(&window, request.request_id, outcome))
}

#[tauri::command]
pub fn cancel_repository_clone(
    window: WebviewWindow,
    store: State<'_, RepositoryStore>,
    request: PickRepositoryRequest,
) -> Result<bool, AppError> {
    validate(&window, &request.request_id, request.locale)?;
    store.cancel_clone(&request.request_id)
}

#[tauri::command]
pub async fn reopen_cloned_repository(
    window: WebviewWindow,
    picker: State<'_, RepositoryPicker>,
    store: State<'_, RepositoryStore>,
    request: PickRepositoryRequest,
) -> Result<CloneRepositoryReply, AppError> {
    validate(&window, &request.request_id, request.locale)?;
    let _picker = picker
        .0
        .try_lock()
        .map_err(|_| picker_busy(request.locale))?;
    let outcome = store
        .reopen_clone(&request.request_id, request.locale)
        .await?;
    Ok(reply(&window, request.request_id, outcome))
}

fn reply(
    window: &WebviewWindow,
    request_id: String,
    outcome: CloneOutcome,
) -> CloneRepositoryReply {
    if matches!(
        outcome,
        CloneOutcome::Cloned {
            snapshot: Some(_),
            ..
        }
    ) {
        window
            .state::<crate::tray::TrayCoordinator>()
            .refresh_from_app(window.app_handle());
    }
    CloneRepositoryReply {
        protocol_version: 1,
        request_id,
        outcome,
    }
}
