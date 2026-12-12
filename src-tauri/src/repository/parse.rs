use crate::i18n::{self, LanguageKind};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Component, Path, PathBuf},
};

pub fn utf8(bytes: &[u8]) -> Result<String, String> {
    utf8_with_locale(bytes, LanguageKind::En)
}
pub fn utf8_with_locale(bytes: &[u8], locale: LanguageKind) -> Result<String, String> {
    String::from_utf8(bytes.to_vec())
        .map_err(|_| i18n::repository::parse_non_utf8_path_error(locale).into())
}
pub fn relative(path: &str) -> Result<(), String> {
    if path.is_empty()
        || !Path::new(path)
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
    {
        return Err("Git returned an unsafe file path".into());
    }
    Ok(())
}
/// Borrow the path so inspecting a large clean index needs no per-entry allocation.
pub(super) fn stage_path(record: &[u8]) -> Result<&str, String> {
    let line = std::str::from_utf8(record)
        .map_err(|_| i18n::repository::parse_non_utf8_path_error(LanguageKind::En))?;
    let (header, path) = line
        .split_once('\t')
        .ok_or("Git index entry format mismatch")?;
    if header.split_whitespace().count() != 3 {
        return Err("Git index header format mismatch".into());
    }
    relative(path)?;
    Ok(path)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum GitlinkChange {
    Staged,
    Checkout,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct StatusEntry {
    pub path: String,
    pub previous: Option<String>,
    pub xy: String,
    pub index_oid: String,
    pub mode: String,
    pub conflicted: bool,
    pub gitlink: Option<GitlinkChange>,
}

impl StatusEntry {
    pub(super) fn paths(&self) -> impl Iterator<Item = &str> {
        std::iter::once(self.path.as_str()).chain(self.previous.as_deref())
    }
}

pub(super) const WORKTREE_STATUS_ARGS: &[&str] = &[
    "status",
    "--porcelain=v2",
    "--branch",
    "-z",
    "--untracked-files=all",
    "--ignore-submodules=none",
];

pub(super) fn changed_submodule_paths(entries: &[StatusEntry]) -> BTreeSet<&str> {
    entries
        .iter()
        .filter(|entry| entry.mode == "160000" || entry.xy == "??" && entry.path.ends_with('/'))
        .flat_map(StatusEntry::paths)
        .map(|path| path.trim_end_matches('/'))
        .collect()
}

pub(super) fn path_conflicts_with_submodule(path: &str, submodule_path: &str) -> bool {
    path == submodule_path
        || path
            .strip_prefix(submodule_path)
            .is_some_and(|rest| rest.starts_with('/'))
        || submodule_path
            .strip_prefix(path)
            .is_some_and(|rest| rest.starts_with('/'))
}

#[derive(Default)]
pub struct Status {
    pub head: Option<String>,
    pub branch: String,
    pub upstream: Option<String>,
    pub divergence: Option<(u64, u64)>,
    pub entries: Vec<StatusEntry>,
}
pub fn status_with_locale(bytes: &[u8], locale: LanguageKind) -> Result<Status, String> {
    let mut parsed = Status::default();
    let mut records = bytes
        .split(|byte| *byte == 0)
        .filter(|record| !record.is_empty());
    while let Some(record) = records.next() {
        let line = utf8_with_locale(record, locale)?;
        if let Some(head) = line.strip_prefix("# branch.oid ") {
            parsed.head = (head != "(initial)").then(|| head.to_owned());
        } else if let Some(branch) = line.strip_prefix("# branch.head ") {
            parsed.branch = branch.to_owned();
        } else if let Some(upstream) = line.strip_prefix("# branch.upstream ") {
            parsed.upstream = Some(upstream.to_owned());
        } else if let Some(ab) = line.strip_prefix("# branch.ab ") {
            let (ahead, behind) = ab
                .split_once(' ')
                .ok_or("Git ahead/behind status format mismatch")?;
            parsed.divergence = Some((
                ahead
                    .trim_start_matches('+')
                    .parse()
                    .map_err(|_| "Invalid ahead commit count")?,
                behind
                    .trim_start_matches('-')
                    .parse()
                    .map_err(|_| "Invalid behind commit count")?,
            ));
        } else if let Some(path) = line.strip_prefix("? ") {
            relative(path)?;
            parsed.entries.push(StatusEntry {
                path: path.into(),
                previous: None,
                xy: "??".into(),
                index_oid: String::new(),
                mode: "100644".into(),
                conflicted: false,
                gitlink: None,
            });
        } else if line.starts_with("1 ") || line.starts_with("2 ") || line.starts_with("u ") {
            let count = if line.starts_with("1 ") {
                9
            } else if line.starts_with("u ") {
                11
            } else {
                10
            };
            let fields: Vec<_> = line.splitn(count, ' ').collect();
            if fields.len() != count {
                return Err("Git file status format mismatch".into());
            }
            let path = fields[count - 1].to_owned();
            relative(&path)?;
            let previous = if fields[0] == "2" {
                let previous = utf8_with_locale(
                    records
                        .next()
                        .ok_or("Git rename entry is missing source path")?,
                    locale,
                )?;
                relative(&previous)?;
                Some(previous)
            } else {
                None
            };
            let is_submodule = fields[2].starts_with('S')
                || if fields[0] == "u" {
                    fields[3..=6].contains(&"160000")
                } else {
                    fields[3..=5].contains(&"160000")
                };
            let gitlink = if fields[0] != "1" {
                None
            } else if matches!(
                (fields[1].as_bytes().first(), fields[3], fields[4]),
                (Some(b'A'), "000000", "160000")
                    | (Some(b'M'), "160000", "160000")
                    | (Some(b'D'), "160000", "000000")
            ) {
                Some(GitlinkChange::Staged)
            } else if fields[1..6] == [".M", "SC..", "160000", "160000", "160000"]
                && fields[6] == fields[7]
            {
                Some(GitlinkChange::Checkout)
            } else {
                None
            };
            parsed.entries.push(StatusEntry {
                path,
                previous,
                xy: fields[1].into(),
                index_oid: if fields[0] == "u" {
                    fields[7..10].join(":")
                } else {
                    fields[7].into()
                },
                mode: if is_submodule {
                    "160000".into()
                } else {
                    fields[4].into()
                },
                conflicted: fields[0] == "u",
                gitlink,
            });
        } else if !line.starts_with("# ") && !line.starts_with("! ") {
            return Err("Unrecognized Git status record format".into());
        }
    }
    if parsed.branch.is_empty() {
        return Err("Git did not report current branch status".into());
    }
    let mut unique = BTreeMap::<String, StatusEntry>::new();
    for mut entry in parsed.entries {
        if let Some(previous) = unique.get_mut(&entry.path) {
            if entry.xy == "??" && previous.xy != "??" && !previous.conflicted {
                previous.xy = format!("{}?", &previous.xy[..1]);
                if previous.gitlink == Some(GitlinkChange::Checkout) {
                    previous.gitlink = None;
                }
            } else if previous.xy == "??" && entry.xy != "??" && !entry.conflicted {
                entry.xy = format!("{}?", &entry.xy[..1]);
                if entry.gitlink == Some(GitlinkChange::Checkout) {
                    entry.gitlink = None;
                }
                unique.insert(entry.path.clone(), entry);
            } else {
                return Err(
                    "Git returned incompatible duplicate status entries; incomplete list was not loaded"
                        .into(),
                );
            }
        } else {
            unique.insert(entry.path.clone(), entry);
        }
    }
    parsed.entries = unique.into_values().collect();
    Ok(parsed)
}
#[derive(Clone, Default, Debug, PartialEq, Eq)]
pub struct Stats {
    pub added: u64,
    pub removed: u64,
    pub binary: bool,
}
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub enum DiffAttr {
    #[default]
    Auto,
    ForceText,
    ForceBinary,
}
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct FileAttrs {
    pub diff: DiffAttr,
    pub has_filter: bool,
}
pub fn check_attrs(bytes: &[u8]) -> Result<BTreeMap<String, FileAttrs>, String> {
    let mut parsed = BTreeMap::<String, FileAttrs>::new();
    let mut parts = bytes.split(|byte| *byte == 0);
    while let Some(path_bytes) = parts.next() {
        if path_bytes.is_empty() {
            if parts.next().is_none() {
                break;
            }
            return Err("Git check-attr output contains an unexpected empty path".into());
        }
        let attr_bytes = parts
            .next()
            .ok_or("Git check-attr output is missing attribute name")?;
        let value_bytes = parts
            .next()
            .ok_or("Git check-attr output is missing attribute value")?;
        let path = utf8(path_bytes)?;
        relative(&path)?;
        let attr = utf8(attr_bytes)?;
        let value = utf8(value_bytes)?;
        let entry = parsed.entry(path).or_default();
        match attr.as_str() {
            "diff" => {
                entry.diff = match value.as_str() {
                    "unset" => DiffAttr::ForceBinary,
                    "set" => DiffAttr::ForceText,
                    _ => DiffAttr::Auto,
                };
            }
            "filter" => {
                entry.has_filter = !matches!(value.as_str(), "unspecified" | "unset");
            }
            _ => {}
        }
    }
    Ok(parsed)
}
pub fn numstat(bytes: &[u8]) -> Result<BTreeMap<String, Stats>, String> {
    let mut parsed = BTreeMap::new();
    let mut records = bytes
        .split(|byte| *byte == 0)
        .filter(|record| !record.is_empty());
    while let Some(record) = records.next() {
        let line = utf8(record)?;
        let fields: Vec<_> = line.splitn(3, '\t').collect();
        if fields.len() != 3 {
            return Err("Git numstat format mismatch".into());
        }
        let path = if fields[2].is_empty() {
            let old = utf8(
                records
                    .next()
                    .ok_or("Git rename numstat missing source path")?,
            )?;
            relative(&old)?;
            utf8(
                records
                    .next()
                    .ok_or("Git rename numstat missing target path")?,
            )?
        } else {
            fields[2].into()
        };
        relative(&path)?;
        parsed.insert(path, parse_stats(fields[0], fields[1])?);
    }
    Ok(parsed)
}
fn parse_stats(added: &str, removed: &str) -> Result<Stats, String> {
    let binary = added == "-" || removed == "-";
    Ok(Stats {
        added: if binary {
            0
        } else {
            added.parse().map_err(|_| "Invalid added line count")?
        },
        removed: if binary {
            0
        } else {
            removed.parse().map_err(|_| "Invalid removed line count")?
        },
        binary,
    })
}
pub fn untracked_numstat(bytes: &[u8], expected_path: &str) -> Result<Stats, String> {
    relative(expected_path)?;
    let records: Vec<_> = bytes
        .split(|byte| *byte == 0)
        .filter(|record| !record.is_empty())
        .collect();
    let header = utf8(
        records
            .first()
            .ok_or("Git did not return untracked file stats")?,
    )?;
    let fields: Vec<_> = header.splitn(3, '\t').collect();
    if fields.len() != 3 {
        return Err("Untracked file numstat format mismatch".into());
    }
    // --no-index encodes /dev/null -> path like a rename. Only this known
    // pseudo-source is allowed; normal numstat paths retain their strict guard.
    let target = if fields[2].is_empty() && records.len() == 3 && records[1] == b"/dev/null" {
        utf8(records[2])?
    } else if records.len() == 1 {
        fields[2].into()
    } else {
        return Err("Untracked file numstat source mismatch".into());
    };
    if target != expected_path {
        return Err("Untracked file numstat target mismatch".into());
    }
    parse_stats(fields[0], fields[1])
}
#[derive(Clone, Debug)]
pub struct WorktreeEntry {
    pub path: PathBuf,
    pub branch: String,
    pub head: Option<String>,
    pub bare: bool,
    pub locked: bool,
}
pub fn worktrees(bytes: &[u8]) -> Result<Vec<WorktreeEntry>, String> {
    let mut entries = Vec::new();
    let mut current: Option<WorktreeEntry> = None;
    for record in bytes.split(|byte| *byte == 0) {
        if record.is_empty() {
            if let Some(entry) = current.take() {
                entries.push(entry);
            }
            continue;
        }
        let line = utf8(record)?;
        if let Some(path) = line.strip_prefix("worktree ") {
            current = Some(WorktreeEntry {
                path: path.into(),
                branch: "(detached)".into(),
                head: None,
                bare: false,
                locked: false,
            });
        } else if let Some(entry) = current.as_mut() {
            if let Some(branch) = line.strip_prefix("branch refs/heads/") {
                entry.branch = branch.into();
            } else if let Some(head) = line.strip_prefix("HEAD ") {
                entry.head = (!head.bytes().all(|byte| byte == b'0')).then(|| head.into());
            } else if line == "bare" {
                entry.bare = true;
            } else if line == "locked" || line.starts_with("locked ") {
                entry.locked = true;
            }
        }
    }
    if let Some(entry) = current {
        entries.push(entry);
    }
    Ok(entries)
}
