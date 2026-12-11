//! Search only the regular project files Git lists; use the bundled ripgrep for content matching.

use super::{
    ReadToolScope, protected_read_path, validate_safe_repo_path,
    verified::{self, VerifiedWorktree},
};
use crate::{
    command_output::capture_command_output, i18n::LanguageKind, repository::RepositoryStore,
    repository::types::ReadTarget,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use globset::{GlobBuilder, GlobMatcher};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::File,
    future::pending,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::{process::Command, time::Instant};

const MAX_RESULTS: usize = 50;
const MAX_SNIPPET_BYTES: usize = 240;
const MAX_RESULT_BYTES: usize = 24 * 1024;
const MAX_CAPTURE_BYTES: u64 = 256 * 1024;
const SEARCH_TIMEOUT: Duration = Duration::from_secs(10);
// Bound the number of open descriptors even on hosts with a low soft limit.
const MAX_BATCH_FILES: usize = 96;

#[derive(Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum SearchMode {
    #[default]
    Content,
    Files,
}

#[derive(Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum SearchOutput {
    #[default]
    Matches,
    Paths,
}

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct SearchRequest {
    mode: SearchMode,
    query: Option<String>,
    path_prefix: Option<String>,
    glob: Option<String>,
    is_regex: bool,
    case_sensitive: Option<bool>,
    max_results: Option<usize>,
    output: SearchOutput,
}

struct FileFilter {
    matcher: GlobMatcher,
    exclude: bool,
}

impl FileFilter {
    fn compile(raw: &str) -> Result<Self, String> {
        let (pattern, exclude) = raw
            .strip_prefix('!')
            .map_or((raw, false), |value| (value, true));
        if pattern.is_empty()
            || raw.len() > 256
            || pattern.contains(['\\', '\0'])
            || pattern.starts_with('/')
            || (pattern.as_bytes().get(1) == Some(&b':')
                && pattern.as_bytes()[0].is_ascii_alphabetic())
        {
            return Err("Use a repository-relative glob of at most 256 bytes (e.g. `src/**/*.ts` or `!legacy/**`).".into());
        }
        let matcher = GlobBuilder::new(pattern)
            .literal_separator(true)
            .build()
            .map_err(|error| format!("Invalid file glob: {error}"))?
            .compile_matcher();
        Ok(Self { matcher, exclude })
    }

    fn includes(&self, path: &str) -> bool {
        self.matcher.is_match(path) != self.exclude
    }
}

impl SearchRequest {
    fn file_filter(&self) -> Result<Option<FileFilter>, String> {
        if self.mode == SearchMode::Content
            && !self.query.as_deref().is_some_and(|query| {
                !query.trim().is_empty() && query.len() <= 256 && !query.contains('\0')
            })
        {
            return Err(
                "Content search requires a non-empty `query` of at most 256 bytes without NUL."
                    .into(),
            );
        }
        if self.mode == SearchMode::Files && self.query.is_some() {
            return Err("Use `glob`, not `query`, to match file names in files mode.".into());
        }
        self.glob.as_deref().map(FileFilter::compile).transpose()
    }
}

#[derive(Serialize)]
struct SearchHit {
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    line: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    #[serde(rename = "textLossy", skip_serializing_if = "Option::is_none")]
    text_lossy: Option<bool>,
    #[serde(rename = "localKeep", skip_serializing_if = "Option::is_none")]
    local_keep: Option<bool>,
}

#[derive(Serialize)]
struct SearchResult {
    scope: &'static str,
    truncated: bool,
    results: Vec<SearchHit>,
}

fn ripgrep_path() -> Result<PathBuf, String> {
    let extension = std::env::consts::EXE_SUFFIX;
    if cfg!(debug_assertions) {
        return Ok(Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("binaries")
            .join(format!("picket-rg-{}{extension}", env!("PICKET_TARGET"))));
    }
    let app = std::env::current_exe().map_err(|err| format!("Cannot locate Picket: {err}"))?;
    app.parent()
        .map(|directory| directory.join(format!("picket-rg{extension}")))
        .ok_or_else(|| "Cannot locate bundled ripgrep.".into())
}

