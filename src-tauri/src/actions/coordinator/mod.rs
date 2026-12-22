//! Unified Agent Action & Built-in Workflow coordinator:
//! manages same-repo write exclusion, profile-gated tool dispatch, real-time bidirectional
//! `message_user` cards & oneshot Q&A round-trips, unified `commit_exact_scope` / `sync_and_push`,
//! `agentFirst` verified `handoff_to_recovery`, zero-token Host Recovery, Pull & Rebase, and
//! tool-driven conflict resolution on a single `StoredActionSession` state machine.

mod checkpoint;
mod command_trace;
mod conflict_flow;
mod context;
mod durability;
mod generator;
mod links;
mod output_review;
mod questions;
mod reconcile;
mod recovery;
pub(super) mod recovery_options;
mod remote_binding;
mod runner;
pub(super) mod session_helpers;
mod sessions;
mod submit_local;
pub(super) mod submit_recovery;
mod submit_sync;
mod tools_cli;
mod tools_command;
mod tools_commit;
mod tools_finalize_submit;
#[cfg(target_os = "macos")]
mod tools_shell;
mod tools_submit;
mod tools_sync;
mod tools_workspace;
#[cfg(test)]
mod workspace_tests;

pub(super) use questions::SessionAuthGrants;

use super::types::*;
use crate::{
    bounded_cache::BoundedMap, pi_runtime::PiSupervisor, repo_lock::RepoWriteCoordinator,
    runner::user_env::UserEnvCache,
};
use questions::PendingQuestion;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
    time::Duration,
};

pub(super) const CUSTOM_ACTION_IDLE_TIMEOUT: Duration = Duration::from_secs(120);
pub(super) const CPUSH_AI_IDLE_TIMEOUT: Duration = Duration::from_secs(90);
const MAX_PROCESSED_REQUESTS: usize = 128;

pub(super) struct CoordinatorInner {
    pub(super) write_coordinator: RepoWriteCoordinator,
    pub(super) user_env: UserEnvCache,
    pub(super) active_operations: AtomicUsize,
    pending_questions: Mutex<HashMap<(String, String), PendingQuestion>>,
    active_pi_requests: Mutex<HashMap<String, ActivePiRequest>>,
    override_cli_dirs: Mutex<Option<Vec<PathBuf>>>,
    worktree_gates: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    session_bootstrap: tokio::sync::Mutex<bool>,
    pub(super) active_sessions: Mutex<HashMap<String, StoredActionSession>>,
    processed_requests: Mutex<BoundedMap<String, sessions::ProcessedRequest>>,
}

impl Default for CoordinatorInner {
    fn default() -> Self {
        Self::new(RepoWriteCoordinator::default(), UserEnvCache::default())
    }
}

impl CoordinatorInner {
    fn new(write_coordinator: RepoWriteCoordinator, user_env: UserEnvCache) -> Self {
        Self {
            write_coordinator,
            user_env,
            active_operations: AtomicUsize::default(),
            pending_questions: Mutex::default(),
            active_pi_requests: Mutex::default(),
            override_cli_dirs: Mutex::default(),
            worktree_gates: Mutex::default(),
            session_bootstrap: tokio::sync::Mutex::default(),
            active_sessions: Mutex::default(),
            processed_requests: Mutex::new(BoundedMap::with_capacity(MAX_PROCESSED_REQUESTS)),
        }
    }
}

#[derive(Clone, Default)]
pub struct CustomActionCoordinator {
    pub(super) inner: Arc<CoordinatorInner>,
    approval_reader: Option<fn(&std::path::Path) -> Option<ActionApprovalMode>>,
}

pub(crate) struct ActiveOperationGuard {
    inner: Arc<CoordinatorInner>,
}

impl Drop for ActiveOperationGuard {
    fn drop(&mut self) {
        self.inner.active_operations.fetch_sub(1, Ordering::SeqCst);
    }
}

struct ActivePiRequest {
    id: String,
    cancelled: bool,
}

pub(super) struct ActivePiRequestGuard<'a> {
    inner: Arc<CoordinatorInner>,
    supervisor: &'a PiSupervisor,
    run_id: String,
    pi_request_id: String,
}

impl Drop for ActivePiRequestGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut map) = self.inner.active_pi_requests.lock()
            && map
                .get(&self.run_id)
                .is_some_and(|request| request.id == self.pi_request_id)
        {
            map.remove(&self.run_id);
        }
        self.supervisor.clear_pre_cancelled(&self.pi_request_id);
    }
}

impl CustomActionCoordinator {
    pub fn new(write_coordinator: RepoWriteCoordinator, user_env: UserEnvCache) -> Self {
        Self {
            inner: Arc::new(CoordinatorInner::new(write_coordinator, user_env)),
            approval_reader: None,
        }
    }

    pub(crate) fn with_approval_reader(
        mut self,
        reader: fn(&std::path::Path) -> Option<ActionApprovalMode>,
    ) -> Self {
        self.approval_reader = Some(reader);
        self
    }

    pub fn has_active_operation(&self) -> bool {
        self.inner.active_operations.load(Ordering::SeqCst) > 0
    }

    pub(crate) fn track_operation(&self) -> ActiveOperationGuard {
        self.inner.active_operations.fetch_add(1, Ordering::SeqCst);
        ActiveOperationGuard {
            inner: Arc::clone(&self.inner),
        }
    }

    pub(super) fn register_active_pi_request<'a>(
        &self,
        supervisor: &'a PiSupervisor,
        run_id: &str,
        pi_request_id: &str,
    ) -> ActivePiRequestGuard<'a> {
        if let Ok(mut map) = self.inner.active_pi_requests.lock() {
            map.insert(
                run_id.to_owned(),
                ActivePiRequest {
                    id: pi_request_id.to_owned(),
                    cancelled: false,
                },
            );
        }
        ActivePiRequestGuard {
            inner: Arc::clone(&self.inner),
            supervisor,
            run_id: run_id.to_owned(),
            pi_request_id: pi_request_id.to_owned(),
        }
    }

    fn request_cancelled(&self, run_id: &str, request_id: &str) -> bool {
        !self.inner.active_pi_requests.lock().is_ok_and(|requests| {
            requests
                .get(run_id)
                .is_none_or(|active| active.id == request_id && !active.cancelled)
        })
    }

    pub fn cancel_pi_request(&self, supervisor: &PiSupervisor, run_id: &str) -> Result<(), String> {
        if let Ok(mut map) = self.inner.active_pi_requests.lock()
            && let Some(request) = map.get_mut(run_id)
        {
            // The action may be checking remote state before Pi starts or finishing after Pi exits.
            request.cancelled = true;
            supervisor.cancel_or_pre_cancel(&request.id);
            return Ok(());
        }
        supervisor.cancel(run_id)
    }

    pub(super) fn worktree_gate(
        &self,
        worktree_id: &str,
    ) -> Result<Arc<tokio::sync::Mutex<()>>, String> {
        Ok(self
            .inner
            .worktree_gates
            .lock()
            .map_err(|_| "Session coordinator lock is unavailable")?
            .entry(worktree_id.to_owned())
            .or_default()
            .clone())
    }

    pub(super) fn override_cli_dirs(&self) -> Option<Vec<PathBuf>> {
        self.inner
            .override_cli_dirs
            .lock()
            .ok()
            .and_then(|guard| guard.clone())
    }

    #[cfg(test)]
    pub(crate) fn set_override_cli_dirs(&self, dirs: Option<Vec<PathBuf>>) {
        if let Ok(mut guard) = self.inner.override_cli_dirs.lock() {
            *guard = dirs;
        }
    }
}
