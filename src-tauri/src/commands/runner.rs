//! Tauri IPC commands for local Run processes, pop-out Run Logs window, user shell env refresh,
//! and read-only AI project command discovery.

use super::{picket_data_dir, runtime_paths};
use crate::{
    error::{AppError, AppErrorCode},
    i18n::LanguageKind,
    models::store::ModelStore,
    pi_runtime::PiSupervisor,
    repository::RepositoryStore,
    runner::{
        ClearRunLogsRequest, DiscoverRunCommandsReply, DiscoverRunCommandsRequest,
        GetRunLogsRequest, OpenRunLocalUrlRequest, OpenRunLogsWindowRequest,
        RUN_DISCOVER_PROGRESS_EVENT, RestartRunCommandRequest, RunProcessLogsReply,
        RunProcessManager, RunProcessSnapshot, StartRunCommandRequest, StopRunCommandRequest,
        UserEnvSummary, discover, local_url,
        manager::{RunEvent, RunEvents},
        types::{RUN_LOG_BATCH_EVENT, RUN_STATE_EVENT},
    },
    tools_window::{self, TOOLS_WINDOW_LABEL, ToolsWindowSelection, ToolsWindowState},
    tray::TrayCoordinator,
};
use std::sync::Arc;
use tauri::{Emitter, Manager, State};

fn desktop_events(app: tauri::AppHandle) -> RunEvents {
    Arc::new(move |event| match event {
        RunEvent::Logs(batch) => {
            if app
                .state::<ToolsWindowState>()
                .follows(&batch.process_id, batch.generation)
            {
                let _ = app.emit_to(TOOLS_WINDOW_LABEL, RUN_LOG_BATCH_EVENT, batch);
            }
        }
        RunEvent::Preview(snapshot) => {
            if !app.state::<TrayCoordinator>().main_hidden() {
                let _ = app.emit_to("main", RUN_STATE_EVENT, [snapshot]);
            }
        }
        RunEvent::Status(snapshot) | RunEvent::Details(snapshot) => {
            let _ = app.emit(RUN_STATE_EVENT, [snapshot]);
            if matches!(event, RunEvent::Status(_)) {
                app.state::<TrayCoordinator>().refresh_from_app(&app);
            }
        }
    })
}

#[tauri::command]
pub fn list_run_processes(manager: State<'_, RunProcessManager>) -> Vec<RunProcessSnapshot> {
    manager.list_snapshots()
}

#[tauri::command]
pub async fn start_run_command(
    app: tauri::AppHandle,
    store: State<'_, RepositoryStore>,
    manager: State<'_, RunProcessManager>,
    request: StartRunCommandRequest,
) -> Result<RunProcessSnapshot, AppError> {
    let _registration = store
        .lock_open_repository(&request.target.repository_id, request.locale)
        .await
        .map_err(|msg| AppError::repository(AppErrorCode::RepoInvalidTarget, msg))?;
    let ctx =
        RunProcessManager::resolve_target_context(&store, &request.target, request.locale).await?;
    manager
        .start_command(
            ctx,
            request.command,
            request.shared_env,
            request.locale,
            Some(desktop_events(app)),
        )
        .await
}

#[tauri::command]
pub async fn stop_run_command(
    app: tauri::AppHandle,
    manager: State<'_, RunProcessManager>,
    request: StopRunCommandRequest,
) -> Result<RunProcessSnapshot, AppError> {
    manager
        .stop_process(
            &request.process_id,
            request.generation,
            request.locale,
            Some(desktop_events(app)),
        )
        .await
}

#[tauri::command]
pub async fn restart_run_command(
    app: tauri::AppHandle,
    store: State<'_, RepositoryStore>,
    manager: State<'_, RunProcessManager>,
    request: RestartRunCommandRequest,
) -> Result<RunProcessSnapshot, AppError> {
    let _registration = store
        .lock_open_repository(&request.target.repository_id, request.locale)
        .await
        .map_err(|msg| AppError::repository(AppErrorCode::RepoInvalidTarget, msg))?;
    let ctx =
        RunProcessManager::resolve_target_context(&store, &request.target, request.locale).await?;
    manager
        .restart_command(
            ctx,
            request.generation,
            request.command,
            request.shared_env,
            request.locale,
            Some(desktop_events(app)),
        )
        .await
}

#[tauri::command]
pub fn get_run_process_logs(
    manager: State<'_, RunProcessManager>,
    request: GetRunLogsRequest,
) -> RunProcessLogsReply {
    manager.logs_for_instance(&request.process_id, request.generation)
}

#[tauri::command]
pub fn clear_run_process_logs(
    app: tauri::AppHandle,
    manager: State<'_, RunProcessManager>,
    request: ClearRunLogsRequest,
) -> bool {
    manager.clear_logs(
        &request.process_id,
        request.generation,
        Some(&desktop_events(app)),
    )
}

#[tauri::command]
pub async fn open_run_logs_window(
    app: tauri::AppHandle,
    request: OpenRunLogsWindowRequest,
) -> Result<(), AppError> {
    let selection = request
        .process_id
        .filter(|pid| !pid.trim().is_empty())
        .map(|process_id| ToolsWindowSelection::RunLogs { process_id });
    tools_window::open_or_focus(&app, selection).await
}

#[tauri::command]
pub fn open_run_local_url(request: OpenRunLocalUrlRequest) -> Result<(), AppError> {
    local_url::open_local_url_in_browser(&request.url, request.locale)
}

#[tauri::command]
pub async fn refresh_user_shell_env(
    manager: State<'_, RunProcessManager>,
    locale: Option<LanguageKind>,
) -> Result<UserEnvSummary, AppError> {
    Ok(manager.refresh_user_env(locale.unwrap_or_default()).await)
}

#[tauri::command]
pub async fn discover_run_commands(
    app: tauri::AppHandle,
    supervisor: State<'_, PiSupervisor>,
    manager: State<'_, RunProcessManager>,
    models: State<'_, ModelStore>,
    store: State<'_, RepositoryStore>,
    request: DiscoverRunCommandsRequest,
) -> Result<DiscoverRunCommandsReply, AppError> {
    let data_dir = picket_data_dir().map_err(AppError::storage)?;
    let paths =
        runtime_paths(&app).map_err(|msg| AppError::model(AppErrorCode::PiRuntimeError, msg))?;
    let emit_app = app.clone();
    discover::discover_run_commands(
        &data_dir,
        &paths,
        &supervisor,
        &manager,
        &models,
        &store,
        &request,
        move |event| {
            let _ = emit_app.emit(RUN_DISCOVER_PROGRESS_EVENT, event);
        },
    )
    .await
}

#[tauri::command]
pub fn cancel_discover_run_commands(
    supervisor: State<'_, PiSupervisor>,
    manager: State<'_, RunProcessManager>,
    request_id: String,
) -> Result<bool, AppError> {
    manager.mark_discover_cancelled(&request_id);
    supervisor.cancel_or_pre_cancel(&request_id);
    Ok(true)
}
