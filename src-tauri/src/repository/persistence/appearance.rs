use super::{
    STORAGE_FILE, StoredWorkbenchFile, ThemeKind, WorkbenchPersistence, read_existing_valid,
};
use crate::{i18n::LanguageKind, storage};
use std::path::Path;

pub(crate) fn read_persisted_appearance(storage_dir: &Path) -> (ThemeKind, Option<bool>) {
    read_existing_valid(&storage_dir.join(STORAGE_FILE))
        .map(|stored| (stored.theme, stored.liquid_glass))
        .unwrap_or_default()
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
        let _save_guard = self.last_revision.lock().await;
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
