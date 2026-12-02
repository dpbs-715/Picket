use super::{
    PAGE_SIZE, is_commit_oid,
    types::{GitHistoryCommit, GitHistoryRef, GitHistoryRefKind, GitHistoryScope},
};
use crate::{
    i18n::{LanguageKind, repository as copy},
    repository::{Result, runner::GitReader},
};
use std::path::Path;

const REF_FORMAT: &str = "--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)%00%(symref)";
const SUMMARY_FORMAT: &str = "--format=%H%x00%P%x00%an%x00%at%x00%s";
const DETAIL_FORMAT: &str = "--format=%H%x00%P%x00%an%x00%at%x00%s%x00%B";
const LOG_OPTIONS: &[&str] = &[
    "--no-replace-objects",
    "log",
    "-z",
    "--no-patch",
    "--no-show-signature",
    "--no-notes",
    "--no-decorate",
    "--encoding=UTF-8",
    "--topo-order",
];

pub(super) async fn read_refs(
    reader: &GitReader,
    root: &Path,
    locale: LanguageKind,
) -> Result<Vec<GitHistoryRef>> {
    let data = reader
        .text(
            root,
            &[
                "--no-replace-objects",
                "for-each-ref",
                REF_FORMAT,
                "--sort=refname",
                "refs/heads",
                "refs/remotes",
                "refs/tags",
            ],
        )
        .await?;
    let mut refs = Vec::new();
    for line in data.lines() {
        let fields: Vec<_> = line.split('\0').collect();
        let [
            full_name,
            direct_oid,
            direct_kind,
            peeled_oid,
            peeled_kind,
            symref,
        ] = fields.as_slice()
        else {
            return Err(copy::history_read_failed(locale).into());
        };
        if !symref.is_empty() {
            continue;
        }
        let kind_and_name = full_name
            .strip_prefix("refs/heads/")
            .map(|name| (GitHistoryRefKind::Local, name))
            .or_else(|| {
                full_name
                    .strip_prefix("refs/remotes/")
                    .map(|name| (GitHistoryRefKind::Remote, name))
            })
            .or_else(|| {
                full_name
                    .strip_prefix("refs/tags/")
                    .map(|name| (GitHistoryRefKind::Tag, name))
            });
        let Some((kind, name)) = kind_and_name else {
            continue;
        };
        let oid = match (*direct_kind, *peeled_kind) {
            ("commit", _) => direct_oid,
            (_, "commit") => peeled_oid,
            _ => continue,
        };
        if !is_commit_oid(oid) {
            return Err(copy::history_read_failed(locale).into());
        }
        refs.push(GitHistoryRef {
            kind,
            full_name: (*full_name).into(),
            name: name.into(),
            oid: (*oid).into(),
        });
    }
    Ok(refs)
}

pub(super) async fn read_tip(
    reader: &GitReader,
    root: &Path,
    locale: LanguageKind,
) -> Result<(Option<String>, Option<String>)> {
    let (oid, symbolic) = tokio::try_join!(
        reader.run(
            root,
            &[
                "--no-replace-objects",
                "rev-parse",
                "--verify",
                "--quiet",
                "HEAD^{commit}"
            ]
        ),
        reader.run(root, &["symbolic-ref", "--quiet", "HEAD"]),
    )?;
    let head_ref = if symbolic.success {
        Some(
            String::from_utf8(symbolic.bytes)
                .map_err(|_| copy::history_read_failed(locale))?
                .trim_end_matches('\n')
                .to_owned(),
        )
    } else if symbolic.code == Some(1) {
        None
    } else {
        return Err(copy::history_read_failed(locale).into());
    };
    if oid.success {
        let oid = String::from_utf8(oid.bytes).map_err(|_| copy::history_read_failed(locale))?;
        let oid = oid.trim();
        if is_commit_oid(oid) {
            return Ok((Some(oid.into()), head_ref));
        }
    } else if oid.code == Some(1) && head_ref.is_some() {
        return Ok((None, head_ref));
    }
    Err(copy::history_read_failed(locale).into())
}

pub(super) fn revision_for<'a>(
    scope: &GitHistoryScope,
    refs: &'a [GitHistoryRef],
    head_oid: Option<&'a str>,
    head_ref: Option<&str>,
    locale: LanguageKind,
) -> Result<Option<&'a str>> {
    let GitHistoryScope::Branch { name } = scope else {
        return Ok(head_oid);
    };
    if head_ref == Some(name.as_str()) {
        return Ok(head_oid);
    }
    refs.iter()
        .find(|reference| {
            reference.full_name == *name && !matches!(reference.kind, GitHistoryRefKind::Tag)
        })
        .map(|reference| Some(reference.oid.as_str()))
        .ok_or_else(|| copy::history_ref_unavailable(locale).into())
}

