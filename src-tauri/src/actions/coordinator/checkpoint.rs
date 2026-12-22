//! Selects which saved Action state can be carried into a new run.

mod gitlab;

use super::tools_workspace::hydrate_verified_edited_hashes;
use crate::{
    actions::{
        session_store::{self, SubmitSessionLedger},
        types::{ActionSessionStatus, RemoteRepoIdentity, StartActionRequest, StoredActionSession},
    },
    error::{AppError, AppErrorCode},
    i18n::{LanguageKind, actions as copy},
    repository::ai_context::FrozenCPushFile,
};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
};

#[derive(Default)]
pub(super) struct ActionCheckpoint {
    previous: Option<StoredActionSession>,
    historical_only: bool,
    edited_hashes: HashMap<String, String>,
}

pub(super) struct PreparedCheckpoint {
    pub(super) summary: Option<String>,
    pub(super) ledger: SubmitSessionLedger,
    pub(super) edited_hashes: HashMap<String, String>,
}

impl ActionCheckpoint {
    pub(super) async fn recheck_recorded_gitlab_mrs(
        &mut self,
        root: &Path,
        remotes: &[RemoteRepoIdentity],
        cli_dirs: Option<&[PathBuf]>,
        locale: LanguageKind,
    ) -> Result<usize, AppError> {
        let Some(prior) = self
            .previous
            .as_mut()
            .filter(|prior| !self.historical_only && is_interrupted(prior.status))
        else {
            return Ok(0);
        };
        gitlab::refresh_recorded_mrs(&mut prior.submit_ledger, root, remotes, cli_dirs)
            .await
            .map_err(|error| {
                let message = match error {
                    gitlab::UnverifiedGitLabMr::Project(iid) => {
                        copy::action_gitlab_resume_project_unverified(locale, iid)
                    }
                    gitlab::UnverifiedGitLabMr::Lookup(iid) => {
                        copy::action_gitlab_resume_mr_unavailable(locale, iid)
                    }
                    gitlab::UnverifiedGitLabMr::Changed(iid) => {
                        copy::action_gitlab_resume_mr_changed(locale, iid)
                    }
                    gitlab::UnverifiedGitLabMr::AutoMergePending(iid) => {
                        copy::action_gitlab_resume_mr_pending(locale, iid)
                    }
                };
                AppError::action(AppErrorCode::ActionFailed, message)
            })
    }

    pub(super) fn prepare(self) -> PreparedCheckpoint {
        let summary = self.previous.as_ref().map(|prior| {
            let summary = session_store::format_resume_checkpoint_for_prompt(prior);
            if self.historical_only {
                format!("Historical context only; do not reuse this run's submit state.\n{summary}")
            } else {
                summary
            }
        });
        PreparedCheckpoint {
            summary,
            ledger: self
                .previous
                .filter(|_| !self.historical_only)
                .map(|prior| {
                    let mut ledger = prior.submit_ledger;
                    // Only native recovery continues the same run's local cleanup.
                    ledger.pending_local_cleanup.clear();
                    ledger
                })
                .unwrap_or_default(),
            edited_hashes: self.edited_hashes,
        }
    }
}

pub(super) struct CheckoutScope<'a> {
    pub(super) git_metadata_id: Option<&'a str>,
    pub(super) branch: &'a str,
    pub(super) head: Option<&'a str>,
    pub(super) files: &'a [FrozenCPushFile],
    pub(super) clean: bool,
}

fn records_submission(ledger: &SubmitSessionLedger) -> bool {
    ledger.original_branch.is_some()
        || ledger.original_head.is_some()
        || ledger.first_target.is_some()
        || ledger.final_target.is_some()
        || !ledger.groups.is_empty()
        || ledger.promotion.is_some()
        || ledger.cleanup.is_some()
        || matches!(
            ledger.workflow_kind.as_str(),
            "submit" | "submitMerge" | "submitPromote"
        )
}

fn has_pending_worktree(ledger: &SubmitSessionLedger) -> bool {
    ledger
        .groups
        .iter()
        .any(|group| group.worktree_path.is_some() && !group.worktree_removed)
}

