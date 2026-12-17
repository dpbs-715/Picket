//! Per-package validation for hot-sync. Only fully validated packages reach the stage directory.

use super::{MAX_DISCOVERED_SKILLS, StoredSkillManifestEntry, links::prepare_markdown};
use crate::skills::{
    MAX_SKILL_FILE_BYTES, MAX_SKILL_FILES_PER_SKILL, normalize_relative_doc_path, parse_frontmatter,
};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    io::Write,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::{Path, PathBuf},
};

pub(super) type SkillFiles = BTreeMap<String, Vec<u8>>;

// A remote link may be as long as the input file; bound persisted diagnostics.
const MAX_DIAGNOSTIC_CHARS: usize = 320;

pub(super) fn is_valid_skill_name(name: &str) -> bool {
    let bytes = name.as_bytes();
    !bytes.is_empty()
        && bytes.len() <= 64
        && bytes[0].is_ascii_alphanumeric()
        && bytes
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || matches!(*b, b'-' | b'_' | b'.'))
}

fn sorted_entries(dir: &Path) -> Result<Vec<PathBuf>, String> {
    let mut paths = fs::read_dir(dir)
        .and_then(|entries| {
            entries
                .map(|e| e.map(|e| e.path()))
                .collect::<Result<Vec<_>, _>>()
        })
        .map_err(|err| format!("Failed to scan skill directory: {err}"))?;
    paths.sort();
    Ok(paths)
}

fn collect_skill_files(root: &Path, dir: &Path, files: &mut SkillFiles) -> Result<(), String> {
    for path in sorted_entries(dir)? {
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or("Invalid skill file name")?;
        if name.starts_with('.') || name == "evals" {
            continue;
        }
        let meta = fs::symlink_metadata(&path)
            .map_err(|err| format!("Failed to inspect `{name}`: {err}"))?;
        if meta.file_type().is_symlink() {
            return Err(format!("Refused symlink inside skill directory: `{name}`"));
        }
        if meta.is_dir() {
            collect_skill_files(root, &path, files)?;
            continue;
        }
        if !meta.is_file() {
            continue;
        }
        if files.len() >= MAX_SKILL_FILES_PER_SKILL {
            return Err(format!(
                "Skill exceeded maximum file limit ({MAX_SKILL_FILES_PER_SKILL} files)."
            ));
        }
        let rel = path
            .strip_prefix(root)
            .ok()
            .and_then(Path::to_str)
            .ok_or("Invalid skill path")?;
        if normalize_relative_doc_path(rel)? != rel {
            return Err(format!("Invalid skill file path: `{rel}`"));
        }
        if meta.len() > MAX_SKILL_FILE_BYTES {
            return Err(format!(
                "Skill file `{rel}` exceeds maximum allowed size ({MAX_SKILL_FILE_BYTES} bytes)."
            ));
        }
        let bytes = fs::read(&path).map_err(|err| format!("Failed to read `{rel}`: {err}"))?;
        files.insert(rel.to_owned(), bytes);
    }
    Ok(())
}

// Storage failures are never treated as incompatible upstream content.
fn stage_package(dir: &Path, files: &SkillFiles) -> Result<(), String> {
    fs::DirBuilder::new()
        .mode(0o700)
        .create(dir)
        .map_err(|err| format!("Failed to stage skill directory: {err}"))?;
    for (rel, bytes) in files {
        let path = dir.join(rel);
        if let Some(parent) = path.parent() {
            fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(parent)
                .map_err(|err| format!("Failed to stage reference directory: {err}"))?;
        }
        fs::OpenOptions::new()
            .create_new(true)
            .write(true)
            .mode(0o600)
            .open(path)
            .and_then(|mut file| file.write_all(bytes))
            .map_err(|err| format!("Failed to stage skill file `{rel}`: {err}"))?;
    }
    Ok(())
}

fn skill_identity(entry: &Path) -> Result<(String, String), String> {
    let meta =
        fs::symlink_metadata(entry).map_err(|err| format!("Cannot inspect SKILL.md: {err}"))?;
    if !meta.is_file() || meta.len() > MAX_SKILL_FILE_BYTES {
        return Err("SKILL.md must be a regular file within the size limit.".into());
    }
    let raw = fs::read_to_string(entry).map_err(|err| format!("Cannot read SKILL.md: {err}"))?;
    let (name, description) = parse_frontmatter(&raw)
        .ok_or("Missing valid YAML frontmatter (name/description) in SKILL.md.")?;
    if !is_valid_skill_name(&name) {
        return Err("Invalid skill name in frontmatter.".into());
    }
    Ok((name, description))
}

pub(super) fn stage_skills_from_clone(
    clone_root: &Path,
    stage_dir: &Path,
    rule_docs: &HashSet<String>,
) -> Result<Vec<StoredSkillManifestEntry>, String> {
    let nested = clone_root.join("skills");
    if nested.is_symlink() {
        return Err("Refused symlink for the skills directory.".into());
    }
    let scan_root = if nested.is_dir() { &nested } else { clone_root };
    let mut discovered = Vec::new();
    let mut seen_names = HashSet::new();
    for dir in sorted_entries(scan_root)? {
        if discovered.len() >= MAX_DISCOVERED_SKILLS {
            break;
        }
        let Some(folder) = dir.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if folder.starts_with('.') || dir.is_symlink() || !dir.is_dir() {
            continue;
        }
        let skill_md = dir.join("SKILL.md");
        if !skill_md.is_symlink() && !skill_md.is_file() {
            continue;
        }
        let (name, description, identity_error) = match skill_identity(&skill_md) {
            Ok((name, description)) => (name, description, None),
            Err(err) if is_valid_skill_name(folder) => {
                (folder.to_owned(), String::new(), Some(err))
            }
            Err(err) => return Err(err),
        };
        if !seen_names.insert(name.to_ascii_lowercase()) {
            return Err(format!("Duplicate skill name `{name}` in repository."));
        }
        let mut files = SkillFiles::new();
        let result = match identity_error {
            Some(err) => Err(err),
            None => collect_skill_files(&dir, &dir, &mut files)
                .and_then(|()| prepare_markdown(clone_root, rule_docs, &name, &mut files)),
        };
        let unavailable_reason = match result {
            Ok(()) => {
                stage_package(&stage_dir.join(&name), &files)?;
                None
            }
            Err(err) => {
                files.clear();
                Some(err.chars().take(MAX_DIAGNOSTIC_CHARS).collect())
            }
        };
        discovered.push(StoredSkillManifestEntry {
            entry: format!("{name}/SKILL.md"),
            files: files.keys().map(|path| format!("{name}/{path}")).collect(),
            name,
            description,
            unavailable_reason,
        });
    }
    if !discovered
        .iter()
        .any(|entry| entry.unavailable_reason.is_none())
    {
        return Err(discovered
            .first()
            .and_then(|entry| entry.unavailable_reason.clone())
            .unwrap_or_else(|| {
                "No valid SKILL.md definitions were found in the repository.".into()
            }));
    }
    Ok(discovered)
}
