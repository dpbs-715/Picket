pub mod ai_context;
#[cfg(test)]
mod branch_tests;
mod branches;
pub(crate) mod clone;
mod commit;
#[cfg(test)]
mod commit_tests;
#[cfg(test)]
mod edge_tests;
pub mod editor;
#[cfg(test)]
mod editor_tests;
pub mod history;
mod init;
pub(crate) mod local_git;
mod local_keep;
mod metadata;
mod parse;
pub mod read_tools;
mod registry;
pub mod remote;
mod runner;
mod scans;
#[cfg(any(test, feature = "smoke-harness"))]
pub mod smoke;
mod snapshot;
mod submodule;
pub(crate) mod summary;
#[cfg(test)]
mod tests;
pub mod types;
mod worktree_read;

use crate::{
    bounded_cache::BoundedSet,
    i18n::{self, LanguageKind},
    repo_lock::RepoWriteCoordinator,
};
pub(crate) use commit::CommitStep;
pub(crate) use metadata::WorkspaceRevision;
#[allow(unused_imports)]
use parse::{StatusEntry, WorktreeEntry};
use runner::GitReader;
use sha2::{Digest, Sha256};
#[allow(unused_imports)]
use std::fs;
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, AtomicUsize, Ordering},
    },
};
#[allow(unused_imports)]
use types::*;

type Result<T> = std::result::Result<T, String>;
pub(crate) const MAX_LOCAL_KEEP_PATHS_PER_REPO: usize = 2048;

pub(crate) struct ExportedLocalKeep {
    pub entries: Vec<(String, Vec<String>)>,
    pub known_common_dirs: HashSet<String>,
}

#[derive(Clone, Default)]
pub struct RepositoryStore {
    inner: Arc<StoreInner>,
}

const MAX_DEDUP_REQUEST_IDS: usize = 256;

struct StoreInner {
    reader: GitReader,
    write_coordinator: RepoWriteCoordinator,
    sequence: AtomicU64,
    active_writes: AtomicUsize,
    repositories: Mutex<HashMap<String, Arc<Registration>>>,
    background_scans: tokio::sync::Semaphore,
    opened_order: Mutex<Vec<String>>,
    gates: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    branch_requests: Mutex<BoundedSet<String>>,
    commit_requests: Mutex<BoundedSet<String>>,
    cloning: clone::CloneOperations,
    local_git: local_git::LocalGitState,
    verified_remotes: Mutex<HashMap<(String, String), remote::VerifiedRefs>>,
    local_keep: Mutex<HashMap<PathBuf, BTreeSet<String>>>,
    offline_local_keep: Mutex<HashMap<String, Vec<String>>>,
}

impl Default for StoreInner {
    fn default() -> Self {
        Self::with_write_coordinator(RepoWriteCoordinator::default())
    }
}

impl StoreInner {
    fn with_write_coordinator(write_coordinator: RepoWriteCoordinator) -> Self {
        Self {
            reader: GitReader::default(),
            write_coordinator,
            sequence: AtomicU64::default(),
            active_writes: AtomicUsize::default(),
            repositories: Mutex::default(),
            background_scans: tokio::sync::Semaphore::new(scans::MAX_PARALLEL_SCANS),
            opened_order: Mutex::default(),
            gates: Mutex::default(),
            branch_requests: Mutex::new(BoundedSet::with_capacity(MAX_DEDUP_REQUEST_IDS)),
            commit_requests: Mutex::new(BoundedSet::with_capacity(MAX_DEDUP_REQUEST_IDS)),
            cloning: clone::CloneOperations::default(),
            local_git: local_git::LocalGitState::default(),
            verified_remotes: Mutex::default(),
            local_keep: Mutex::default(),
            offline_local_keep: Mutex::default(),
        }
    }
}

pub(crate) struct ActiveWriteGuard {
    inner: Arc<StoreInner>,
}

impl Drop for ActiveWriteGuard {
    fn drop(&mut self) {
        self.inner.active_writes.fetch_sub(1, Ordering::SeqCst);
    }
}

// Published once per validated read. A consumer pins that revision without cloning
// every file, branch and commit authorization while holding the registry mutex.
struct Registration {
    sequence: u64,
    common_dir: PathBuf,
    primary_root: PathBuf,
    paths: HashMap<String, PathBuf>,
    branch_tokens: HashMap<String, String>,
    commit_states: HashMap<String, commit::CommitRegistration>,
    last_snapshot: RepositorySnapshot,
    summary: summary::RepositorySummary,
}

impl Registration {
    fn metadata_id_for(&self, worktree_id: &str) -> Option<&str> {
        self.last_snapshot
            .worktrees
            .iter()
            .find(|tree| tree.worktree_id == worktree_id)?
            .git_metadata_id
            .as_deref()
    }
}

