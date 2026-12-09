//! Native folder selection for opening or creating a local repository.

use super::RepositoryPicker;
use crate::{
    error::{AppError, AppErrorCode},
    i18n::{self, LanguageKind},
    repository::{
        RepositoryStore,
        types::{PickRepositoryRequest, ReadReply},
        validate_request_id_with_locale,
    },
};
#[cfg(feature = "smoke-harness")]
use crate::{lifecycle::DesktopLifecycle, repository::editor::EditorLauncher};
use std::path::PathBuf;
use tauri::{Manager, State};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

#[derive(Clone, Copy, PartialEq, Eq)]
enum PickAction {
    Open,
    Create,
}

#[tauri::command]
pub async fn open_repository(
    window: tauri::WebviewWindow,
    store: State<'_, RepositoryStore>,
    picker: State<'_, RepositoryPicker>,
    request: PickRepositoryRequest,
) -> Result<ReadReply, AppError> {
    pick_repository(&window, &store, &picker, request, PickAction::Open).await
}

#[tauri::command]
pub async fn create_local_repository(
    window: tauri::WebviewWindow,
    store: State<'_, RepositoryStore>,
    picker: State<'_, RepositoryPicker>,
    request: PickRepositoryRequest,
) -> Result<ReadReply, AppError> {
    pick_repository(&window, &store, &picker, request, PickAction::Create).await
}

async fn pick_repository(
    window: &tauri::WebviewWindow,
    store: &RepositoryStore,
    picker: &RepositoryPicker,
    request: PickRepositoryRequest,
    action: PickAction,
) -> Result<ReadReply, AppError> {
    let locale = request.locale;
    if window.label() != "main" {
        return Err(invalid_target(i18n::desktop::main_window_unavailable(
            locale,
        )));
    }
    validate_request_id_with_locale(&request.request_id, locale).map_err(invalid_target)?;
    let _selection = picker.0.try_lock().map_err(|_| {
        AppError::repository(AppErrorCode::RepoBusy, i18n::desktop::picker_busy(locale))
    })?;
    let snapshot = match (
        pick_repository_folder(window, action, locale).await?,
        action,
    ) {
        (None, _) => None,
        (Some(path), PickAction::Open) => {
            store
                .open_picked_repository(&path, locale, |folder| {
                    confirm_repository_initialization(window, folder, locale)
                })
                .await?
        }
        (Some(path), PickAction::Create) => {
            Some(store.create_local_repository(&path, locale).await?)
        }
    };
    if snapshot.is_some() {
        let app = window.app_handle();
        app.state::<crate::tray::TrayCoordinator>()
            .refresh_from_app(app);
    }
    Ok(ReadReply {
        protocol_version: 1,
        request_id: request.request_id,
        target: None,
        snapshot,
    })
}

async fn pick_repository_folder(
    window: &tauri::WebviewWindow,
    action: PickAction,
    locale: LanguageKind,
) -> Result<Option<PathBuf>, AppError> {
    #[cfg(feature = "smoke-harness")]
    if action == PickAction::Open && window.state::<DesktopLifecycle>().ui_smoke {
        let (root, editor_bin) = window
            .state::<crate::repository::smoke::SmokeState>()
            .path_and_editor_bin()
            .map_err(invalid_target)?;
        window
            .state::<EditorLauncher>()
            .set_search_dirs(Some(vec![editor_bin]))
            .map_err(invalid_target)?;
        return Ok(Some(root));
    }
    let title = match action {
        PickAction::Open => i18n::desktop::select_folder_to_open_title(locale),
        PickAction::Create => i18n::desktop::select_local_repository_to_create_title(locale),
    };
    pick_local_folder(window, title, locale).await
}

pub(super) async fn pick_local_folder(
    window: &tauri::WebviewWindow,
    title: &str,
    locale: LanguageKind,
) -> Result<Option<PathBuf>, AppError> {
    let (send, receive) = tokio::sync::oneshot::channel();
    window
        .app_handle()
        .dialog()
        .file()
        .set_parent(window)
        .set_title(title)
        .set_can_create_directories(true)
        .pick_folder(move |path| {
            let _ = send.send(path);
        });
    receive
        .await
        .map_err(|_| invalid_target(i18n::desktop::picker_incomplete(locale)))?
        .map(|path| {
            path.into_path()
                .map_err(|_| invalid_target(i18n::desktop::picker_must_be_local_dir(locale)))
        })
        .transpose()
}

async fn confirm_repository_initialization(
    window: &tauri::WebviewWindow,
    path: PathBuf,
    locale: LanguageKind,
) -> Result<bool, AppError> {
    let (send, receive) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .message(i18n::desktop::initialize_selected_folder_message(
            locale,
            &path.display().to_string(),
        ))
        .title(i18n::desktop::initialize_selected_folder_title(locale))
        .parent(window)
        .buttons(MessageDialogButtons::OkCancelCustom(
            i18n::desktop::initialize_and_open(locale).into(),
            i18n::desktop::cancel_repository_picker(locale).into(),
        ))
        .show(move |confirmed| {
            let _ = send.send(confirmed);
        });
    receive
        .await
        .map_err(|_| invalid_target(i18n::desktop::picker_incomplete(locale)))
}

fn invalid_target(message: impl Into<String>) -> AppError {
    AppError::repository(AppErrorCode::RepoInvalidTarget, message)
}