pub(super) async fn list_commits(
    reader: &GitReader,
    root: &Path,
    tip: &str,
    query: &str,
    offset: u32,
    locale: LanguageKind,
) -> Result<Vec<GitHistoryCommit>> {
    // An unambiguous, reachable hash takes precedence over message matches.
    let hash =
        if (4..=64).contains(&query.len()) && query.bytes().all(|char| char.is_ascii_hexdigit()) {
            find_hash(reader, root, tip, query).await?
        } else {
            None
        };
    if let Some(oid) = hash {
        return if offset == 0 {
            let output = read_log(
                reader,
                root,
                &["--max-count=1", SUMMARY_FORMAT],
                &format!("{oid}\n"),
                locale,
            )
            .await?;
            parse_commits(&output, locale)
        } else {
            Ok(Vec::new())
        };
    }
    let count = format!("--max-count={}", PAGE_SIZE + 1);
    let skip = format!("--skip={offset}");
    let mut options = vec![SUMMARY_FORMAT, &count, &skip];
    let filter = format!("--grep={query}");
    if !query.is_empty() {
        options.extend(["--fixed-strings", "--regexp-ignore-case", &filter]);
    }
    parse_commits(
        &read_log(reader, root, &options, &format!("{tip}\n"), locale).await?,
        locale,
    )
}

async fn find_hash(
    reader: &GitReader,
    root: &Path,
    tip: &str,
    query: &str,
) -> Result<Option<String>> {
    let query = query.to_ascii_lowercase();
    let output = reader
        .run(
            root,
            &[
                "--no-replace-objects",
                "rev-parse",
                "--verify",
                "--quiet",
                "--end-of-options",
                &format!("{query}^{{commit}}"),
            ],
        )
        .await?;
    if !output.success {
        return Ok(None);
    }
    let text = String::from_utf8_lossy(&output.bytes);
    let oid = text.trim();
    if !is_commit_oid(oid) || !oid.starts_with(&query) {
        return Ok(None);
    }
    let reachable = reader
        .run_with_input(
            root,
            &[
                "--no-replace-objects",
                "rev-list",
                "--max-count=1",
                "--stdin",
                "--",
            ],
            format!("{oid}\n^{tip}\n").as_bytes(),
        )
        .await?;
    Ok((reachable.success && reachable.bytes.is_empty()).then(|| oid.to_owned()))
}

async fn read_log(
    reader: &GitReader,
    root: &Path,
    options: &[&str],
    revisions: &str,
    locale: LanguageKind,
) -> Result<Vec<u8>> {
    let args = [LOG_OPTIONS, options, &["--stdin", "--"]].concat();
    let output = reader
        .run_with_input(root, &args, revisions.as_bytes())
        .await?;
    if !output.success {
        return Err(copy::history_read_failed(locale).into());
    }
    Ok(output.bytes)
}

pub(super) async fn exact_commit(
    reader: &GitReader,
    root: &Path,
    oid: &str,
    locale: LanguageKind,
) -> Result<(GitHistoryCommit, String)> {
    let data = read_log(
        reader,
        root,
        &[DETAIL_FORMAT, "--max-count=1"],
        &format!("{oid}\n"),
        locale,
    )
    .await?;
    let fail = || copy::history_commit_unavailable(locale);
    let fields: Vec<_> = data
        .strip_suffix(&[0])
        .ok_or_else(fail)?
        .split(|byte| *byte == 0)
        .collect();
    if fields.len() != 6 {
        return Err(fail().into());
    }
    let commit = parse_summary(&fields[..5])
        .filter(|commit| commit.oid == oid)
        .ok_or_else(fail)?;
    Ok((commit, display(fields[5], 32_768)))
}

fn parse_commits(data: &[u8], locale: LanguageKind) -> Result<Vec<GitHistoryCommit>> {
    if data.is_empty() {
        return Ok(Vec::new());
    }
    let fail = || copy::history_read_failed(locale);
    let fields: Vec<_> = data
        .strip_suffix(&[0])
        .ok_or_else(fail)?
        .split(|byte| *byte == 0)
        .collect();
    let (groups, remainder) = fields.as_chunks::<5>();
    if !remainder.is_empty() {
        return Err(fail().into());
    }
    groups
        .iter()
        .map(|group| parse_summary(group).ok_or_else(|| fail().into()))
        .collect()
}

fn display(bytes: &[u8], limit: usize) -> String {
    let text = String::from_utf8_lossy(bytes);
    let mut chars = text.chars();
    let mut clipped: String = chars.by_ref().take(limit).collect();
    if chars.next().is_some() {
        clipped.push('…');
    }
    clipped
}

fn parse_summary(fields: &[&[u8]]) -> Option<GitHistoryCommit> {
    let oid = std::str::from_utf8(fields[0]).ok()?;
    let parents = std::str::from_utf8(fields[1]).ok()?.split_whitespace();
    if !is_commit_oid(oid) || !parents.clone().all(is_commit_oid) {
        return None;
    }
    Some(GitHistoryCommit {
        oid: oid.into(),
        parents: parents.map(str::to_owned).collect(),
        author: display(fields[2], 200),
        authored_at: std::str::from_utf8(fields[3]).ok()?.parse().ok()?,
        subject: display(fields[4], 512),
    })
}
