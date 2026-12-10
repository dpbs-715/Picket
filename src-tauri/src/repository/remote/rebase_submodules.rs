//! Preflight parent history without updating or fetching submodule checkouts.

use crate::{
    i18n::{self, LanguageKind},
    repository::{
        Result, parse,
        runner::{GitOutput, GitReader},
    },
};
use std::{collections::BTreeSet, path::Path};

const RAW_DIFF: &[&str] = &[
    "diff-tree",
    "-r",
    "--raw",
    "--no-commit-id",
    "-z",
    "--no-renames",
    "--ignore-submodules=none",
];

fn gitlink_diffs(bytes: &[u8]) -> Result<Vec<(&str, bool)>> {
    if bytes.is_empty() {
        return Ok(Vec::new());
    }
    let records: Vec<_> = bytes
        .strip_suffix(&[0])
        .ok_or("Git returned an unterminated parent tree diff")?
        .split(|byte| *byte == 0)
        .collect();
    let (pairs, extra) = records.as_chunks::<2>();
    if !extra.is_empty() {
        return Err("Git returned an incomplete parent tree diff".into());
    }
    let mut changes = Vec::new();
    for [header, path] in pairs {
        let header = parse::utf8(header)?;
        let mut fields = header
            .strip_prefix(':')
            .ok_or("Invalid parent tree diff header")?
            .split_whitespace();
        let old_mode = fields.next().ok_or("Missing old file mode")?;
        let new_mode = fields.next().ok_or("Missing new file mode")?;
        if old_mode == "160000" || new_mode == "160000" {
            let path = std::str::from_utf8(path).map_err(|_| "Gitlink path is not UTF-8")?;
            parse::relative(path)?;
            let version_only = old_mode == new_mode && fields.nth(2) == Some("M");
            changes.push((path, version_only));
        }
    }
    Ok(changes)
}

pub(super) async fn upstream_changes_gitlinks(
    reader: &GitReader,
    root: &Path,
    base: &str,
    upstream: &str,
) -> Result<bool> {
    let mut args = RAW_DIFF.to_vec();
    args.extend([base, upstream]);
    let output = reader.bytes(root, &args).await?;
    Ok(!gitlink_diffs(&output)?.is_empty())
}

pub(super) async fn replayed_gitlinks(
    reader: &GitReader,
    root: &Path,
    local_commits: &str,
    locale: LanguageKind,
) -> Result<BTreeSet<String>> {
    if local_commits.is_empty() {
        return Ok(BTreeSet::new());
    }
    let mut args = RAW_DIFF.to_vec();
    args.push("--stdin");
    let output = reader
        .run_with_input(root, &args, format!("{local_commits}\n").as_bytes())
        .await?;
    if !output.success {
        return Err("Cannot check replayed commits for submodule changes".into());
    }
    let mut paths = BTreeSet::new();
    for (path, version_only) in gitlink_diffs(&output.bytes)? {
        if !version_only {
            return Err(i18n::repository::remote_rebase_submodule_error(locale).into());
        }
        paths.insert(path.to_owned());
    }
    Ok(paths)
}

pub(super) async fn run_parent_rebase(
    reader: &GitReader,
    root: &Path,
    arg: &str,
) -> Result<GitOutput> {
    // Git ignores checkout-only submodule changes for rebase's clean-index check.
    // Do not turn them into a stash or let config cause a recursive checkout.
    reader
        .write(
            root,
            &[
                "-c",
                "submodule.recurse=false",
                "-c",
                "rebase.autoStash=false",
                "rebase",
                arg,
            ],
        )
        .await
}
