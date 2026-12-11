//! Native directory identities and atomic, no-replace publication of a new clone.

use crate::{
    error::{AppError, AppErrorCode},
    i18n::{self, LanguageKind},
};
use std::{
    fs::{self, File, Metadata},
    io,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    time::SystemTime,
};

#[derive(Clone, Copy, PartialEq, Eq)]
struct DirectoryIdentity {
    device: u64,
    inode: u64,
    created: Option<SystemTime>,
}

impl DirectoryIdentity {
    fn of(metadata: &Metadata) -> io::Result<Self> {
        if !metadata.is_dir() {
            return Err(io::Error::from(io::ErrorKind::NotADirectory));
        }
        Ok(Self {
            device: metadata.dev(),
            inode: metadata.ino(),
            created: metadata.created().ok(),
        })
    }

    fn at(path: &Path) -> io::Result<Self> {
        Self::of(&fs::symlink_metadata(path)?)
    }
}

#[derive(Clone)]
pub(in crate::repository) struct SelectedDirectory {
    pub path: PathBuf,
    identity: DirectoryIdentity,
}

impl SelectedDirectory {
    pub fn capture(path: &Path) -> io::Result<Self> {
        let path = fs::canonicalize(path)?;
        let identity = DirectoryIdentity::at(&path)?;
        Ok(Self { path, identity })
    }

    fn open(&self) -> io::Result<File> {
        let directory = File::open(&self.path)?;
        if DirectoryIdentity::of(&directory.metadata()?)? != self.identity
            || fs::canonicalize(&self.path)? != self.path
            || DirectoryIdentity::at(&self.path)? != self.identity
        {
            return Err(io::Error::from(io::ErrorKind::NotADirectory));
        }
        Ok(directory)
    }

    pub fn is_current(&self) -> bool {
        self.open().is_ok()
    }

    pub fn verify(&self, locale: LanguageKind) -> Result<(), AppError> {
        self.open()
            .map(|_| ())
            .map_err(|_| invalid(i18n::repository::clone_choose_parent(locale)))
    }
}

#[derive(Clone)]
pub(super) struct PublishedClone {
    pub path: PathBuf,
    checkout: DirectoryIdentity,
    metadata: DirectoryIdentity,
}

impl PublishedClone {
    pub fn is_current(&self) -> bool {
        fs::canonicalize(&self.path).is_ok_and(|path| path == self.path)
            && DirectoryIdentity::at(&self.path).is_ok_and(|identity| identity == self.checkout)
            && DirectoryIdentity::at(&self.path.join(".git"))
                .is_ok_and(|identity| identity == self.metadata)
    }
}

pub(super) fn folder_name(raw: &str, locale: LanguageKind) -> Result<&str, AppError> {
    let name = raw.trim();
    if name.is_empty()
        || name.len() > 255
        || matches!(name, "." | "..")
        || name.eq_ignore_ascii_case(".git")
        || name.starts_with(".picket-clone-")
        || name.contains(['/', '\\', ':'])
        || name.chars().any(char::is_control)
    {
        return Err(invalid(i18n::repository::clone_invalid_folder_name(locale)));
    }
    Ok(name)
}

pub(super) fn require_absent(path: &Path, locale: LanguageKind) -> Result<(), AppError> {
    match fs::symlink_metadata(path) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Ok(_) => Err(invalid(i18n::repository::clone_destination_exists(locale))),
        Err(_) => Err(write_failed(locale)),
    }
}

pub(super) fn publish(
    parent: &SelectedDirectory,
    staging: &SelectedDirectory,
    name: &str,
    locale: LanguageKind,
) -> Result<PublishedClone, AppError> {
    let checkout_path = staging.path.join("checkout");
    let checkout = DirectoryIdentity::at(&checkout_path).map_err(|_| write_failed(locale))?;
    let metadata =
        DirectoryIdentity::at(&checkout_path.join(".git")).map_err(|_| write_failed(locale))?;
    let parent_fd = parent
        .open()
        .map_err(|_| invalid(i18n::repository::clone_choose_parent(locale)))?;
    let staging_fd = staging.open().map_err(|_| write_failed(locale))?;
    let path = parent.path.join(name);
    rename_no_replace(&staging_fd, &parent_fd, name).map_err(|error| {
        if error.kind() == io::ErrorKind::AlreadyExists {
            invalid(i18n::repository::clone_destination_exists(locale))
        } else {
            write_failed(locale)
        }
    })?;
    Ok(PublishedClone {
        path,
        checkout,
        metadata,
    })
}

#[cfg(target_os = "macos")]
fn rename_no_replace(source: &File, destination: &File, name: &str) -> io::Result<()> {
    use std::{
        ffi::{CString, c_char, c_int, c_uint},
        os::fd::AsRawFd,
    };
    const RENAME_EXCL: c_uint = 0x0000_0004;
    unsafe extern "C" {
        fn renameatx_np(
            from_fd: c_int,
            from: *const c_char,
            to_fd: c_int,
            to: *const c_char,
            flags: c_uint,
        ) -> c_int;
    }
    let name = CString::new(name)?;
    // SAFETY: Both file descriptors pin verified directories and the paths are single, NUL-terminated names.
    let result = unsafe {
        renameatx_np(
            source.as_raw_fd(),
            c"checkout".as_ptr(),
            destination.as_raw_fd(),
            name.as_ptr(),
            RENAME_EXCL,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

#[cfg(not(target_os = "macos"))]
fn rename_no_replace(_source: &File, _destination: &File, _name: &str) -> io::Result<()> {
    Err(io::Error::from(io::ErrorKind::Unsupported))
}

pub(super) fn invalid(text: impl Into<String>) -> AppError {
    AppError::repository(AppErrorCode::RepoInvalidTarget, text)
}

pub(super) fn write_failed(locale: LanguageKind) -> AppError {
    AppError::git(
        AppErrorCode::GitFailed,
        i18n::repository::clone_write_failed(locale),
    )
}