fn hash(bytes: impl AsRef<[u8]>) -> String {
    format!("{:x}", Sha256::digest(bytes.as_ref()))
}

fn identity(prefix: &str, path: &Path) -> String {
    format!("{prefix}-{}", hash(path.as_os_str().as_encoded_bytes()))
}

pub(crate) fn display_with_locale(path: &Path, locale: LanguageKind) -> Result<String> {
    path.to_str()
        .map(str::to_owned)
        .ok_or_else(|| i18n::repository::non_utf8_directory(locale).into())
}

fn label(path: &Path, locale: LanguageKind) -> String {
    path.file_name()
        .and_then(|name| name.to_str())
        .unwrap_or_else(|| i18n::repository::default_worktree_label(locale))
        .to_owned()
}

fn ignored_for_review(path: &str) -> bool {
    matches!(
        Path::new(path).file_name().and_then(|name| name.to_str()),
        Some(
            "pnpm-lock.yaml"
                | "package-lock.json"
                | "yarn.lock"
                | "Cargo.lock"
                | "bun.lock"
                | "bun.lockb"
        )
    )
}

pub(crate) fn is_valid_local_keep_path(path: &str) -> bool {
    if path.is_empty() || path.len() > 4096 || path.contains('\0') || path.starts_with('/') {
        return false;
    }
    if path.split('/').any(|segment| {
        segment.is_empty()
            || segment == "."
            || segment == ".."
            || segment.eq_ignore_ascii_case(".git")
    }) {
        return false;
    }
    parse::relative(path).is_ok()
}

pub(crate) fn file_id_for_path(path: &str) -> String {
    format!("file-{}", hash(path))
}

fn staged(file: &StatusEntry) -> bool {
    !file.conflicted
        && file.xy != "??"
        && file.xy.as_bytes().first().is_some_and(|byte| *byte != b'.')
}

#[cfg(test)]
pub fn validate_request_id(request_id: &str) -> Result<()> {
    validate_request_id_with_locale(request_id, LanguageKind::En)
}

pub fn validate_request_id_with_locale(request_id: &str, locale: LanguageKind) -> Result<()> {
    if request_id.is_empty()
        || request_id.len() > 128
        || !request_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
    {
        return Err(i18n::repository::invalid_repo_request_id(locale).into());
    }
    Ok(())
}

impl RepositoryStore {
    pub fn with_write_coordinator(write_coordinator: RepoWriteCoordinator) -> Self {
        Self {
            inner: Arc::new(StoreInner::with_write_coordinator(write_coordinator)),
        }
    }

    pub fn has_active_write(&self) -> bool {
        self.inner.active_writes.load(Ordering::SeqCst) > 0
    }

    pub(crate) fn track_write(&self) -> ActiveWriteGuard {
        self.inner.active_writes.fetch_add(1, Ordering::SeqCst);
        ActiveWriteGuard {
            inner: Arc::clone(&self.inner),
        }
    }

    pub async fn shutdown(&self) {
        tokio::join!(self.inner.cloning.shutdown(), self.inner.reader.shutdown());
    }

    pub(crate) fn registered_roots(&self) -> Result<Vec<(String, PathBuf)>> {
        let order = self
            .inner
            .opened_order
            .lock()
            .map_err(|_| "Repository order registry is unavailable")?
            .clone();
        let repositories = self
            .inner
            .repositories
            .lock()
            .map_err(|_| "Repository registry is unavailable")?;
        Ok(order
            .into_iter()
            .filter_map(|id| {
                repositories
                    .get(&id)
                    .map(|reg| (id, reg.primary_root.clone()))
            })
            .collect())
    }

    pub(crate) async fn lock_open_repository(
        &self,
        repository_id: &str,
        locale: LanguageKind,
    ) -> Result<tokio::sync::OwnedMutexGuard<()>> {
        let not_opened = || i18n::repository::repo_not_opened_error(locale);
        let gate = self
            .inner
            .gates
            .lock()
            .map_err(|_| "Repository gate is unavailable")?
            .get(repository_id)
            .cloned()
            .ok_or_else(not_opened)?;
        let guard = gate.lock_owned().await;
        if !self
            .inner
            .repositories
            .lock()
            .map_err(|_| "Repository registry is unavailable")?
            .contains_key(repository_id)
        {
            return Err(not_opened().into());
        }
        Ok(guard)
    }

    fn repository_gate(&self, repository_id: &str) -> Result<Arc<tokio::sync::Mutex<()>>> {
        Ok(self
            .inner
            .gates
            .lock()
            .map_err(|_| "Repository gate is unavailable")?
            .entry(repository_id.into())
            .or_default()
            .clone())
    }
}
