mod scan;
mod stats;
#[cfg(test)]
mod tests;
mod working;

use super::{
    RepositoryStore, Result, commit, display_with_locale, file_id_for_path, hash, identity,
    ignored_for_review, label,
    parse::{self, GitlinkChange, WorktreeEntry},
    staged,
    types::{Change, Range, Remote, WorktreeSnapshot},
};
use crate::i18n::{self, LanguageKind};
use scan::{CheckedScan, Purpose, Scan};
use std::{collections::BTreeSet, path::Path};

impl CheckedScan {
    fn changes(&mut self, keep_set: &BTreeSet<String>) -> (Vec<Change>, Vec<String>) {
        let status = &mut self.status;
        let working_gitlinks = &self.branch.working_gitlinks;
        let submodule_paths = parse::changed_submodule_paths(&status.entries);
        let selectable_gitlinks: BTreeSet<_> = status
            .entries
            .iter()
            .filter(|entry| {
                entry.gitlink == Some(GitlinkChange::Staged)
                    || working_gitlinks.contains_key(&entry.path)
            })
            .map(|entry| entry.path.as_str())
            .collect();
        let protected_paths: BTreeSet<_> = status
            .entries
            .iter()
            .filter(|entry| {
                !selectable_gitlinks.contains(entry.path.as_str())
                    && entry.paths().any(|path| {
                        submodule_paths
                            .iter()
                            .any(|module| parse::path_conflicts_with_submodule(path, module))
                    })
            })
            .map(|entry| entry.path.clone())
            .collect();
        // Git can list the remaining submodule checkout with a trailing slash after a staged deletion.
        let submodule_changes: Vec<_> = protected_paths
            .iter()
            .map(|path| path.trim_end_matches('/'))
            .filter(|path| !selectable_gitlinks.contains(path))
            .map(str::to_owned)
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
        status
            .entries
            .retain(|entry| !protected_paths.contains(&entry.path));

        let mut files = Vec::with_capacity(status.entries.len());
        for file in &status.entries {
            let index = staged(file);
            let stats = if file.xy == "??" {
                self.stats
                    .untracked
                    .get(&file.path)
                    .cloned()
                    .unwrap_or_default()
            } else {
                if index {
                    &self.stats.staged
                } else {
                    &self.stats.unstaged
                }
                .get(&file.path)
                .cloned()
                .unwrap_or_default()
            };
            let checkout_oid = working_gitlinks.get(&file.path);
            let working = if !index {
                checkout_oid.or_else(|| self.branch.working_hash(&file.path))
            } else {
                None
            };
            let conflict = file.conflicted;
            let kind = if index {
                if file.xy.as_bytes().get(1).is_some_and(|byte| *byte != b'.') {
                    "partial"
                } else {
                    "staged"
                }
            } else {
                "unstaged"
            };
            let is_local_keep = keep_set.contains(&file.path);
            let version = format!(
                "{}\0{}\0{}\0{}\0{}\0{}",
                file.path,
                file.previous.as_deref().unwrap_or(""),
                if index { "index" } else { "worktree" },
                if index {
                    &file.index_oid
                } else {
                    working.map(String::as_str).unwrap_or("")
                },
                file.index_oid,
                if is_local_keep {
                    "local-keep"
                } else {
                    "normal"
                },
            );
            let effective = if file.xy == "??" {
                b'A'
            } else {
                file.xy.as_bytes()[usize::from(!index)]
            };
            let status_code = if conflict {
                "U"
            } else {
                match effective {
                    b'A' => "A",
                    b'D' => "D",
                    b'R' => "R",
                    b'C' => "C",
                    b'T' => "T",
                    _ => "M",
                }
            };
            files.push(Change {
                id: file_id_for_path(&file.path),
                path: file.path.clone(),
                previous_path: file.previous.clone(),
                status: status_code.into(),
                git_status: file.xy.clone(),
                range: Range {
                    kind: kind.into(),
                    added: stats.added,
                    removed: stats.removed,
                },
                binary: stats.binary,
                ignored_for_review: ignored_for_review(&file.path),
                local_keep: is_local_keep,
                submodule: (file.gitlink == Some(GitlinkChange::Staged) || checkout_oid.is_some())
                    .then_some(true),
                content_version: hash(version),
                commit_token: String::new(),
            });
        }
        (files, submodule_changes)
    }
}

