//! One network check at a time; a manual caller joins an automatic check without losing feedback.

use super::{UpdateManager, UpdateManagerInner, sanitize_release_notes, types::*};
use crate::{
    i18n::{self, LanguageKind},
    time::{now_utc_iso, unix_secs_to_iso8601},
};
use std::time::Duration;
use tauri::AppHandle;
use tauri_plugin_updater::{Error as UpdaterError, Update, UpdaterExt};
use tokio::sync::watch;

const CHECK_TIMEOUT: Duration = Duration::from_secs(15);
type CheckReply = Result<UpdateStateSnapshot, String>;

pub(super) struct UpdateCheck {
    reply: watch::Sender<Option<CheckReply>>,
    manual_locale: Option<LanguageKind>,
}

impl UpdateCheck {
    fn subscribe(
        &mut self,
        manual_locale: Option<LanguageKind>,
    ) -> watch::Receiver<Option<CheckReply>> {
        if let Some(locale) = manual_locale {
            self.manual_locale = Some(locale);
        }
        self.reply.subscribe()
    }

    fn settle(self, previous: UpdateStateSnapshot, outcome: CheckReply) -> SettledCheck {
        let (snapshot, reply, notify) = match outcome {
            Ok(mut next) => {
                if next.phase == UpdatePhase::UpToDate && self.manual_locale.is_none() {
                    next.phase = UpdatePhase::Idle;
                }
                let notify = self.manual_locale.is_some() || next.phase == UpdatePhase::Available;
                (next.clone(), Ok(next), notify)
            }
            Err(message) if self.manual_locale.is_some() => {
                let mut failed = previous;
                failed.phase = UpdatePhase::Error;
                failed.error = Some(message.clone());
                failed.can_install = false;
                failed.downloaded_bytes = None;
                failed.total_bytes = None;
                failed.checked_at = Some(now_utc_iso());
                (failed, Err(message), true)
            }
            Err(_) => (previous.clone(), Ok(previous), false),
        };
        SettledCheck {
            snapshot,
            notify,
            sender: self.reply,
            reply,
        }
    }
}

struct SettledCheck {
    snapshot: UpdateStateSnapshot,
    notify: bool,
    sender: watch::Sender<Option<CheckReply>>,
    reply: CheckReply,
}

impl UpdateManagerInner {
    fn start_or_join_check(
        &mut self,
        manual_locale: Option<LanguageKind>,
    ) -> (watch::Receiver<Option<CheckReply>>, bool) {
        if let Some(check) = &mut self.check {
            return (check.subscribe(manual_locale), false);
        }
        let (reply, receiver) = watch::channel(None);
        self.check = Some(UpdateCheck {
            reply,
            manual_locale,
        });
        (receiver, true)
    }
}

impl UpdateManager {
    pub async fn check(&self, app: &AppHandle, manual: bool, locale: LanguageKind) -> CheckReply {
        let rx = {
            let mut guard = self
                .inner
                .lock()
                .map_err(|_| i18n::updater::updater_state_lock_error(locale))?;
            let current = Self::ensure_snapshot(&mut guard, app);
            if guard.install_in_flight {
                return Ok(current);
            }
            let (rx, started) = guard.start_or_join_check(manual.then_some(locale));
            if started {
                if manual {
                    let mut checking = current.clone();
                    checking.phase = UpdatePhase::Checking;
                    checking.error = None;
                    checking.downloaded_bytes = None;
                    checking.total_bytes = None;
                    checking.can_install = false;
                    Self::publish_snapshot(app, guard, &checking);
                } else {
                    drop(guard);
                }
                // The check belongs to the manager, not to whichever caller happened to start it.
                let manager = self.clone();
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    manager.run_check(&app, current, locale).await
                });
            }
            rx
        };
        wait_for_check(rx, locale).await
    }

    async fn run_check(
        &self,
        app: &AppHandle,
        previous: UpdateStateSnapshot,
        locale: LanguageKind,
    ) {
        let outcome = match app.updater_builder().timeout(CHECK_TIMEOUT).build() {
            Ok(updater) => updater.check().await,
            Err(error) => Err(error),
        };
        let blocker = Self::current_blocker(app);
        let Ok(mut guard) = self.inner.lock() else {
            return;
        };
        let Some(check) = guard.check.take() else {
            return;
        };
        let outcome = match outcome {
            Ok(update) => Ok(store_check_outcome(
                &mut guard,
                previous.clone(),
                blocker,
                update,
            )),
            Err(UpdaterError::ReleaseNotFound) => Ok(store_check_outcome(
                &mut guard,
                previous.clone(),
                blocker,
                None,
            )),
            Err(error) => Err(super::classify_updater_error(
                &error,
                check.manual_locale.unwrap_or(locale),
                false,
            )),
        };
        let settled = check.settle(previous, outcome);
        if settled.notify {
            Self::publish_snapshot(app, guard, &settled.snapshot);
        } else {
            guard.snapshot = Some(settled.snapshot);
            drop(guard);
        }
        let _ = settled.sender.send(Some(settled.reply));
    }
}

