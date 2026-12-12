//! Cold-startup reconciliation for unified persisted Action Sessions against live Git state.

use super::{
    commit_steps::VerifiedSteps,
    schema::now_millis,
    storage_io::{load_store_unlocked, save_store_unlocked, sessions_file_path},
};
use crate::{
    actions::{
        coordinator::{
            session_helpers::{enter_conflict_state, summarize_commits},
            submit_recovery::offer_submit_cleanup,
        },
        profile::ActionProfileKind,
        types::*,
    },
    i18n::{self, LanguageKind},
    repository::{self, remote::ConflictedFileSummary, types::RepositorySnapshot},
    storage,
};
use std::{
    collections::{HashMap, HashSet},
    path::Path,
};

pub(crate) struct StartupReconcileResult {
    pub stored_sessions: Vec<StoredActionSession>,
    pub public_sessions: Vec<ActionSessionSnapshot>,
    pub warning: Option<String>,
}

#[cfg(test)]
pub(crate) fn reconcile_all_sessions_on_startup(
    storage_dir: &Path,
    snapshots: &[RepositorySnapshot],
    locale: LanguageKind,
) -> StartupReconcileResult {
    reconcile_verified(storage_dir, snapshots, locale, &VerifiedSteps::default()).unwrap()
}

fn reconcile_verified(
    storage_dir: &Path,
    snapshots: &[RepositorySnapshot],
    locale: LanguageKind,
    verified: &VerifiedSteps,
) -> Result<StartupReconcileResult, String> {
    let path = sessions_file_path(storage_dir);
    let live_trees: HashMap<&str, &repository::types::WorktreeSnapshot> = snapshots
        .iter()
        .flat_map(|snap| {
            snap.worktrees
                .iter()
                .map(|wt| (wt.worktree_id.as_str(), wt))
        })
        .collect();

    storage::with_file_lock(&path, || {
        let (mut sessions, warning, mut dirty) = load_store_unlocked(storage_dir, locale);
        let mut reconciled_stored: Vec<StoredActionSession> = Vec::with_capacity(sessions.len());
        let mut newest = HashMap::<(String, String), (u64, String)>::new();
        for session in &sessions {
            let key = (session.repository_id.clone(), session.worktree_id.clone());
            if newest
                .get(&key)
                .is_none_or(|(updated, _)| *updated < session.updated_at_ms)
            {
                newest.insert(key, (session.updated_at_ms, session.run_id.clone()));
            }
        }

        for mut session in sessions.drain(..) {
            if let Some(tree) = live_trees.get(session.worktree_id.as_str())
                && tree.read_error.is_none()
                && (!session.matches_checkout(&tree.repository_id, tree.git_metadata_id.as_deref())
                    || (session.git_metadata_id.is_none()
                        && tree.head.is_none()
                        && !session.commits.is_empty()))
            {
                // The path can hold an entirely different repository now. Never
                // restore an old decision (or infer a landed commit) on that checkout.
                dirty = true;
                continue;
            }
            session.auto_collapse = false;
            session.pending_call_id = None;

            if session.profile == ActionProfileKind::CustomAction {
                if reconcile_custom_action_session(&mut session, &live_trees, locale) {
                    dirty = true;
                }
                let key = (session.repository_id.clone(), session.worktree_id.clone());
                if newest
                    .get(&key)
                    .is_some_and(|(_, run_id)| run_id == &session.run_id)
                    && matches!(
                        session.status,
                        ActionSessionStatus::Interrupted | ActionSessionStatus::Failed
                    )
                    && !session.notice_dismissed
                    && live_trees.contains_key(session.worktree_id.as_str())
                {
                    let reason = session.summary.clone();
                    dirty |= offer_submit_cleanup(&mut session, &reason);
                }
                reconciled_stored.push(session);
                continue;
            }

            // Built-in C-Push / Pull & Rebase session reconciliation:
            match reconcile_builtin_session(&mut session, &live_trees, locale, verified) {
                BuiltinReconcileAction::Discard => {
                    dirty = true;
                }
                BuiltinReconcileAction::Keep { modified } => {
                    if modified {
                        dirty = true;
                    }
                    reconciled_stored.push(session);
                }
            }
        }

        if dirty {
            save_store_unlocked(storage_dir, reconciled_stored.clone())?;
        }

        // Project at most one visible, undismissed session per (repository_id, worktree_id),
        // giving active/recoverable sessions precedence over older completed ones.
        let mut ordered: Vec<&StoredActionSession> = reconciled_stored.iter().collect();
        ordered.sort_by_key(|s| (!s.status.is_active(), std::cmp::Reverse(s.updated_at_ms)));

        let mut seen = HashSet::new();
        let mut public_sessions = Vec::new();
        for session in ordered {
            let key = (session.repository_id.clone(), session.worktree_id.clone());
            if !seen.insert(key) {
                continue;
            }
            if let Some(snapshot) = project_visible_restored_snapshot(session, locale) {
                public_sessions.push(snapshot);
            }
        }

        Ok(StartupReconcileResult {
            stored_sessions: reconciled_stored,
            public_sessions,
            warning,
        })
    })
}

