//! Settings cleanup: independently preview and revalidate each selected category.
use crate::{
    actions::CustomActionCoordinator,
    storage::cleanup::{CleanupGroup, CleanupReport, CleanupSelection},
    temporary,
};
use std::path::{Path, PathBuf};

#[cfg(test)]
mod tests;

async fn scratch(
    root: PathBuf,
    expected: Option<CleanupGroup>,
) -> Result<(CleanupGroup, u32, bool), String> {
    tokio::task::spawn_blocking(move || {
        let entries = temporary::idle(&root).map_err(|e| e.to_string())?;
        let group = CleanupGroup::of(&entries)?;
        let mut removed = 0;
        let mut failed = false;
        if expected.as_ref() == Some(&group) {
            for entry in entries {
                if entry.remove() {
                    removed += 1;
                } else {
                    failed = true;
                }
            }
        }
        Ok((group, removed, failed))
    })
    .await
    .map_err(|e| e.to_string())?
}

pub(crate) async fn preview(
    actions: &CustomActionCoordinator,
    dir: &Path,
    root: PathBuf,
) -> CleanupSelection {
    let (temporary, history) =
        tokio::join!(scratch(root, None), actions.completed_history(dir, None));
    CleanupSelection {
        temporary: temporary.ok().map(|(group, ..)| group),
        history: history.ok().map(|(group, _)| group),
    }
}

pub(crate) async fn clean(
    actions: &CustomActionCoordinator,
    dir: &Path,
    root: PathBuf,
    selection: CleanupSelection,
) -> CleanupReport {
    let mut report = CleanupReport::default();
    if let Some(history) = selection.history {
        let count = history.count;
        match actions.completed_history(dir, Some(history)).await {
            Ok((_, removed)) => report.removed_run_ids = removed,
            Err(_) => report.failed = true,
        }
        report.skipped = count.saturating_sub(report.removed_run_ids.len() as u32);
    }
    if let Some(temporary) = selection.temporary {
        let count = temporary.count;
        match scratch(root, Some(temporary)).await {
            Ok((_, removed, failed)) => {
                report.temporary_removed = removed;
                report.failed |= failed;
            }
            Err(_) => report.failed = true,
        }
        report.skipped = report
            .skipped
            .saturating_add(count.saturating_sub(report.temporary_removed));
    }
    report
}
