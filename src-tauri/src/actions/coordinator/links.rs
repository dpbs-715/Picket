//! Open recorded Message Sheet links without granting the WebView a general URL opener.

use super::CustomActionCoordinator;
use crate::{
    actions::{
        session_store,
        types::{ActionSessionStatus, OpenActionLinkRequest, StoredActionSession},
    },
    error::{AppError, AppErrorCode},
    i18n,
};
use std::{path::PathBuf, process::Stdio};
use tauri::Url;

impl CustomActionCoordinator {
    pub async fn open_action_link(
        &self,
        storage_dir: PathBuf,
        request: OpenActionLinkRequest,
    ) -> Result<(), AppError> {
        let locale = request.locale;
        let url = self.resolve_action_link(storage_dir, request).await?;
        let status = tokio::process::Command::new("/usr/bin/open")
            .arg(url.as_str())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .await;
        if !status.is_ok_and(|status| status.success()) {
            return Err(AppError::action(
                AppErrorCode::ActionFailed,
                i18n::actions::action_link_open_failed(locale),
            ));
        }
        Ok(())
    }

    async fn resolve_action_link(
        &self,
        storage_dir: PathBuf,
        request: OpenActionLinkRequest,
    ) -> Result<Url, AppError> {
        let locale = request.locale;
        let unavailable = || {
            AppError::action(
                AppErrorCode::ActionPolicyDenied,
                i18n::actions::action_link_unavailable(locale),
            )
        };
        {
            let sessions = self
                .inner
                .active_sessions
                .lock()
                .map_err(|_| AppError::internal("Session cache lock is unavailable"))?;
            if let Some(session) = sessions.get(&request.target.worktree_id) {
                return recorded_link_url(session, &request).ok_or_else(unavailable);
            }
        }
        // A restored interrupted or failed card may be visible without a cached session.
        tokio::task::spawn_blocking(move || {
            session_store::find_session_by_run_id(
                &storage_dir,
                &request.target.repository_id,
                &request.target.worktree_id,
                &request.run_id,
            )
            .and_then(|session| recorded_link_url(&session, &request))
        })
        .await
        .map_err(|_| unavailable())?
        .ok_or_else(unavailable)
    }
}

fn recorded_link_url(
    session: &StoredActionSession,
    request: &OpenActionLinkRequest,
) -> Option<Url> {
    let target = &request.target;
    if session.run_id != request.run_id
        || session.repository_id != target.repository_id
        || session.worktree_id != target.worktree_id
        || (!session.session_id.is_empty() && session.session_id != target.session_id)
        || (!session.frozen_scope_version.is_empty()
            && session.frozen_scope_version != target.scope_version)
        || session.notice_dismissed
        || matches!(
            session.status,
            ActionSessionStatus::Idle | ActionSessionStatus::Cancelled
        )
    {
        return None;
    }
    let shown_links = session.message.as_ref().and_then(|message| {
        message.links.as_deref().or_else(|| {
            message
                .questionnaire
                .as_ref()?
                .context
                .as_ref()?
                .links
                .as_deref()
        })
    });
    let link = shown_links
        .unwrap_or(&session.links)
        .iter()
        .find(|link| link.url == request.url)?;
    parse_web_url(&link.url)
}

fn parse_web_url(raw: &str) -> Option<Url> {
    let (scheme, after_scheme) = raw.split_once("://")?;
    let authority = after_scheme.split(['/', '?', '#']).next()?;
    if !(scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http"))
        || authority.is_empty()
        || authority.contains('@')
        || raw.contains('\\')
        || raw.chars().any(|ch| ch.is_whitespace() || ch.is_control())
    {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    url.has_host().then_some(url)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::i18n::LanguageKind;
    use serde_json::{Value, json};

    const REQUEST: &str = include_str!("../../../../shared/fixtures/open-action-link.json");

    fn request_and_session() -> (OpenActionLinkRequest, StoredActionSession) {
        let request: OpenActionLinkRequest = serde_json::from_str(REQUEST).unwrap();
        let links = json!([{ "label": "MR !17", "url": request.url }]);
        let session = serde_json::from_value(json!({
            "runId": request.run_id,
            "repositoryId": request.target.repository_id,
            "worktreeId": request.target.worktree_id,
            "sessionId": request.target.session_id,
            "frozenScopeVersion": request.target.scope_version,
            "actionId": "submit",
            "actionLabel": "Submit to main",
            "profile": "customAction",
            "status": "done",
            "message": { "id": "done-submit", "kind": "done", "title": "Submitted", "description": "Opened MR !17", "links": links },
            "links": links
        })).unwrap();
        (request, session)
    }

    #[tokio::test]
    async fn resolves_gitlab_link_from_the_live_or_restored_run_only() {
        let dir = tempfile::tempdir().unwrap();
        let coordinator = CustomActionCoordinator::default();
        let (request, mut session) = request_and_session();
        let resolve = |request| coordinator.resolve_action_link(dir.path().to_owned(), request);
        assert_eq!(request.locale, LanguageKind::En);

        coordinator.save_session_in_memory(&session).unwrap();
        assert_eq!(
            resolve(request.clone()).await.unwrap().as_str(),
            request.url
        );

        let mut wrong_run = request.clone();
        wrong_run.run_id = "superseded".into();
        let mut wrong_scope = request.clone();
        wrong_scope.target.scope_version = "different-scope".into();
        let mut unrecorded = request.clone();
        unrecorded.url = "https://gitlab.example.test/team/orders/-/merge_requests/18".into();
        for wrong in [wrong_run, wrong_scope, unrecorded] {
            assert_eq!(
                resolve(wrong).await.unwrap_err().code,
                AppErrorCode::ActionPolicyDenied
            );
        }

        coordinator
            .remove_session_in_memory(&session.worktree_id)
            .unwrap();
        session.status = ActionSessionStatus::Interrupted;
        session.message = None;
        session_store::upsert_session(dir.path(), session.clone()).unwrap();
        assert_eq!(
            resolve(request.clone()).await.unwrap().as_str(),
            request.url
        );

        session.notice_dismissed = true;
        session_store::upsert_session(dir.path(), session).unwrap();
        assert!(resolve(request).await.is_err());
    }

    #[test]
    fn accepts_a_recorded_https_link_but_refuses_malformed_or_non_web_destinations() {
        let (mut request, mut session) = request_and_session();
        session.message = None;
        for (url, allowed) in [
            ("https://github.com/acme/orders/pull/17", true),
            ("file:///private/tmp/file", false),
            ("mailto:dev@example.test", false),
            ("https:///gitlab.example.test/path", false),
            ("https:gitlab.example.test/path://other.test", false),
            ("https://gitlab.example.test:bad/path", false),
            ("https://user:secret@gitlab.example.test/path", false),
            ("https://gitlab.example.test\\path", false),
            ("https://gitlab.example.test/\npath", false),
        ] {
            request.url = url.into();
            session.links[0].url = url.into();
            assert_eq!(recorded_link_url(&session, &request).is_some(), allowed);
        }
    }

    #[test]
    fn open_action_link_request_rejects_unknown_fields() {
        let mut request: Value = serde_json::from_str(REQUEST).unwrap();
        request["command"] = json!("unrecognized");
        assert!(serde_json::from_value::<OpenActionLinkRequest>(request).is_err());
    }
}
