//! Settings cleanup: independently preview and revalidate each selected category.
use crate::{
    actions::CustomActionCoordinator,
    storage::cleanup::{
        CleanupEstimate, CleanupGroup, CleanupPreview, CleanupReport, CleanupSelection,
    },
    temporary,
};
use std::path::{Path, PathBuf};

mod sizes;
#[cfg(test)]
mod tests;

async fn scratch(
    root: PathBuf,
    expected: Option<CleanupGroup>,
) -> Result<(CleanupEstimate, u32, bool), String> {
    tokio::task::spawn_blocking(move || {
        let entries = temporary::idle(&root).map_err(|e| e.to_string())?;
        let group = CleanupGroup::of(&entries)?;
        let bytes = if expected.is_none() {
            sizes::file_bytes(entries.iter().map(temporary::IdleScratch::path))
        } else {
            None
        };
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
        Ok((CleanupEstimate { group, bytes }, removed, failed))
    })
    .await
    .map_err(|e| e.to_string())?
}

async fn preview_groups(
    actions: &CustomActionCoordinator,
    dir: &Path,
    root: PathBuf,
) -> (Option<CleanupEstimate>, Option<CleanupEstimate>) {
    let (temporary, history) =
        tokio::join!(scratch(root, None), actions.completed_history(dir, None));
    (
        temporary.ok().map(|(estimate, ..)| estimate),
        history.ok().map(|(estimate, _)| estimate),
    )
}

pub(crate) async fn preview(
    actions: &CustomActionCoordinator,
    dir: &Path,
    root: PathBuf,
) -> CleanupPreview {
    #[cfg(debug_assertions)]
    let builds = tokio::task::spawn_blocking(|| {
        sizes::build_directories(Path::new(env!("CARGO_MANIFEST_DIR")))
    });
    let (temporary, history) = preview_groups(actions, dir, root).await;
    CleanupPreview {
        temporary,
        history,
        #[cfg(debug_assertions)]
        builds: builds.await.unwrap_or_default(),
        #[cfg(not(debug_assertions))]
        builds: Vec::new(),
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
