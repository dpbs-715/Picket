//! Unified session cache, startup restoration, notice dismissal and checkout-scoped summaries.

use super::{
    CustomActionCoordinator,
    context::{
        ActionRunState, ActionToolContext, ProgressEmitFn, RawEventEmitFn, SessionPersistMeta,
    },
};
use crate::{
    actions::{session_store, types::*},
    error::{AppError, AppErrorCode},
    i18n::{self, LanguageKind},
    repo_lock::RepoWriteKind,
    repository::{
        self, RepositoryStore,
        summary::RepositorySummary,
        types::{ReadTarget, RepositorySnapshot},
    },
    storage::{
        self,
        cleanup::{CleanupEstimate, CleanupGroup},
    },
};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    sync::{Arc, Mutex},
};

pub(super) struct ProcessedRequest {
    reply: ActionCommandReply,
    recovery_digest: Option<String>,
}

impl ActionCommandReply {
    fn matches_request(&self, request_id: &str, target: &ReadTarget, run_id: Option<&str>) -> bool {
        let session = &self.session;
        self.request_id == request_id
            && Some(session.run_id.as_str()) == run_id
            && session.repository_id == target.repository_id
            && session.worktree_id == target.worktree_id
            && session.session_id == target.session_id
            && session.frozen_scope_version == target.scope_version
    }
}

impl ActionToolContext {
    /// The host already published the session. Keep its reply without copying a
    /// potentially older working set back over edits and counters in this run.
    pub(super) fn accept_tool_reply(&self, reply: ActionCommandReply) -> Result<(), String> {
        if !reply.matches_request(&self.request_id, &self.target, Some(&self.run_id))
            || reply.session.action_id != self.action_id
            || reply.session.profile != self.profile.kind
        {
            return Err(i18n::cpush::cpush_mismatched_reply_target_error(self.locale).into());
        }
        let mut state = self
            .run_state
            .lock()
            .map_err(|_| "Action run state lock is unavailable.")?;
        if !state.accepts_progress()
            || reply.session.status == ActionSessionStatus::Running
            || reply.session.pending_call_id.is_some()
        {
            return Err("Action is already settled or the handoff is incomplete.".into());
        }
        state.finish_run(Ok(reply));
        Ok(())
    }
}

impl CustomActionCoordinator {
    /// Both Pi and native cleanup publish the same projection used for checkpoints.
    pub(super) fn progress_emitter(
        &self,
        state: Arc<Mutex<ActionRunState>>,
        meta: SessionPersistMeta<String>,
        running_message: Option<WorkflowUiMessage>,
        send: RawEventEmitFn,
    ) -> ProgressEmitFn {
        let coordinator = self.clone();
        Arc::new(move |status, call, mut message, repository_snapshot| {
            let stored = {
                let Ok(mut state) = state.lock() else { return };
                if status == ActionSessionStatus::Running && message.is_none() {
                    message = running_message.clone();
                }
                if !state.apply_progress(status, call, message) {
                    return;
                }
                let stored = state.to_stored_session(&meta);
                if coordinator.save_session_in_memory(&stored).is_err() {
                    return;
                }
                stored
            };
            send(ActionProgressEvent {
                protocol_version: ACTION_PROTOCOL_VERSION,
                session: stored.to_public(),
                repository_snapshot,
            });
        })
    }

    pub(super) fn save_session_in_memory(
        &self,
        session: &StoredActionSession,
    ) -> Result<(), String> {
        self.inner
            .active_sessions
            .lock()
            .map_err(|_| "Session cache lock is unavailable")?
            .insert(session.worktree_id.clone(), session.clone());
        Ok(())
    }

    pub(super) fn remove_session_in_memory(&self, worktree_id: &str) -> Result<(), String> {
        self.inner
            .active_sessions
            .lock()
            .map_err(|_| "Session cache lock is unavailable")?
            .remove(worktree_id);
        Ok(())
    }

    pub(super) async fn persist_session(
        &self,
        storage_dir: &Path,
        session: &StoredActionSession,
    ) -> Result<(), String> {
        let mut to_store = session.clone();
        to_store.updated_at_ms = session_store::now_millis();
        session_store::upsert_session_async(storage_dir, to_store).await
    }

