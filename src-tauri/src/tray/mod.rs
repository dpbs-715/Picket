//! macOS menu bar tray residency, dynamic Dock auto-hide, and Rust-authoritative status popover.
//!
//! Keeps Picket quietly resident in the macOS top menu bar when the main window is closed:
//! - Rust builds `TrayStateSnapshot` directly from `RepositoryStore`, `CustomActionCoordinator`,
//!   and `UpdateManager`, pushing live updates straight to `tray-popover` without relaying through
//!   a hidden main WebView.
//! - Opening the popover or clicking Refresh refreshes all opened repositories concurrently in Rust
//!   and updates both `tray-popover` and (if visible) the main window.

#[cfg(all(target_os = "macos", feature = "smoke-harness"))]
mod appearance;
mod popover;
mod refresh;
pub mod state;
#[cfg(test)]
mod tests;

pub use popover::{TRAY_ID, TRAY_POPOVER_LABEL};
#[cfg(test)]
pub use state::TraySessionStatus;
pub use state::{
    TrayMainWindowAction, TrayStateSnapshot, TrayUiContextUpdate, build_tray_state_snapshot,
};

#[cfg(feature = "smoke-harness")]
use crate::lifecycle::DesktopLifecycle;
use crate::{
    i18n::LanguageKind,
    lifecycle::request_app_quit,
    repository::RepositoryStore,
    tools_window::{self, TOOLS_WINDOW_LABEL},
    window_motion::{self, MonitorWorkArea},
};
use popover::{
    TRAY_POPOVER_DEFAULT_HEIGHT, TRAY_POPOVER_WIDTH, apply_dock_visibility_on_main,
    clamp_popover_height, compute_popover_position, ensure_tray_popover_window_on_main,
    resolve_tray_anchor_logical, tray_icon_image,
};
use std::{
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};
use tauri::{
    AppHandle, Emitter, Manager, Rect, State,
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
};

const TRAY_BLUR_TOGGLE_DEBOUNCE: Duration = Duration::from_millis(220);

const TRAY_STATE_EVENT: &str = "picket:tray-state";
const TRAY_SNAPSHOTS_SYNCED_EVENT: &str = "picket:tray-snapshots-synced";
const TRAY_MAIN_ACTION_EVENT: &str = "picket:tray-main-action";
const TRAY_POPOVER_SHOWN_EVENT: &str = "picket:tray-popover-shown";

struct TrayRuntimeState {
    snapshot: TrayStateSnapshot,
    locale: LanguageKind,
    active_worktree_id: Option<String>,
    popover_height: f64,
    last_blur_hide: Option<Instant>,
    badge_active: bool,
    last_tooltip: String,
    main_hidden: bool,
}

impl Default for TrayRuntimeState {
    fn default() -> Self {
        Self {
            snapshot: TrayStateSnapshot::default(),
            locale: LanguageKind::En,
            active_worktree_id: None,
            popover_height: TRAY_POPOVER_DEFAULT_HEIGHT,
            last_blur_hide: None,
            badge_active: false,
            last_tooltip: "Picket".to_string(),
            main_hidden: false,
        }
    }
}

impl TrayRuntimeState {
    fn update_context(
        &mut self,
        locale: Option<LanguageKind>,
        active: Option<Option<String>>,
    ) -> bool {
        let mut changed = false;
        if let Some(locale) = locale
            && self.locale != locale
        {
            self.locale = locale;
            changed = true;
        }
        if let Some(active) = active {
            let active = active.filter(|id| !id.trim().is_empty());
            if self.active_worktree_id != active {
                self.active_worktree_id = active;
                changed = true;
            }
        }
        changed
    }
}

#[derive(Default)]
pub struct TrayCoordinator {
    state: Mutex<TrayRuntimeState>,
    refreshing: AtomicBool,
    refresh_queued: AtomicBool,
}

impl TrayCoordinator {
    pub(crate) fn main_hidden(&self) -> bool {
        self.state.lock().is_ok_and(|state| state.main_hidden)
    }

    pub fn current_locale(&self) -> LanguageKind {
        self.state
            .lock()
            .map(|guard| guard.locale)
            .unwrap_or_default()
    }