impl RepositoryStore {
    pub(super) async fn search_repo(
        &self,
        target: &ReadTarget,
        request: SearchRequest,
        scope: ReadToolScope<'_>,
        locale: LanguageKind,
    ) -> Result<String, String> {
        let filter = request.file_filter()?;
        let prefix = request
            .path_prefix
            .as_deref()
            .filter(|prefix| *prefix != ".")
            .map(|prefix| super::validate_safe_repo_path(prefix.trim_end_matches('/')))
            .transpose()?;
        let limit = request.max_results.unwrap_or(30).clamp(1, MAX_RESULTS);
        let (_, root) = self.registered_worktree_root(target, locale).await?;
        let worktree = VerifiedWorktree::open(&root)
            .map_err(|err| format!("Cannot anchor project search: {err}"))?;
        let reader = self
            .inner
            .reader
            .with_locale(locale)
            .for_worktree(&root)
            .await?;
        let mut args = vec!["ls-files", "--cached", "--deduplicate", "-z"];
        if scope.include_untracked {
            args.extend(["--others", "--exclude-standard"]);
        }
        args.extend(["--", prefix.as_deref().unwrap_or(".")]);
        let paths = reader.bytes(&root, &args).await?;
        let mut files = paths
            .split(|byte| *byte == 0)
            .filter_map(|path| std::str::from_utf8(path).ok())
            .filter(|path| {
                !scope
                    .excluded_search_paths
                    .is_some_and(|excluded| excluded.contains(*path))
            })
            .filter(|path| filter.as_ref().is_none_or(|filter| filter.includes(path)))
            .filter(|path| validate_safe_repo_path(path).is_ok() && !protected_read_path(path));
        let mut result = SearchResult {
            scope: if scope.include_untracked {
                "projectFiles"
            } else {
                "trackedFiles"
            },
            truncated: false,
            results: Vec::new(),
        };
        if request.mode == SearchMode::Files {
            for path in files {
                if open_candidate(&worktree, path)?.is_none() {
                    continue;
                }
                if result.results.len() == limit {
                    result.truncated = true;
                    break;
                }
                result.results.push(SearchHit::path_only(path));
            }
        } else {
            let deadline = Instant::now() + SEARCH_TIMEOUT;
            while !result.truncated {
                let mut batch = Vec::new();
                for path in files.by_ref() {
                    if Instant::now() >= deadline {
                        return Err(search_timeout());
                    }
                    if let Some(file) = open_candidate(&worktree, path)? {
                        batch.push((path, file));
                        if batch.len() == MAX_BATCH_FILES {
                            break;
                        }
                    }
                }
                if batch.is_empty() {
                    break;
                }
                let remaining = deadline.saturating_duration_since(Instant::now());
                if remaining.is_zero() {
                    return Err(search_timeout());
                }
                search_batch(&request, &batch, remaining, limit, &mut result).await?;
            }
        }
        if let Some(paths) = scope.local_keep_paths {
            for hit in &mut result.results {
                hit.local_keep = paths.contains(&hit.path).then_some(true);
            }
        }
        loop {
            let encoded = serde_json::to_string(&result).map_err(|err| err.to_string())?;
            if encoded.len() <= MAX_RESULT_BYTES {
                return Ok(encoded);
            }
            result.results.pop();
            result.truncated = true;
        }
    }
}

fn open_candidate(worktree: &VerifiedWorktree, path: &str) -> Result<Option<File>, String> {
    worktree
        .regular_file(Path::new(path))
        .map_err(|err| format!("Cannot open `{path}` for project search: {err}"))
}

fn search_timeout() -> String {
    "Project search timed out. Narrow the path or file pattern and try again.".into()
}

impl SearchHit {
    fn path_only(path: &str) -> Self {
        Self {
            path: path.into(),
            line: None,
            text: None,
            text_lossy: None,
            local_keep: None,
        }
    }
}

async fn search_batch(
    request: &SearchRequest,
    files: &[(&str, File)],
    remaining: Duration,
    limit: usize,
    result: &mut SearchResult,
) -> Result<(), String> {
    let query = request.query.as_deref().unwrap_or_default();
    let mut command = Command::new(ripgrep_path()?);
    command
        .env_clear()
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .args(["--no-config", "--path-separator", "/"]);
    if request.output == SearchOutput::Paths {
        command.args(["--files-with-matches", "--null"]);
    } else {
        command.arg("--json");
    }
    if !request.is_regex {
        command.arg("--fixed-strings");
    }
    if request.case_sensitive == Some(false) {
        command.arg("--ignore-case");
    }
    command.arg(format!("--regexp={query}")).arg("--");
    let descriptor_paths =
        verified::search_inputs(&mut command, files.iter().map(|(_, file)| file))?;
    command.args(&descriptor_paths);
    let inputs: HashMap<_, _> = descriptor_paths
        .iter()
        .map(String::as_str)
        .zip(files.iter().map(|(path, _)| *path))
        .collect();
    let output = capture_command_output(command, None, MAX_CAPTURE_BYTES, remaining, pending())
        .await
        .map_err(|err| format!("Bundled ripgrep search failed: {err}"))?;
    let bytes = output
        .stdout
        .map_err(|err| format!("Cannot read search results: {err}"))?;
    let at_cap = bytes.len() as u64 == MAX_CAPTURE_BYTES;
    if output.status.code() != Some(1) && !output.status.success() && !at_cap {
        let stderr = output.stderr.unwrap_or_default();
        let reason = String::from_utf8_lossy(&stderr);
        return Err(format!(
            "Project search failed: {}",
            reason.chars().take(500).collect::<String>().trim()
        ));
    }
    let paths_only = request.output == SearchOutput::Paths;
    let separator = if paths_only { 0 } else { b'\n' };
    if !at_cap && !bytes.is_empty() && !bytes.ends_with(&[separator]) {
        return Err("Bundled ripgrep returned an incomplete search record.".into());
    }
    for record in complete_records(&bytes, separator) {
        let hit = if paths_only {
            let descriptor =
                std::str::from_utf8(record).map_err(|err| format!("Invalid search path: {err}"))?;
            Some(SearchHit::path_only(input_path(&inputs, descriptor)?))
        } else {
            parse_match(record, &inputs)?
        };
        let Some(hit) = hit else { continue };
        if result.results.len() >= limit {
            result.truncated = true;
            break;
        }
        result.results.push(hit);
    }
    result.truncated |= at_cap;
    Ok(())
}

