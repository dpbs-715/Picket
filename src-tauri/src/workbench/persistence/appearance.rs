use super::{
    PersistedWindowPreferences, STORAGE_FILE, StoredWorkbenchFile, ThemeKind, WorkbenchPersistence,
    read_existing_valid,
};
use crate::{i18n::LanguageKind, storage};
use std::path::Path;

/// Geometry and theme must come from the same disk revision before either
/// window is shown. Hydration still reads live state under its writer lock.
#[derive(Default)]
pub(crate) struct StartupPreferences {
    pub theme: ThemeKind,
    pub liquid_glass: Option<bool>,
    pub window: Option<PersistedWindowPreferences>,
}

impl StartupPreferences {
    pub(crate) fn read(storage_dir: &Path) -> Self {
        read_existing_valid(&storage_dir.join(STORAGE_FILE))
            .map(|stored| Self {
                theme: stored.theme,
                liquid_glass: stored.liquid_glass,
                window: stored.window_preferences,
            })
            .unwrap_or_default()
    }
}

#[cfg(test)]
pub(crate) fn read_persisted_appearance(storage_dir: &Path) -> (ThemeKind, Option<bool>) {
    let startup = StartupPreferences::read(storage_dir);
    (startup.theme, startup.liquid_glass)
}

impl WorkbenchPersistence {
    /// Returns the previous choice so a failed material change can restore it, including an unset preference.
    pub(crate) async fn save_liquid_glass(
        &self,
        storage_dir: &Path,
        preference: Option<bool>,
        locale: LanguageKind,
    ) -> Result<Option<bool>, String> {
        // Workbench autosaves preserve this independently edited preference.
        let _save_guard = self.writer.lock().await;
        let storage_dir = storage_dir.to_owned();
        let path = storage_dir.join(STORAGE_FILE);
        storage::run_blocking_locked(path.clone(), move || {
            let mut stored = match std::fs::read(&path) {
                Ok(bytes) => super::parse_workbench_bytes(&bytes).ok_or_else(|| {
                    storage::backup_corrupt_copy(&path, &bytes);
                    "Picket could not read the saved workbench settings".to_owned()
                })?,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    StoredWorkbenchFile::empty(locale)
                }
                Err(error) => return Err(error.to_string()),
            };
            let previous = stored.liquid_glass;
            if previous != preference {
                stored.liquid_glass = preference;
                storage::write_json_atomic(&storage_dir, &path, &stored, false)?;
            }
            Ok(previous)
        })
        .await
    }
}
