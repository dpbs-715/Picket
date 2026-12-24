//! Freeze Git scope and select a checkpoint before publishing a new session.
use super::{Run, admission::Definition};
use crate::{
    actions::{cli_env::detect_repo_remotes, coordinator::checkpoint, types::RemoteRepoIdentity},
    error::{AppError, AppErrorCode},
    models::store::{ModelStore, ResolvedRuntimeSpec},
    repository::{
        ai_context::FrozenCPushFile,
        types::{Change, CommitSelection, Remote},
    },
    skills::RuntimeSkillSnapshot,
};
use std::{collections::HashSet, path::PathBuf, sync::Arc};

pub(super) struct Prepared {
    pub action: Definition,
    pub root: PathBuf,
    pub metadata_id: String,
    pub model: ResolvedRuntimeSpec,
    pub scope: Scope,
    pub remotes: Vec<RemoteRepoIdentity>,
    pub checkpoint: checkpoint::ActionCheckpoint,
    pub skills: Arc<RuntimeSkillSnapshot>,
    pub kept_paths: HashSet<String>,
}

pub(super) struct Scope {
    pub branch: String,
    pub detached: bool,
    pub head: Option<String>,
    pub upstream: Option<String>,
    pub remote_branches: Vec<String>,
    pub local_keep_paths: Vec<String>,
    pub changes: Vec<Change>,
    pub files: Vec<FrozenCPushFile>,
    pub selections: Vec<CommitSelection>,
    pub recent_commits: Vec<String>,
    pub unselected_paths: Vec<String>,
}

impl Scope {
    /// Keep original paths for cleanup checks, not as commit or transfer grants.
    pub(super) fn restrict_to_cleanup(
        &mut self,
        ledger: &crate::actions::session_store::SubmitSessionLedger,
    ) {
        let paths: HashSet<_> = ledger
            .groups
            .iter()
            .flat_map(crate::actions::coordinator::tools_submit::all_snapshots)
            .map(|s| s.path.as_str())
            .collect();
        self.selections.clear();
        self.unselected_paths
            .extend(self.files.iter().map(|f| f.path.clone()));
        self.files.retain(|file| paths.contains(file.path.as_str()));
    }
}

impl Run<'_> {
    pub(super) async fn prepare(
        &self,
        action: Definition,
        models: &ModelStore,
    ) -> Result<Prepared, AppError> {
        let request = self.request;
        let (root, metadata_id) = self
            .store
            .worktree_checkout(&request.target, request.locale)
            .await
            .map_err(|msg| AppError::repository(AppErrorCode::RepoInvalidTarget, msg))?;
        self.coordinator.ensure_no_busy_session(
            &request.target,
            &metadata_id,
            request.locale,
            self.is_cpush(),
        )?;
        let mut model = models
            .resolve_runtime_spec_with_locale(self.storage_dir, &request.model_id, request.locale)
            .await?;
        model.thinking_level = action.thinking_level.or(model.thinking_level);
        let scope = if self.profile.require_selected_scope {
            self.cpush_scope().await?
        } else {
            self.custom_scope().await?
        };
        let skills = Arc::new(RuntimeSkillSnapshot::load_from_data_dir(self.storage_dir));
        let kept_paths = scope.local_keep_paths.iter().cloned().collect();
        let (remotes, checkpoint) = if self.is_cpush() {
            (Vec::new(), checkpoint::ActionCheckpoint::default())
        } else {
            let remotes = detect_repo_remotes(&root).await;
            let prior = checkpoint::load(
                self.storage_dir,
                request,
                &action.hash,
                checkpoint::CheckoutScope {
                    git_metadata_id: Some(&metadata_id),
                    branch: &scope.branch,
                    head: scope.head.as_deref(),
                    files: &scope.files,
                    clean: scope.changes.is_empty(),
                },
                &root,
                &kept_paths,
            );
            (remotes, prior)
        };
        Ok(Prepared {
            action,
            root,
            metadata_id,
            model,
            scope,
            remotes,
            checkpoint,
            skills,
            kept_paths,
        })
    }

    async fn cpush_scope(&self) -> Result<Scope, AppError> {
        let request = self.request;
        let target = &request.target;
        let extracted = self
            .store
            .extract_cpush_scope(target, &request.selections, request.locale)
            .await
            .map_err(|msg| AppError::repository(AppErrorCode::GitFailed, msg))?;
        self.store
            .preflight_commit_scope(target, &request.selections, request.locale)
            .await?;
        let snapshot = self
            .store
            .refresh_with_locale(target, request.locale)
            .await
            .ok();
        let tree = snapshot.as_ref().and_then(|s| {
            s.worktrees
                .iter()
                .find(|w| w.worktree_id == target.worktree_id)
        });
        Ok(Scope {
            branch: extracted.branch,
            detached: false,
            head: extracted.initial_head,
            upstream: None,
            remote_branches: snapshot
                .as_ref()
                .map(|s| {
                    s.repository
                        .remote_branches
                        .iter()
                        .map(|b| b.name.clone())
                        .collect()
                })
                .unwrap_or_default(),
            local_keep_paths: snapshot
                .as_ref()
                .map(|s| s.repository.local_keep_paths.clone())
                .unwrap_or_default(),
            changes: tree.map(|w| w.files.clone()).unwrap_or_default(),
            files: extracted.files,
            selections: request.selections.clone(),
            recent_commits: extracted.recent_commits,
            unselected_paths: extracted.unselected_paths,
        })
    }

    async fn custom_scope(&self) -> Result<Scope, AppError> {
        let request = self.request;
        let snapshot = self
            .store
            .refresh_with_locale(&request.target, request.locale)
            .await?;
        let tree = snapshot
            .worktrees
            .into_iter()
            .find(|wt| wt.worktree_id == request.target.worktree_id)
            .ok_or_else(|| {
                AppError::repository(
                    AppErrorCode::RepoInvalidTarget,
                    "Target worktree not found in live repository snapshot",
                )
            })?;
        // Stale selection or detached HEAD: keep read tools available without granting write scope.
        let extracted = if request.selections.is_empty() {
            None
        } else {
            self.store
                .extract_cpush_scope(&request.target, &request.selections, request.locale)
                .await
                .ok()
        };
        let mut scope = Scope {
            branch: tree.branch,
            detached: tree.detached,
            head: tree.head,
            upstream: Some(upstream_summary(&tree.remote)),
            remote_branches: snapshot
                .repository
                .remote_branches
                .into_iter()
                .map(|b| b.name)
                .collect(),
            local_keep_paths: snapshot.repository.local_keep_paths,
            changes: tree.files,
            files: vec![],
            selections: vec![],
            recent_commits: vec![],
            unselected_paths: vec![],
        };
        if let Some(extracted) = extracted {
            scope.files = extracted.files;
            scope.selections = request.selections.clone();
            scope.recent_commits = extracted.recent_commits;
            scope.unselected_paths = extracted.unselected_paths;
        } else {
            scope.unselected_paths = scope.changes.iter().map(|file| file.path.clone()).collect();
        }
        Ok(scope)
    }
}

fn upstream_summary(remote: &Remote) -> String {
    match remote {
        Remote::Tracked {
            branch,
            ahead,
            behind,
            local_only,
        } => {
            let suffix = if *local_only {
                ", local cache only"
            } else {
                ""
            };
            format!("{branch} (ahead {ahead}, behind {behind}{suffix})")
        }
        Remote::Missing { reason } => format!("no upstream ({reason})"),
        Remote::Error { reason } => format!("remote error ({reason})"),
    }
}