    /// Updates navigation and language before scheduling a fresh tray snapshot.
    pub fn set_ui_context(
        &self,
        app: &AppHandle,
        locale: Option<LanguageKind>,
        active_worktree_id: Option<Option<String>>,
    ) {
        // Autosaves also carry these fields. A draft edit is not a tray change.
        let changed = self
            .state
            .lock()
            .is_ok_and(|mut guard| guard.update_context(locale, active_worktree_id));
        if changed {
            self.refresh_from_app(app);
        }
    }

    /// Concurrently refreshes all opened repositories directly in Rust on a background task,
    /// pushing `refreshing: true -> false` straight to `tray-popover` without waking a hidden
    /// main WebView. If the main window is visible, forwards refreshed snapshots to keep it synced.
    pub fn trigger_background_refresh(&self, app: AppHandle) {
        if self
            .refreshing
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return;
        }
        self.refresh_from_app(&app);
        let locale = self
            .state
            .lock()
            .map(|g| g.locale)
            .unwrap_or(LanguageKind::En);
        let store = app.state::<RepositoryStore>().inner().clone();
        tauri::async_runtime::spawn(async move {
            let refreshed = store.refresh_all_opened(locale).await;
            let coordinator = app.state::<TrayCoordinator>();
            coordinator.refreshing.store(false, Ordering::SeqCst);
            coordinator.refresh_from_app(&app);
            if !refreshed.is_empty()
                && let Some(main) = app.get_webview_window("main")
                && main.is_visible().unwrap_or(false)
            {
                let _ = main.emit_to("main", TRAY_SNAPSHOTS_SYNCED_EVENT, &refreshed);
            }
        });
    }

    /// Installs the native macOS menu bar tray icon and pre-warms the hidden status popover window.
    /// Must run on the main thread during Tauri `.setup(...)`.
    pub fn setup_tray(&self, app: &AppHandle, ui_smoke: bool) {
        let builder = TrayIconBuilder::with_id(TRAY_ID)
            .icon(tray_icon_image(false))
            .icon_as_template(true)
            .tooltip("Picket")
            .show_menu_on_left_click(false)
            .on_tray_icon_event(|tray, event| {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left | MouseButton::Right,
                    button_state: MouseButtonState::Up,
                    rect,
                    ..
                } = event
                {
                    let app = tray.app_handle();
                    app.state::<TrayCoordinator>()
                        .toggle_popover_on_main(app, rect);
                }
            });

        if let Err(error) = builder.build(app) {
            eprintln!("Failed to initialize menu bar tray icon: {error}");
            return;
        }

        if !ui_smoke {
            let initial_height = self
                .state
                .lock()
                .map(|s| s.popover_height)
                .unwrap_or(TRAY_POPOVER_DEFAULT_HEIGHT);
            let _ = ensure_tray_popover_window_on_main(app, initial_height);
        }
    }

    pub fn toggle_popover_on_main(&self, app: &AppHandle, rect: Rect) {
        let (height, recently_blurred) = self
            .state
            .lock()
            .map(|s| {
                let recent = s
                    .last_blur_hide
                    .is_some_and(|when| when.elapsed() < TRAY_BLUR_TOGGLE_DEBOUNCE);
                (s.popover_height, recent)
            })
            .unwrap_or((TRAY_POPOVER_DEFAULT_HEIGHT, false));

        if let Some(popover) = app.get_webview_window(TRAY_POPOVER_LABEL)
            && popover.is_visible().unwrap_or(false)
        {
            let _ = popover.hide();
            return;
        }
        if recently_blurred {
            if let Ok(mut guard) = self.state.lock() {
                guard.last_blur_hide = None;
            }
            return;
        }

        let Some(popover) = ensure_tray_popover_window_on_main(app, height) else {
            return;
        };

        let (monitors_scaled, primary_scaled, primary_height) =
            window_motion::read_monitors_with_scale_on_main(&popover);
        let monitors: Vec<MonitorWorkArea> = monitors_scaled.iter().map(|(m, _)| *m).collect();
        let primary = primary_scaled.map(|(m, _)| m);
        let logical_cursor_x =
            window_motion::mouse_location_logical_on_main(primary_height).map(|(x, _)| x);
        let (icon_center_x, icon_bottom_y) =
            resolve_tray_anchor_logical(rect, logical_cursor_x, &monitors_scaled, primary_scaled);
        let (x, y) = compute_popover_position(
            icon_center_x,
            icon_bottom_y,
            TRAY_POPOVER_WIDTH,
            height,
            &monitors,
            primary,
        );

        let _ = self.refresh_from_app_on_main(app);
        let _ = popover.emit(TRAY_POPOVER_SHOWN_EVENT, ());

        // Keep Dock visibility untouched: showing the popover while `main` is hidden MUST keep
        // macOS activation policy at `Accessory` so the Dock icon never appears.
        let _ = window_motion::show_tray_popover_on_main(
            &popover,
            x,
            y,
            TRAY_POPOVER_WIDTH,
            height,
            primary_height,
        );

        // Refresh opened repositories directly in Rust without waking the main WebView.
        self.trigger_background_refresh(app.clone());
    }

    pub fn handle_popover_blur_on_main(&self, app: &AppHandle) {
        if let Some(popover) = app.get_webview_window(TRAY_POPOVER_LABEL)
            && popover.is_visible().unwrap_or(false)
        {
            let _ = popover.hide();
            if let Ok(mut guard) = self.state.lock() {
                guard.last_blur_hide = Some(Instant::now());
            }
        }
    }

    pub fn hide_popover_on_main(&self, app: &AppHandle) {
        if let Some(popover) = app.get_webview_window(TRAY_POPOVER_LABEL) {
            let _ = popover.hide();
        }
        if let Ok(mut guard) = self.state.lock() {
            guard.last_blur_hide = None;
        }
    }

    /// Keeps macOS Dock visibility at `Regular` whenever either `main` or `run-logs` is visible,
    /// and switches to `Accessory` only when both windows are hidden.
    pub fn sync_dock_visibility_on_main(&self, app: &AppHandle, force_show: Option<bool>) {
        let show = force_show.unwrap_or_else(|| {
            let main_visible = app
                .get_webview_window("main")
                .is_some_and(|w| w.is_visible().unwrap_or(false));
            let tools_visible = app
                .get_webview_window(TOOLS_WINDOW_LABEL)
                .is_some_and(|w| w.is_visible().unwrap_or(false));
            main_visible || tools_visible
        });
        apply_dock_visibility_on_main(app, show);
    }

    /// Hides the main window into the menu bar and automatically hides the Dock icon on macOS
    /// (unless the shared tools window is currently open).
    pub fn hide_main_to_tray_on_main(&self, app: &AppHandle) {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.hide();
        }
        if let Ok(mut guard) = self.state.lock() {
            guard.main_hidden = true;
        }
        self.sync_dock_visibility_on_main(app, None);
    }

    /// Restores the Dock icon and brings the main window to the foreground, optionally forwarding
    /// a navigation action (focus worktree or open settings) to the workbench UI.
    pub fn restore_main_from_tray_on_main(
        &self,
        app: &AppHandle,
        action: Option<TrayMainWindowAction>,
    ) {
        self.hide_popover_on_main(app);
        if let Ok(mut guard) = self.state.lock() {
            guard.main_hidden = false;
        }
        self.sync_dock_visibility_on_main(app, Some(true));
        if let Some(main) = app.get_webview_window("main") {
            window_motion::activate_and_focus_main_on_main(&main);
            if let Some(act) = action {
                let _ = main.emit(TRAY_MAIN_ACTION_EVENT, act);
            }
        }
    }

    pub fn teardown(&self, app: &AppHandle) {
        let app_for_main = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(popover) = app_for_main.get_webview_window(TRAY_POPOVER_LABEL) {
                let _ = popover.destroy();
            }
            tools_window::destroy_on_main(&app_for_main);
            let _ = app_for_main.remove_tray_by_id(TRAY_ID);
        });
    }
}

