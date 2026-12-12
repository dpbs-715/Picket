//! A shared limit for background fan-out. Interactive reads and write-time
//! verification still go straight to the per-repository gate.
use super::RepositoryStore;
use tokio::task::JoinSet;

pub(super) const MAX_PARALLEL_SCANS: usize = 3;

impl RepositoryStore {
    /// Best-effort restore and refresh batches collect successful reads only.
    /// Dropping the batch cancels queued reads and releases their permits.
    pub(crate) async fn scan_batch<T, R, F>(
        &self,
        jobs: Vec<T>,
        scan: impl Fn(Self, T) -> F,
    ) -> Vec<R>
    where
        R: Send + 'static,
        F: Future<Output = Option<R>> + Send + 'static,
    {
        let mut pending = jobs.into_iter();
        let mut running = JoinSet::new();
        let mut results = Vec::new();
        loop {
            while running.len() < MAX_PARALLEL_SCANS {
                let Some(job) = pending.next() else { break };
                let store = self.clone();
                let read = scan(store.clone(), job);
                running.spawn(async move {
                    let _permit = store.inner.background_scans.acquire().await.ok()?;
                    read.await
                });
            }
            let Some(result) = running.join_next().await else {
                break;
            };
            if let Ok(Some(value)) = result {
                results.push(value);
            }
        }
        results
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };

    #[tokio::test]
    async fn restore_and_refresh_share_permits_and_continue_past_failed_reads() {
        let store = RepositoryStore::default();
        let peak = Arc::new(AtomicUsize::new(0));
        let active = Arc::new(AtomicUsize::new(0));
        let scan = |_: RepositoryStore, id: usize| {
            let (active, peak) = (active.clone(), peak.clone());
            async move {
                peak.fetch_max(active.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
                tokio::task::yield_now().await;
                active.fetch_sub(1, Ordering::SeqCst);
                (id != 0).then_some(id)
            }
        };
        let clone = store.clone();
        let (restore, refresh) = tokio::join!(
            store.scan_batch((0..10).collect(), scan),
            clone.scan_batch((10..20).collect(), scan),
        );
        assert_eq!((restore.len(), refresh.len()), (9, 10));
        assert_eq!(peak.load(Ordering::SeqCst), MAX_PARALLEL_SCANS);
        assert_eq!(
            store.inner.background_scans.available_permits(),
            MAX_PARALLEL_SCANS
        );
    }
}
