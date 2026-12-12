//! One freshness window for porcelain, logical index entries, gitlinks and drafts.
//! Every write verification starts a new window, with a complete index and no UI stats.

use super::{
    stats::LineStats,
    working::{WorkingMeta, collect_working_meta, hash_and_measure_working_file},
};
use crate::{
    error::{AppError, AppErrorCode},
    i18n::{self, LanguageKind},
    repository::{
        RepositoryStore, Result,
        branches::BranchState,
        hash, parse,
        runner::{GitReader, StageSnapshot},
        submodule,
    },
};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
};

type ScanResult<T> = std::result::Result<T, AppError>;

fn git_error(message: String) -> AppError {
    AppError::git(AppErrorCode::GitFailed, message)
}

fn changed(locale: LanguageKind) -> AppError {
    AppError::repository(
        AppErrorCode::RepoChangedDuringRead,
        i18n::repository::repo_changed_during_read_error(locale),
    )
    .with_retryable(true)
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Purpose {
    Snapshot,
    Verify,
}

pub(super) struct Scan {
    pub status: parse::Status,
    before: Vec<u8>,
    initial: BTreeMap<String, WorkingMeta>,
    gitlinks: BTreeMap<String, String>,
    reader: GitReader,
    root: PathBuf,
    locale: LanguageKind,
    purpose: Purpose,
}

pub(super) struct CheckedScan {
    pub status: parse::Status,
    pub branch: BranchState,
    pub stats: LineStats,
}

impl Scan {
    pub async fn begin(
        store: &RepositoryStore,
        root: &Path,
        locale: LanguageKind,
        purpose: Purpose,
    ) -> ScanResult<Self> {
        let reader = store
            .inner
            .reader
            .with_locale(locale)
            .for_worktree(root)
            .await
            .map_err(git_error)?;
        let before = reader
            .bytes(root, parse::WORKTREE_STATUS_ARGS)
            .await
            .map_err(git_error)?;
        let root = root.to_path_buf();
        let mut scan = tokio::task::spawn_blocking(move || {
            let status = parse::status_with_locale(&before, locale)?;
            if purpose == Purpose::Snapshot && status.entries.len() > 10_000 {
                return Err(i18n::repository::repo_too_many_changes_error(locale).into());
            }
            // Collect before filtering the UI list: branch guards also protect staged
            // drafts and both sides of renames, but never descend into submodules.
            let modules = parse::changed_submodule_paths(&status.entries);
            let paths: BTreeSet<_> = status
                .entries
                .iter()
                .flat_map(parse::StatusEntry::paths)
                .filter(|path| {
                    !modules
                        .iter()
                        .any(|module| parse::path_conflicts_with_submodule(path, module))
                })
                .collect();
            let mut initial = BTreeMap::new();
            for path in paths {
                if reader.cancelled() {
                    return Err(i18n::repository::repo_shutting_down_error(locale).into());
                }
                initial.insert(path.to_owned(), collect_working_meta(&root, path)?);
            }
            Ok::<_, String>(Self {
                status,
                before,
                initial,
                reader,
                root,
                locale,
                purpose,
                gitlinks: BTreeMap::new(),
            })
        })
        .await
        .map_err(|err| git_error(format!("Worktree metadata task failed: {err}")))?
        .map_err(git_error)?;
        scan.gitlinks = submodule::working_gitlinks(&scan.reader, &scan.root, &scan.status.entries)
            .await
            .map_err(git_error)?;
        Ok(scan)
    }

    async fn stage(&self) -> Result<StageSnapshot> {
        match self.purpose {
            Purpose::Snapshot => {
                let paths = self
                    .status
                    .entries
                    .iter()
                    .flat_map(parse::StatusEntry::paths)
                    .map(str::to_owned)
                    .collect();
                self.reader.stage_snapshot(&self.root, paths).await
            }
            Purpose::Verify => {
                let records = self
                    .reader
                    .bytes(&self.root, &["ls-files", "--stage", "-z"])
                    .await?;
                tokio::task::spawn_blocking(move || StageSnapshot {
                    digest: hash(&records),
                    records,
                })
                .await
                .map_err(|err| format!("Git index reader failed: {err}"))
            }
        }
    }

    async fn line_stats(&self) -> Result<LineStats> {
        if self.purpose == Purpose::Verify || self.status.entries.is_empty() {
            return Ok(LineStats::default());
        }
        let untracked = self
            .status
            .entries
            .iter()
            .filter(|file| file.xy == "??" && self.initial.contains_key(&file.path))
            .map(|file| file.path.clone())
            .collect();
        LineStats::read(&self.reader, &self.root, untracked).await
    }

    fn hash_files(&self, stats: &mut LineStats) -> Result<Vec<(String, String)>> {
        let mut working = Vec::with_capacity(self.initial.len());
        let cancelled = || self.reader.cancelled();
        for (path, meta) in &self.initial {
            if cancelled() {
                return Err(i18n::repository::repo_shutting_down_error(self.locale).into());
            }
            let (digest, measured) = hash_and_measure_working_file(
                &self.root,
                path,
                Some(meta),
                stats.measure.get(path).copied(),
                &cancelled,
                self.locale,
            )?;
            working.push((path.clone(), digest));
            if let Some(measured) = measured {
                stats.untracked.insert(path.clone(), measured);
            }
        }
        Ok(working)
    }

    fn verify_metadata(&self) -> ScanResult<()> {
        if self.reader.cancelled() {
            return Err(git_error(
                i18n::repository::repo_shutting_down_error(self.locale).into(),
            ));
        }
        // Porcelain can stay identical after another edit to an already dirty file,
        // or a symlink replacement. Re-stat paths, not just the open descriptors.
        for (path, expected) in &self.initial {
            if self.reader.cancelled() {
                return Err(git_error(
                    i18n::repository::repo_shutting_down_error(self.locale).into(),
                ));
            }
            if &collect_working_meta(&self.root, path).map_err(git_error)? != expected {
                return Err(changed(self.locale));
            }
        }
        Ok(())
    }

    pub async fn finish(self) -> ScanResult<CheckedScan> {
        let (stats, stage) = tokio::join!(self.line_stats(), self.stage());
        let mut stats = stats.map_err(git_error)?;
        let stage = stage.map_err(git_error)?;
        let (scan, working, stats) = tokio::task::spawn_blocking(move || {
            let working = self.hash_files(&mut stats).map_err(git_error)?;
            Ok::<_, AppError>((self, working, stats))
        })
        .await
        .map_err(|err| git_error(format!("Worktree file hashing task failed: {err}")))??;
        let links = submodule::working_gitlinks(&scan.reader, &scan.root, &scan.status.entries)
            .await
            .map_err(git_error)?;
        // A new driver might have been configured while a large draft was read.
        let after = scan
            .reader
            .for_worktree(&scan.root)
            .await
            .map_err(git_error)?
            .bytes(&scan.root, parse::WORKTREE_STATUS_ARGS)
            .await
            .map_err(git_error)?;
        if scan.before != after || links != scan.gitlinks {
            return Err(changed(scan.locale));
        }
        tokio::task::spawn_blocking(move || {
            scan.verify_metadata()?;
            let branch =
                BranchState::from_scan(scan.before, &scan.status, stage, working, scan.gitlinks)
                    .map_err(git_error)?;
            Ok(CheckedScan {
                status: scan.status,
                branch,
                stats,
            })
        })
        .await
        .map_err(|err| git_error(format!("Worktree verification task failed: {err}")))?
    }
}

impl RepositoryStore {
    pub(in crate::repository) async fn branch_state(
        &self,
        root: &Path,
        locale: LanguageKind,
    ) -> ScanResult<BranchState> {
        let scan = Scan::begin(self, root, locale, Purpose::Verify).await?;
        // Verification is nested in commit, hook and merge futures. Keep the
        // scan's subprocess and file-read state off their stacks.
        Ok(Box::pin(scan.finish()).await?.branch)
    }
}
