//! Open regular files relative to an anchored worktree, without following a swapped symlink.

use std::{fs::File, io, path::Path};
use tokio::process::Command;

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    use std::{
        ffi::CString,
        os::{
            fd::{AsRawFd, FromRawFd, OwnedFd},
            unix::ffi::OsStrExt,
        },
        path::Component,
    };

    const DIR_FLAGS: libc::c_int =
        libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
    const FILE_FLAGS: libc::c_int =
        libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK;

    pub(super) struct Directory(OwnedFd);

    fn owned(fd: libc::c_int) -> io::Result<OwnedFd> {
        if fd < 0 {
            Err(io::Error::last_os_error())
        } else {
            // Successful open/openat returns a new descriptor owned by this caller.
            Ok(unsafe { OwnedFd::from_raw_fd(fd) })
        }
    }

    fn open_relative(base: &OwnedFd, path: &Path, leaf_flags: libc::c_int) -> io::Result<OwnedFd> {
        let mut components = path.components().peekable();
        let mut opened_parent: Option<OwnedFd> = None;
        while let Some(component) = components.next() {
            let Component::Normal(name) = component else {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "expected a relative file path",
                ));
            };
            let name = CString::new(name.as_bytes()).map_err(|_| io::ErrorKind::InvalidInput)?;
            let last = components.peek().is_none();
            let parent = opened_parent.as_ref().unwrap_or(base).as_raw_fd();
            let flags = if last { leaf_flags } else { DIR_FLAGS };
            let next = owned(unsafe { libc::openat(parent, name.as_ptr(), flags) })?;
            if last {
                return Ok(next);
            }
            opened_parent = Some(next);
        }
        Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "empty file path",
        ))
    }

    impl Directory {
        pub(super) fn open(root: &Path) -> io::Result<Self> {
            let relative = root
                .strip_prefix("/")
                .map_err(|_| io::ErrorKind::InvalidInput)?;
            let system_root = owned(unsafe { libc::open(c"/".as_ptr(), DIR_FLAGS) })?;
            if relative.as_os_str().is_empty() {
                return Ok(Self(system_root));
            }
            open_relative(&system_root, relative, DIR_FLAGS).map(Self)
        }

        pub(super) fn regular_file(&self, path: &Path) -> io::Result<Option<File>> {
            let fd = match open_relative(&self.0, path, FILE_FLAGS) {
                Ok(fd) => fd,
                // The worktree can contain tracked deletions, links, or directories
                // (e.g. submodules). None of these are regular project inputs.
                Err(err)
                    if matches!(
                        err.raw_os_error(),
                        Some(libc::ENOENT | libc::ELOOP | libc::ENOTDIR)
                    ) =>
                {
                    return Ok(None);
                }
                Err(err) => return Err(err),
            };
            let file = File::from(fd);
            Ok(file.metadata()?.is_file().then_some(file))
        }
    }

    pub(super) fn inherit_read_handles<'a>(
        command: &mut Command,
        files: impl Iterator<Item = &'a File>,
    ) -> Vec<String> {
        let fds = files.map(AsRawFd::as_raw_fd).collect::<Vec<_>>();
        let paths = fds.iter().map(|fd| format!("/dev/fd/{fd}")).collect();
        // Clear close-on-exec only in the ripgrep child. The parent retains its
        // read-only handles until the child finishes; no repository path is passed.
        unsafe {
            command.pre_exec(move || {
                for &fd in &fds {
                    if libc::fcntl(fd, libc::F_SETFD, 0) < 0 {
                        return Err(io::Error::last_os_error());
                    }
                }
                Ok(())
            });
        }
        paths
    }
}

pub(super) struct VerifiedWorktree {
    #[cfg(target_os = "macos")]
    directory: platform::Directory,
}

impl VerifiedWorktree {
    pub(super) fn open(root: &Path) -> io::Result<Self> {
        #[cfg(target_os = "macos")]
        {
            platform::Directory::open(root).map(|directory| Self { directory })
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = root;
            Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "verified project file reads are unavailable on this platform",
            ))
        }
    }

    pub(super) fn regular_file(&self, path: &Path) -> io::Result<Option<File>> {
        #[cfg(target_os = "macos")]
        {
            self.directory.regular_file(path)
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = path;
            Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "verified project file reads are unavailable on this platform",
            ))
        }
    }
}

pub(super) fn search_inputs<'a>(
    command: &mut Command,
    files: impl Iterator<Item = &'a File>,
) -> Result<Vec<String>, String> {
    #[cfg(target_os = "macos")]
    {
        Ok(platform::inherit_read_handles(command, files))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (command, files);
        Err("Verified ripgrep input handles are unavailable on this platform.".into())
    }
}
