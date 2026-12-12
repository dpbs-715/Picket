//! Process changes are instance-scoped. The desktop adapter decides which
//! surfaces consume them. Never call subscribers under the process registry lock.
use super::{
    RunLogBatchEvent, RunLogStream, RunProcessManager, RunProcessSnapshot, RunProcessStatus,
};
use std::{future::pending, sync::Arc, time::Duration};
use tokio::{
    sync::mpsc,
    time::{Instant, sleep_until},
};

const LOG_FLUSH_INTERVAL: Duration = Duration::from_millis(60);
const LOG_FLUSH_BATCH_SIZE: usize = 32;
const PREVIEW_INTERVAL: Duration = Duration::from_millis(250);
const ARCHIVED_LOG_BUDGET: usize = 32 * 1024 * 1024;

pub(crate) enum RunEvent<'a> {
    Status(&'a RunProcessSnapshot),
    Details(&'a RunProcessSnapshot),
    Preview(&'a RunProcessSnapshot),
    Logs(&'a RunLogBatchEvent),
}

pub(crate) type RunEvents = Arc<dyn Fn(RunEvent<'_>) + Send + Sync>;

pub(super) fn publish_logs(events: Option<&RunEvents>, batch: &RunLogBatchEvent) {
    if let Some(send) = events {
        send(RunEvent::Logs(batch));
    }
}

async fn wait_until(deadline: Option<Instant>) {
    match deadline {
        Some(at) => sleep_until(at).await,
        None => pending().await,
    }
}

#[derive(Default)]
struct PreviewThrottle {
    last: Option<Instant>,
    due: Option<Instant>,
}

impl PreviewThrottle {
    fn changed(&mut self, now: Instant, immediate: bool) -> bool {
        if !immediate
            && let Some(last) = self.last
            && now < last + PREVIEW_INTERVAL
        {
            self.due = Some(last + PREVIEW_INTERVAL);
            return false;
        }
        self.due = None;
        self.last = Some(now);
        true
    }
}

impl RunProcessManager {
    fn current_snapshot(&self, id: &str, generation: u64) -> Option<RunProcessSnapshot> {
        let guard = self.inner.processes.lock().ok()?;
        guard
            .get(id)
            .filter(|entry| entry.generation == generation)
            .map(|entry| entry.snapshot.clone())
    }

    pub(super) fn publish_status(&self, events: Option<&RunEvents>, id: &str, generation: u64) {
        let Some(snapshot) = self.current_snapshot(id, generation) else {
            return;
        };
        if let Some(send) = events {
            send(RunEvent::Status(&snapshot));
        }
        if !snapshot.status.is_active() {
            self.enforce_archive_budget(events);
        }
    }

    fn enforce_archive_budget(&self, events: Option<&RunEvents>) {
        let evicted = self.trim_archived_logs(ARCHIVED_LOG_BUDGET);
        if let Some(send) = events {
            for item in &evicted {
                send(RunEvent::Details(item));
            }
        }
    }

    // Keep service status and generation for late commands. Only the oldest
    // finished buffers are reclaimable; running and stopping groups are exempt.
    pub(in crate::runner) fn trim_archived_logs(&self, budget: usize) -> Vec<RunProcessSnapshot> {
        let Ok(mut guard) = self.inner.processes.lock() else {
            return Vec::new();
        };
        let mut finished: Vec<_> = guard
            .values_mut()
            .filter(|entry| !entry.snapshot.status.is_active() && entry.log_bytes > 0)
            .collect();
        let mut total: usize = finished.iter().map(|entry| entry.log_bytes).sum();
        if total <= budget {
            return Vec::new();
        }
        finished.sort_unstable_by_key(|entry| (entry.snapshot.ended_at_ms, entry.generation));
        let mut changed = Vec::new();
        for entry in finished {
            if total <= budget {
                break;
            }
            total -= entry.log_bytes;
            entry.discard_history();
            changed.push(entry.snapshot.clone());
        }
        changed
    }

    pub(super) async fn collect_output(
        self,
        process_id: String,
        generation: u64,
        mut rx: mpsc::Receiver<(RunLogStream, String)>,
        events: Option<RunEvents>,
    ) {
        let mut lines = Vec::with_capacity(LOG_FLUSH_BATCH_SIZE);
        let mut flush_at = None;
        let mut preview = PreviewThrottle::default();
        loop {
            let finished = tokio::select! {
                biased;
                _ = wait_until(preview.due) => {
                    preview.changed(Instant::now(), true);
                    if let Some(send) = &events
                        && let Some(snapshot) = self.current_snapshot(&process_id, generation)
                        && snapshot.status == RunProcessStatus::Running && snapshot.last_log_line.is_some()
                    {
                        send(RunEvent::Preview(&snapshot));
                    }
                    continue;
                }
                _ = wait_until(flush_at) => false,
                item = rx.recv() => match item {
                    Some(item) => {
                        flush_at.get_or_insert_with(|| Instant::now() + LOG_FLUSH_INTERVAL);
                        lines.push(item);
                        if lines.len() < LOG_FLUSH_BATCH_SIZE { continue; }
                        false
                    }
                    None => true,
                },
            };
            if !lines.is_empty()
                && !self.flush_output(
                    &process_id,
                    generation,
                    &mut lines,
                    &mut preview,
                    events.as_ref(),
                )
            {
                break;
            }
            flush_at = None;
            if finished {
                // The shell can keep running after closing stdout/stderr.
                if preview.due.is_some()
                    && let Some(send) = &events
                    && let Some(snapshot) = self.current_snapshot(&process_id, generation)
                    && snapshot.status == RunProcessStatus::Running
                {
                    send(RunEvent::Preview(&snapshot));
                }
                break;
            }
        }
    }

    fn flush_output(
        &self,
        id: &str,
        generation: u64,
        pending: &mut Vec<(RunLogStream, String)>,
        preview: &mut PreviewThrottle,
        events: Option<&RunEvents>,
    ) -> bool {
        let (batch, update, urls_changed, archived) = {
            let Ok(mut guard) = self.inner.processes.lock() else {
                return false;
            };
            // An exited shell's pipes can still contain shutdown output. Preserve
            // that tail, but never let it reach a replacement generation.
            let Some(entry) = guard
                .get_mut(id)
                .filter(|entry| entry.generation == generation)
            else {
                return false;
            };
            let url_count = entry.snapshot.detected_urls.len();
            let previous = entry.snapshot.last_log_line.clone();
            let lines = pending
                .drain(..)
                .map(|(stream, text)| entry.push_log(stream, text))
                .collect();
            let urls_changed = entry.snapshot.detected_urls.len() != url_count;
            let archived = !entry.snapshot.status.is_active();
            let publish = archived
                || ((urls_changed || entry.snapshot.last_log_line != previous)
                    && preview.changed(Instant::now(), urls_changed));
            let batch = RunLogBatchEvent {
                process_id: id.to_owned(),
                generation,
                lines,
                detected_urls: entry.snapshot.detected_urls.clone(),
                log_line_count: entry.snapshot.log_line_count,
            };
            (
                batch,
                publish.then(|| entry.snapshot.clone()),
                urls_changed,
                archived,
            )
        };
        publish_logs(events, &batch);
        if let (Some(send), Some(snapshot)) = (events, update) {
            send(if urls_changed || archived {
                RunEvent::Details(&snapshot)
            } else {
                RunEvent::Preview(&snapshot)
            });
        }
        if archived {
            self.enforce_archive_budget(events);
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_quiet_tail_has_a_deadline_that_new_messages_cannot_postpone() {
        let mut throttle = PreviewThrottle::default();
        let now = Instant::now();
        assert!(throttle.changed(now, false));
        assert!(!throttle.changed(now + Duration::from_millis(10), false));
        assert!(!throttle.changed(now + Duration::from_millis(200), false));
        assert_eq!(throttle.due, Some(now + PREVIEW_INTERVAL));
        assert!(throttle.changed(now + PREVIEW_INTERVAL, false));
        assert!(throttle.due.is_none());
        assert!(throttle.changed(now + PREVIEW_INTERVAL, true));
    }
}
