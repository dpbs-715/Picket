//! One pair of AppKit layers for both decorated windows and the tray popover.

use super::ffi::{main_thread_marker, ns_window_ref, set_window_has_shadow, set_window_opaque};
use crate::window_motion::appearance::WindowMaterial;
use objc2::rc::{Retained, autoreleasepool};
use objc2_app_kit::{
    NSAutoresizingMaskOptions, NSGlassEffectView, NSGlassEffectViewStyle,
    NSUserInterfaceItemIdentification, NSView, NSVisualEffectBlendingMode, NSVisualEffectMaterial,
    NSVisualEffectState, NSVisualEffectView, NSWindowOrderingMode,
};
use objc2_foundation::{NSRect, NSString, ns_string};
use tauri::WebviewWindow;

const BACKDROP_OPACITY: f64 = 0.22;
const FILL_WINDOW: NSAutoresizingMaskOptions = NSAutoresizingMaskOptions::from_bits_retain(
    NSAutoresizingMaskOptions::ViewWidthSizable.bits()
        | NSAutoresizingMaskOptions::ViewHeightSizable.bits(),
);

fn glass_id() -> &'static NSString {
    ns_string!("dev.picket.window.glass")
}

fn backdrop_id() -> &'static NSString {
    ns_string!("dev.picket.window.glass-blur")
}

fn material_layer(content: &NSView, identifier: &NSString) -> Option<(usize, Retained<NSView>)> {
    content
        .subviews()
        .iter()
        .enumerate()
        .find(|(_, view)| view.identifier().as_deref() == Some(identifier))
}

fn backdrop_with_frame(
    frame: NSRect,
    radius: f64,
) -> Result<Retained<NSVisualEffectView>, &'static str> {
    let backdrop = NSVisualEffectView::initWithFrame(main_thread_marker().alloc(), frame);
    backdrop.setIdentifier(Some(backdrop_id()));
    backdrop.setBlendingMode(NSVisualEffectBlendingMode::BehindWindow);
    backdrop.setMaterial(NSVisualEffectMaterial::Popover);
    backdrop.setState(NSVisualEffectState::Active);
    backdrop.setAlphaValue(BACKDROP_OPACITY);
    backdrop.setAutoresizingMask(FILL_WINDOW);
    backdrop.setWantsLayer(true);
    if radius > 0.0 {
        let layer = backdrop.layer().ok_or("Missing glass backdrop layer")?;
        layer.setCornerRadius(radius);
        layer.setMasksToBounds(true);
    }
    Ok(backdrop)
}

pub(in crate::window_motion) fn set_window_material_on_main(
    window: &WebviewWindow,
    material: &WindowMaterial,
) -> Result<(), String> {
    autoreleasepool(|_| {
        let native = unsafe { ns_window_ref(window, "NSWindow pointer is unavailable") }?;
        let content = native.contentView().ok_or("Missing window content view")?;
        let glass = material_layer(&content, glass_id());
        let backdrop = material_layer(&content, backdrop_id());
        // Build both views before mutating the window. A partial pair never gets drawn.
        let replacement = if material.glass && (glass.is_none() || backdrop.is_none()) {
            let frame = content.bounds();
            let backdrop = backdrop_with_frame(frame, material.corner_radius)?;
            let glass = NSGlassEffectView::initWithFrame(main_thread_marker().alloc(), frame);
            glass.setIdentifier(Some(glass_id()));
            glass.setStyle(NSGlassEffectViewStyle::Clear);
            glass.setCornerRadius(material.corner_radius);
            glass.setAutoresizingMask(FILL_WINDOW);
            Some((glass, backdrop))
        } else {
            None
        };

        window
            .set_background_color(Some(material.background))
            .map_err(|error| error.to_string())?;
        set_window_opaque(native, material.background.3 == 255);
        set_window_has_shadow(native, material.shadow);
        if !material.glass || replacement.is_some() {
            for (_, view) in [glass, backdrop].into_iter().flatten() {
                view.removeFromSuperview();
            }
        }
        if let Some((glass, backdrop)) = replacement {
            content.addSubview_positioned_relativeTo(&glass, NSWindowOrderingMode::Below, None);
            content.addSubview_positioned_relativeTo(&backdrop, NSWindowOrderingMode::Below, None);
        }
        Ok(())
    })
}

#[cfg(feature = "smoke-harness")]
pub(in crate::window_motion) fn verify_window_material_on_main(
    window: &WebviewWindow,
    expected: &WindowMaterial,
) -> Result<(), String> {
    use crate::window_motion::geometry::FRAME_EPSILON;

    autoreleasepool(|_| {
        let native = unsafe { ns_window_ref(window, "NSWindow pointer is unavailable") }?;
        let content = native.contentView().ok_or("Missing window content view")?;
        let glass = material_layer(&content, glass_id());
        let backdrop = material_layer(&content, backdrop_id());
        let alpha = native.backgroundColor().alphaComponent();
        if glass.is_some() != expected.glass
            || backdrop.is_some() != expected.glass
            || native.isOpaque() != (expected.background.3 == 255)
            || native.hasShadow() != expected.shadow
            || (alpha - f64::from(expected.background.3) / 255.0).abs() > f64::EPSILON
        {
            return Err(format!(
                "Material mismatch for {} (expected glass={}, present={}, blur={}, opaque={}, shadow={}, alpha={alpha})",
                window.label(),
                expected.glass,
                glass.is_some(),
                backdrop.is_some(),
                native.isOpaque(),
                native.hasShadow(),
            ));
        }
        if let (Some((glass_index, glass)), Some((blur_index, backdrop))) = (glass, backdrop) {
            let glass = glass
                .downcast::<NSGlassEffectView>()
                .map_err(|_| "Missing native window glass type")?;
            let backdrop = backdrop
                .downcast::<NSVisualEffectView>()
                .map_err(|_| "Missing native window backdrop type")?;
            let radius = glass.cornerRadius();
            if glass.style() != NSGlassEffectViewStyle::Clear
                || (radius - expected.corner_radius).abs() > FRAME_EPSILON
                || (radius > 0.0
                    && !backdrop.layer().is_some_and(|layer| {
                        layer.masksToBounds()
                            && (layer.cornerRadius() - radius).abs() <= FRAME_EPSILON
                    }))
                || blur_index >= glass_index
                || backdrop.material() != NSVisualEffectMaterial::Popover
                || backdrop.blendingMode() != NSVisualEffectBlendingMode::BehindWindow
                || (backdrop.alphaValue() - BACKDROP_OPACITY).abs() > 0.001
            {
                return Err(format!(
                    "{} must use clear glass above soft blur with matching corners",
                    window.label()
                ));
            }
            let frame = glass.frame();
            let bounds = content.bounds();
            let deltas = [
                frame.origin.x - bounds.origin.x,
                frame.origin.y - bounds.origin.y,
                frame.size.width - bounds.size.width,
                frame.size.height - bounds.size.height,
            ];
            if backdrop.frame() != frame || deltas.iter().any(|delta| delta.abs() > FRAME_EPSILON) {
                return Err(format!(
                    "Glass and blur did not fill {} (glass={frame:?}, content={bounds:?})",
                    window.label()
                ));
            }
        }
        Ok(())
    })
}