    pub(super) async fn remove_persisted_session(
        &self,
        storage_dir: &Path,
        worktree_id: &str,
        run_id: Option<&str>,
    ) -> Result<(), String> {
        session_store::remove_session_async(
            storage_dir,
            worktree_id.to_owned(),
            run_id.map(str::to_owned),
        )
        .await
    }

    pub(super) fn lookup_processed_request(
        &self,
        request_id: &str,
        target: &ReadTarget,
        run_id: Option<&str>,
        recovery_digest: Option<&str>,
        locale: LanguageKind,
    ) -> Result<Option<ActionCommandReply>, AppError> {
        let cache = self
            .inner
            .processed_requests
            .lock()
            .map_err(|_| AppError::internal("Action request registry lock is unavailable"))?;
        let Some(processed) = cache.get(request_id) else {
            return Ok(None);
        };
        let reply = &processed.reply;
        if processed.recovery_digest.as_deref() != recovery_digest
            || !reply.matches_request(request_id, target, run_id)
        {
            return Err(AppError::action(
                AppErrorCode::ActionInvalidInput,
                i18n::cpush::cpush_mismatched_reply_target_error(locale),
            ));
        }
        Ok(Some(reply.clone()))
    }

    pub(super) fn record_processed_request(
        &self,
        reply: &ActionCommandReply,
        recovery_digest: Option<String>,
    ) -> Result<(), String> {
        self.inner
            .processed_requests
            .lock()
            .map_err(|_| "Action request registry lock is unavailable")?
            .insert(
                reply.request_id.clone(),
                ProcessedRequest {
                    reply: reply.clone(),
                    recovery_digest,
                },
            );
        Ok(())
    }

    pub(crate) fn has_active_session_for_repository(
        &self,
        repository_id: &str,
    ) -> Result<bool, AppError> {
        let sessions = self
            .inner
            .active_sessions
            .lock()
            .map_err(|_| AppError::internal("Session cache lock is unavailable"))?;
        Ok(sessions
            .values()
            .any(|session| session.repository_id == repository_id && session.status.is_active()))
    }

    pub(super) async fn validate_session_checkout(
        &self,
        store: &RepositoryStore,
        target: &ReadTarget,
        session: &StoredActionSession,
    ) -> Result<(), AppError> {
        let invalid =
            |message: String| AppError::repository(AppErrorCode::RepoInvalidTarget, message);
        let (_, metadata_id) = store
            .worktree_checkout(target, session.locale)
            .await
            .map_err(invalid)?;
        if !session.matches_checkout(&target.repository_id, Some(&metadata_id)) {
            return Err(invalid(
                i18n::repository::repo_identity_changed_error(session.locale).into(),
            ));
        }
        Ok(())
    }

    pub(super) fn ensure_no_busy_session(
        &self,
        target: &ReadTarget,
        metadata_id: &str,
        locale: LanguageKind,
        for_cpush: bool,
    ) -> Result<(), AppError> {
        let existing = self
            .inner
            .active_sessions
            .lock()
            .map_err(|_| AppError::internal("Session cache lock is unavailable"))?
            .get(&target.worktree_id)
            .cloned();
        if let Some(active) = existing
            && active.matches_checkout(&target.repository_id, Some(metadata_id))
            && active.status.is_active()
        {
            return Err(AppError::action(
                AppErrorCode::ActionBusy,
                i18n::cpush::cpush_active_session_busy_error(locale, for_cpush),
            )
            .with_retryable(true));
        }
        Ok(())
    }

    #[cfg(test)]
    pub fn restore_sessions(
        &self,
        storage_dir: &Path,
        locale: LanguageKind,
    ) -> Vec<ActionSessionSnapshot> {
        session_store::reconcile_sessions_on_startup(storage_dir, locale)
    }

    #[cfg(any(test, feature = "smoke-harness"))]
    pub async fn restore_cpush(
        &self,
        storage_dir: &Path,
        store: &RepositoryStore,
        snapshots: &[RepositorySnapshot],
    ) -> Result<(Vec<ActionSessionSnapshot>, Option<String>), String> {
        self.restore_all_sessions_async(storage_dir, store, snapshots, LanguageKind::En)
            .await
    }

