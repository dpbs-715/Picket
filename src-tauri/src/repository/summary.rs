//! Read-only projections of the same validated registration, never write authorization.
use super::{
    Registration, RepositoryStore,
    types::{ReadTarget, Remote, RepositorySnapshot},
};
use std::{collections::HashMap, sync::Arc};

#[derive(Clone)]
pub(crate) struct RepositorySummary {
    pub name: String,
    pub active_worktree_id: String,
    pub worktrees: Vec<WorktreeSummary>,
}

#[derive(Clone)]
pub(crate) struct WorktreeSummary {
    pub repository_id: String,
    pub worktree_id: String,
    pub git_metadata_id: Option<String>,
    pub branch: String,
    pub detached: bool,
    pub read_error: Option<String>,
    pub upstream: Option<(u64, u64)>,
    pub change_count: usize,
    pub local_keep_count: usize,
}

impl From<&RepositorySnapshot> for RepositorySummary {
    fn from(snapshot: &RepositorySnapshot) -> Self {
        let worktrees = snapshot
            .worktrees
            .iter()
            .map(|tree| {
                let local_keep_count = tree.files.iter().filter(|file| file.local_keep).count();
                WorktreeSummary {
                    repository_id: tree.repository_id.clone(),
                    worktree_id: tree.worktree_id.clone(),
                    git_metadata_id: tree.git_metadata_id.clone(),
                    branch: tree.branch.clone(),
                    detached: tree.detached,
                    read_error: tree.read_error.clone(),
                    upstream: match tree.remote {
                        Remote::Tracked { ahead, behind, .. } => Some((ahead, behind)),
                        _ => None,
                    },
                    change_count: tree.files.len() - local_keep_count
                        + tree.submodule_changes.len(),
                    local_keep_count,
                }
            })
            .collect();
        Self {
            name: snapshot.repository.name.clone(),
            active_worktree_id: snapshot.active_worktree_id.clone(),
            worktrees,
        }
    }
}

impl RepositoryStore {
    pub(crate) fn display_labels(&self, target: &ReadTarget) -> Option<(String, String)> {
        let registry = self.inner.repositories.lock().ok()?;
        let snapshot = &registry.get(&target.repository_id)?.last_snapshot;
        let tree = snapshot
            .worktrees
            .iter()
            .find(|tree| tree.worktree_id == target.worktree_id)?;
        Some((snapshot.repository.name.clone(), tree.label.clone()))
    }

    fn ordered_registrations(&self) -> Vec<Arc<Registration>> {
        let Ok(order) = self.inner.opened_order.lock() else {
            return Vec::new();
        };
        let Ok(registry) = self.inner.repositories.lock() else {
            return Vec::new();
        };
        order
            .iter()
            .filter_map(|id| registry.get(id).cloned())
            .collect()
    }

    // Worktree IDs identify paths. After replacement, only the newest successful
    // read may claim a path, even if a caller requested a subset of repositories.
    fn cached_views<T>(
        &self,
        project: impl Fn(&Registration, RepositorySummary) -> Option<T>,
    ) -> Vec<T> {
        let registrations = self.ordered_registrations();
        let mut owners: HashMap<&str, (u64, &str)> = HashMap::new();
        for reg in &registrations {
            for tree in reg
                .summary
                .worktrees
                .iter()
                .filter(|tree| tree.read_error.is_none())
            {
                let owner = owners.entry(&tree.worktree_id).or_default();
                if owner.0 < reg.sequence {
                    *owner = (reg.sequence, &tree.repository_id);
                }
            }
        }
        registrations
            .iter()
            .filter_map(|reg| {
                let mut view = reg.summary.clone();
                view.worktrees.retain(|tree| {
                    owners
                        .get(tree.worktree_id.as_str())
                        .is_none_or(|(_, id)| *id == tree.repository_id)
                });
                let first = view.worktrees.first()?;
                if !view
                    .worktrees
                    .iter()
                    .any(|tree| tree.worktree_id == view.active_worktree_id)
                {
                    view.active_worktree_id.clone_from(&first.worktree_id);
                }
                project(reg, view)
            })
            .collect()
    }

    pub(crate) fn cached_summaries_in_order(&self) -> Vec<RepositorySummary> {
        self.cached_views(|_, summary| Some(summary))
    }

    pub fn cached_snapshots_in_order(&self) -> Vec<RepositorySnapshot> {
        self.cached_snapshots_matching(|_| true)
    }

    pub(crate) fn cached_snapshots_matching(
        &self,
        include: impl Fn(&str) -> bool,
    ) -> Vec<RepositorySnapshot> {
        self.cached_views(|reg, summary| {
            if !include(&reg.last_snapshot.repository.id) {
                return None;
            }
            let mut snapshot = reg.last_snapshot.clone();
            if snapshot.worktrees.len() != summary.worktrees.len() {
                snapshot.worktrees.retain(|tree| {
                    summary
                        .worktrees
                        .iter()
                        .any(|item| item.worktree_id == tree.worktree_id)
                });
            }
            snapshot.active_worktree_id = summary.active_worktree_id;
            Some(snapshot)
        })
    }
}
