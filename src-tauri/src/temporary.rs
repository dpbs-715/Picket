//! Disposable scratch directories. A prefix alone is neither proof of ownership
//! nor evidence that a different Picket process has stopped using the directory.
use std::{
    fs::{self, File, OpenOptions},
    io,
    os::unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
};
use tempfile::{NamedTempFile, TempDir};

const LEASE: &str = ".picket-scratch-v1.lock";
const IDE: &str = "picket-ide-";
const SHELL: &str = "picket-shell-";
const CLI: &str = "picket-cli-body-";

pub(crate) struct ScratchDir {
    directory: TempDir,
    // Drop the directory before releasing the lock, including on normal quit.
    _lease: File,
}

impl ScratchDir {
    pub(crate) fn editor() -> io::Result<Self> {
        Self::create(&std::env::temp_dir(), IDE)
    }

    pub(crate) fn shell() -> io::Result<Self> {
        Self::create(&std::env::temp_dir(), SHELL)
    }

    pub(crate) fn cli() -> io::Result<Self> {
        Self::create(&std::env::temp_dir(), CLI)
    }

    fn create(root: &Path, prefix: &str) -> io::Result<Self> {
        let directory = tempfile::Builder::new()
            .prefix(prefix)
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir_in(root)?;
        let lease = NamedTempFile::new_in(directory.path())?;
        // Publish the marker only after acquiring the lock: even a concurrent
        // scan between mkdir and persist cannot claim a directory being created.
        lease.as_file().lock()?;
        let lease = lease.persist(directory.path().join(LEASE))?;
        Ok(Self {
            directory,
            _lease: lease,
        })
    }

    pub(crate) fn path(&self) -> &Path {
        self.directory.path()
    }

    pub(crate) fn close(self) -> io::Result<()> {
        self.directory.close()
    }
}

#[derive(PartialEq, Eq, Ord, PartialOrd, serde::Serialize)]
pub(crate) struct IdleScratch {
    path: PathBuf,
    device: u64,
    directory_inode: u64,
    lease_inode: u64,
}

impl IdleScratch {
    fn claim(path: &Path) -> Option<(Self, File)> {
        let meta = path.symlink_metadata().ok()?;
        if !meta.is_dir()
            || meta.mode() & 0o777 != 0o700
            || meta.uid() != unsafe { libc::geteuid() }
        {
            return None;
        }
        let lease = OpenOptions::new()
            .read(true)
            .write(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(path.join(LEASE))
            .ok()?;
        let marker = lease.metadata().ok()?;
        if !marker.is_file()
            || marker.uid() != meta.uid()
            || marker.nlink() != 1
            || marker.mode() & 0o777 != 0o600
            || marker.len() != 0
            || marker.dev() != meta.dev()
        {
            return None;
        }
        lease.try_lock().ok()?;
        Some((
            Self {
                path: path.to_owned(),
                device: meta.dev(),
                directory_inode: meta.ino(),
                lease_inode: marker.ino(),
            },
            lease,
        ))
    }

    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    pub(crate) fn remove(&self) -> bool {
        let Some((current, _lease)) = Self::claim(&self.path) else {
            return false;
        };
        current == *self && fs::remove_dir_all(&self.path).is_ok()
    }
}

pub(crate) fn idle(root: &Path) -> io::Result<Vec<IdleScratch>> {
    let mut found = Vec::new();
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let name = entry.file_name();
        if name.to_str().is_some_and(|name| {
            [IDE, SHELL, CLI]
                .iter()
                .any(|prefix| name.starts_with(prefix))
        }) && let Some((item, _lease)) = IdleScratch::claim(&entry.path())
        {
            found.push(item);
        }
    }
    found.sort_unstable();
    Ok(found)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    #[test]
    fn only_removes_abandoned_owned_directories_and_never_follows_links() {
        let root = tempfile::tempdir().unwrap();
        let active = ScratchDir::create(root.path(), IDE).unwrap();
        let old = ScratchDir::create(root.path(), SHELL).unwrap();
        let old_path = old.directory.keep();
        drop(old._lease);
        let unrelated = root.path().join("picket-ide-legacy");
        fs::create_dir(&unrelated).unwrap();
        fs::set_permissions(&unrelated, fs::Permissions::from_mode(0o700)).unwrap();
        fs::write(unrelated.join("draft"), b"not disposable").unwrap();
        symlink(&unrelated, old_path.join("link")).unwrap();
        symlink(&old_path, root.path().join("picket-shell-link")).unwrap();
        symlink(old_path.join(LEASE), unrelated.join(LEASE)).unwrap();
        let items = idle(root.path()).unwrap();
        assert_eq!(items.len(), 1);
        let (_item, lock) = IdleScratch::claim(&old_path).unwrap();
        assert!(!items[0].remove());
        drop(lock);
        assert!(items[0].remove());
        assert!(!old_path.exists());
        assert!(active.path().exists());
        assert!(unrelated.join("draft").exists());
        assert!(idle(root.path()).unwrap().is_empty());
    }
}
