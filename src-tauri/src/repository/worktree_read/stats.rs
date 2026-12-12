use crate::repository::{
    Result,
    parse::{self, DiffAttr, Stats},
    runner::GitReader,
};
use std::{collections::BTreeMap, path::Path};

#[derive(Default)]
pub(super) struct LineStats {
    pub staged: BTreeMap<String, Stats>,
    pub unstaged: BTreeMap<String, Stats>,
    pub untracked: BTreeMap<String, Stats>,
    pub measure: BTreeMap<String, DiffAttr>,
}

impl LineStats {
    pub async fn read(
        reader: &GitReader,
        root: &Path,
        untracked_paths: Vec<String>,
    ) -> Result<Self> {
        // Run staged diff numstat, unstaged diff numstat, and batched check-attr concurrently.
        let staged_fut = reader.bytes(
            root,
            &[
                "diff",
                "--cached",
                "--numstat",
                "-z",
                "--no-ext-diff",
                "--no-textconv",
                "--submodule=short",
                "--find-renames",
            ],
        );
        let unstaged_fut = reader.bytes(
            root,
            &[
                "diff",
                "--numstat",
                "-z",
                "--no-ext-diff",
                "--no-textconv",
                "--submodule=short",
                "--find-renames",
            ],
        );
        let check_attr_fut = async {
            if untracked_paths.is_empty() {
                return Ok::<_, String>(Vec::new());
            }
            let mut stdin = Vec::new();
            for path in &untracked_paths {
                stdin.extend_from_slice(path.as_bytes());
                stdin.push(0);
            }
            let output = reader
                .run_with_input(
                    root,
                    &["check-attr", "-z", "--stdin", "diff", "filter"],
                    &stdin,
                )
                .await?;
            if !output.success {
                return Err("Cannot inspect Git attributes for untracked files".into());
            }
            Ok(output.bytes)
        };

        let (staged_bytes, unstaged_bytes, attr_bytes) =
            tokio::try_join!(staged_fut, unstaged_fut, check_attr_fut)?;
        let (staged, unstaged, untracked_attrs) = tokio::task::spawn_blocking(move || {
            Ok::<_, String>((
                parse::numstat(&staged_bytes)?,
                parse::numstat(&unstaged_bytes)?,
                parse::check_attrs(&attr_bytes)?,
            ))
        })
        .await
        .map_err(|err| format!("Git line statistics task failed: {err}"))??;

        // Only untracked files bound to an active blocked filter driver fall back to `git diff --no-index`
        // so Git enforces exact external-filter refusal semantics without penalizing normal files.
        let mut untracked = BTreeMap::new();
        if reader.has_blocked_filters() {
            for path in &untracked_paths {
                if untracked_attrs
                    .get(path)
                    .is_some_and(|attrs| attrs.has_filter)
                {
                    let output = reader
                        .run(
                            root,
                            &[
                                "diff",
                                "--no-index",
                                "--numstat",
                                "-z",
                                "--no-ext-diff",
                                "--no-textconv",
                                "--",
                                "/dev/null",
                                path,
                            ],
                        )
                        .await?;
                    if !matches!(output.code, Some(0 | 1)) {
                        return Err("Cannot read Git line statistics for untracked file".into());
                    }
                    untracked.insert(path.clone(), parse::untracked_numstat(&output.bytes, path)?);
                }
            }
        }

        let measure = untracked_paths
            .into_iter()
            .filter(|path| !untracked.contains_key(path))
            .map(|path| {
                let attr = untracked_attrs
                    .get(&path)
                    .map(|a| a.diff)
                    .unwrap_or_default();
                (path, attr)
            })
            .collect();
        Ok(Self {
            staged,
            unstaged,
            untracked,
            measure,
        })
    }
}
