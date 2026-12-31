//! Read-only estimates for the Settings preview. Never count the contents of links.
use std::{collections::HashSet, fs, os::unix::fs::MetadataExt, path::Path};

// A partial total is misleading. Keep the count and show an unavailable size if
// a directory disappears or cannot be read during the scan.
pub(super) fn file_bytes<'a>(roots: impl IntoIterator<Item = &'a Path>) -> Option<u64> {
    let mut pending: Vec<_> = roots.into_iter().map(Path::to_owned).collect();
    let mut links = HashSet::new();
    let mut bytes = 0u64;
    while let Some(dir) = pending.pop() {
        if !dir.symlink_metadata().ok()?.is_dir() {
            return None;
        }
        for entry in fs::read_dir(dir).ok()? {
            let entry = entry.ok()?;
            let meta = entry.metadata().ok()?;
            if meta.is_dir() {
                pending.push(entry.path());
            } else if meta.is_file()
                && (meta.nlink() == 1 || links.insert((meta.dev(), meta.ino())))
            {
                bytes = bytes.checked_add(meta.len())?;
            }
        }
    }
    Some(bytes)
}

#[cfg(debug_assertions)]
pub(super) fn build_directories(native: &Path) -> Vec<crate::storage::cleanup::BuildDirectorySize> {
    use crate::storage::cleanup::BuildDirectorySize;

    if !native.symlink_metadata().is_ok_and(|meta| meta.is_dir()) {
        return Vec::new();
    }
    // The target parent must also be a real directory, not an external Cargo cache.
    let local_target = native
        .join("target")
        .symlink_metadata()
        .is_ok_and(|meta| meta.is_dir());
    ["target/debug", "target/release", "target-smoke"]
        .into_iter()
        .filter(|name| local_target || !name.starts_with("target/"))
        .filter_map(|name| {
            let path = native.join(name);
            let bytes = match path.symlink_metadata() {
                Ok(meta) if meta.is_dir() => file_bytes([path.as_path()]),
                Ok(_) => return None,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => return None,
                Err(_) => None,
            };
            Some(BuildDirectorySize {
                directory: name.to_owned(),
                bytes,
            })
        })
        .collect()
}
