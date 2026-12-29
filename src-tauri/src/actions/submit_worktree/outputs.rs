//! Evidence for ignored files produced while a project command targets a fresh checkout.
//! No content goes into the session or model. The receipt is not a commit or removal grant.
use super::{run_git_bytes, sha256_hex, validate_repo_relative_path};
use crate::{
    actions::cli_env::redact_sensitive_cli_output, repository::ai_context::is_sensitive_local_file,
    storage,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::Read,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    time::SystemTime,
};

// Bound session growth and private backup I/O. Overflow is a blocker, never permission to discard.
const MAX_OUTPUTS: usize = 128;
const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;
const MAX_BACKUP_BYTES: u64 = 32 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Owner {
    Submit { group: String, branch: String },
    Verification { head: String },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TemporaryWorktree {
    pub run_id: String,
    pub owner: Owner,
    // Bind both the directory and its linked-worktree marker; never adopt a recreated path.
    identity: CheckoutIdentity,
    outputs: BTreeMap<String, Fingerprint>,
    verification_build: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Fingerprint {
    dev: u64,
    ino: u64,
    changed: (i64, i64),
    size: u64,
    sha256: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct CheckoutIdentity {
    dev: u64,
    ino: u64,
    marker: Fingerprint,
}

fn identity(root: &Path) -> Option<CheckoutIdentity> {
    let dir = fs::symlink_metadata(root).ok()?;
    if !dir.is_dir() || root.canonicalize().ok()? != root {
        return None;
    }
    let (marker, _) = read_file(root, ".git")?;
    Some(CheckoutIdentity {
        dev: dir.dev(),
        ino: dir.ino(),
        marker,
    })
}

fn read_file(root: &Path, path: &str) -> Option<(Fingerprint, Vec<u8>)> {
    let file = root.join(path);
    let meta = fs::symlink_metadata(&file).ok()?;
    if !meta.is_file()
        || meta.nlink() != 1
        || meta.len() > MAX_FILE_BYTES
        || file.canonicalize().ok()? != file
    {
        return None;
    }
    let mut handle = fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(file)
        .ok()?;
    let mut bytes = Vec::new();
    (&mut handle)
        .take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    let after = handle.metadata().ok()?;
    if meta.dev() != after.dev()
        || meta.ino() != after.ino()
        || meta.ctime() != after.ctime()
        || meta.ctime_nsec() != after.ctime_nsec()
        || meta.len() != bytes.len() as u64
        || after.len() != meta.len()
    {
        return None;
    }
    Some((
        Fingerprint {
            dev: meta.dev(),
            ino: meta.ino(),
            changed: (meta.ctime(), meta.ctime_nsec()),
            size: meta.len(),
            sha256: sha256_hex(&bytes),
        },
        bytes,
    ))
}

pub(super) fn protected(path: &str, keep: &HashSet<String>) -> bool {
    keep.contains(path)
        || path.chars().any(char::is_control)
        || redact_sensitive_cli_output(path) != path
        || path
            .split('/')
            .any(|part| is_sensitive_local_file(part) || matches!(part, ".ssh" | ".aws" | ".gnupg"))
}

/// The Maven exception predates command receipts for promoted submissions. For detached
/// checks additionally pin the whole build inventory, without persisting thousands of paths.
pub(super) fn build_signature(root: &Path, paths: &[&str]) -> Option<String> {
    if paths.is_empty() {
        return None;
    }
    let mut inventory = Vec::new();
    for path in paths {
        let meta = fs::symlink_metadata(root.join(path)).ok()?;
        inventory.extend_from_slice(path.as_bytes());
        inventory.push(0);
        for value in [
            meta.dev(),
            meta.ino(),
            meta.len(),
            meta.ctime() as u64,
            meta.ctime_nsec() as u64,
        ] {
            inventory.extend_from_slice(&value.to_le_bytes());
        }
    }
    Some(sha256_hex(&inventory))
}

pub(crate) struct BeforeCommand {
    present: HashSet<String>,
    build_verified: bool,
    started: SystemTime,
}

async fn listed(root: &Path, flags: &[&str]) -> Option<Vec<String>> {
    let (true, bytes, warnings) = run_git_bytes(root, flags, false, true).await.ok()? else {
        return None;
    };
    if !warnings.is_empty() {
        return None;
    }
    std::str::from_utf8(&bytes)
        .ok()?
        .split_terminator('\0')
        .map(|s| {
            validate_repo_relative_path(s).ok()?;
            Some(s.to_owned())
        })
        .collect()
}

impl TemporaryWorktree {
    pub(crate) fn created(root: &Path, run_id: &str, owner: Owner) -> Option<Self> {
        Some(Self {
            run_id: run_id.into(),
            owner,
            identity: identity(root)?,
            outputs: BTreeMap::new(),
            verification_build: None,
        })
    }

    pub(crate) fn matches(&self, root: &Path, run_id: &str) -> bool {
        self.run_id == run_id && identity(root).as_ref() == Some(&self.identity)
    }

    pub(crate) async fn before_command(&self, root: &Path) -> Option<BeforeCommand> {
        // Intentionally omit --exclude-standard: pre-existing ignored, tracked and untracked
        // paths must all be excluded, even if the command changes which paths Git ignores.
        let present = listed(root, &["ls-files", "--cached", "--others", "-z"]).await?;
        let build_verified = if matches!(self.owner, Owner::Verification { .. }) {
            let mut paths: Vec<_> = present
                .iter()
                .map(String::as_str)
                .filter(|p| module_pom(p).is_some())
                .collect();
            paths.sort_unstable();
            paths.is_empty() || self.verified_build(root, &paths)
        } else {
            false
        };
        Some(BeforeCommand {
            present: present.into_iter().collect(),
            build_verified,
            started: SystemTime::now(),
        })
    }

    pub(crate) async fn after_command(
        &mut self,
        root: &Path,
        before: BeforeCommand,
        keep: &HashSet<String>,
    ) {
        let finished = SystemTime::now();
        let Some(ignored) = listed(
            root,
            &[
                "ls-files",
                "--others",
                "--ignored",
                "--exclude-standard",
                "-z",
            ],
        )
        .await
        else {
            return;
        };
        if identity(root).as_ref() != Some(&self.identity) {
            return;
        }
        let mut build = Vec::new();
        let mut total: u64 = self.outputs.values().map(|f| f.size).sum();
        for path in &ignored {
            if module_pom(path).is_some() {
                if before.build_verified {
                    build.push(path.as_str());
                }
                continue;
            }
            // Never refresh an old fingerprint after another command or an intervening edit.
            if self.outputs.len() >= MAX_OUTPUTS
                || before.present.contains(path)
                || self.outputs.contains_key(path)
                || protected(path, keep)
            {
                continue;
            }
            // An older file moved here during a command is not newly created output.
            if let Ok(created) = root.join(path).symlink_metadata().and_then(|m| m.created())
                && (before.started..=finished).contains(&created)
                && let Some((fingerprint, _)) = read_file(root, path)
                && total + fingerprint.size <= MAX_BACKUP_BYTES
            {
                total += fingerprint.size;
                self.outputs.insert(path.clone(), fingerprint);
            }
        }
        if before.build_verified {
            build.sort_unstable();
            self.verification_build = build_signature(root, &build);
        }
    }

    pub(super) fn verified_build(&self, root: &Path, paths: &[&str]) -> bool {
        self.verification_build.is_some() && self.verification_build == build_signature(root, paths)
    }

    fn verified_bytes(&self, root: &Path, path: &str) -> Option<Vec<u8>> {
        let expected = self.outputs.get(path)?;
        let (actual, bytes) = read_file(root, path)?;
        (expected == &actual).then_some(bytes)
    }

    pub(super) fn matches_output(&self, root: &Path, path: &str) -> Option<bool> {
        let expected = self.outputs.get(path)?;
        Some(read_file(root, path).is_some_and(|(actual, _)| &actual == expected))
    }

    pub(super) fn backup(
        &self,
        storage_dir: &Path,
        root: &Path,
        paths: &[String],
    ) -> Result<PathBuf, String> {
        let parent = storage_dir
            .canonicalize()
            .map_err(|e| e.to_string())?
            .join("worktree-backups");
        if parent.symlink_metadata().is_ok_and(|m| !m.is_dir()) || parent.starts_with(root) {
            return Err("Unsafe output backup directory.".into());
        }
        storage::ensure_private_dir(&parent)?;
        let dir = tempfile::Builder::new()
            .prefix("outputs-")
            .tempdir_in(&parent)
            .map_err(|e| e.to_string())?;
        storage::ensure_private_dir(dir.path())?;
        for path in paths {
            validate_repo_relative_path(path)?;
            let bytes = self
                .verified_bytes(root, path)
                .ok_or_else(|| format!("Output changed before backup: {path}"))?;
            let target = dir.path().join(path);
            let mut subdir = dir.path().to_owned();
            for component in Path::new(path)
                .parent()
                .ok_or("Missing output parent")?
                .components()
            {
                subdir.push(component);
                storage::ensure_private_dir(&subdir)?;
            }
            storage::write_bytes_atomic(&subdir, &target, &bytes)?;
            if read_file(dir.path(), path).is_none_or(|(_, saved)| saved != bytes) {
                return Err(format!("Cannot verify output backup: {path}"));
            }
            fs::File::open(&subdir)
                .and_then(|d| d.sync_all())
                .map_err(|e| e.to_string())?;
        }
        for base in [dir.path(), parent.as_path()] {
            fs::File::open(base)
                .and_then(|d| d.sync_all())
                .map_err(|e| e.to_string())?;
        }
        Ok(dir.keep())
    }
}

pub(super) fn module_pom(path: &str) -> Option<PathBuf> {
    let path = Path::new(path);
    let parent = path.parent()?;
    let module = if path.file_name()? == ".flattened-pom.xml" {
        parent
    } else {
        parent
            .ancestors()
            .find(|dir| dir.ends_with("target"))?
            .parent()?
    };
    Some(module.join("pom.xml"))
}