    /// Only the first connection after application startup may reconcile a dead process.
    /// A replacement window observes the current task, including its live question ID.
    pub async fn restore_all_sessions_async(
        &self,
        storage_dir: &Path,
        store: &RepositoryStore,
        snapshots: &[RepositorySnapshot],
        locale: LanguageKind,
    ) -> Result<(Vec<ActionSessionSnapshot>, Option<String>), String> {
        let mut initialized = self.inner.session_bootstrap.lock().await;
        if *initialized || self.has_active_operation() {
            *initialized = true;
            return Ok((self.connected_sessions(snapshots, locale)?, None));
        }
        let reconciled = session_store::reconcile_all_sessions_on_startup_async(
            storage_dir,
            store,
            snapshots.to_vec(),
            locale,
        )
        .await?;
        {
            let mut memory = self
                .inner
                .active_sessions
                .lock()
                .map_err(|_| "Session cache lock is unavailable")?;
            let visible: HashSet<_> = reconciled
                .public_sessions
                .iter()
                .map(|s| &s.run_id)
                .collect();
            for session in reconciled.stored_sessions {
                if visible.contains(&session.run_id) {
                    memory.entry(session.worktree_id.clone()).or_insert(session);
                }
            }
        }
        *initialized = true;
        Ok((reconciled.public_sessions, reconciled.warning))
    }

    pub(crate) async fn completed_history(
        &self,
        dir: &Path,
        expected: Option<CleanupGroup>,
    ) -> Result<(CleanupEstimate, Vec<String>), String> {
        let _bootstrap = self.inner.session_bootstrap.lock().await;
        let dir = dir.to_owned();
        let inner = self.inner.clone();
        storage::run_blocking_locked(session_store::sessions_file_path(&dir), move || {
            if expected.is_none() {
                return session_store::history::prune(&dir, None, |_| false);
            }
            let mut leases = HashMap::new();
            let mut memory = inner
                .active_sessions
                .lock()
                .map_err(|_| "Unavailable session cache")?;
            let (estimate, removed) =
                session_store::history::prune(&dir, expected.as_ref(), |session| {
                    // A live action may still need a prior run even when its own
                    // checkpoint hasn't made it to disk yet. Never wait on a writer.
                    let lease = leases
                        .entry(session.repository_id.clone())
                        .or_insert_with(|| {
                            inner.write_coordinator.try_acquire_silent(
                                &session.repository_id,
                                RepoWriteKind::Reconcile,
                            )
                        });
                    lease.is_some()
                        && !memory.values().any(|live| {
                            live.run_id == session.run_id
                                && (!session_store::history::disposable(live)
                                    || live.repository_id != session.repository_id
                                    || live.worktree_id != session.worktree_id
                                    || live.session_id != session.session_id)
                        })
                })?;
            if !removed.is_empty() {
                memory.retain(|_, live| !removed.contains(&live.run_id));
            }
            Ok((estimate, removed))
        })
        .await
    }

    pub(crate) fn connected_sessions(
        &self,
        snapshots: &[RepositorySnapshot],
        locale: LanguageKind,
    ) -> Result<Vec<ActionSessionSnapshot>, String> {
        let memory = self
            .inner
            .active_sessions
            .lock()
            .map_err(|_| "Session cache lock is unavailable")?;
        Ok(snapshots
            .iter()
            .flat_map(|repo| &repo.worktrees)
            .filter_map(|tree| {
                let session = memory.get(&tree.worktree_id)?;
                if tree.read_error.is_some()
                    || !session
                        .matches_checkout(&tree.repository_id, tree.git_metadata_id.as_deref())
                {
                    return None;
                }
                if session.status.is_active() {
                    Some(session.to_public())
                } else {
                    session_store::project_visible_restored_snapshot(session, Some(tree), locale)
                }
            })
            .collect())
    }

    #[cfg(test)]
    pub fn dismiss_done_notice(
        &self,
        storage_dir: &Path,
        request: &DismissSessionDoneRequest,
    ) -> Result<bool, AppError> {
        repository::validate_request_id_with_locale(&request.request_id, request.locale)
            .map_err(|msg| AppError::action(AppErrorCode::ActionInvalidInput, msg))?;
        self.mark_dismissed_in_memory(request)?;
        session_store::dismiss_session_message(
            storage_dir,
            &request.target.repository_id,
            &request.target.worktree_id,
            request.run_id.as_deref(),
            &request.message_id,
        )
        .map_err(AppError::storage)
    }

