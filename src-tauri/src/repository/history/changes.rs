use super::{is_commit_oid, types::GitHistoryFile};
use crate::{
    i18n::{LanguageKind, repository as copy},
    repository::{Result, editor::snapshot::ensure_safe_repo_path, parse, runner::GitReader},
};
use std::path::Path;

pub(in crate::repository) struct GitHistoryObject {
    pub oid: String,
    pub gitlink: bool,
}

pub(in crate::repository) struct HistoricalChange {
    pub file: GitHistoryFile,
    pub before: Option<GitHistoryObject>,
    pub after: Option<GitHistoryObject>,
}

pub(in crate::repository) async fn read_commit_changes(
    reader: &GitReader,
    root: &Path,
    oid: &str,
    locale: LanguageKind,
) -> Result<(Vec<String>, Vec<HistoricalChange>)> {
    if !is_commit_oid(oid) {
        return Err(copy::history_commit_unavailable(locale).into());
    }
    let parents = read_parents(reader, root, oid, locale).await?;
    let mut args = vec![
        "--no-replace-objects",
        "diff-tree",
        "--root",
        "--no-commit-id",
        "-r",
        "--raw",
        "-z",
        "--no-abbrev",
        "--find-renames",
        "-l1000",
        "--no-ext-diff",
        "--no-textconv",
        "--no-relative",
        "--ignore-submodules=none",
    ];
    if let Some(parent) = parents.first() {
        args.push(parent);
    }
    args.extend([oid, "--"]);
    let output = reader.run(root, &args).await?;
    if !output.success {
        return Err(copy::history_comparison_unavailable(locale).into());
    }
    let changes = parse_changes(&output.bytes, locale)?;
    Ok((parents, changes))
}

async fn read_parents(
    reader: &GitReader,
    root: &Path,
    oid: &str,
    locale: LanguageKind,
) -> Result<Vec<String>> {
    // A shallow boundary must not be presented as an initial commit. Inspect the
    // immutable commit header rather than Git's truncated traversal parents.
    let input = format!("{oid}\n");
    let output = reader
        .run_with_input(
            root,
            &["--no-replace-objects", "cat-file", "--batch"],
            input.as_bytes(),
        )
        .await?;
    let fail = || copy::history_commit_unavailable(locale);
    let mut lines = output.bytes.split(|byte| *byte == b'\n');
    let header = std::str::from_utf8(lines.next().ok_or_else(fail)?).map_err(|_| fail())?;
    let mut fields = header.split_whitespace();
    if !output.success
        || fields.next() != Some(oid)
        || fields.next() != Some("commit")
        || !lines.next().is_some_and(|line| line.starts_with(b"tree "))
    {
        return Err(fail().into());
    }
    lines
        .map_while(|line| line.strip_prefix(b"parent "))
        .map(|bytes| {
            std::str::from_utf8(bytes)
                .ok()
                .filter(|oid| is_commit_oid(oid))
                .map(str::to_owned)
                .ok_or_else(|| fail().into())
        })
        .collect()
}

fn parse_changes(bytes: &[u8], locale: LanguageKind) -> Result<Vec<HistoricalChange>> {
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    let fail = || copy::history_read_failed(locale);
    let mut fields = bytes
        .strip_suffix(&[0])
        .ok_or_else(fail)?
        .split(|byte| *byte == 0);
    let mut changes = Vec::new();
    while let Some(header) = fields.next() {
        let header = std::str::from_utf8(header)
            .ok()
            .and_then(|header| header.strip_prefix(':'))
            .ok_or_else(fail)?;
        let mut entry = header.split_ascii_whitespace();
        let old_mode = entry.next().ok_or_else(fail)?;
        let new_mode = entry.next().ok_or_else(fail)?;
        let before = object(old_mode, entry.next().ok_or_else(fail)?).ok_or_else(fail)?;
        let after = object(new_mode, entry.next().ok_or_else(fail)?).ok_or_else(fail)?;
        let status = entry
            .next()
            .ok_or_else(fail)?
            .bytes()
            .next()
            .ok_or_else(fail)?;
        if entry.next().is_some() || !matches!(status, b'A' | b'M' | b'D' | b'R' | b'T' | b'C') {
            return Err(fail().into());
        }
        let first = parse_path(fields.next().ok_or_else(fail)?, locale)?;
        let (previous_path, path) = if matches!(status, b'R' | b'C') {
            (
                Some(first),
                parse_path(fields.next().ok_or_else(fail)?, locale)?,
            )
        } else {
            (None, first)
        };
        changes.push(HistoricalChange {
            file: GitHistoryFile {
                path,
                previous_path,
                status: char::from(status).to_string(),
            },
            before,
            after,
        });
    }
    Ok(changes)
}

fn parse_path(bytes: &[u8], locale: LanguageKind) -> Result<String> {
    let path = parse::utf8_with_locale(bytes, locale)?;
    ensure_safe_repo_path(&path)?;
    if path.len() > 4096
        || path
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
    {
        return Err(copy::history_read_failed(locale).into());
    }
    Ok(path)
}

fn object(mode: &str, oid: &str) -> Option<Option<GitHistoryObject>> {
    if !is_commit_oid(oid) {
        return None;
    }
    if mode == "000000" {
        return Some(None);
    }
    if !matches!(mode, "100644" | "100755" | "120000" | "160000") {
        return None;
    }
    Some(Some(GitHistoryObject {
        oid: oid.into(),
        gitlink: mode == "160000",
    }))
}
