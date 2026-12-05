//! Window material profiles, independent of when the platform applies them.

use std::sync::OnceLock;
use tauri::{Theme, window::Color};

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct DesktopCanvas {
    dark: [u8; 3],
    light: [u8; 3],
    #[cfg(target_os = "macos")]
    tray_glass_radius: f64,
}

fn desktop_canvas() -> &'static DesktopCanvas {
    static CANVAS: OnceLock<DesktopCanvas> = OnceLock::new();
    CANVAS.get_or_init(|| {
        serde_json::from_str(include_str!("../../../../shared/desktop-canvas.json"))
            .expect("shared/desktop-canvas.json must match the native canvas settings")
    })
}

pub(super) fn canvas_color(theme: Theme) -> Color {
    let canvas = desktop_canvas();
    let [r, g, b] = if theme == Theme::Light {
        canvas.light
    } else {
        canvas.dark
    };
    Color(r, g, b, 255)
}

#[derive(Clone, Copy)]
pub(crate) enum WindowChrome {
    Decorated,
    TrayPopover,
}

pub(in crate::window_motion) struct WindowMaterial {
    #[cfg(target_os = "macos")]
    pub(in crate::window_motion) glass: bool,
    #[cfg(target_os = "macos")]
    pub(in crate::window_motion) corner_radius: f64,
    #[cfg(target_os = "macos")]
    pub(in crate::window_motion) shadow: bool,
    pub(in crate::window_motion) background: Color,
}

impl WindowChrome {
    pub(super) fn material(self, glass: bool, theme: Theme) -> WindowMaterial {
        let tray = matches!(self, Self::TrayPopover);
        // The tray's solid card is painted by the WebView. Its native window must stay clear at the corners.
        WindowMaterial {
            #[cfg(target_os = "macos")]
            glass,
            #[cfg(target_os = "macos")]
            corner_radius: if tray {
                desktop_canvas().tray_glass_radius
            } else {
                0.0
            },
            #[cfg(target_os = "macos")]
            shadow: !(tray && glass),
            background: if tray || glass {
                Color(0, 0, 0, 0)
            } else {
                canvas_color(theme)
            },
        }
    }
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn tray_preserves_its_transparent_corners_and_only_glass_replaces_its_shadow() {
        for theme in [Theme::Light, Theme::Dark] {
            for glass in [false, true] {
                let tray = WindowChrome::TrayPopover.material(glass, theme);
                let decorated = WindowChrome::Decorated.material(glass, theme);
                assert_eq!(tray.background.3, 0);
                assert_eq!(tray.corner_radius, desktop_canvas().tray_glass_radius);
                assert_eq!(tray.shadow, !glass);
                assert_eq!(decorated.background.3, if glass { 0 } else { 255 });
                assert!(decorated.shadow);
                assert_eq!(decorated.corner_radius, 0.0);
            }
        }
    }
}