    pub(crate) fn session_summaries(
        &self,
        snapshots: &[RepositorySummary],
    ) -> HashMap<String, ActionSessionSummary> {
        let mut out = HashMap::new();
        if let Ok(sessions) = self.inner.active_sessions.lock() {
            for tree in snapshots.iter().flat_map(|snapshot| &snapshot.worktrees) {
                let wt_id = &tree.worktree_id;
                let Some(session) = sessions.get(wt_id).filter(|session| {
                    tree.read_error.is_none()
                        && session
                            .matches_checkout(&tree.repository_id, tree.git_metadata_id.as_deref())
                }) else {
                    continue;
                };
                if session.status == ActionSessionStatus::Done && session.notice_dismissed {
                    continue;
                }
                let detail = session
                    .message
                    .as_ref()
                    .map(|m| m.title.as_str())
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or(&session.summary);
                out.insert(
                    wt_id.clone(),
                    ActionSessionSummary {
                        status: session.status,
                        detail: (session.status.is_active() && !detail.trim().is_empty())
                            .then(|| detail.to_owned()),
                    },
                );
            }
        }
        out
    }

    pub async fn dismiss_done_notice_async(
        &self,
        storage_dir: &Path,
        request: &DismissSessionDoneRequest,
    ) -> Result<bool, AppError> {
        repository::validate_request_id_with_locale(&request.request_id, request.locale)
            .map_err(|msg| AppError::action(AppErrorCode::ActionInvalidInput, msg))?;
        let mem_updated = self.mark_dismissed_in_memory(request)?;
        let disk_updated = session_store::dismiss_session_message_async(
            storage_dir,
            request.target.repository_id.clone(),
            request.target.worktree_id.clone(),
            request.run_id.clone(),
            request.message_id.clone(),
        )
        .await
        .map_err(AppError::storage)?;
        Ok(mem_updated || disk_updated)
    }

