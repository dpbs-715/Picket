//! Verify pending steps outside the storage lock. Re-match every input under that lock
//! before crediting a step; a different HEAD alone says nothing about who committed it.
use super::storage_io::{load_store_unlocked, sessions_file_path};
use crate::{
    actions::types::{
        ActionProfileKind, ActionSessionStatus, CPushLandedCommit, StoredActionSession,
    },
    i18n::LanguageKind,
    repository::{
        CommitStep, RepositoryStore,
        remote::{RebaseConflict, UpstreamChoices},
        types::{CommitResult, RepositorySnapshot, WorktreeSnapshot},
    },
    storage,
};
use std::{collections::HashMap, path::Path};

#[derive(Default)]
pub(super) struct VerifiedSteps {
    commits: HashMap<String, (CommitStep, CommitResult)>,
    // These are fresh proposals for old cards, never replayable approvals.
    upstreams: HashMap<String, UpstreamChoices>,
    conflicts: HashMap<String, RebaseConflict>,
}

/// Only used to recognize pre-decision records. The old button IDs never supply
/// a destination: obtain the candidates and their address fingerprints from Git.
pub(super) fn legacy_upstream(session: &StoredActionSession) -> bool {
    session.status == ActionSessionStatus::NeedsDecision
        && session.step.is_none()
        && session.pending_call_id.is_none()
        && session.first_remote_push.is_none()
        && session.message.as_ref().is_some_and(|message| {
            message.kind == "question"
                && message.questionnaire.is_none()
                && message.id.starts_with("missing-upstream-")
        })
}

fn attempt(session: &StoredActionSession, tree: &WorktreeSnapshot) -> Option<CommitStep> {
    let index = session.next_step_index;
    let group = session.planned_groups.get(index)?;
    let parent = session
        .commits
        .last()
        .map(|c| c.oid.clone())
        .or_else(|| session.initial_head.clone());
    if session.profile != ActionProfileKind::Cpush
        || session.status != ActionSessionStatus::Running
        || session.commits.len() != index
        || tree.read_error.is_some()
        || tree.detached
        || tree.branch != session.branch
        || tree.head == parent
        || tree.worktree_id != session.worktree_id
        || !session.matches_checkout(&tree.repository_id, tree.git_metadata_id.as_deref())
    {
        return None;
    }
    Some(CommitStep {
        request_id: group.step_request_id.clone()?,
        metadata_id: session.git_metadata_id.clone()?,
        branch: session.branch.clone(),
        parent,
        head: tree.head.clone()?,
        message: group.message.clone(),
        file_ids: group.file_ids.clone(),
    })
}

impl VerifiedSteps {
    pub(super) async fn collect(
        dir: &Path,
        store: &RepositoryStore,
        snapshots: &[RepositorySnapshot],
        locale: LanguageKind,
    ) -> Result<Self, String> {
        let mut verified = Self::default();
        if snapshots.is_empty() {
            return Ok(verified);
        }
        let dir = dir.to_owned();
        let pending = storage::run_blocking_locked(sessions_file_path(&dir), move || {
            let (sessions, _, _) = load_store_unlocked(&dir, locale);
            Ok(sessions
                .into_iter()
                .filter(|s| {
                    legacy_upstream(s)
                        || matches!(
                            s.status,
                            ActionSessionStatus::Running
                                | ActionSessionStatus::Conflict
                                | ActionSessionStatus::WaitingManual
                        )
                })
                .collect::<Vec<_>>())
        })
        .await?;
        for session in pending {
            let Some(snapshot) = snapshots
                .iter()
                .find(|s| s.repository.id == session.repository_id)
            else {
                continue;
            };
            let Some(tree) = snapshot.worktrees.iter().find(|tree| {
                tree.worktree_id == session.worktree_id
                    && tree.repository_id == session.repository_id
            }) else {
                continue;
            };
            if legacy_upstream(&session) {
                if let Some(remotes) = snapshot.repository.remotes.as_deref()
                    && let Ok(choices) = store
                        .upstream_choices(&session.read_target(), tree, remotes, locale)
                        .await
                {
                    verified.upstreams.insert(tree.worktree_id.clone(), choices);
                }
                continue;
            }
            if tree.files.iter().any(|file| file.status == "U")
                && session.matches_checkout(&tree.repository_id, tree.git_metadata_id.as_deref())
                && let Ok(conflict) = store
                    .current_rebase_conflict(&session.read_target(), locale)
                    .await
            {
                verified.conflicts.insert(session.run_id.clone(), conflict);
            }
            if let Some(step) = attempt(&session, tree)
                && let Ok(Some(commit)) = store
                    .verify_completed_step(&session.read_target(), &step, locale)
                    .await
            {
                verified.commits.insert(session.run_id, (step, commit));
            }
        }
        Ok(verified)
    }

    pub(super) fn conflict(
        &self,
        session: &StoredActionSession,
        tree: &WorktreeSnapshot,
    ) -> Option<RebaseConflict> {
        (tree.read_error.is_none()
            && !tree.detached
            && session.worktree_id == tree.worktree_id
            && session.branch == tree.branch
            && session.matches_checkout(&tree.repository_id, tree.git_metadata_id.as_deref()))
        .then(|| self.conflicts.get(&session.run_id).cloned())
        .flatten()
    }

    pub(super) fn upstream_choices(
        &self,
        session: &StoredActionSession,
        tree: &WorktreeSnapshot,
    ) -> Option<UpstreamChoices> {
        let choices = self.upstreams.get(&tree.worktree_id)?;
        let expected = session
            .commits
            .last()
            .filter(|commit| commit.branch == session.branch)
            .map(|commit| commit.oid.as_str())
            .or(session.initial_head.as_deref());
        (session.git_metadata_id.is_some()
            && session.matches_checkout(&tree.repository_id, tree.git_metadata_id.as_deref())
            && session.branch == tree.branch
            && expected == Some(choices.head())
            && tree.head.as_deref() == expected)
            .then(|| choices.clone())
    }

    pub(super) fn credit(&self, session: &mut StoredActionSession, tree: &WorktreeSnapshot) {
        let Some((verified, commit)) = self.commits.get(&session.run_id) else {
            return;
        };
        if attempt(session, tree).as_ref() != Some(verified) {
            return;
        }
        session.commits.push(CPushLandedCommit {
            oid: commit.oid.clone(),
            short_oid: commit.short_oid.clone(),
            title: commit.title.clone(),
            branch: commit.branch.clone(),
            file_ids: verified.file_ids.clone(),
        });
        session.committed_file_ids.extend(verified.file_ids.clone());
        session.next_step_index += 1;
    }
}