fn live_conflicts_for(
    live_trees: &HashMap<&str, &repository::types::WorktreeSnapshot>,
    worktree_id: &str,
) -> (Vec<ConflictedFileSummary>, Option<String>) {
    let Some(live_tree) = live_trees.get(worktree_id) else {
        return (Vec::new(), None);
    };
    let conflicts: Vec<ConflictedFileSummary> = live_tree
        .files
        .iter()
        .filter(|f| f.status == "U")
        .map(|f| ConflictedFileSummary {
            file_id: f.id.clone(),
            path: f.path.clone(),
        })
        .collect();
    let upstream = match &live_tree.remote {
        repository::types::Remote::Tracked { branch, .. } => Some(branch.clone()),
        _ => None,
    };
    (conflicts, upstream)
}

fn reconcile_custom_action_session(
    session: &mut StoredActionSession,
    live_trees: &HashMap<&str, &repository::types::WorktreeSnapshot>,
    locale: LanguageKind,
) -> bool {
    let mut dirty = false;
    let is_live_process_wait = session.status == ActionSessionStatus::Running
        || (session.status == ActionSessionStatus::NeedsDecision
            && session
                .message
                .as_ref()
                .is_none_or(|m| m.questionnaire.is_some()));
    if is_live_process_wait {
        let (live_conflicts, upstream_opt) = live_conflicts_for(live_trees, &session.worktree_id);
        if !live_conflicts.is_empty() {
            session.locale = locale;
            let upstream = upstream_opt
                .as_deref()
                .unwrap_or_else(|| i18n::repository::remote_branch_fallback(locale));
            enter_conflict_state(
                session,
                upstream,
                &live_conflicts,
                !session.model_id.is_empty(),
                Some(i18n::cpush::cpush_restart_conflict_reason(locale)),
            );
            session.updated_at_ms = now_millis();
            dirty = true;
        } else {
            session.transition(ActionSessionStatus::Interrupted);
            session.message = None;
            session.updated_at_ms = now_millis();
            for step in &mut session.timeline {
                if step.state == "active" {
                    step.state = "failed".into();
                }
            }
            if session.summary.trim().is_empty() {
                session.summary =
                    i18n::actions::action_interrupted_summary(locale, &session.action_label);
            }
            dirty = true;
        }
    }
    for group in &mut session.submit_ledger.groups {
        if let Some(ref wt_path) = group.worktree_path
            && !group.worktree_removed
            && !Path::new(wt_path).exists()
        {
            group.worktree_removed = true;
            dirty = true;
        }
    }
    dirty
}

enum BuiltinReconcileAction {
    Discard,
    Keep { modified: bool },
}

