//! Authorization and recovery for the first explicitly confirmed push destination.

use super::CustomActionCoordinator;
use crate::{
    actions::types::{
        ActionCommandReply, ActionProgressEvent, ActionSessionStatus, FirstRemotePush,
        SessionRecoveryAction, SessionRecoveryRequest, StoredActionSession,
    },
    error::{AppError, AppErrorCode},
    i18n,
    repository::{RepositoryStore, remote::PushDestination},
};
use std::path::Path;

pub(super) fn validate_first_push_recovery(
    session: &StoredActionSession,
    request: &SessionRecoveryRequest,
) -> Result<(), AppError> {
    let action = &request.action;
    let Some(step) = &session.first_remote_push else {
        return if matches!(action, SessionRecoveryAction::BindRemoteAndPush { .. }) {
            Err(unsupported(session))
        } else {
            Ok(())
        };
    };
    if session.session_id != request.target.session_id
        || session.frozen_scope_version != request.target.scope_version
    {
        return Err(AppError::action(
            AppErrorCode::ActionInvalidInput,
            i18n::cpush::cpush_mismatched_reply_target_error(session.locale),
        ));
    }

    let allowed = match (step, action) {
        (_, SessionRecoveryAction::DismissSession) => true,
        (FirstRemotePush::AwaitingDestination, SessionRecoveryAction::BindRemoteAndPush { .. }) => {
            session.awaiting_first_push_tip().is_some()
        }
        (
            FirstRemotePush::Approved(_),
            SessionRecoveryAction::RetryPush {
                set_upstream_remote: None,
            },
        ) => {
            session.status == ActionSessionStatus::PushFailed && session.first_push_tip().is_some()
        }
        _ => false,
    };
    if allowed {
        Ok(())
    } else {
        Err(unsupported(session))
    }
}

fn unsupported(session: &StoredActionSession) -> AppError {
    AppError::action(
        AppErrorCode::ActionInvalidInput,
        i18n::cpush::cpush_unsupported_reply_state_error(session.locale),
    )
}

impl CustomActionCoordinator {
    pub(super) async fn recover_bind_remote_and_push(
        &self,
        storage_dir: &Path,
        repo_store: &RepositoryStore,
        request: &SessionRecoveryRequest,
        session: &mut StoredActionSession,
        url: &str,
        on_progress: &mut (impl FnMut(ActionProgressEvent) -> Result<(), String> + Send),
    ) -> Result<ActionCommandReply, AppError> {
        let tip = session
            .awaiting_first_push_tip()
            .ok_or_else(|| unsupported(session))?;
        let approval = repo_store
            .prepare_first_push(
                &session.read_target(),
                url,
                &tip.branch,
                &tip.oid,
                session.git_metadata_id.as_deref(),
                session.locale,
            )
            .await?;
        session.first_remote_push = Some(FirstRemotePush::Approved(approval.binding.clone()));
        self.sync_and_push_session(
            storage_dir,
            repo_store,
            &request.request_id,
            session,
            PushDestination::Bound {
                approval: &approval.binding,
                create_address: approval.create_address.as_deref(),
            },
            None,
            on_progress,
        )
        .await
        .map_err(|message| AppError::action(AppErrorCode::ActionFailed, message))
    }
}
