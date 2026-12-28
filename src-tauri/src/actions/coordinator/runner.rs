//! Lifetime of a single C-Push or custom action. Keep the guards here: preparation,
//! all tool calls, cancellation, and settlement share the same write lease.
mod admission;
#[cfg(test)]
mod assistance_tests;
mod dispatch;
mod execution;
mod preparation;
mod settlement;
#[cfg(test)]
mod thinking_tests;

use super::CustomActionCoordinator;
use crate::{
    actions::{profile::ExecutionProfile, types::*},
    error::{AppError, AppErrorCode},
    models::store::ModelStore,
    pi_runtime::{PiPaths, PiSupervisor},
    repo_lock::RepoWriteKind,
    repository::RepositoryStore,
};
use std::{path::Path, sync::Arc};

struct Run<'a> {
    coordinator: &'a CustomActionCoordinator,
    request: &'a StartActionRequest,
    store: &'a RepositoryStore,
    storage_dir: &'a Path,
    paths: &'a PiPaths,
    supervisor: &'a PiSupervisor,
    profile: ExecutionProfile,
}

impl Run<'_> {
    fn is_cpush(&self) -> bool {
        self.profile.kind == ActionProfileKind::Cpush
    }

    fn push_authorized(&self) -> bool {
        self.request
            .push
            .unwrap_or(self.profile.commit_auto_push_default)
    }
}

fn action_error(message: String) -> AppError {
    AppError::action(AppErrorCode::ActionFailed, message)
}

impl CustomActionCoordinator {
    #[allow(clippy::too_many_arguments)]
    pub async fn start_action<F>(
        &self,
        storage_dir: &Path,
        paths: &PiPaths,
        supervisor: &PiSupervisor,
        models: &ModelStore,
        store: &RepositoryStore,
        request: &StartActionRequest,
        on_progress: F,
    ) -> Result<ActionCommandReply, AppError>
    where
        F: Fn(ActionProgressEvent) + Send + Sync + 'static,
    {
        let definition = admission::Definition::validate(request)?;
        let run = Run {
            coordinator: self,
            request,
            store,
            storage_dir,
            paths,
            supervisor,
            profile: request.profile.profile(),
        };
        let kind = if run.is_cpush() {
            RepoWriteKind::CPush
        } else {
            RepoWriteKind::CustomAction
        };
        let _admission = self.admit(&request.target, kind, request.locale).await?;
        let id = &request.request_id;
        if let Some(reply) =
            self.lookup_processed_request(id, &request.target, Some(id), None, request.locale)?
        {
            if reply.session.profile != request.profile
                || reply.session.action_id != definition.id
                || reply.session.model_id != request.model_id
            {
                return Err(AppError::action(
                    AppErrorCode::ActionInvalidInput,
                    crate::i18n::cpush::cpush_mismatched_reply_target_error(request.locale),
                ));
            }
            return Ok(reply);
        }
        let prepared = run.prepare(definition, models).await?;
        let _cancel_guard = self.register_active_pi_request(supervisor, id, id);
        let reply = run.execute(prepared, Arc::new(on_progress)).await?;
        self.record_processed_request(&reply, None)
            .map_err(action_error)?;
        Ok(reply)
    }
}
