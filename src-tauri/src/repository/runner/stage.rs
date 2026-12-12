//! Snapshot reads bind the entire logical index but only need records for status paths.
//! Write guards still request the complete, capped index, never this projection.

use super::{ExecutionMode, GitReader, OUTPUT_LIMIT};
use crate::{
    i18n,
    repository::{Result, parse},
};
use sha2::{Digest, Sha256};
use std::{collections::BTreeSet, path::Path};
use tokio::sync::mpsc;

pub(in crate::repository) struct StageSnapshot {
    pub digest: String,
    pub records: Vec<u8>,
}

#[derive(Default)]
struct StageCollector {
    digest: Sha256,
    pending: Vec<u8>,
    records: Vec<u8>,
}

impl StageCollector {
    fn push(&mut self, chunk: &[u8], paths: &BTreeSet<String>) -> Result<()> {
        self.digest.update(chunk);
        for part in chunk.split_inclusive(|byte| *byte == 0) {
            // Bound both an unterminated record and the selected records independently
            // of how many clean entries Git streams through the pipe.
            if self.pending.len() + part.len() > OUTPUT_LIMIT as usize {
                return Err("Git index entry exceeds the read limit".into());
            }
            self.pending.extend_from_slice(part);
            let Some(record) = self.pending.strip_suffix(&[0]) else {
                continue;
            };
            if paths.contains(parse::stage_path(record)?) {
                if self.records.len() + self.pending.len() > OUTPUT_LIMIT as usize {
                    return Err("Changed Git index entries exceed the read limit".into());
                }
                self.records.extend_from_slice(&self.pending);
            }
            self.pending.clear();
        }
        Ok(())
    }

    fn finish(self) -> Result<StageSnapshot> {
        if !self.pending.is_empty() {
            return Err("Git index output ended inside an entry".into());
        }
        Ok(StageSnapshot {
            digest: format!("{:x}", self.digest.finalize()),
            records: self.records,
        })
    }
}

impl GitReader {
    pub(in crate::repository) async fn stage_snapshot(
        &self,
        root: &Path,
        paths: BTreeSet<String>,
    ) -> Result<StageSnapshot> {
        let (sender, mut chunks) = mpsc::channel::<Vec<u8>>(2);
        let reader = self.clone();
        let collector = tokio::task::spawn_blocking(move || {
            let mut stage = StageCollector::default();
            while let Some(chunk) = chunks.blocking_recv() {
                if reader.cancelled() {
                    return Err(i18n::repository::repo_shutting_down_error(reader.locale).into());
                }
                stage.push(&chunk, &paths)?;
            }
            stage.finish()
        });
        let output = self
            .execute(
                root,
                &["ls-files", "--stage", "-z"],
                ExecutionMode::StageSnapshot(sender),
                None,
                None,
            )
            .await;
        // A parser failure can close the stdout pipe early. Keep the specific
        // validation error instead of replacing it with a secondary pipe error.
        let stage = collector
            .await
            .map_err(|err| format!("Git index reader failed: {err}"))?;
        if self.cancelled() {
            return Err(i18n::repository::repo_shutting_down_error(self.locale).into());
        }
        let stage = stage?;
        if !output.map_err(String::from)?.success {
            return Err("Git ls-files read failed; check that the repository is accessible (draft and selection were preserved)".into());
        }
        Ok(stage)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn index_larger_than_generic_cap_binds_clean_records_and_retains_only_status_paths() {
        let mut stage = StageCollector::default();
        let paths = BTreeSet::from(["conflict\tname\n".to_owned(), "module".to_owned()]);
        let oid = "a".repeat(40);
        let clean = format!("100644 {oid} 0\tclean/{}\0", "x".repeat(180)).repeat(128);
        let mut expected = Sha256::new();
        for _ in 0..=OUTPUT_LIMIT as usize / clean.len() {
            stage.push(clean.as_bytes(), &paths).unwrap();
            expected.update(clean.as_bytes());
        }
        assert!(stage.records.is_empty());
        assert!(stage.pending.is_empty());
        let selected = format!(
            "100644 {oid} 2\tconflict\tname\n\0\
                                100755 {oid} 3\tconflict\tname\n\0\
                                160000 {oid} 0\tmodule\0"
        );
        for part in selected.as_bytes().chunks(7) {
            stage.push(part, &paths).unwrap();
        }
        expected.update(selected.as_bytes());
        let finished = stage.finish().unwrap();
        assert_eq!(finished.records, selected.as_bytes());
        assert_eq!(finished.digest, format!("{:x}", expected.finalize()));
    }

    #[test]
    fn incomplete_or_invalid_clean_stage_records_fail_closed() {
        let paths = BTreeSet::new();
        let mut stage = StageCollector::default();
        stage.push(b"100644 deadbeef 0\tpartial", &paths).unwrap();
        assert!(stage.finish().is_err());
        for invalid in [
            b"bad header\tfile\0".as_slice(),
            b"100644 deadbeef 0\t../escape\0",
            b"100644 deadbeef 0\t\xff\0",
        ] {
            assert!(StageCollector::default().push(invalid, &paths).is_err());
        }
    }
}
