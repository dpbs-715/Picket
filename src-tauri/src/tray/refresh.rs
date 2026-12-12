//! Serialize both tray snapshot capture and presentation on the native main thread.

use super::{
    TRAY_ID, TRAY_POPOVER_LABEL, TRAY_STATE_EVENT, TrayCoordinator, TrayStateSnapshot,
    build_tray_state_snapshot,
    popover::tray_icon_image,
    state::{build_tray_tooltip, tray_needs_attention},
};
use crate::{
    actions::CustomActionCoordinator, i18n::LanguageKind, repository::RepositoryStore,
    runner::RunProcessManager, tools_window::TOOLS_WINDOW_LABEL, updater::UpdateManager,
    window_motion::appearance::AppearanceState,
};
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Emitter, Manager};

impl TrayCoordinator {
    /// Request a coalesced refresh without blocking the caller on AppKit.
    pub fn refresh_from_app(&self, app: &AppHandle) {
        if self.refresh_queued.swap(true, Ordering::SeqCst) {
            return;
        }
        let app_for_main = app.clone();
        if app
            .run_on_main_thread(move || {
                let coordinator = app_for_main.state::<TrayCoordinator>();
                // Clear before reading stores so a change during this refresh queues another one.
                coordinator.refresh_queued.store(false, Ordering::SeqCst);
                let _ = coordinator.refresh_from_app_on_main(&app_for_main);
            })
            .is_err()
        {
            self.refresh_queued.store(false, Ordering::SeqCst);
        }
    }

    /// Workers only schedule refreshes, never capture a snapshot for later delivery.
    pub(super) fn refresh_from_app_on_main(&self, app: &AppHandle) -> TrayStateSnapshot {
        let snapshots = app.state::<RepositoryStore>().cached_summaries_in_order();
        let sessions = app
            .state::<CustomActionCoordinator>()
            .session_summaries(&snapshots);
        let running_services = app
            .try_state::<RunProcessManager>()
            .map(|m| m.active_snapshots().into_iter().map(Into::into).collect())
            .unwrap_or_default();
        let has_update = app.state::<UpdateManager>().has_update();
        let refreshing = self.refreshing.load(Ordering::SeqCst);
        let (locale, active_worktree_id) = self
            .state
            .lock()
            .map(|g| (g.locale, g.active_worktree_id.clone()))
            .unwrap_or((LanguageKind::En, None));
        let (theme, liquid_glass) = app.state::<AppearanceState>().preferences();

        let mut snapshot = build_tray_state_snapshot(
            &snapshots,
            &sessions,
            running_services,
            active_worktree_id.as_deref(),
            locale,
            theme,
            has_update,
            refreshing,
        );
        snapshot.liquid_glass = liquid_glass;
        self.publish_snapshot_on_main(app, &snapshot);
        snapshot
    }

    fn publish_snapshot_on_main(&self, app: &AppHandle, snapshot: &TrayStateSnapshot) {
        let attention = tray_needs_attention(snapshot);
        let tooltip = build_tray_tooltip(snapshot);
        let (icon_changed, tooltip_changed, snapshot_changed, appearance_changed) = {
            let Ok(mut guard) = self.state.lock() else {
                return;
            };
            let icon_changed = guard.badge_active != attention;
            let tooltip_changed = guard.last_tooltip != tooltip;
            let snapshot_changed = guard.snapshot != *snapshot;
            let appearance_changed = guard.snapshot.locale != snapshot.locale
                || guard.snapshot.theme != snapshot.theme
                || guard.snapshot.liquid_glass != snapshot.liquid_glass;
            guard.snapshot = snapshot.clone();
            guard.badge_active = attention;
            guard.last_tooltip = tooltip.clone();
            (
                icon_changed,
                tooltip_changed,
                snapshot_changed,
                appearance_changed,
            )
        };

        if let Some(tray) = app.tray_by_id(TRAY_ID) {
            if icon_changed {
                let _ = tray.set_icon(Some(tray_icon_image(attention)));
                let _ = tray.set_icon_as_template(true);
            }
            if tooltip_changed {
                let _ = tray.set_tooltip(Some(tooltip));
            }
        }

        if snapshot_changed && let Some(popover) = app.get_webview_window(TRAY_POPOVER_LABEL) {
            let _ = popover.emit_to(TRAY_POPOVER_LABEL, TRAY_STATE_EVENT, snapshot);
        }
        if appearance_changed && let Some(tools) = app.get_webview_window(TOOLS_WINDOW_LABEL) {
            let _ = tools.emit_to(TOOLS_WINDOW_LABEL, TRAY_STATE_EVENT, snapshot);
        }
    }
}

#[cfg(feature = "smoke-harness")]
pub(super) async fn verify_refresh_queue(app: &AppHandle) -> Result<(), String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    let main_app = app.clone();
    app.run_on_main_thread(move || {
        let coordinator = main_app.state::<TrayCoordinator>();
        let original = coordinator.current_locale();
        let published_theme = coordinator
            .state
            .lock()
            .ok()
            .map(|state| state.snapshot.locale);
        let latest = if original == LanguageKind::En {
            LanguageKind::Zh
        } else {
            LanguageKind::En
        };
        let intermediate = original;
        // The worker must be able to queue refreshes without waiting for this callback,
        // and its requests must not publish from the worker itself.
        let worker_app = main_app.clone();
        let (before_publish_tx, before_publish_rx) = std::sync::mpsc::channel();
        let (queued_tx, queued_rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let coordinator = worker_app.state::<TrayCoordinator>();
            coordinator.set_ui_context(&worker_app, Some(intermediate), None);
            coordinator.set_ui_context(&worker_app, Some(latest), None);
            let check_app = worker_app.clone();
            let _ = worker_app.run_on_main_thread(move || {
                let coordinator = check_app.state::<TrayCoordinator>();
                let actual = coordinator
                    .state
                    .lock()
                    .ok()
                    .map(|state| state.snapshot.locale);
                coordinator.set_ui_context(&check_app, Some(original), None);
                let result = if before_publish_rx.try_recv() != Ok((true, published_theme)) {
                    Err("Tray snapshot was published outside the main thread".to_owned())
                } else if actual != Some(latest) {
                    Err("Queued tray refresh did not publish the latest context".to_owned())
                } else {
                    Ok(())
                };
                let _ = tx.send(result);
            });
            let _ = queued_tx.send(());
        });
        let queued = queued_rx
            .recv_timeout(std::time::Duration::from_secs(2))
            .is_ok();
        let before_publish = coordinator
            .state
            .lock()
            .ok()
            .map(|state| state.snapshot.locale);
        let _ = before_publish_tx.send((queued, before_publish));
    })
    .map_err(|e| e.to_string())?;
    rx.await
        .map_err(|_| "Tray refresh verification did not complete".to_owned())?
}
