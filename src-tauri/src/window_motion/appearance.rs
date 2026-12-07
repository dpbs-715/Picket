//! App-wide theme and native window materials. The tray publishes a projection,
//! but never changes the app's appearance while refreshing repository status.

mod material;
#[cfg(test)]
mod tests;

pub(crate) use material::WindowChrome;
#[cfg(target_os = "macos")]
pub(super) use material::WindowMaterial;
use material::canvas_color;

use crate::{
    commands::picket_data_dir,
    error::AppError,
    i18n::LanguageKind,
    repository::{
        persistence::{WorkbenchPersistence, read_persisted_appearance},
        types::ThemeKind,
    },
    tools_window::TOOLS_WINDOW_LABEL,
    tray::{TRAY_POPOVER_LABEL, TrayCoordinator},
};
use std::{path::Path, sync::Mutex};
use tauri::{AppHandle, Manager, State, Theme, WebviewWindow};
use tokio::sync::oneshot;

#[derive(Clone, Copy)]
struct Appearance {
    theme: ThemeKind,
    resolved: Theme,
    liquid_glass: Option<bool>,
}

pub(crate) struct AppearanceState {
    current: Mutex<Appearance>,
    glass_write: tokio::sync::Mutex<()>,
}

impl AppearanceState {
    pub(crate) fn restore(data_dir: Option<&Path>) -> Self {
        let (theme, saved_glass) = data_dir.map(read_persisted_appearance).unwrap_or_default();
        Self {
            current: Mutex::new(Appearance {
                theme,
                resolved: requested_theme(theme).unwrap_or(Theme::Dark),
                liquid_glass: resolve_liquid_glass(supports_liquid_glass(), saved_glass),
            }),
            glass_write: tokio::sync::Mutex::new(()),
        }
    }

    #[cfg(feature = "smoke-harness")]
    pub(crate) fn for_ui_smoke(mut self, check_liquid_glass: bool) -> Self {
        let current = self.current.get_mut().expect("appearance state poisoned");
        let supports_liquid_glass = current.liquid_glass.is_some();
        if !check_liquid_glass {
            current.liquid_glass = None;
        }
        println!(
            "{}",
            serde_json::json!({
                "type": "uiSmokeAppearance",
                "supportsLiquidGlass": supports_liquid_glass,
                "liquidGlass": current.liquid_glass
            })
        );
        self
    }

    fn snapshot(&self) -> Appearance {
        *self.current.lock().expect("appearance state poisoned")
    }

    pub(crate) fn preferences(&self) -> (ThemeKind, Option<bool>) {
        let current = self.snapshot();
        (current.theme, current.liquid_glass)
    }
}

fn resolve_liquid_glass(supported: bool, saved: Option<bool>) -> Option<bool> {
    supported.then_some(saved.unwrap_or(true))
}

fn supports_liquid_glass() -> bool {
    #[cfg(target_os = "macos")]
    {
        objc2::runtime::AnyClass::get(c"NSGlassEffectView").is_some()
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

fn requested_theme(theme: ThemeKind) -> Option<Theme> {
    match theme {
        ThemeKind::System => None,
        ThemeKind::Dark => Some(Theme::Dark),
        ThemeKind::Light => Some(Theme::Light),
    }
}

fn theme_name(theme: Theme) -> &'static str {
    if theme == Theme::Light {
        "light"
    } else {
        "dark"
    }
}

fn apply_material_on_main(
    window: &WebviewWindow,
    chrome: WindowChrome,
    appearance: Appearance,
) -> Result<(), String> {
    let material = chrome.material(appearance.liquid_glass == Some(true), appearance.resolved);
    #[cfg(target_os = "macos")]
    return super::platform::set_window_material_on_main(window, &material);
    #[cfg(not(target_os = "macos"))]
    window
        .set_background_color(Some(material.background))
        .map_err(|error| error.to_string())
}

pub(crate) fn initialize_window_material_on_main(window: &WebviewWindow, chrome: WindowChrome) {
    let current = window.state::<AppearanceState>().snapshot();
    if let Err(error) = apply_material_on_main(window, chrome, current) {
        eprintln!("Failed to set appearance for {}: {error}", window.label());
    }
}

pub(crate) fn initialize_main_appearance_on_main(window: &WebviewWindow) -> &'static str {
    let appearance = window.state::<AppearanceState>();
    let current = appearance.snapshot();
    let theme = requested_theme(current.theme);
    if let Err(error) = window.set_theme(theme) {
        eprintln!("Failed to set the startup theme: {error}");
    }
    let resolved = theme.unwrap_or_else(|| window.theme().unwrap_or(current.resolved));
    appearance
        .current
        .lock()
        .expect("appearance state poisoned")
        .resolved = resolved;
    initialize_window_material_on_main(window, WindowChrome::Decorated);
    theme_name(resolved)
}

async fn update_on_main<T: Send + 'static>(
    app: &AppHandle,
    update: impl FnOnce(&AppHandle) -> Result<T, String> + Send + 'static,
) -> Result<T, AppError> {
    let (send, receive) = oneshot::channel();
    let app_on_main = app.clone();
    app.run_on_main_thread(move || {
        let _ = send.send(update(&app_on_main));
    })
    .map_err(|error| AppError::window(error.to_string()))?;
    receive
        .await
        .map_err(|_| AppError::window("Appearance update did not run on the main thread"))?
        .map_err(AppError::window)
}

