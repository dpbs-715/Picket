//! Even non-force Git removal discards ignored files. Inspect individual entries,
//! not directory names, and distinguish disposable Maven output from files to archive.
use super::{RemovalCheck, run_git_bytes};
use crate::{
    actions::{
        cli_env::redact_sensitive_cli_output,
        submit_worktree::{
            outputs::{module_pom, protected},
            validate_repo_relative_path,
        },
    },
    i18n::{
        LanguageKind,
        actions::submit::{self, WorktreeBlocker},
    },
};
use std::{
    collections::HashSet,
    fs,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
};

// Keep tool failures and the persisted recovery prompt bounded even for huge builds.
const MAX_EXAMPLES: usize = 5;

struct Blockers {
    locale: LanguageKind,
    paths: Vec<String>,
}

impl Blockers {
    fn add(&mut self, path: &str, reason: WorktreeBlocker) {
        if self.paths.len() < MAX_EXAMPLES {
            let safe: String = redact_sensitive_cli_output(path)
                .chars()
                .filter(|ch| !ch.is_control())
                .take(160)
                .collect();
            self.paths
                .push(format!("{safe} ({})", reason.label(self.locale)));
        } else if self.paths.len() == MAX_EXAMPLES {
            self.paths.push("…".into());
        }
    }
}

fn regular(root: &Path, path: &Path) -> bool {
    let file = root.join(path);
    fs::symlink_metadata(&file).is_ok_and(|m| m.is_file() && m.nlink() == 1)
        && file.canonicalize().is_ok_and(|canonical| canonical == file)
}

async fn tracked_poms(root: &Path, blocked: &mut Blockers) -> Result<HashSet<PathBuf>, String> {
    let (ok, index, warnings) =
        run_git_bytes(root, &["ls-files", "--stage", "-v", "-z"], false, true).await?;
    if !ok || !warnings.is_empty() {
        return Err("Cannot verify the temporary worktree index.".into());
    }
    let mut poms = HashSet::new();
    for entry in index.split(|b| *b == 0).filter(|e| !e.is_empty()) {
        // S and lowercase flags can hide edits from the status check.
        let Some(entry) = entry.strip_prefix(b"H ") else {
            blocked.add(
                &String::from_utf8_lossy(entry.rsplit(|b| *b == b'\t').next().unwrap_or_default()),
                WorktreeBlocker::IndexFlag,
            );
            continue;
        };
        if let Ok(entry) = std::str::from_utf8(entry)
            && let Some((metadata, path)) = entry.split_once('\t')
            && metadata.ends_with(" 0")
            && (metadata.starts_with("100644 ") || metadata.starts_with("100755 "))
            && Path::new(path).ends_with("pom.xml")
            && regular(root, Path::new(path))
        {
            poms.insert(PathBuf::from(path));
        }
    }
    Ok(poms)
}

pub(super) async fn inspect(
    root: &Path,
    check: Option<&RemovalCheck<'_>>,
    allow_outputs: bool,
) -> Result<Vec<String>, String> {
    let (ok, status, warnings) = run_git_bytes(
        root,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--no-renames",
            "--untracked-files=all",
            "--ignored",
            "--ignore-submodules=none",
        ],
        false,
        true,
    )
    .await?;
    if !ok || !warnings.is_empty() {
        return Err("Cannot verify the temporary worktree status.".into());
    }
    let mut blocked = Blockers {
        locale: check.map(|c| c.locale).unwrap_or_default(),
        paths: Vec::new(),
    };
    let poms = tracked_poms(root, &mut blocked).await?;
    let mut archive = Vec::new();
    let mut build = Vec::new();
    let evidence = check.and_then(|c| c.evidence);
    for record in status.split(|b| *b == 0).filter(|s| !s.is_empty()) {
        let path = record.get(3..).ok_or("Invalid Git status record.")?;
        let Ok(path) = std::str::from_utf8(path) else {
            blocked.add(&String::from_utf8_lossy(path), WorktreeBlocker::Protected);
            continue;
        };
        if !record.starts_with(b"!! ") {
            blocked.add(path, WorktreeBlocker::Change);
        } else if !allow_outputs {
            blocked.add(path, WorktreeBlocker::Unverified);
        } else if validate_repo_relative_path(path).is_err()
            || path.ends_with('/')
            || check.is_none_or(|c| protected(path, c.keep))
            || !regular(root, Path::new(path))
        {
            blocked.add(path, WorktreeBlocker::Protected);
        } else if let Some(pom) = module_pom(path) {
            if poms.contains(&pom) {
                build.push(path);
            } else {
                blocked.add(path, WorktreeBlocker::Unverified);
            }
        } else {
            match evidence.and_then(|tree| tree.matches_output(root, path)) {
                Some(true) => archive.push(path.to_owned()),
                Some(false) => blocked.add(path, WorktreeBlocker::ChangedOutput),
                None => blocked.add(path, WorktreeBlocker::Unverified),
            }
        }
    }
    if !build.is_empty() && check.is_some_and(|c| c.promotion.is_none()) {
        build.sort_unstable();
        if evidence.is_none_or(|tree| !tree.verified_build(root, &build)) {
            blocked.add(build[0], WorktreeBlocker::Unverified);
        }
    }
    if !blocked.paths.is_empty() {
        return Err(submit::worktree_files_kept(
            blocked.locale,
            &redact_sensitive_cli_output(&root.to_string_lossy()),
            &blocked.paths.join(", "),
        ));
    }
    Ok(archive)
}