impl RepositoryStore {
    pub(super) async fn read_worktree(
        &self,
        repository_id: &str,
        entry: &WorktreeEntry,
        keep_set: &BTreeSet<String>,
        locale: LanguageKind,
    ) -> Result<(WorktreeSnapshot, commit::CommitRegistration)> {
        let root = &entry.path;
        let metadata = self.checkout_metadata(root, locale).await?;
        if identity("repo", &metadata.common) != repository_id {
            return Err(i18n::repository::repo_identity_changed_error(locale).into());
        }
        let scan = Scan::begin(self, root, locale, Purpose::Snapshot)
            .await
            .map_err(|error| error.message)?;
        let (display_branch, detached, remote) = self
            .display_status(repository_id, root, &scan.status, locale)
            .await;
        let mut checked = Box::pin(scan.finish())
            .await
            .map_err(|error| error.message)?;
        let root = root.to_path_buf();
        let store = self.clone();
        let repository_id = repository_id.to_owned();
        let keep_set = keep_set.clone();
        tokio::task::spawn_blocking(move || {
            let (mut files, submodule_changes) = checked.changes(&keep_set);
            let CheckedScan {
                status,
                branch: branch_state,
                ..
            } = checked;
            let root = root.as_path();
            let repository_id = repository_id.as_str();
            let worktree_id = identity("wt", root);
            let branch_token = branch_state.token()?;
            let (merge_in_progress, pending_merge) = store.repository_merge_state(
                &worktree_id,
                &metadata,
                &branch_state,
                &branch_token,
                locale,
            );
            let commit_state = commit::CommitRegistration::build(
                repository_id,
                &worktree_id,
                &branch_state,
                &status.entries,
                &mut files,
            )?;
            let version = serde_json::to_vec(&(
                status.head.as_deref(),
                &display_branch,
                &files,
                &submodule_changes,
            ))
            .map_err(|error| error.to_string())?;
            if store.inner.reader.cancelled() {
                return Err(i18n::repository::repo_shutting_down_error(locale).into());
            }
            Ok((
                WorktreeSnapshot {
                    repository_id: repository_id.into(),
                    worktree_id,
                    git_metadata_id: Some(metadata.id),
                    label: label(root, locale),
                    path: display_with_locale(root, locale)?,
                    branch: display_branch,
                    detached,
                    head: status.head,
                    status_version: hash(version),
                    branch_token: Some(branch_token),
                    read_error: None,
                    can_remove: None,
                    merge_in_progress,
                    pending_merge,
                    remote,
                    files,
                    submodule_changes,
                },
                commit_state,
            ))
        })
        .await
        .map_err(|err| format!("Worktree snapshot task failed: {err}"))?
    }

    async fn display_status(
        &self,
        repository_id: &str,
        root: &Path,
        status: &parse::Status,
        locale: LanguageKind,
    ) -> (String, bool, Remote) {
        let raw_detached = status.branch == "(detached)";
        let rebase_branch = if raw_detached {
            self.active_rebase_branch(root).await
        } else {
            None
        };
        let display_branch = rebase_branch
            .clone()
            .unwrap_or_else(|| status.branch.clone());
        let detached = raw_detached && rebase_branch.is_none();
        let (effective_upstream, effective_divergence) =
            if status.upstream.is_none() && rebase_branch.is_some() {
                self.resolve_branch_upstream_and_divergence(root, &display_branch)
                    .await
            } else {
                (status.upstream.clone(), status.divergence)
            };
        let remote = match (effective_upstream, effective_divergence) {
            (Some(branch), Some((ahead, behind))) => {
                let upstream = self
                    .branch_upstream_spec(root, &display_branch)
                    .await
                    .ok()
                    .flatten();
                let verified = upstream
                    .as_ref()
                    .is_some_and(|spec| self.is_remote_verified(repository_id, &spec.remote));
                Remote::Tracked {
                    branch: upstream.map_or(branch, |spec| spec.display),
                    ahead,
                    behind,
                    local_only: !verified,
                }
            }
            (Some(_), None) => Remote::Error {
                reason: i18n::repository::remote_missing_tracking_ref_error(locale).into(),
            },
            (None, _) => {
                if detached {
                    Remote::Missing {
                        reason: i18n::repository::remote_detached_head_reason(locale).into(),
                    }
                } else {
                    match self.list_remotes_unlocked(root).await {
                        Ok(remotes) if remotes.is_empty() => Remote::Missing {
                            reason: i18n::repository::remote_no_remotes_configured_reason(locale)
                                .into(),
                        },
                        Ok(_) => Remote::Missing {
                            reason: i18n::repository::remote_no_upstream_configured_reason(locale)
                                .into(),
                        },
                        Err(_) => Remote::Error {
                            reason: i18n::repository::remote_list_unavailable(locale).into(),
                        },
                    }
                }
            }
        };
        (display_branch, detached, remote)
    }
}
