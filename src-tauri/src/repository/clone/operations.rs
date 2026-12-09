use super::destination::{PublishedClone, SelectedDirectory, invalid};
use crate::{
    bounded_cache::BoundedSet,
    error::{AppError, AppErrorCode},
    i18n::{self, LanguageKind},
};
use std::sync::{Mutex, MutexGuard};
use tokio::sync::{Notify, watch};

#[derive(Default)]
pub(in crate::repository) struct CloneOperations {
    state: Mutex<State>,
    settled: Notify,
}

struct State {
    parent: Option<(String, SelectedDirectory)>,
    active: Option<ActiveClone>,
    published: Option<(String, PublishedClone)>,
    seen: BoundedSet<String>,
    stopped: bool,
}

impl Default for State {
    fn default() -> Self {
        Self {
            parent: None,
            active: None,
            published: None,
            seen: BoundedSet::with_capacity(super::super::MAX_DEDUP_REQUEST_IDS),
            stopped: false,
        }
    }
}

pub(super) struct CloneLease<'a> {
    operations: &'a CloneOperations,
    id: String,
}

struct ActiveClone {
    id: String,
    cancel: watch::Sender<bool>,
    published: bool,
}

impl CloneOperations {
    fn lock(&self) -> Result<MutexGuard<'_, State>, AppError> {
        self.state
            .lock()
            .map_err(|_| AppError::internal("Repository clone state is unavailable"))
    }

    pub(super) fn remember_parent(
        &self,
        token: String,
        directory: SelectedDirectory,
        locale: LanguageKind,
    ) -> Result<(), AppError> {
        let mut state = self.lock()?;
        state.ensure_available(locale)?;
        state.parent = Some((token, directory));
        Ok(())
    }

    pub(super) fn begin(
        &self,
        id: &str,
        token: &str,
        locale: LanguageKind,
    ) -> Result<(CloneLease<'_>, SelectedDirectory, watch::Receiver<bool>), AppError> {
        let mut state = self.lock()?;
        state.ensure_available(locale)?;
        let directory = state
            .parent
            .as_ref()
            .filter(|(key, _)| key == token)
            .map(|(_, directory)| directory.clone())
            .ok_or_else(|| invalid(i18n::repository::clone_choose_parent(locale)))?;
        if !state.seen.insert(id.into()) {
            return Err(invalid(i18n::repository::clone_request_reused(locale)));
        }
        let (cancel, cancelled) = watch::channel(false);
        state.active = Some(ActiveClone {
            id: id.into(),
            cancel,
            published: false,
        });
        Ok((
            CloneLease {
                operations: self,
                id: id.into(),
            },
            directory,
            cancelled,
        ))
    }

    pub fn cancel(&self, id: &str) -> Result<bool, AppError> {
        let state = self.lock()?;
        let Some(active) = state
            .active
            .as_ref()
            .filter(|active| active.id == id && !active.published)
        else {
            return Ok(false);
        };
        active.cancel.send_replace(true);
        Ok(true)
    }

    pub(super) fn published(
        &self,
        id: &str,
        locale: LanguageKind,
    ) -> Result<PublishedClone, AppError> {
        self.lock()?
            .published
            .as_ref()
            .filter(|(key, _)| key == id)
            .map(|(_, path)| path.clone())
            .ok_or_else(|| invalid(i18n::repository::clone_open_target_changed(locale)))
    }

    pub async fn shutdown(&self) {
        loop {
            let settled = self.settled.notified();
            tokio::pin!(settled);
            settled.as_mut().enable();
            {
                let Ok(mut state) = self.state.lock() else {
                    return;
                };
                state.stopped = true;
                let Some(active) = &state.active else {
                    return;
                };
                active.cancel.send_replace(true);
            }
            settled.await;
        }
    }
}

impl State {
    fn ensure_available(&self, locale: LanguageKind) -> Result<(), AppError> {
        if self.stopped {
            return Err(AppError::repository(
                AppErrorCode::RepoBusy,
                i18n::repository::repo_shutting_down_error(locale),
            ));
        }
        if self.active.is_some() {
            return Err(AppError::repository(
                AppErrorCode::RepoBusy,
                i18n::repository::clone_active(locale),
            ));
        }
        Ok(())
    }
}

impl CloneLease<'_> {
    pub fn publish(
        &self,
        install: impl FnOnce() -> Result<PublishedClone, AppError>,
    ) -> Result<Option<PublishedClone>, AppError> {
        let mut state = self.operations.lock()?;
        let Some(active) = state
            .active
            .as_mut()
            .filter(|active| active.id == self.id && !*active.cancel.borrow())
        else {
            return Ok(None);
        };
        let published = install()?;
        active.published = true;
        state.published = Some((self.id.clone(), published.clone()));
        Ok(Some(published))
    }
}

impl Drop for CloneLease<'_> {
    fn drop(&mut self) {
        if let Ok(mut state) = self.operations.state.lock() {
            state.active = None;
        }
        self.operations.settled.notify_waiters();
    }
}
