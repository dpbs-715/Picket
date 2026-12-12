use crate::{
    i18n::{self, LanguageKind},
    repository::{
        RepositoryStore, Result, hash,
        parse::{self, DiffAttr, Stats},
    },
};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::Read,
    os::unix::fs::{MetadataExt, PermissionsExt},
    path::Path,
};

const GIT_BINARY_SNIFF_BYTES: usize = 8_000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) enum WorkingMeta {
    Missing,
    Symlink(Vec<u8>),
    File {
        dev: u64,
        ino: u64,
        size: u64,
        mtime: i64,
        mtime_nsec: i64,
        ctime: i64,
        ctime_nsec: i64,
        exec: bool,
    },
}

fn meta_from_file_metadata(metadata: &fs::Metadata) -> WorkingMeta {
    WorkingMeta::File {
        dev: metadata.dev(),
        ino: metadata.ino(),
        size: metadata.len(),
        mtime: metadata.mtime(),
        mtime_nsec: metadata.mtime_nsec(),
        ctime: metadata.ctime(),
        ctime_nsec: metadata.ctime_nsec(),
        exec: metadata.permissions().mode() & 0o111 != 0,
    }
}

fn ensure_parent_inside_root(root: &Path, full_path: &Path) -> Result<()> {
    let parent = fs::canonicalize(
        full_path
            .parent()
            .ok_or("File path is missing parent directory")?,
    )
    .map_err(|_| "Cannot access parent directory of changed file")?;
    if !parent.starts_with(root) {
        return Err("File parent directory points outside the worktree; stopped reading".into());
    }
    Ok(())
}

pub(super) fn collect_working_meta(root: &Path, rel_path: &str) -> Result<WorkingMeta> {
    parse::relative(rel_path)?;
    let full_path = root.join(rel_path);
    let metadata = match fs::symlink_metadata(&full_path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(WorkingMeta::Missing);
        }
        Err(_) => {
            return Err(
                "Cannot read changed file; current draft and selection were preserved".into(),
            );
        }
    };
    ensure_parent_inside_root(root, &full_path)?;
    if metadata.file_type().is_symlink() {
        let target = fs::read_link(&full_path).map_err(|_| "Cannot read symbolic link target")?;
        return Ok(WorkingMeta::Symlink(
            target.as_os_str().as_encoded_bytes().to_vec(),
        ));
    }
    if !metadata.is_file() {
        return Err("Changes contain unsupported special files; stopped reading".into());
    }
    Ok(meta_from_file_metadata(&metadata))
}