fn matches_submission(
    prior: &StoredActionSession,
    request: &StartActionRequest,
    scope: &CheckoutScope<'_>,
) -> bool {
    let ledger = &prior.submit_ledger;
    if prior.branch != scope.branch
        || prior.initial_head.as_deref() != scope.head
        || ledger
            .original_branch
            .as_deref()
            .is_some_and(|branch| branch != scope.branch)
        || ledger
            .original_head
            .as_deref()
            .is_some_and(|head| Some(head) != scope.head)
    {
        return false;
    }

    // A clean/no-selection run can finish work already recorded in an isolated
    // worktree. A non-empty selection must be validated and match the same changes.
    request.selections.is_empty()
        || (request.selections.len() == scope.files.len()
            && scope.files.len() == prior.frozen_files.len()
            && scope.files.iter().all(|file| {
                prior.frozen_files.iter().any(|old| {
                    old.file_id == file.file_id
                        && old.content_version == file.content_version
                        && old.range_kind == file.range_kind
                })
            }))
}

fn is_interrupted(status: ActionSessionStatus) -> bool {
    matches!(
        status,
        ActionSessionStatus::Interrupted
            | ActionSessionStatus::Failed
            | ActionSessionStatus::Cancelled
    )
}

fn can_resume_automatically(
    prior: &StoredActionSession,
    request: &StartActionRequest,
    action_id: &str,
    prompt_hash: &str,
    scope: &CheckoutScope<'_>,
) -> bool {
    let interrupted = is_interrupted(prior.status);
    let done = prior.status == ActionSessionStatus::Done;
    if records_submission(&prior.submit_ledger) {
        return prior.action_id == action_id
            && prior.action_prompt_hash == prompt_hash
            && prior.prompt.trim() == request.extra_prompt.trim()
            && matches_submission(prior, request, scope)
            && (interrupted || done && has_pending_worktree(&prior.submit_ledger));
    }

    request
        .follow_up_prompt
        .as_deref()
        .is_some_and(|prompt| !prompt.trim().is_empty())
        || interrupted
        || done && (scope.clean || !prior.edited_file_hashes.is_empty())
}

pub(super) fn load(
    storage_dir: &Path,
    request: &StartActionRequest,
    prompt_hash: &str,
    scope: CheckoutScope<'_>,
    root: &Path,
    local_keep_paths: &HashSet<String>,
) -> ActionCheckpoint {
    let Some(action) = &request.action else {
        return ActionCheckpoint::default();
    };
    let target = &request.target;
    let previous = if let Some(run_id) = request
        .resume_from_run_id
        .as_deref()
        .map(str::trim)
        .filter(|id| !id.is_empty())
    {
        // A follow-up addresses a particular run. A missing run must not select
        // an unrelated checkpoint as a fallback.
        session_store::find_session_by_run_id(
            storage_dir,
            &target.repository_id,
            &target.worktree_id,
            run_id,
        )
    } else {
        let latest = |action_id| {
            session_store::find_latest_resumable_session(
                storage_dir,
                &target.repository_id,
                &target.worktree_id,
                action_id,
            )
        };
        latest(Some(action.id.as_str()))
            .or_else(|| latest(None))
            .filter(|prior| {
                can_resume_automatically(prior, request, &action.id, prompt_hash, &scope)
            })
    };

    let Some(prior) = previous.filter(|session| {
        !session.profile.is_cpush_like()
            && session
                .git_metadata_id
                .as_deref()
                .is_none_or(|id| Some(id) == scope.git_metadata_id)
    }) else {
        return ActionCheckpoint::default();
    };
    let ledger = &prior.submit_ledger;
    let finished = prior.status == ActionSessionStatus::Done
        && ledger.cleanup.is_some()
        && !has_pending_worktree(ledger);
    let historical_only = records_submission(ledger)
        && (prior.action_id != action.id
            || !matches_submission(&prior, request, &scope)
            || finished);
    let edited_hashes = if historical_only {
        HashMap::new()
    } else {
        hydrate_verified_edited_hashes(root, &prior.edited_file_hashes, local_keep_paths)
    };
    ActionCheckpoint {
        previous: Some(prior),
        historical_only,
        edited_hashes,
    }
}

#[cfg(test)]
mod tests;
