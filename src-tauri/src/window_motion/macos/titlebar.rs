//! Align the main window's native controls with the overlaid workbench header.

use super::ffi::ns_window_ref;
use crate::window_motion::geometry::WORKBENCH_TITLEBAR_HEIGHT;
use objc2::rc::autoreleasepool;
use objc2_app_kit::{NSButton, NSWindow, NSWindowButton, NSWindowStyleMask};
use objc2_foundation::{NSPoint, NSRect};
use tauri::{WebviewWindow, WindowEvent};

const WINDOW_BUTTON_LEADING_INSET: f64 = 12.0;
const WINDOW_BUTTONS: [NSWindowButton; 3] = [
    NSWindowButton::CloseButton,
    NSWindowButton::MiniaturizeButton,
    NSWindowButton::ZoomButton,
];

pub(crate) fn install_main_titlebar_layout(window: &WebviewWindow) {
    align_main_titlebar(window);
    let main = window.clone();
    window.on_window_event(move |event| {
        // AppKit can lay out the native controls again on resize (including leaving fullscreen
        // and changing modes), focus, or when the display or system appearance changes.
        if matches!(
            event,
            WindowEvent::Resized(_)
                | WindowEvent::Focused(true)
                | WindowEvent::ScaleFactorChanged { .. }
                | WindowEvent::ThemeChanged(_)
        ) {
            align_main_titlebar(&main);
        }
    });
}

fn align_main_titlebar(window: &WebviewWindow) {
    let main = window.clone();
    let _ = window.run_on_main_thread(move || {
        autoreleasepool(|_| {
            if let Ok(window) = unsafe { ns_window_ref(&main, "Main NSWindow is unavailable") } {
                align_window_buttons(window);
            }
        });
    });
}

fn button_frame_in_window(button: &NSButton) -> NSRect {
    button.convertRect_toView(button.bounds(), None)
}

fn align_window_buttons(window: &NSWindow) {
    if window.styleMask().contains(NSWindowStyleMask::FullScreen) {
        return;
    }
    let Some(close) = window.standardWindowButton(NSWindowButton::CloseButton) else {
        return;
    };
    let dx = WINDOW_BUTTON_LEADING_INSET - button_frame_in_window(&close).origin.x;
    let center_y = window.frame().size.height - WORKBENCH_TITLEBAR_HEIGHT / 2.0;

    // Tauri's traffic-light y offset changes the height of the AppKit titlebar container,
    // not the center of a button. Align the actual button frames and keep their native spacing.
    for button in WINDOW_BUTTONS
        .into_iter()
        .filter_map(|kind| window.standardWindowButton(kind))
    {
        // SAFETY: The window and its attached button hierarchy are alive on the main thread.
        let Some(parent) = (unsafe { button.superview() }) else {
            continue;
        };
        let current = button_frame_in_window(&button).mid();
        let target = NSPoint::new(current.x + dx, center_y);
        if current != target {
            let current = parent.convertPoint_fromView(current, None);
            let target = parent.convertPoint_fromView(target, None);
            let origin = button.frame().origin;
            button.setFrameOrigin(NSPoint::new(
                origin.x + (target.x - current.x),
                origin.y + (target.y - current.y),
            ));
        }
    }
}

#[cfg(feature = "smoke-harness")]
pub(crate) async fn read_titlebar_button_centers(
    window: WebviewWindow,
) -> Result<Vec<f64>, String> {
    use crate::window_motion::appearance::verify_live_glass_on_main;

    let (tx, rx) = tokio::sync::oneshot::channel();
    let main = window.clone();
    window
        .run_on_main_thread(move || {
            let result = autoreleasepool(|_| {
                verify_live_glass_on_main(&main)?;
                let window = unsafe { ns_window_ref(&main, "Main NSWindow is unavailable") }?;
                let height = window.frame().size.height;
                WINDOW_BUTTONS
                    .into_iter()
                    .map(|kind| {
                        let button = window
                            .standardWindowButton(kind)
                            .ok_or("Missing native window button")?;
                        Ok(height - button_frame_in_window(&button).mid().y)
                    })
                    .collect::<Result<Vec<f64>, String>>()
            });
            let _ = tx.send(result);
        })
        .map_err(|error| error.to_string())?;
    rx.await
        .map_err(|_| "Window button inspection did not run on main thread".to_string())?
}