pub(super) fn hash_and_measure_working_file(
    root: &Path,
    rel_path: &str,
    expected_meta: Option<&WorkingMeta>,
    untracked_diff_attr: Option<DiffAttr>,
    cancelled: &impl Fn() -> bool,
    locale: LanguageKind,
) -> Result<(String, Option<Stats>)> {
    parse::relative(rel_path)?;
    let full_path = root.join(rel_path);
    let metadata = match fs::symlink_metadata(&full_path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
            if let Some(expected) = expected_meta
                && *expected != WorkingMeta::Missing
            {
                return Err(i18n::repository::repo_changed_during_read_error(locale).into());
            }
            if untracked_diff_attr.is_some() {
                return Err(i18n::repository::repo_changed_during_read_error(locale).into());
            }
            return Ok((hash(b"missing\0"), None));
        }
        Err(_) => {
            return Err(
                "Cannot read changed file; current draft and selection were preserved".into(),
            );
        }
    };
    ensure_parent_inside_root(root, &full_path)?;
    if metadata.file_type().is_symlink() {
        let target = fs::read_link(&full_path).map_err(|_| "Cannot read symbolic link target")?;
        let target_bytes = target.as_os_str().as_encoded_bytes();
        if let Some(expected) = expected_meta {
            match expected {
                WorkingMeta::Symlink(prev) if prev.as_slice() == target_bytes => {}
                _ => return Err(i18n::repository::repo_changed_during_read_error(locale).into()),
            }
        }
        let mut payload = b"symlink\0".to_vec();
        payload.extend_from_slice(target_bytes);
        let stats = untracked_diff_attr.map(|diff_attr| {
            if diff_attr == DiffAttr::ForceBinary {
                Stats {
                    added: 0,
                    removed: 0,
                    binary: true,
                }
            } else {
                Stats {
                    added: 1,
                    removed: 0,
                    binary: false,
                }
            }
        });
        return Ok((hash(payload), stats));
    }
    if !metadata.is_file() {
        return Err("Changes contain unsupported special files; stopped reading".into());
    }
    let mut file = File::open(&full_path).map_err(|_| "Cannot open changed file")?;
    let opened = file.metadata().map_err(|_| "Cannot stat changed file")?;
    if opened.dev() != metadata.dev() || opened.ino() != metadata.ino() || !opened.is_file() {
        return Err("File was replaced while opening; please refresh".into());
    }
    let opened_meta = meta_from_file_metadata(&opened);
    if let Some(expected) = expected_meta
        && *expected != opened_meta
    {
        return Err(i18n::repository::repo_changed_during_read_error(locale).into());
    }

    let mut digest = Sha256::new();
    digest.update(if opened.permissions().mode() & 0o111 != 0 {
        b"file:755\0"
    } else {
        b"file:644\0"
    });
    let mut buffer = [0_u8; 64 * 1024];
    let mut total_bytes: u64 = 0;
    let mut newlines: u64 = 0;
    let mut last_byte: u8 = b'\n';
    let mut detected_binary = false;
    let mut sniffed_bytes: usize = 0;

    loop {
        if cancelled() {
            return Err(i18n::repository::repo_shutting_down_error(locale).into());
        }
        let count = file
            .read(&mut buffer)
            .map_err(|_| "Failed to read changed file")?;
        if count == 0 {
            break;
        }
        let chunk = &buffer[..count];
        digest.update(chunk);
        if let Some(diff_attr) = untracked_diff_attr {
            if diff_attr == DiffAttr::Auto
                && !detected_binary
                && sniffed_bytes < GIT_BINARY_SNIFF_BYTES
            {
                let remaining = GIT_BINARY_SNIFF_BYTES - sniffed_bytes;
                let window = &chunk[..count.min(remaining)];
                if window.contains(&0) {
                    detected_binary = true;
                }
                sniffed_bytes += window.len();
            }
            if diff_attr != DiffAttr::ForceBinary && !detected_binary {
                newlines += chunk.iter().filter(|&&b| b == b'\n').count() as u64;
                last_byte = chunk[count - 1];
            }
            total_bytes += count as u64;
        }
    }

    let after_read = file.metadata().map_err(|_| "Cannot stat changed file")?;
    if meta_from_file_metadata(&after_read) != opened_meta {
        return Err(i18n::repository::repo_changed_during_read_error(locale).into());
    }

    let stats = untracked_diff_attr.map(|diff_attr| match diff_attr {
        DiffAttr::ForceBinary => Stats {
            added: 0,
            removed: 0,
            binary: true,
        },
        DiffAttr::Auto if detected_binary => Stats {
            added: 0,
            removed: 0,
            binary: true,
        },
        DiffAttr::Auto | DiffAttr::ForceText => Stats {
            added: if total_bytes == 0 {
                0
            } else {
                newlines + u64::from(last_byte != b'\n')
            },
            removed: 0,
            binary: false,
        },
    });
    Ok((format!("{:x}", digest.finalize()), stats))
}

impl RepositoryStore {
    pub(in crate::repository) fn working_file(&self, root: &Path, path: &str) -> Result<String> {
        let is_cancelled = || self.inner.reader.cancelled();
        let (digest, _) =
            hash_and_measure_working_file(root, path, None, None, &is_cancelled, LanguageKind::En)?;
        Ok(digest)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pass2_detects_working_file_mutation_between_metadata_and_hash() {
        let temp = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(temp.path()).unwrap();
        let file_path = root.join("draft.txt");
        fs::write(&file_path, "initial content\n").unwrap();

        let meta_before = collect_working_meta(&root, "draft.txt").unwrap();
        fs::write(&file_path, "mutated content with different length\n").unwrap();

        let err = hash_and_measure_working_file(
            &root,
            "draft.txt",
            Some(&meta_before),
            Some(DiffAttr::Auto),
            &|| false,
            LanguageKind::En,
        )
        .unwrap_err();
        assert_eq!(
            err,
            i18n::repository::repo_changed_during_read_error(LanguageKind::En)
        );

        fs::remove_file(&file_path).unwrap();
        let err_missing = hash_and_measure_working_file(
            &root,
            "draft.txt",
            Some(&meta_before),
            Some(DiffAttr::Auto),
            &|| false,
            LanguageKind::En,
        )
        .unwrap_err();
        assert_eq!(
            err_missing,
            i18n::repository::repo_changed_during_read_error(LanguageKind::En)
        );
    }
}
