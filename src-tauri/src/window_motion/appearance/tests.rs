use super::*;
use crate::error::ErrorCategory;
use std::cell::Cell;

#[tokio::test]
async fn a_partially_updated_window_batch_restores_native_and_saved_glass() {
    let storage = tempfile::tempdir().unwrap();
    let persistence = WorkbenchPersistence::default();
    let locale = LanguageKind::En;
    let previous = Appearance {
        theme: ThemeKind::System,
        resolved: Theme::Dark,
        liquid_glass: Some(true),
    };
    let next = Appearance {
        liquid_glass: Some(false),
        ..previous
    };
    persistence
        .save_liquid_glass(storage.path(), true, locale)
        .await
        .unwrap();

    let windows = ["main", "run-logs", "tray-popover"].map(|label| (label, Cell::new(true)));
    let mut attempts = Vec::new();
    let error = persist_glass_change(&persistence, storage.path(), locale, true, false, async {
        assert_eq!(
            read_persisted_appearance(storage.path()),
            (previous.theme, false)
        );
        apply_material_change(&windows, previous, next, |(label, glass), material| {
            let enabled = material.liquid_glass.unwrap();
            attempts.push((*label, enabled));
            glass.set(enabled);
            if *label == "run-logs" && !enabled {
                return Err("run-logs could not finish applying its material".into());
            }
            Ok(())
        })
        .map_err(AppError::window)
    })
    .await
    .unwrap_err();

    assert_eq!(error.category, ErrorCategory::Window);
    assert!(error.message.contains("run-logs"));
    assert_eq!(
        attempts,
        [
            ("main", false),
            ("run-logs", false),
            ("run-logs", true),
            ("main", true)
        ]
    );
    assert!(windows.iter().all(|(_, glass)| glass.get()));
    assert_eq!(
        read_persisted_appearance(storage.path()),
        (previous.theme, true)
    );
}