fn reconcile_builtin_session(
    session: &mut StoredActionSession,
    live_trees: &HashMap<&str, &repository::types::WorktreeSnapshot>,
    locale: LanguageKind,
    verified: &VerifiedSteps,
) -> BuiltinReconcileAction {
    // Live `message_user` questions from a dead process cannot resume their oneshot;
    // if no commits were landed yet, discard cleanly so the user is never stuck.
    if session.status == ActionSessionStatus::NeedsDecision
        && session.commits.is_empty()
        && session.planned_groups.is_empty()
        && session
            .message
            .as_ref()
            .is_some_and(|m| m.questionnaire.is_some())
    {
        return BuiltinReconcileAction::Discard;
    }

    // Translate the old display-only binding decision once; runtime authorization
    // uses the typed step, not the message ID or the client-supplied action alone.
    if session.status == ActionSessionStatus::NeedsDecision
        && session.first_remote_push.is_none()
        && session.first_push_tip().is_some()
        && session.message.as_ref().is_some_and(|message| {
            message.id == format!("bind-remote-{}", session.run_id)
                && message
                    .options
                    .as_ref()
                    .is_some_and(|options| options.iter().any(|option| option.id == "bind-remote"))
        })
    {
        if session.git_metadata_id.is_none() {
            return BuiltinReconcileAction::Discard;
        }
        session.first_remote_push = Some(FirstRemotePush::AwaitingDestination);
        return BuiltinReconcileAction::Keep { modified: true };
    }
    if session.status != ActionSessionStatus::Running {
        return BuiltinReconcileAction::Keep { modified: false };
    }

    session.locale = locale;
    session.updated_at_ms = now_millis();
    if session.commits.is_empty() && session.planned_groups.is_empty() {
        let (conflicts, _) = live_conflicts_for(live_trees, &session.worktree_id);
        if conflicts.is_empty() {
            return BuiltinReconcileAction::Discard;
        }
    }

    if let Some(live_tree) = live_trees.get(session.worktree_id.as_str()) {
        verified.credit(session, live_tree);

        // If live Git currently has conflicted files, surface `Conflict` directly:
        let (live_conflicts, upstream_opt) = live_conflicts_for(live_trees, &session.worktree_id);
        // Neither first-push approval nor an unfinished local commit plan owns
        // conflicts created by another Git operation.
        if session.first_remote_push.is_none()
            && session.next_step_index >= session.planned_groups.len()
            && !live_conflicts.is_empty()
        {
            let upstream = upstream_opt
                .as_deref()
                .unwrap_or_else(|| i18n::repository::remote_branch_fallback(locale));
            enter_conflict_state(
                session,
                upstream,
                &live_conflicts,
                !session.model_id.is_empty(),
                Some(i18n::cpush::cpush_restart_conflict_reason(locale)),
            );
            return BuiltinReconcileAction::Keep { modified: true };
        }
    }

    let has_remaining_commits = session.next_step_index < session.planned_groups.len();
    let commit_summaries = summarize_commits(&session.commits);

    if !has_remaining_commits && !session.commits.is_empty() && session.push_authorized {
        session.transition(ActionSessionStatus::PushFailed);
        session.message = Some(WorkflowUiMessage {
            id: format!("interrupted-push-{}", session.run_id),
            kind: "pushFailed".into(),
            title: i18n::cpush::cpush_interrupted_push_title(locale).into(),
            description: i18n::cpush::cpush_interrupted_push_desc(locale).into(),
            scope: Some(session.branch.clone()),
            files: None,
            commits: (!commit_summaries.is_empty()).then_some(commit_summaries),
            options: Some(vec![
                WorkflowMessageOption {
                    id: "retry-push".into(),
                    label: i18n::cpush::cpush_option_retry_push(locale).into(),
                    recommended: Some(true),
                },
                WorkflowMessageOption {
                    id: "dismiss-session".into(),
                    label: i18n::cpush::cpush_option_keep_local_end(locale).into(),
                    recommended: None,
                },
            ]),
            links: None,
            card: None,
            questionnaire: None,
            progress: None,
        });
    } else {
        session.transition(ActionSessionStatus::NeedsDecision);
        let expected = session
            .commits
            .last()
            .map(|c| c.oid.as_str())
            .or(session.initial_head.as_deref());
        session.can_retry_remaining = has_remaining_commits
            && session.commits.len() == session.next_step_index
            && live_trees
                .get(session.worktree_id.as_str())
                .is_some_and(|tree| {
                    tree.read_error.is_none()
                        && !tree.detached
                        && tree.branch == session.branch
                        && !tree.files.iter().any(|file| file.status == "U")
                        && tree.head.as_deref() == expected
                });
        let unverified = has_remaining_commits && !session.can_retry_remaining;
        let mut options = Vec::new();
        if session.can_retry_remaining {
            options.push(WorkflowMessageOption {
                id: "retry-remaining".into(),
                label: i18n::cpush::cpush_option_confirm_continue_remaining(locale).into(),
                recommended: Some(true),
            });
        }
        options.push(WorkflowMessageOption {
            id: "dismiss-session".into(),
            label: i18n::cpush::cpush_option_dismiss_interrupted(
                locale,
                !session.commits.is_empty(),
            )
            .into(),
            recommended: (!session.can_retry_remaining).then_some(true),
        });
        session.message = Some(WorkflowUiMessage {
            id: format!("interrupted-{}", session.run_id),
            kind: "error".into(),
            title: if unverified {
                i18n::cpush::unverified_commit_title(locale).into()
            } else {
                i18n::cpush::cpush_interrupted_commits_title(locale, session.commits.len())
            },
            description: if unverified {
                i18n::cpush::unverified_commit_description(locale)
            } else {
                i18n::cpush::cpush_interrupted_commits_desc(locale)
            }
            .into(),
            scope: Some(session.branch.clone()),
            files: None,
            commits: (!commit_summaries.is_empty()).then_some(commit_summaries),
            options: Some(options),
            links: None,
            card: None,
            questionnaire: None,
            progress: None,
        });
    }

    BuiltinReconcileAction::Keep { modified: true }
}

