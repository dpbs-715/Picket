use super::*;
use crate::{error::ErrorCategory, workbench::persistence::read_persisted_appearance};
use std::cell::Cell;

#[test]
fn liquid_glass_defaults_on_only_when_the_platform_supports_it() {
    assert_eq!(resolve_liquid_glass(true, None), Some(true));
    assert_eq!(resolve_liquid_glass(true, Some(false)), Some(false));
    assert_eq!(resolve_liquid_glass(true, Some(true)), Some(true));
    for saved in [None, Some(false), Some(true)] {
        assert_eq!(resolve_liquid_glass(false, saved), None);
    }
}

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
        .save_liquid_glass(storage.path(), Some(true), locale)
        .await
        .unwrap();

    let windows = ["main", "run-logs", "tray-popover"].map(|label| (label, Cell::new(true)));
    let mut attempts = Vec::new();
    let error = persist_glass_change(&persistence, storage.path(), locale, false, async {
        assert_eq!(
            read_persisted_appearance(storage.path()),
            (previous.theme, Some(false))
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
        (previous.theme, Some(true))
    );
}

#[tokio::test]
async fn a_failed_glass_change_restores_an_unset_preference() {
    let storage = tempfile::tempdir().unwrap();
    let persistence = WorkbenchPersistence::default();
    let result = persist_glass_change(
        &persistence,
        storage.path(),
        LanguageKind::En,
        false,
        async {
            assert_eq!(read_persisted_appearance(storage.path()).1, Some(false));
            Err(AppError::window("Could not apply the window material"))
        },
    )
    .await;

    assert!(result.is_err());
    assert_eq!(read_persisted_appearance(storage.path()).1, None);
}
