//! Tools-window Git history and read-only IDE comparison commands.

use crate::{
    error::{AppError, AppErrorCode},
    repository::{
        RepositoryStore,
        editor::EditorLauncher,
        history::types::{
            GitHistoryDetail, GitHistoryDetailRequest, GitHistoryListRequest, GitHistoryPage,
            OpenGitHistoryDiffRequest, OpenGitHistoryRequest,
        },
    },
    tools_window::{self, ToolsWindowSelection},
};
use tauri::{AppHandle, State, WebviewWindow};

#[tauri::command]
pub async fn open_git_history_window(
    app: AppHandle,
    window: WebviewWindow,
    store: State<'_, RepositoryStore>,
    request: OpenGitHistoryRequest,
) -> Result<(), AppError> {
    if window.label() != "main" {
        return Err(AppError::window("Open Git history from the main workbench"));
    }
    let context = store
        .git_history_context(request)
        .await
        .map_err(|message| AppError::repository(AppErrorCode::RepoInvalidTarget, message))?;
    tools_window::open_or_focus(&app, Some(ToolsWindowSelection::GitHistory { context })).await
}

#[tauri::command]
pub async fn list_git_history(
    window: WebviewWindow,
    store: State<'_, RepositoryStore>,
    request: GitHistoryListRequest,
) -> Result<GitHistoryPage, AppError> {
    tools_window::require_tools_window(&window)?;
    store
        .list_git_history(request)
        .await
        .map_err(|message| AppError::git(AppErrorCode::GitFailed, message))
}

#[tauri::command]
pub async fn get_git_history_detail(
    window: WebviewWindow,
    store: State<'_, RepositoryStore>,
    request: GitHistoryDetailRequest,
) -> Result<GitHistoryDetail, AppError> {
    tools_window::require_tools_window(&window)?;
    store
        .git_history_detail(request)
        .await
        .map_err(|message| AppError::git(AppErrorCode::GitFailed, message))
}

#[tauri::command]
pub async fn open_git_history_diff(
    window: WebviewWindow,
    store: State<'_, RepositoryStore>,
    launcher: State<'_, EditorLauncher>,
    request: OpenGitHistoryDiffRequest,
) -> Result<(), AppError> {
    tools_window::require_tools_window(&window)?;
    store
        .open_git_history_diff(&launcher, &request)
        .await
        .map_err(|message| AppError::repository(AppErrorCode::RepoInvalidTarget, message))
}
