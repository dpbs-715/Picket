//! Validate the requested profile before acquiring host-owned write and worktree guards.
use super::{CustomActionCoordinator, action_error};
use crate::{
    actions::{coordinator::ActiveOperationGuard, types::*},
    error::{AppError, AppErrorCode},
    i18n::{self, LanguageKind},
    models::types::ModelThinkingLevel,
    repo_lock::{RepoWriteKind, RepoWriteLease},
    repository::{self, types::ReadTarget},
};
use tokio::sync::OwnedMutexGuard;

pub(super) struct Definition {
    pub id: String,
    pub label: String,
    pub prompt: String,
    pub hash: String,
    pub thinking_level: Option<ModelThinkingLevel>,
}

impl Definition {
    pub fn validate(request: &StartActionRequest) -> Result<Self, AppError> {
        let invalid = |message: String| AppError::action(AppErrorCode::ActionInvalidInput, message);
        repository::validate_request_id_with_locale(&request.request_id, request.locale)
            .map_err(invalid)?;
        match request.profile {
            ActionProfileKind::Cpush => Ok(Self {
                id: BUILTIN_CPUSH_ACTION_ID.into(),
                label: "C-Push".into(),
                prompt: String::new(),
                hash: String::new(),
                thinking_level: None,
            }),
            ActionProfileKind::CustomAction | ActionProfileKind::Assistance => {
                let missing =
                    || invalid(i18n::actions::action_empty_fields_error(request.locale).into());
                let cfg = request.action.as_ref().ok_or_else(missing)?;
                let label = cfg.label.trim().to_owned();
                let mut prompt = cfg.prompt.replace("\r\n", "\n").trim().to_owned();
                if request.profile == ActionProfileKind::Assistance {
                    if !request.selections.is_empty()
                        || request.push == Some(true)
                        || !request.extra_prompt.is_empty()
                    {
                        return Err(invalid("An assistance session cannot inherit a commit scope, extra prompt or push permission.".into()));
                    }
                    prompt = crate::actions::cli_env::redact_sensitive_cli_output(&prompt);
                }
                if label.is_empty() || prompt.is_empty() {
                    return Err(missing());
                }
                Ok(Self {
                    id: cfg.id.clone(),
                    label,
                    hash: compute_prompt_hash(&prompt),
                    prompt,
                    thinking_level: cfg.thinking_level,
                })
            }
            other => Err(invalid(format!(
                "Unsupported execution profile `{other:?}` for start_action."
            ))),
        }
    }
}

pub(in crate::actions::coordinator) struct Admission {
    _operation: ActiveOperationGuard,
    _worktree: OwnedMutexGuard<()>,
    _repository: RepoWriteLease,
}

impl CustomActionCoordinator {
    pub(in crate::actions::coordinator) async fn admit(
        &self,
        target: &ReadTarget,
        kind: RepoWriteKind,
        locale: LanguageKind,
    ) -> Result<Admission, AppError> {
        let repository =
            self.inner
                .write_coordinator
                .try_acquire(&target.repository_id, kind, locale)?;
        let worktree = self
            .worktree_gate(&target.worktree_id)
            .map_err(action_error)?
            .lock_owned()
            .await;
        Ok(Admission {
            _operation: self.track_operation(),
            _worktree: worktree,
            _repository: repository,
        })
    }
}