#[tauri::command]
pub async fn read_tray_state(app: AppHandle) -> Result<TrayStateSnapshot, crate::error::AppError> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let app_for_main = app.clone();
    app.run_on_main_thread(move || {
        let coordinator = app_for_main.state::<TrayCoordinator>();
        let _ = tx.send(coordinator.refresh_from_app_on_main(&app_for_main));
    })
    .map_err(|e| crate::error::AppError::window(e.to_string()))?;
    rx.await
        .map_err(|_| crate::error::AppError::window("Tray refresh did not run on main thread"))
}

#[tauri::command]
pub fn sync_tray_context(
    app: AppHandle,
    coordinator: State<'_, TrayCoordinator>,
    context: TrayUiContextUpdate,
) -> Result<(), crate::error::AppError> {
    coordinator.set_ui_context(&app, context.locale, Some(context.active_worktree_id));
    Ok(())
}

#[tauri::command]
pub fn request_tray_refresh(
    app: AppHandle,
    coordinator: State<'_, TrayCoordinator>,
) -> Result<(), crate::error::AppError> {
    coordinator.trigger_background_refresh(app);
    Ok(())
}

#[tauri::command]
pub async fn resize_tray_popover(
    app: AppHandle,
    coordinator: State<'_, TrayCoordinator>,
    height: f64,
) -> Result<(), crate::error::AppError> {
    let clamped = clamp_popover_height(height).map_err(crate::error::AppError::window)?;
    if let Ok(mut guard) = coordinator.state.lock() {
        guard.popover_height = clamped;
    }
    if let Some(popover) = app.get_webview_window(TRAY_POPOVER_LABEL) {
        window_motion::resize_tray_popover_height(popover, TRAY_POPOVER_WIDTH, clamped)
            .await
            .map_err(crate::error::AppError::window)?;
    }
    Ok(())
}

