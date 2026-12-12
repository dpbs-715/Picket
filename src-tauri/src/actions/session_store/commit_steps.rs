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
        types::{CommitResult, RepositorySnapshot, WorktreeSnapshot},
    },
    storage,
};
use std::{collections::HashMap, path::Path};

#[derive(Default)]
pub(super) struct VerifiedSteps(HashMap<String, (CommitStep, CommitResult)>);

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
                    s.status == ActionSessionStatus::Running
                        && s.planned_groups
                            .get(s.next_step_index)
                            .is_some_and(|group| group.step_request_id.is_some())
                })
                .collect::<Vec<_>>())
        })
        .await?;
        for session in pending {
            let Some(tree) = snapshots.iter().flat_map(|s| &s.worktrees).find(|tree| {
                tree.worktree_id == session.worktree_id
                    && tree.repository_id == session.repository_id
            }) else {
                continue;
            };
            if let Some(step) = attempt(&session, tree)
                && let Ok(Some(commit)) = store
                    .verify_completed_step(&session.read_target(), &step, locale)
                    .await
            {
                verified.0.insert(session.run_id, (step, commit));
            }
        }
        Ok(verified)
    }

    pub(super) fn credit(&self, session: &mut StoredActionSession, tree: &WorktreeSnapshot) {
        let Some((verified, commit)) = self.0.get(&session.run_id) else {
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
