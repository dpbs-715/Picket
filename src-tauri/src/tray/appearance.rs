//! Verify the tray profile while the popover is visible in the native smoke suite.

use super::popover::{
    TRAY_POPOVER_DEFAULT_HEIGHT, TRAY_POPOVER_WIDTH, ensure_tray_popover_window_on_main,
};
use crate::window_motion::{
    self,
    appearance::{WindowChrome, verify_window_material_on_main},
};

pub(super) fn verify_liquid_glass_on_main(
    app: &tauri::AppHandle,
    expected: bool,
) -> Result<(), String> {
    let popover = ensure_tray_popover_window_on_main(app, TRAY_POPOVER_DEFAULT_HEIGHT)
        .ok_or("Missing tray popover window")?;
    let (_, primary, primary_height) = window_motion::read_monitors_with_scale_on_main(&popover);
    let (area, _) = primary.ok_or("Missing primary tray display")?;
    window_motion::show_tray_popover_on_main(
        &popover,
        area.x + 16.0,
        area.y + 16.0,
        TRAY_POPOVER_WIDTH,
        TRAY_POPOVER_DEFAULT_HEIGHT,
        primary_height,
    )?;
    let proof = verify_window_material_on_main(&popover, WindowChrome::TrayPopover, expected);
    popover.hide().map_err(|error| error.to_string())?;
    proof
}