#[tauri::command]
pub async fn set_window_theme(app: AppHandle, theme: ThemeKind) -> Result<String, AppError> {
    update_on_main(&app, move |app| {
        let main = app
            .get_webview_window("main")
            .ok_or("Main window is unavailable")?;
        let appearance = app.state::<AppearanceState>();
        let target = requested_theme(theme);
        // On macOS this writes the NSApplication appearance, not a per-window preference.
        main.set_theme(target).map_err(|error| error.to_string())?;
        let resolved = target.unwrap_or_else(|| main.theme().unwrap_or(Theme::Dark));
        let current = {
            let mut current = appearance
                .current
                .lock()
                .expect("appearance state poisoned");
            current.theme = theme;
            current.resolved = resolved;
            *current
        };
        if current.liquid_glass != Some(true) {
            let background = canvas_color(resolved);
            let _ = main.set_background_color(Some(background));
            if let Some(tools) = app.get_webview_window(TOOLS_WINDOW_LABEL) {
                let _ = tools.set_background_color(Some(background));
            }
        }
        app.state::<TrayCoordinator>().refresh_from_app(app);
        Ok(theme_name(resolved).to_owned())
    })
    .await
}

fn live_windows_on_main(
    app: &AppHandle,
    main: WebviewWindow,
) -> [(Option<WebviewWindow>, WindowChrome); 3] {
    [
        (Some(main), WindowChrome::Decorated),
        (
            app.get_webview_window(TOOLS_WINDOW_LABEL),
            WindowChrome::Decorated,
        ),
        (
            app.get_webview_window(TRAY_POPOVER_LABEL),
            WindowChrome::TrayPopover,
        ),
    ]
}

fn update_liquid_glass_on_main(
    app: &AppHandle,
    main: WebviewWindow,
    enabled: bool,
) -> Result<(), String> {
    let appearance = app.state::<AppearanceState>();
    let previous = appearance.snapshot();
    let next = Appearance {
        liquid_glass: Some(enabled),
        ..previous
    };
    let windows = live_windows_on_main(app, main);
    apply_material_change(&windows, previous, next, |(window, chrome), appearance| {
        let Some(window) = window else {
            return Ok(());
        };
        apply_material_on_main(window, *chrome, appearance)
            .map_err(|error| format!("{}: {error}", window.label()))
    })?;
    *appearance
        .current
        .lock()
        .expect("appearance state poisoned") = next;
    app.state::<TrayCoordinator>().refresh_from_app(app);
    Ok(())
}

fn apply_material_change<W>(
    windows: &[W],
    previous: Appearance,
    next: Appearance,
    mut apply: impl FnMut(&W, Appearance) -> Result<(), String>,
) -> Result<(), String> {
    for (index, window) in windows.iter().enumerate() {
        if let Err(error) = apply(window, next) {
            // The failing window may have changed partially, so restore it as well.
            for window in windows[..=index].iter().rev() {
                if let Err(rollback) = apply(window, previous) {
                    eprintln!("Failed to restore window appearance: {rollback}");
                }
            }
            return Err(format!("Failed to apply window appearance: {error}"));
        }
    }
    Ok(())
}

async fn persist_glass_change(
    persistence: &WorkbenchPersistence,
    storage_dir: &Path,
    locale: LanguageKind,
    enabled: bool,
    apply: impl Future<Output = Result<(), AppError>>,
) -> Result<(), AppError> {
    let previous = persistence
        .save_liquid_glass(storage_dir, Some(enabled), locale)
        .await
        .map_err(AppError::storage)?;
    if let Err(error) = apply.await {
        if let Err(rollback) = persistence
            .save_liquid_glass(storage_dir, previous, locale)
            .await
        {
            eprintln!("Failed to restore the saved Liquid Glass preference: {rollback}");
        }
        return Err(error);
    }
    Ok(())
}

#[tauri::command]
pub async fn set_liquid_glass(
    app: AppHandle,
    window: WebviewWindow,
    appearance: State<'_, AppearanceState>,
    persistence: State<'_, WorkbenchPersistence>,
    enabled: bool,
) -> Result<bool, AppError> {
    if window.label() != "main" {
        return Err(AppError::window(
            "Open Picket Settings to change Liquid Glass",
        ));
    }
    // Serialize preference edits through native application, without holding the storage lock over AppKit work.
    let _change = appearance.glass_write.lock().await;
    if appearance.snapshot().liquid_glass.is_none() {
        return Ok(false);
    }
    let data_dir = picket_data_dir().map_err(AppError::storage)?;
    let locale = app.state::<TrayCoordinator>().current_locale();
    persist_glass_change(
        &persistence,
        &data_dir,
        locale,
        enabled,
        update_on_main(&app, move |app| {
            update_liquid_glass_on_main(app, window, enabled)
        }),
    )
    .await?;
    Ok(enabled)
}

#[cfg(all(target_os = "macos", feature = "smoke-harness"))]
pub(crate) fn verify_live_glass_on_main(main: &WebviewWindow) -> Result<(), String> {
    let app = main.app_handle();
    let enabled = app.state::<AppearanceState>().preferences().1 == Some(true);
    for (window, profile) in live_windows_on_main(app, main.clone()) {
        if let Some(window) = window {
            verify_window_material_on_main(&window, profile, enabled)?;
        }
    }
    Ok(())
}

#[cfg(all(target_os = "macos", feature = "smoke-harness"))]
pub(crate) fn verify_window_material_on_main(
    window: &WebviewWindow,
    chrome: WindowChrome,
    enabled: bool,
) -> Result<(), String> {
    let current = window.state::<AppearanceState>().snapshot();
    super::platform::verify_window_material_on_main(
        window,
        &chrome.material(enabled, current.resolved),
    )
}