async fn wait_for_check(
    mut reply: watch::Receiver<Option<CheckReply>>,
    locale: LanguageKind,
) -> CheckReply {
    let result = reply
        .wait_for(Option::is_some)
        .await
        .map_err(|_| i18n::updater::updater_state_lock_error(locale))?;
    result
        .clone()
        .expect("wait_for only returns a completed check")
}

fn store_check_outcome(
    inner: &mut UpdateManagerInner,
    mut next: UpdateStateSnapshot,
    blocker: UpdateInstallBlocker,
    update: Option<Update>,
) -> UpdateStateSnapshot {
    next.phase = if update.is_some() {
        UpdatePhase::Available
    } else {
        UpdatePhase::UpToDate
    };
    next.available_version = update.as_ref().map(|u| u.version.clone());
    next.release_notes = update
        .as_ref()
        .and_then(|u| sanitize_release_notes(u.body.clone()));
    next.published_at = update
        .as_ref()
        .and_then(|u| u.date)
        .map(|dt| unix_secs_to_iso8601(dt.unix_timestamp().max(0) as u64));
    next.downloaded_bytes = None;
    next.total_bytes = None;
    next.install_blocker = blocker;
    next.can_install = update.is_some() && blocker == UpdateInstallBlocker::None;
    next.error = None;
    next.checked_at = Some(now_utc_iso());
    inner.pending_update = update;
    next
}

#[cfg(test)]
mod tests {
    use super::*;

    fn idle() -> UpdateStateSnapshot {
        UpdateStateSnapshot::initial("0.3.3".to_owned(), UpdateInstallBlocker::None)
    }

    #[tokio::test]
    async fn manual_check_joins_background_request_and_gets_the_real_result() {
        for outcome in [Ok(UpdatePhase::UpToDate), Err("connection timed out")] {
            let mut inner = UpdateManagerInner::default();
            let (auto, started) = inner.start_or_join_check(None);
            assert!(started);
            let (manual, started) = inner.start_or_join_check(Some(LanguageKind::En));
            assert!(!started, "manual check must not start a second request");
            let (again, started) = inner.start_or_join_check(None);
            assert!(!started);
            let previous = idle();
            let settled = inner.check.take().unwrap().settle(
                previous.clone(),
                outcome
                    .map(|phase| UpdateStateSnapshot { phase, ..previous })
                    .map_err(str::to_owned),
            );
            assert!(settled.notify);
            assert_eq!(
                settled.snapshot.phase,
                outcome.unwrap_or(UpdatePhase::Error)
            );
            settled.sender.send(Some(settled.reply)).unwrap();
            for receiver in [auto, manual, again] {
                let reply = wait_for_check(receiver, LanguageKind::En).await;
                match outcome {
                    Ok(phase) => assert_eq!(reply.unwrap().phase, phase),
                    Err(error) => assert_eq!(reply.unwrap_err(), error),
                }
            }
        }
    }

    #[test]
    fn automatic_check_without_manual_caller_stays_quiet() {
        for no_update in [true, false] {
            let mut inner = UpdateManagerInner::default();
            let _ = inner.start_or_join_check(None);
            let previous = idle();
            let result = if no_update {
                Ok(UpdateStateSnapshot {
                    phase: UpdatePhase::UpToDate,
                    ..idle()
                })
            } else {
                Err("connection timed out".into())
            };
            let settled = inner.check.take().unwrap().settle(previous, result);
            assert!(!settled.notify);
            assert_eq!(settled.snapshot.phase, UpdatePhase::Idle);
            assert_eq!(settled.reply.unwrap().phase, UpdatePhase::Idle);
        }
    }
}
