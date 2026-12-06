use super::StoredRepository;
use crate::repository::types::{PersistedRepositorySettings, PersistedRepositoryUsage};
use std::collections::HashSet;

// Keep the most recent branch names for each saved repository, even if some no longer exist.
const MAX_TRACKED_BRANCHES_PER_REPOSITORY: usize = 128;
const MAX_STORED_BRANCH_NAME_BYTES: usize = 4096;

pub(super) fn sanitize_navigation_usage(
    usage: Vec<PersistedRepositoryUsage>,
    repositories: &[StoredRepository],
    settings: &[PersistedRepositorySettings],
) -> Vec<PersistedRepositoryUsage> {
    let mut remaining_ids: HashSet<_> = repositories
        .iter()
        .map(|repo| repo.repository_id.as_str())
        .collect();
    usage
        .into_iter()
        .filter(|entry| remaining_ids.remove(entry.repository_id.as_str()))
        .filter_map(|mut entry| {
            let mut seen_branches = HashSet::new();
            entry.branches = entry
                .branches
                .into_iter()
                .filter(|branch| {
                    branch.visits > 0
                        && !branch.name.is_empty()
                        && branch.name.len() <= MAX_STORED_BRANCH_NAME_BYTES
                        && seen_branches.insert(branch.name.clone())
                })
                .take(MAX_TRACKED_BRANCHES_PER_REPOSITORY)
                .collect();
            if !entry.run_commands.is_empty() {
                let mut remaining_commands: HashSet<_> = settings
                    .iter()
                    .find(|setting| setting.repository_id == entry.repository_id)
                    .into_iter()
                    .flat_map(|setting| &setting.run_commands)
                    .map(|command| command.id.as_str())
                    .collect();
                entry.run_commands.retain(|usage| {
                    usage.starts > 0 && remaining_commands.remove(usage.command_id.as_str())
                });
            }
            (entry.visits > 0 || !entry.branches.is_empty() || !entry.run_commands.is_empty())
                .then_some(entry)
        })
        .collect()
}
