//! Native branch and linked-worktree management from the main workbench.

use super::{RepositoryPicker, repository_picker::pick_local_folder};
use crate::{
    actions::CustomActionCoordinator,
    error::{AppError, AppErrorCode},
    i18n::{
        self, LanguageKind,
        repository::local_git::{Text, message},
    },
    repository::{
        RepositoryStore,
        local_git::types::{LocalGitReply, LocalGitRequest, WorktreeParentReply},
        types::RefreshRequest,
        validate_request_id_with_locale,
    },
    runner::RunProcessManager,
    tray::TrayCoordinator,
};
#[cfg(feature = "smoke-harness")]
use crate::{lifecycle::DesktopLifecycle, repository::smoke::SmokeState};
use tauri::{Manager, State, WebviewWindow};

fn require_main(window: &WebviewWindow, locale: LanguageKind) -> Result<(), AppError> {
    if window.label() != "main" {
        return Err(AppError::repository(
            AppErrorCode::RepoInvalidTarget,
            i18n::desktop::main_window_unavailable(locale),
        ));
    }
    Ok(())
}

#[tauri::command]
pub async fn pick_worktree_parent(
    window: WebviewWindow,
    picker: State<'_, RepositoryPicker>,
    store: State<'_, RepositoryStore>,
    request: RefreshRequest,
) -> Result<WorktreeParentReply, AppError> {
    let locale = request.locale;
    require_main(&window, locale)?;
    validate_request_id_with_locale(&request.request_id, locale)
        .map_err(|detail| AppError::repository(AppErrorCode::RepoInvalidTarget, detail))?;
    let _picker = picker.0.try_lock().map_err(|_| {
        AppError::repository(AppErrorCode::RepoBusy, i18n::desktop::picker_busy(locale))
    })?;
    let parent = match worktree_parent_folder(&window, locale).await? {
        Some(path) => Some(
            store
                .select_worktree_parent(&request.target, &path, locale)
                .await?,
        ),
        None => None,
    };
    Ok(WorktreeParentReply {
        protocol_version: 1,
        request_id: request.request_id,
        target: request.target,
        parent,
    })
}

async fn worktree_parent_folder(
    window: &WebviewWindow,
    locale: LanguageKind,
) -> Result<Option<std::path::PathBuf>, AppError> {
    #[cfg(feature = "smoke-harness")]
    if window.state::<DesktopLifecycle>().ui_smoke {
        let (root, _) = window
            .state::<SmokeState>()
            .path_and_editor_bin()
            .map_err(AppError::internal)?;
        return root
            .parent()
            .map(|path| Some(path.to_path_buf()))
            .ok_or_else(|| AppError::internal("Missing temporary worktree parent"));
    }
    pick_local_folder(window, message(locale, Text::PickParent), locale).await
}

#[tauri::command]
pub async fn manage_local_git(
    window: WebviewWindow,
    store: State<'_, RepositoryStore>,
    actions: State<'_, CustomActionCoordinator>,
    runner: State<'_, RunProcessManager>,
    request: LocalGitRequest,
) -> Result<LocalGitReply, AppError> {
    let locale = request.locale;
    require_main(&window, locale)?;
    let repo_id = request.target.repository_id.clone();
    let reply = store
        .apply_local_git(request, |removed| {
            if actions.has_active_session_for_repository(&repo_id)? {
                return Err(AppError::repository(
                    AppErrorCode::RepoBusy,
                    message(locale, Text::Busy),
                ));
            }
            if let Some(id) = removed
                && runner.has_active_process_for_worktree(&repo_id, id)?
            {
                return Err(AppError::repository(
                    AppErrorCode::RepoBusy,
                    message(locale, Text::ServicesRunning),
                ));
            }
            Ok(())
        })
        .await?;
    window
        .state::<TrayCoordinator>()
        .refresh_from_app(window.app_handle());
    Ok(reply)
}
