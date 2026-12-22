//! A non-force worktree removal also removes ignored files. Allow only the
//! build output of a module identified by a tracked, regular pom.xml.
use super::run_git_bytes;
use crate::actions::submit_worktree::validate_repo_relative_path;
use std::{collections::HashSet, fs, path::Path};

pub(super) async fn safe_promoted_status(root: &Path, status: &[u8]) -> bool {
    let mut poms = HashSet::new();
    for record in status.split(|byte| *byte == 0).filter(|r| !r.is_empty()) {
        let Some(path) = record
            .strip_prefix(b"!! ")
            .and_then(|bytes| std::str::from_utf8(bytes).ok())
        else {
            return false;
        };
        if validate_repo_relative_path(path).is_err() || path.ends_with('/') {
            return false;
        }
        let path = Path::new(path);
        let Some(module) = module_root(path) else {
            return false;
        };
        // Do not follow symlinks, accept special files or infer a whole ignored
        // directory's contents from its name.
        if !regular_file(&root.join(path)) {
            return false;
        }
        poms.insert(module.join("pom.xml"));
    }
    if poms.iter().any(|pom| !regular_file(&root.join(pom))) {
        return false;
    }
    let Ok((true, index, warnings)) =
        run_git_bytes(root, &["ls-files", "--stage", "-v", "-z"], false, true).await
    else {
        return false;
    };
    if !warnings.is_empty() {
        return false;
    }
    for entry in index.split(|byte| *byte == 0).filter(|e| !e.is_empty()) {
        // `-v` marks skip-worktree with S and assume-unchanged with lowercase.
        // Both can make a modified file invisible to the status check above.
        let Some(entry) = entry.strip_prefix(b"H ") else {
            return false;
        };
        if let Ok(entry) = std::str::from_utf8(entry)
            && let Some((metadata, path)) = entry.split_once('\t')
            && metadata.ends_with(" 0")
            && (metadata.starts_with("100644 ") || metadata.starts_with("100755 "))
        {
            poms.remove(Path::new(path));
        }
    }
    poms.is_empty()
}

fn module_root(path: &Path) -> Option<&Path> {
    let parent = path.parent()?;
    if path.file_name()? == ".flattened-pom.xml" {
        return Some(parent);
    }
    parent
        .ancestors()
        .find(|dir| dir.ends_with("target"))?
        .parent()
}

fn regular_file(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file())
        && fs::canonicalize(path).is_ok_and(|canonical| canonical == path)
}
