//! Authorization and recovery for the first explicitly confirmed push destination.

use super::CustomActionCoordinator;
use crate::{
    actions::types::{
        ActionCommandReply, ActionProgressEvent, FirstRemotePush, SessionRecoveryRequest,
        StoredActionSession,
    },
    error::{AppError, AppErrorCode},
    i18n,
    repository::{RepositoryStore, remote::PushDestination},
};
use std::path::Path;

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
