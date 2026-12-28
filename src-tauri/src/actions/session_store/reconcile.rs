//! Cold-startup reconciliation for unified persisted Action Sessions against live Git state.

use super::{
    commit_steps::{VerifiedSteps, legacy_upstream},
    schema::now_millis,
    storage_io::{load_store_unlocked, save_store_unlocked, sessions_file_path},
};
use crate::{
    actions::{
        coordinator::{
            recovery_options::{commit_options, conflict_options, push_options},
            session_helpers::{
                conflict_chips, enter_conflict_state, enter_first_push_confirmation,
                offer_upstream_choices, push_destination_options, show_upstream_question,
                summarize_commits,
            },
            submit_recovery::{cleanup_question, offer_submit_cleanup},
        },
        lifecycle::HostDecision,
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
            let legacy_cleanup = legacy_cleanup_question(&session);
            let old_upstream = legacy_upstream(&session);
            if old_upstream && let Some(tree) = live_trees.get(session.worktree_id.as_str()) {
                if let Some(choices) = verified.upstream_choices(&session, tree) {
                    // A fresh question invalidates responses to the old, unbound card.
                    offer_upstream_choices(&mut session, choices);
                } else {
                    session.interrupt();
                    session.message = None;
                    session.summary = i18n::repository::remote_push_scope_changed(locale).into();
                }
                dirty = true;
            }
            session.forget_dead_call();
            if session.upstream_choices().is_some() || session.awaiting_first_push_tip().is_some() {
                dirty |= restore_destination_options(&mut session);
            }

            let tree = live_trees.get(session.worktree_id.as_str()).copied();
            let conflict = tree.and_then(|tree| verified.conflict(&session, tree));
            dirty |= restore_git_decision(&mut session, tree, conflict.as_ref());
            if matches!(
                session.profile,
                ActionProfileKind::CustomAction | ActionProfileKind::Assistance
            ) {
                let dead_call = session.status == ActionSessionStatus::NeedsDecision
                    && session.decision().is_none()
                    && !legacy_cleanup
                    && !old_upstream;
                if reconcile_custom_action_session(
                    &mut session,
                    &live_trees,
                    locale,
                    conflict,
                    dead_call,
                ) {
                    dirty = true;
                }
                if session.awaits_submit_cleanup() || legacy_cleanup {
                    dirty |= restore_cleanup_question(&mut session, legacy_cleanup, locale);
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
            let tree = live_trees.get(session.worktree_id.as_str()).copied();
            if let Some(snapshot) = project_visible_restored_snapshot(session, tree, locale) {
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
    let conflicts = unmerged_files(live_tree);
    let upstream = match &live_tree.remote {
        repository::types::Remote::Tracked { branch, .. } => Some(branch.clone()),
        _ => None,
    };
    (conflicts, upstream)
}

fn unmerged_files(tree: &repository::types::WorktreeSnapshot) -> Vec<ConflictedFileSummary> {
    tree.files
        .iter()
        .filter(|f| f.status == "U")
        .map(|f| ConflictedFileSummary {
            file_id: f.id.clone(),
            path: f.path.clone(),
        })
        .collect()
}

fn restore_destination_options(session: &mut StoredActionSession) -> bool {
    if session
        .message
        .as_ref()
        .is_none_or(|m| m.id.is_empty() || m.kind != "question" || m.questionnaire.is_some())
    {
        if session.awaiting_first_push_tip().is_some() {
            let run = session.run_id.clone();
            enter_first_push_confirmation(session, &run, None);
        } else {
            show_upstream_question(session);
        }
        return true;
    }
    let options = push_destination_options(session);
    if let Some(message) = &mut session.message
        && message.options.as_ref() != Some(&options)
    {
        message.options = Some(options);
        return true;
    }
    false
}

// Only v4 records written before host decisions need this display-to-state translation.
fn legacy_cleanup_question(session: &StoredActionSession) -> bool {
    session.profile == ActionProfileKind::CustomAction
        && session.status == ActionSessionStatus::NeedsDecision
        && session.step.is_none()
        && session.pending_call_id.is_none()
        && session.message.as_ref().is_some_and(|message| {
            message.id == format!("submit-cleanup-{}", session.run_id)
                && message.kind == "question"
                && message.questionnaire.is_none()
                && message.options.as_ref().is_some_and(|options| {
                    options
                        .iter()
                        .any(|option| option.id == "continue-submit-cleanup")
                })
        })
}

fn restore_cleanup_question(
    session: &mut StoredActionSession,
    legacy: bool,
    locale: LanguageKind,
) -> bool {
    if !session.has_pending_cleanup() {
        // Missing evidence must not leave a stale card or enable unrelated recovery actions.
        session.interrupt();
        session.message = None;
        session.card = None;
        session.summary = i18n::actions::submit_cleanup_unavailable(locale).into();
        return true;
    }
    if legacy {
        session.interrupt();
        session.await_submit_cleanup();
    }
    let mut question = cleanup_question(session);
    if let Some(previous) = &session.message
        && !previous.id.is_empty()
    {
        question.id.clone_from(&previous.id);
    }
    if !legacy && session.message.as_ref() == Some(&question) {
        return false;
    }
    session.message = Some(question);
    true
}

/// Rebuild controls from the stored operation, never from a saved option ID.
fn restore_git_decision(
    session: &mut StoredActionSession,
    tree: Option<&repository::types::WorktreeSnapshot>,
    conflict: Option<&repository::remote::RebaseConflict>,
) -> bool {
    use ActionSessionStatus::*;
    let mut changed = false;
    let locale = session.locale;
    let (kind, title, description, options) = match session.status {
        Conflict | WaitingManual => {
            let manual = session.status == WaitingManual;
            if session.step.is_none()
                && let Some(live) = conflict
            {
                session.await_conflict(live.clone());
                if manual {
                    session.wait_for_manual_merge();
                }
                session.message = None; // A legacy card never authorizes the current rebase.
                changed = true;
            }
            let (kind, title, desc) = if manual {
                (
                    "waitingManual",
                    i18n::cpush::cpush_waiting_manual_title(locale),
                    i18n::cpush::cpush_waiting_manual_desc(locale),
                )
            } else {
                (
                    "conflict",
                    i18n::cpush::cpush_conflict_title(locale),
                    i18n::cpush::cpush_restart_conflict_reason(locale),
                )
            };
            (
                kind,
                title.to_owned(),
                desc.to_owned(),
                conflict_options(session),
            )
        }
        PushFailed => {
            let description = if session.can_retry_push() {
                i18n::cpush::cpush_interrupted_push_desc(locale)
            } else {
                // Older sessions contain only the displayed remote name, not
                // proof of where the original upload was sent.
                let warning = i18n::cpush::cpush_retry_target_unavailable(locale);
                if let Some(message) = &mut session.message
                    && !message.description.contains(warning)
                {
                    message.description = warning.into();
                    changed = true;
                }
                warning
            };
            (
                "pushFailed",
                i18n::cpush::cpush_interrupted_push_title(locale).into(),
                description.into(),
                push_options(session),
            )
        }
        NeedsDecision if session.first_remote_push.is_none() => {
            // Old v4 resolved cards had no decision. Require the recorded, authorized
            // branch tip as well as a matching live checkout before migrating one.
            if session.step.is_none()
                && session
                    .message
                    .as_ref()
                    .is_some_and(|m| m.kind == "resolved" && m.questionnaire.is_none())
                && session.can_retry_push()
                && tree.is_some_and(|t| {
                    session.matches_recovery_tree(t) && t.head.as_deref() == session.expected_tip()
                })
            {
                session.await_continue_push();
                changed = true;
            } else if matches!(
                session.step,
                Some(SessionStep::Awaiting(PendingDecision::RemainingCommits))
            ) && !tree.is_some_and(|t| session.plan_matches_tree(t))
            {
                session.pause_commits(false);
                session.message = None;
                changed = true;
            } else if session.profile == ActionProfileKind::Cpush
                && session.step.is_none()
                && session
                    .message
                    .as_ref()
                    .is_some_and(|m| m.kind == "error" && m.questionnaire.is_none())
            {
                session.pause_commits(false);
                changed = true;
            }
            match session.decision() {
                Some(HostDecision::ContinuePush) => (
                    "resolved",
                    i18n::cpush::cpush_resolved_continue_push_title(locale).into(),
                    i18n::cpush::cpush_resolved_continue_push_desc(locale, &session.branch),
                    push_options(session),
                ),
                Some(HostDecision::RemainingCommits | HostDecision::KeepLocal) => {
                    let (title, desc) = if session.can_retry_remaining()
                        || session.next_step_index == session.planned_groups.len()
                    {
                        (
                            i18n::cpush::cpush_interrupted_commits_title(
                                locale,
                                session.commits.len(),
                            ),
                            i18n::cpush::cpush_interrupted_commits_desc(locale),
                        )
                    } else {
                        (
                            i18n::cpush::unverified_commit_title(locale).into(),
                            i18n::cpush::unverified_commit_description(locale),
                        )
                    };
                    ("error", title, desc.into(), commit_options(session, true))
                }
                _ => return changed,
            }
        }
        _ => return false,
    };
    if let Some(message) = &mut session.message
        && !message.id.is_empty()
        && message.kind == kind
        && message.questionnaire.is_none()
    {
        if message.options.as_ref() != Some(&options) {
            message.options = Some(options);
            changed = true;
        }
        return changed;
    }
    let commits = summarize_commits(&session.commits);
    let files = if matches!(session.status, Conflict | WaitingManual) {
        tree.map(|tree| conflict_chips(locale, &unmerged_files(tree)))
            .filter(|chips| !chips.is_empty())
    } else {
        None
    };
    session.message = Some(WorkflowUiMessage {
        id: format!("restored-{}-{}", session.run_id, session.updated_at_ms),
        kind: kind.into(),
        title,
        description,
        scope: Some(session.branch.clone()),
        files,
        commits: (!commits.is_empty()).then_some(commits),
        options: Some(options),
        links: (!session.links.is_empty()).then(|| session.links.clone()),
        card: None,
        questionnaire: None,
        progress: None,
    });
    true
}

fn reconcile_custom_action_session(
    session: &mut StoredActionSession,
    live_trees: &HashMap<&str, &repository::types::WorktreeSnapshot>,
    locale: LanguageKind,
    conflict: Option<repository::remote::RebaseConflict>,
    dead_call: bool,
) -> bool {
    let mut dirty = false;
    if session.status == ActionSessionStatus::Running || dead_call {
        let (live_conflicts, upstream_opt) = live_conflicts_for(live_trees, &session.worktree_id);
        if let Some(conflict) = conflict
            && !live_conflicts.is_empty()
        {
            session.locale = locale;
            let upstream = upstream_opt
                .as_deref()
                .unwrap_or_else(|| i18n::repository::remote_branch_fallback(locale));
            enter_conflict_state(
                session,
                conflict,
                upstream,
                &live_conflicts,
                Some(i18n::cpush::cpush_restart_conflict_reason(locale)),
            );
            session.updated_at_ms = now_millis();
            dirty = true;
        } else {
            session.interrupt();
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
        && session.decision().is_none()
        && !legacy_upstream(session)
    {
        return BuiltinReconcileAction::Discard;
    }

    // Translate the old display-only binding decision once; runtime authorization
    // uses the typed step, not the message ID or the client-supplied action alone.
    if session.status == ActionSessionStatus::NeedsDecision
        && session.step.is_none()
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
        session.await_first_push();
        restore_destination_options(session);
        return BuiltinReconcileAction::Keep { modified: true };
    }
    if session.status == ActionSessionStatus::NeedsDecision
        && session.decision().is_none()
        && session.awaiting_first_push_tip().is_none()
        && !legacy_upstream(session)
    {
        // Missing or inconsistent evidence must not leave a dead question or
        // turn a previous answer into a push or commit grant.
        session.interrupt();
        session.message = None;
        session.summary = i18n::cpush::unverified_commit_description(locale).into();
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
            && session.next_step_index == session.planned_groups.len()
            && !live_conflicts.is_empty()
            && let Some(conflict) = verified.conflict(session, live_tree)
        {
            let upstream = upstream_opt
                .as_deref()
                .unwrap_or_else(|| i18n::repository::remote_branch_fallback(locale));
            enter_conflict_state(
                session,
                conflict,
                upstream,
                &live_conflicts,
                Some(i18n::cpush::cpush_restart_conflict_reason(locale)),
            );
            return BuiltinReconcileAction::Keep { modified: true };
        }
    }

    let tree = live_trees.get(session.worktree_id.as_str()).copied();
    if !session.commits.is_empty()
        && session.can_push()
        && !matches!(session.step, Some(SessionStep::Done(_)))
    {
        session.push_failed();
    } else {
        session.pause_commits(tree.is_some_and(|tree| session.plan_matches_tree(tree)));
    }
    session.message = None;
    restore_git_decision(session, tree, None);

    BuiltinReconcileAction::Keep { modified: true }
}

pub(crate) fn project_visible_restored_snapshot(
    session: &StoredActionSession,
    tree: Option<&repository::types::WorktreeSnapshot>,
    locale: LanguageKind,
) -> Option<ActionSessionSnapshot> {
    if session.status == ActionSessionStatus::Idle
        || session.status == ActionSessionStatus::Cancelled
        || (session.status == ActionSessionStatus::Done && session.notice_dismissed)
    {
        return None;
    }

    let mut snapshot = session.to_public();
    let mut msg = snapshot
        .message
        .take()
        .or_else(|| build_restored_ui_message(session, locale))?;
    if session.dismissed_message_id.as_deref() == Some(&msg.id) {
        return None;
    }

    // A matching tip alone cannot prove who moved it or that drafts survived.
    // Report the live observation without changing the saved outcome or granting a retry.
    if let Some(target) = session.submit_ledger.unverified_target()
        && let Some(old) = session.initial_head.as_deref()
        && let Some(tree) = tree
        && tree.worktree_id == session.worktree_id
        && tree.read_error.is_none()
        && !tree.detached
        && tree.branch == session.branch
        && session.git_metadata_id.is_some()
        && session.matches_checkout(&tree.repository_id, tree.git_metadata_id.as_deref())
        && let Some(current) = tree.head.as_deref()
    {
        let observation =
            i18n::actions::submit::observed_heads(locale, &tree.branch, old, target, current);
        snapshot.summary.push_str(&format!("\n{observation}"));
        msg.description.push_str(&format!("\n{observation}"));
        if let Some(card) = &mut msg.card
            && card
                .blocks
                .as_ref()
                .is_some_and(|blocks| !blocks.is_empty())
        {
            let subtitle = card.subtitle.get_or_insert_with(String::new);
            if !subtitle.is_empty() {
                subtitle.push('\n');
            }
            subtitle.push_str(&observation);
        }
    }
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

pub(crate) fn build_restored_ui_message(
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