pub(crate) fn project_visible_restored_snapshot(
    session: &StoredActionSession,
    locale: LanguageKind,
) -> Option<ActionSessionSnapshot> {
    if session.status == ActionSessionStatus::Idle
        || session.status == ActionSessionStatus::Cancelled
        || (session.status == ActionSessionStatus::Done && session.notice_dismissed)
    {
        return None;
    }

    if session.message.is_some() {
        let msg_id = session.message.as_ref().map(|m| m.id.as_str());
        if msg_id.is_some() && session.dismissed_message_id.as_deref() == msg_id {
            return None;
        }
        return Some(session.to_public());
    }

    // Custom Actions persisted without a pre-rendered `message` (e.g. upgraded from v2/v3 or
    // freshly marked `Interrupted`) synthesize their restored UI message from card + summary.
    let msg = build_restored_ui_message(session, locale)?;
    if session.dismissed_message_id.as_deref() == Some(msg.id.as_str()) {
        return None;
    }
    let mut snapshot = session.to_public();
    snapshot.message = Some(msg);
    Some(snapshot)
}

#[cfg(test)]
pub fn reconcile_sessions_on_startup(
    storage_dir: &Path,
    locale: LanguageKind,
) -> Vec<ActionSessionSnapshot> {
    reconcile_all_sessions_on_startup(storage_dir, &[], locale).public_sessions
}

pub(crate) async fn reconcile_all_sessions_on_startup_async(
    storage_dir: &Path,
    store: &repository::RepositoryStore,
    snapshots: Vec<RepositorySnapshot>,
    locale: LanguageKind,
) -> Result<StartupReconcileResult, String> {
    let dir = storage_dir.to_path_buf();
    let verified = VerifiedSteps::collect(&dir, store, &snapshots, locale).await?;
    tokio::task::spawn_blocking(move || reconcile_verified(&dir, &snapshots, locale, &verified))
        .await
        .map_err(|error| error.to_string())?
}

fn build_restored_ui_message(
    session: &StoredActionSession,
    locale: LanguageKind,
) -> Option<WorkflowUiMessage> {
    let commit_summaries = summarize_commits(&session.commits);
    match session.status {
        ActionSessionStatus::Interrupted => Some(WorkflowUiMessage {
            id: format!("interrupted-action-{}", session.run_id),
            kind: "error".into(),
            title: i18n::actions::action_interrupted_title(locale, &session.action_label),
            description: if session.summary.trim().is_empty() {
                i18n::actions::action_interrupted_summary(locale, &session.action_label)
            } else {
                session.summary.clone()
            },
            scope: None,
            files: None,
            commits: (!commit_summaries.is_empty()).then_some(commit_summaries),
            options: None,
            links: (!session.links.is_empty()).then_some(session.links.clone()),
            card: session.card.clone(),
            questionnaire: None,
            progress: None,
        }),
        ActionSessionStatus::Done => {
            let (title, description) = if let Some(ref card) = session.card {
                (
                    card.title.clone(),
                    card.subtitle
                        .clone()
                        .unwrap_or_else(|| session.summary.clone()),
                )
            } else {
                (
                    i18n::actions::action_completed_title(locale, &session.action_label),
                    session.summary.clone(),
                )
            };
            Some(WorkflowUiMessage {
                id: format!("done-action-{}", session.run_id),
                kind: "done".into(),
                title,
                description,
                scope: None,
                files: None,
                commits: (!commit_summaries.is_empty()).then_some(commit_summaries),
                options: None,
                links: (!session.links.is_empty()).then_some(session.links.clone()),
                card: session.card.clone(),
                questionnaire: None,
                progress: None,
            })
        }
        _ => None,
    }
}