#[tauri::command]
pub fn hide_tray_popover(app: AppHandle) -> Result<(), crate::error::AppError> {
    let app_for_main = app.clone();
    app.run_on_main_thread(move || {
        app_for_main
            .state::<TrayCoordinator>()
            .hide_popover_on_main(&app_for_main);
    })
    .map_err(|e| crate::error::AppError::window(e.to_string()))
}

#[tauri::command]
pub fn tray_open_main_window(
    app: AppHandle,
    action: Option<TrayMainWindowAction>,
) -> Result<(), crate::error::AppError> {
    let app_for_main = app.clone();
    app.run_on_main_thread(move || {
        app_for_main
            .state::<TrayCoordinator>()
            .restore_main_from_tray_on_main(&app_for_main, action);
    })
    .map_err(|e| crate::error::AppError::window(e.to_string()))
}

#[tauri::command]
pub fn tray_quit_app(app: AppHandle) -> Result<(), crate::error::AppError> {
    let app_for_main = app.clone();
    let _ = app.run_on_main_thread(move || {
        app_for_main
            .state::<TrayCoordinator>()
            .hide_popover_on_main(&app_for_main);
    });
    request_app_quit(&app);
    Ok(())
}

#[cfg(feature = "smoke-harness")]
#[tauri::command]
pub async fn verify_tray_smoke(app: AppHandle) -> Result<TrayStateSnapshot, String> {
    if !app.state::<DesktopLifecycle>().ui_smoke {
        return Err("Not running UI smoke mode".into());
    }
    if app.tray_by_id(TRAY_ID).is_none() {
        return Err("Menu bar tray icon was not initialized".into());
    }
    refresh::verify_refresh_queue(&app).await?;
    let snapshot = read_tray_state(app.clone())
        .await
        .map_err(|error| error.message)?;
    #[cfg(target_os = "macos")]
    let expected_glass = snapshot.liquid_glass == Some(true);
    // Verify main window can hide to background tray and cleanly restore back to visible:
    let (tx, rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
    let app_for_main = app.clone();
    app.run_on_main_thread(move || {
        let res = (|| -> Result<(), String> {
            #[cfg(target_os = "macos")]
            appearance::verify_liquid_glass_on_main(&app_for_main, expected_glass)?;
            let coordinator = app_for_main.state::<TrayCoordinator>();
            let main = app_for_main
                .get_webview_window("main")
                .ok_or("Missing main window")?;
            coordinator.hide_main_to_tray_on_main(&app_for_main);
            if main.is_visible().unwrap_or(true) {
                return Err("Main window remained visible after hide_main_to_tray".into());
            }
            coordinator.restore_main_from_tray_on_main(&app_for_main, None);
            if !main.is_visible().unwrap_or(false) {
                return Err("Main window did not restore after restore_main_from_tray".into());
            }
            Ok(())
        })();
        let _ = tx.send(res);
    })
    .map_err(|e| e.to_string())?;
    rx.await
        .map_err(|_| "Tray smoke verification did not run on main thread".to_string())??;
    Ok(snapshot)
}