fn complete_records(bytes: &[u8], separator: u8) -> impl Iterator<Item = &[u8]> {
    // A capped last record may end halfway through a filename or JSON object.
    let end = bytes
        .iter()
        .rposition(|byte| *byte == separator)
        .map_or(0, |i| i + 1);
    bytes[..end]
        .split(move |byte| *byte == separator)
        .filter(|record| !record.is_empty())
}

fn input_path<'a>(inputs: &HashMap<&str, &'a str>, descriptor: &str) -> Result<&'a str, String> {
    inputs
        .get(descriptor)
        .copied()
        .ok_or_else(|| "Bundled ripgrep returned a path outside the verified input list.".into())
}

fn parse_match(bytes: &[u8], inputs: &HashMap<&str, &str>) -> Result<Option<SearchHit>, String> {
    #[derive(Deserialize)]
    struct Descriptor {
        text: String,
    }
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Line {
        Text { text: String },
        Bytes { bytes: String },
    }
    #[derive(Deserialize)]
    struct Match {
        path: Descriptor,
        lines: Line,
        line_number: u64,
    }
    #[derive(Deserialize)]
    #[serde(tag = "type", rename_all = "lowercase")]
    enum Event {
        Match {
            data: Match,
        },
        #[serde(other)]
        Other,
    }
    let event = serde_json::from_slice(bytes)
        .map_err(|err| format!("Invalid bundled ripgrep search record: {err}"))?;
    let Event::Match { data } = event else {
        return Ok(None);
    };
    let (text, text_lossy) = match data.lines {
        Line::Text { text } => (text, None),
        Line::Bytes { bytes } => {
            let raw = STANDARD
                .decode(bytes)
                .map_err(|err| format!("Invalid encoded ripgrep match: {err}"))?;
            (String::from_utf8_lossy(&raw).into_owned(), Some(true))
        }
    };
    let text = text.trim_end_matches(['\r', '\n']);
    let snippet = if text.len() > MAX_SNIPPET_BYTES {
        format!("{}…", &text[..text.floor_char_boundary(MAX_SNIPPET_BYTES)])
    } else {
        text.to_owned()
    };
    Ok(Some(SearchHit {
        path: input_path(inputs, &data.path.text)?.into(),
        line: Some(data.line_number),
        text: Some(snippet),
        text_lossy,
        local_keep: None,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn searches_the_open_file_even_if_the_worktree_path_is_replaced() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().canonicalize().unwrap();
        let path = root.join("sample.txt");
        std::fs::write(&path, "needle in the original file\n").unwrap();
        let verified = VerifiedWorktree::open(&root).unwrap();
        let file = open_candidate(&verified, "sample.txt").unwrap().unwrap();
        std::fs::rename(&path, root.join("old.txt")).unwrap();
        std::fs::write(&path, "different content\n").unwrap();

        let mut result = SearchResult {
            scope: "projectFiles",
            truncated: false,
            results: Vec::new(),
        };
        let request = SearchRequest {
            query: Some("needle".into()),
            ..Default::default()
        };
        search_batch(
            &request,
            &[("sample.txt", file)],
            SEARCH_TIMEOUT,
            10,
            &mut result,
        )
        .await
        .unwrap();
        assert_eq!(result.results.len(), 1);
        assert_eq!(result.results[0].path, "sample.txt");
        assert_eq!(
            result.results[0].text.as_deref(),
            Some("needle in the original file")
        );
    }
}
