//! Align the main window's native controls with the overlaid workbench header.

use super::ffi::ns_window_ref;
use crate::window_motion::geometry::WORKBENCH_TITLEBAR_HEIGHT;
use block2::RcBlock;
use objc2::{
    MainThreadMarker,
    rc::{Retained, autoreleasepool},
    runtime::{NSObjectProtocol, ProtocolObject},
};
use objc2_app_kit::{
    NSButton, NSWindow, NSWindowButton, NSWindowDidEndLiveResizeNotification,
    NSWindowDidExitFullScreenNotification, NSWindowDidResizeNotification, NSWindowStyleMask,
    NSWindowWillCloseNotification,
};
use objc2_foundation::{NSNotification, NSNotificationCenter, NSPoint, NSRect};
use std::{cell::RefCell, ptr::NonNull};
use tauri::{WebviewWindow, WindowEvent};

const WINDOW_BUTTON_LEADING_INSET: f64 = 12.0;
const WINDOW_BUTTONS: [NSWindowButton; 3] = [
    NSWindowButton::CloseButton,
    NSWindowButton::MiniaturizeButton,
    NSWindowButton::ZoomButton,
];

thread_local! {
    static MAIN_TITLEBAR_OBSERVERS: RefCell<Vec<Retained<ProtocolObject<dyn NSObjectProtocol>>>> =
        const { RefCell::new(Vec::new()) };
}

/// Installs the layout on the AppKit thread before the main window is revealed.
pub(crate) fn install_main_titlebar_layout(window: &WebviewWindow) {
    autoreleasepool(|_| {
        // SAFETY: The startup coordinator calls this on the AppKit thread.
        if let Ok(native) = unsafe { ns_window_ref(window, "Main NSWindow is unavailable") } {
            observe_titlebar_resizes(native);
            align_window_buttons(native);
        }
    });
    let main = window.clone();
    window.on_window_event(move |event| {
        if matches!(
            event,
            WindowEvent::Focused(true)
                | WindowEvent::ScaleFactorChanged { .. }
                | WindowEvent::ThemeChanged(_)
        ) {
            align_main_titlebar(&main);
        }
    });
}

fn observe_titlebar_resizes(window: &NSWindow) {
    let center = NSNotificationCenter::defaultCenter();
    remove_titlebar_observers(&center);

    let align = RcBlock::new(|notification: NonNull<NSNotification>| {
        if MainThreadMarker::new().is_none() {
            return;
        }
        // SAFETY: Foundation supplies a live notification for the duration of the callback.
        let source = unsafe { notification.as_ref() }.object();
        if let Some(window) = source.and_then(|object| object.downcast::<NSWindow>().ok()) {
            align_window_buttons(&window);
        }
    });
    let close = RcBlock::new(|_: NonNull<NSNotification>| {
        if MainThreadMarker::new().is_some() {
            remove_titlebar_observers(&NSNotificationCenter::defaultCenter());
        }
    });

    // AppKit restores its default button positions during resize. Observe it synchronously
    // (no operation queue) so the correction happens before a queued Tauri event can arrive.
    // SAFETY: The blocks capture no state and only touch AppKit on its main thread.
    let observers = unsafe {
        [
            (NSWindowDidResizeNotification, &align),
            (NSWindowDidEndLiveResizeNotification, &align),
            (NSWindowDidExitFullScreenNotification, &align),
            (NSWindowWillCloseNotification, &close),
        ]
        .into_iter()
        .map(|(name, block)| {
            center.addObserverForName_object_queue_usingBlock(Some(name), Some(window), None, block)
        })
        .collect()
    };
    MAIN_TITLEBAR_OBSERVERS.set(observers);
}

fn remove_titlebar_observers(center: &NSNotificationCenter) {
    for observer in MAIN_TITLEBAR_OBSERVERS.take() {
        // SAFETY: Each token was registered with this notification center.
        unsafe { center.removeObserver(observer.as_ref()) };
    }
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
fn titlebar_button_centers(window: &NSWindow) -> Result<Vec<f64>, String> {
    let height = window.frame().size.height;
    WINDOW_BUTTONS
        .into_iter()
        .map(|kind| {
            let button = window
                .standardWindowButton(kind)
                .ok_or("Missing native window button")?;
            Ok(height - button_frame_in_window(&button).mid().y)
        })
        .collect()
}

#[cfg(feature = "smoke-harness")]
fn verify_horizontal_resize(window: &NSWindow) -> Result<(), String> {
    let initial_frame = window.frame();
    let expected_center = WORKBENCH_TITLEBAR_HEIGHT / 2.0;
    // Resize and inspect synchronously. A later IPC read would let a queued
    // Tauri resize event put the buttons back and hide the jump.
    let result = [48.0, 96.0, 24.0, 0.0].into_iter().try_for_each(|delta| {
        let mut frame = initial_frame;
        frame.size.width += delta;
        window.setFrame_display(frame, true);
        window.displayIfNeeded();
        if window.frame().size != frame.size {
            return Err(format!("Could not resize the main window to {:?}", frame.size));
        }
        let centers = titlebar_button_centers(window)?;
        if centers.iter().any(|center| (center - expected_center).abs() > 0.25) {
            return Err(format!(
                "Native titlebar buttons moved during horizontal resize to {}pt: expected {expected_center}, got {centers:?}",
                frame.size.width
            ));
        }
        Ok(())
    });
    if window.frame() != initial_frame {
        window.setFrame_display(initial_frame, true);
    }
    result
}

#[cfg(feature = "smoke-harness")]
pub(crate) async fn read_titlebar_button_centers(
    window: WebviewWindow,
    check_horizontal_resize: bool,
) -> Result<Vec<f64>, String> {
    use crate::window_motion::appearance::verify_live_glass_on_main;

    let (tx, rx) = tokio::sync::oneshot::channel();
    let main = window.clone();
    window
        .run_on_main_thread(move || {
            let result = autoreleasepool(|_| {
                verify_live_glass_on_main(&main)?;
                let window = unsafe { ns_window_ref(&main, "Main NSWindow is unavailable") }?;
                if check_horizontal_resize {
                    verify_horizontal_resize(window)?;
                }
                titlebar_button_centers(window)
            });
            let _ = tx.send(result);
        })
        .map_err(|error| error.to_string())?;
    rx.await
        .map_err(|_| "Window button inspection did not run on main thread".to_string())?
}
