//! Shared native window for service logs and Git history. Native open requests
//! are also retained for a WebView that has not yet registered its listener.

use crate::{
    error::AppError,
    repository::history::types::GitHistoryContext,
    runner::GetRunLogsRequest,
    tray::TrayCoordinator,
    window_motion::{
        self,
        appearance::{WindowChrome, initialize_window_material_on_main},
    },
};
use serde::Serialize;
use std::sync::{
    Mutex,
    atomic::{AtomicBool, Ordering},
};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::sync::oneshot;

pub const TOOLS_WINDOW_LABEL: &str = "run-logs";
const TOOLS_WINDOW_SELECT_EVENT: &str = "picket:tools-window-select";
const WINDOW_WIDTH: f64 = 760.0;
const WINDOW_HEIGHT: f64 = 500.0;
const WINDOW_MIN_WIDTH: f64 = 480.0;
const WINDOW_MIN_HEIGHT: f64 = 320.0;

#[derive(Clone, Serialize)]
#[cfg_attr(test, derive(ts_rs::TS))]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ToolsWindowSelection {
    RunLogs { process_id: String },
    GitHistory { context: GitHistoryContext },
}

#[derive(Default)]
pub struct ToolsWindowState {
    selection: Mutex<Option<ToolsWindowSelection>>,
    shown: AtomicBool,
    log_target: Mutex<Option<GetRunLogsRequest>>,
}

impl ToolsWindowState {
    pub(crate) fn follows(&self, id: &str, generation: u64) -> bool {
        self.shown.load(Ordering::Acquire)
            && self.log_target.lock().is_ok_and(|target| {
                target
                    .as_ref()
                    .is_some_and(|t| t.process_id == id && t.generation == generation)
            })
    }
}

// One visible log tab per tools window. This controls delivery only, never the
// lifetime of a service or its native log buffer.
#[tauri::command]
pub fn set_run_log_target(
    window: WebviewWindow,
    state: State<'_, ToolsWindowState>,
    target: Option<GetRunLogsRequest>,
) -> Result<(), AppError> {
    require_tools_window(&window)?;
    *state
        .log_target
        .lock()
        .map_err(|_| AppError::window("Run log target is unavailable"))? = target;
    Ok(())
}

#[tauri::command]
pub fn get_tools_window_selection(
    window: WebviewWindow,
    state: State<'_, ToolsWindowState>,
) -> Result<Option<ToolsWindowSelection>, AppError> {
    require_tools_window(&window)?;
    Ok(state
        .selection
        .lock()
        .map_err(|_| AppError::window("Tools window selection is unavailable"))?
        .clone())
}

pub fn require_tools_window(window: &WebviewWindow) -> Result<(), AppError> {
    if window.label() != TOOLS_WINDOW_LABEL {
        return Err(AppError::window("This command belongs to the tools window"));
    }
    Ok(())
}

fn ensure_on_main(app: &AppHandle) -> Result<WebviewWindow, AppError> {
    if let Some(existing) = app.get_webview_window(TOOLS_WINDOW_LABEL) {
        return Ok(existing);
    }
    let builder = WebviewWindowBuilder::new(
        app,
        TOOLS_WINDOW_LABEL,
        WebviewUrl::App("run-logs.html".into()),
    )
    .title("Picket")
    .inner_size(WINDOW_WIDTH, WINDOW_HEIGHT)
    .min_inner_size(WINDOW_MIN_WIDTH, WINDOW_MIN_HEIGHT)
    .resizable(true)
    .decorations(true)
    .visible(false);
    #[cfg(target_os = "macos")]
    let builder = builder
        .title_bar_style(tauri::TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(tauri::LogicalPosition::new(12.0, 18.0));
    let window = builder
        .build()
        .map_err(|err| AppError::window(err.to_string()))?;
    initialize_window_material_on_main(&window, WindowChrome::Decorated);
    Ok(window)
}

pub async fn open_or_focus(
    app: &AppHandle,
    selection: Option<ToolsWindowSelection>,
) -> Result<(), AppError> {
    let (send, receive) = oneshot::channel();
    let app_for_main = app.clone();
    app.run_on_main_thread(move || {
        let _ = send.send(open_on_main(&app_for_main, selection));
    })
    .map_err(|err| AppError::window(err.to_string()))?;
    receive
        .await
        .map_err(|_| AppError::window("Tools window could not be opened"))?
}

fn open_on_main(app: &AppHandle, selection: Option<ToolsWindowSelection>) -> Result<(), AppError> {
    let window = ensure_on_main(app)?;
    if let Some(selection) = selection {
        let state = app.state::<ToolsWindowState>();
        *state
            .selection
            .lock()
            .map_err(|_| AppError::window("Tools window selection is unavailable"))? =
            Some(selection.clone());
        window
            .emit_to(TOOLS_WINDOW_LABEL, TOOLS_WINDOW_SELECT_EVENT, selection)
            .map_err(|err| AppError::window(err.to_string()))?;
    }
    let tray = app.state::<TrayCoordinator>();
    tray.hide_popover_on_main(app);
    tray.sync_dock_visibility_on_main(app, Some(true));
    app.state::<ToolsWindowState>()
        .shown
        .store(true, Ordering::Release);
    window_motion::activate_and_focus_main_on_main(&window);
    Ok(())
}

pub fn hide_on_main(app: &AppHandle) {
    app.state::<ToolsWindowState>()
        .shown
        .store(false, Ordering::Release);
    if let Some(window) = app.get_webview_window(TOOLS_WINDOW_LABEL) {
        let _ = window.hide();
    }
    app.state::<TrayCoordinator>()
        .sync_dock_visibility_on_main(app, None);
}

pub fn destroy_on_main(app: &AppHandle) {
    app.state::<ToolsWindowState>()
        .shown
        .store(false, Ordering::Release);
    if let Some(window) = app.get_webview_window(TOOLS_WINDOW_LABEL) {
        let _ = window.destroy();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn live_logs_require_a_visible_matching_instance() {
        let state = ToolsWindowState::default();
        *state.log_target.lock().unwrap() = Some(GetRunLogsRequest {
            process_id: "dev".into(),
            generation: 7,
        });
        assert!(!state.follows("dev", 7));
        state.shown.store(true, Ordering::Release);
        assert!(state.follows("dev", 7));
        assert!(!state.follows("dev", 8));
        assert!(!state.follows("other", 7));
        *state.log_target.lock().unwrap() = None;
        assert!(!state.follows("dev", 7));
    }
}