    fn mark_dismissed_in_memory(
        &self,
        request: &DismissSessionDoneRequest,
    ) -> Result<bool, AppError> {
        let mut memory = self
            .inner
            .active_sessions
            .lock()
            .map_err(|_| AppError::internal("Session cache lock is unavailable"))?;
        let Some(session) = memory.get_mut(&request.target.worktree_id) else {
            return Ok(false);
        };
        if session.repository_id != request.target.repository_id || session.status.is_active() {
            return Ok(false);
        }
        if let Some(run_id) = request
            .run_id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            && session.run_id != run_id
        {
            return Ok(false);
        }
        if let Some(msg) = &session.message
            && !request.message_id.trim().is_empty()
            && msg.id != request.message_id.trim()
        {
            return Ok(false);
        }
        if session.notice_dismissed && session.message.is_none() {
            return Ok(false);
        }
        session.notice_dismissed = true;
        session.dismissed_message_id = Some(request.message_id.clone());
        session.message = None;
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::actions::{
        message_user::{MessageBlock, MessageFindingItem, MessageFindingSeverity},
        session_store::{now_millis, upsert_session},
    };

    #[tokio::test]
    async fn cleanup_evicts_only_the_confirmed_run_and_preserves_a_newer_session() {
        let tmp = tempfile::tempdir().unwrap();
        let actions = CustomActionCoordinator::default();
        let mut session: StoredActionSession = serde_json::from_value(serde_json::json!({
            "runId":"finished", "repositoryId":"repo", "worktreeId":"wt", "sessionId":"session",
            "profile":"cpush", "actionId":"builtin:cpush", "actionLabel":"C-Push", "status":"done"
        }))
        .unwrap();
        upsert_session(tmp.path(), session.clone()).unwrap();
        actions.save_session_in_memory(&session).unwrap();
        let (estimate, _) = actions.completed_history(tmp.path(), None).await.unwrap();
        let group = estimate.group;
        let (_, removed) = actions
            .completed_history(tmp.path(), Some(group.clone()))
            .await
            .unwrap();
        assert_eq!(removed, ["finished"]);
        assert!(actions.inner.active_sessions.lock().unwrap().is_empty());
        upsert_session(tmp.path(), session.clone()).unwrap();
        session.run_id = "new".into();
        session.status = ActionSessionStatus::Running;
        actions.save_session_in_memory(&session).unwrap();
        actions
            .completed_history(tmp.path(), Some(group))
            .await
            .unwrap();
        assert!(actions.has_active_session_for_repository("repo").unwrap());
    }

    #[test]
    fn message_user_card_validation_filters_unsafe_links_and_paths_and_restores_after_restart() {
        let raw = MessageUserRequest {
            title: Some("Found 1 blocking issue".into()),
            subtitle: Some("Reviewed 3 files".into()),
            tone: Some(MessageTone::Warning),
            blocks: Some(vec![MessageBlock::Findings {
                heading: None,
                items: vec![MessageFindingItem {
                    severity: MessageFindingSeverity::High,
                    tag: Some("P1".into()),
                    title: "Missing lock release".into(),
                    detail: "Use an RAII guard.".into(),
                    path: Some("./src/main.rs".into()),
                    line: Some(42),
                }],
                empty_text: None,
                skipped: None,
            }]),
            links: Some(vec![
                WorkflowLink {
                    label: "PR #42".into(),
                    url: "https://github.com/acme/picket/pull/42".into(),
                },
                WorkflowLink {
                    label: "Bad".into(),
                    url: "javascript:alert(1)".into(),
                },
            ]),
            questions: None,
            context: None,
        };
        let valid = raw.sanitize_and_validate().unwrap();
        assert!(!valid.has_questions());
        let card = valid.to_card("Fallback");
        assert_eq!(card.links.as_ref().map(Vec::len), Some(1));
        if let Some(MessageBlock::Findings { items, .. }) =
            card.blocks.as_ref().and_then(|b| b.first())
        {
            assert_eq!(items[0].path.as_deref(), Some("src/main.rs"));
        } else {
            panic!("expected findings block");
        }

        // Unsafe path traversal in findings must be rejected:
        let bad_path = MessageUserRequest {
            title: Some("Bad".into()),
            subtitle: None,
            tone: None,
            blocks: Some(vec![MessageBlock::Findings {
                heading: None,
                items: vec![MessageFindingItem {
                    severity: MessageFindingSeverity::High,
                    tag: None,
                    title: "Traversal".into(),
                    detail: "Blocked".into(),
                    path: Some("../secret.txt".into()),
                    line: Some(1),
                }],
                empty_text: None,
                skipped: None,
            }]),
            links: None,
            questions: None,
            context: None,
        };
        assert!(bad_path.sanitize_and_validate().is_err());

        // Cold restart restores persisted MessageUserCard intact:
        let tmp = tempfile::tempdir().unwrap();
        let storage = tmp.path().join(".picket");
        upsert_session(
            &storage,
            StoredActionSession {
                run_id: "run-card-1".into(),
                repository_id: "repo-1".into(),
                worktree_id: "wt-1".into(),
                session_id: "sess-1".into(),
                git_metadata_id: None,
                action_id: "act-dcr".into(),
                action_label: "Review Code".into(),
                profile: ActionProfileKind::CustomAction,
                action_prompt_hash: "hash-1".into(),
                frozen_scope_version: String::new(),
                model_id: "m-1".into(),
                branch: "main".into(),
                initial_head: None,
                prompt: String::new(),
                recent_commits: vec![],
                unselected_paths: vec![],
                frozen_files: vec![],
                planned_groups: vec![],
                skipped_file_ids: vec![],
                next_step_index: 0,
                committed_file_ids: vec![],
                status: ActionSessionStatus::Done,
                step: None,
                pending_call_id: None,
                updated_at_ms: now_millis(),
                summary: "Review complete".into(),
                card: Some(card.clone()),
                message: None,
                timeline: vec![],
                qa_log: vec![],
                commits: vec![],
                links: card.links.clone().unwrap_or_default(),
                push_authorized: false,
                first_remote_push: None,
                tracked_push: None,
                auto_collapse: false,
                notice_dismissed: false,
                dismissed_message_id: None,
                edited_file_hashes: Default::default(),
                submit_ledger: Default::default(),
                prompt_counts: None,
                locale: LanguageKind::En,
                commit_language: LanguageKind::En,
            },
        )
        .unwrap();
        let restored = session_store::reconcile_sessions_on_startup(&storage, LanguageKind::En);
        assert_eq!(restored.len(), 1);
        let msg = restored[0].message.as_ref().expect("restored message");
        assert_eq!(msg.title, "Found 1 blocking issue");
        assert_eq!(msg.card.as_ref(), Some(&card));
    }
}
