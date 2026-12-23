//! Bounded read-only repository tools exposed to Pi Core over the Rust Tool Bridge
//! (`read_repo_file` and `search_repo`).
//! Strictly enforces registered worktree boundaries, blocks `.git` internals and symlinks
//! escaping the worktree, redacts or blocks local secret/credential files, and caps output size.

mod search;
mod verified;

use super::{RepositoryStore, ai_context::is_sensitive_local_file, parse, types::ReadTarget};
use crate::i18n::LanguageKind;
use serde_json::Value;
use std::{
    collections::HashSet,
    fs,
    io::Read,
    path::{Path, PathBuf},
};

const MAX_READ_LINES: usize = 250;
const MAX_READ_BYTES: usize = 24 * 1024;
const MAX_SOURCE_FILE_BYTES: u64 = 1024 * 1024;

#[derive(Default, Clone, Copy)]
pub(crate) struct ReadToolScope<'a> {
    pub(crate) include_untracked: bool,
    pub(crate) excluded_search_paths: Option<&'a HashSet<String>>,
    pub(crate) local_keep_paths: Option<&'a HashSet<String>>,
}

struct FileRead<'a> {
    path: &'a str,
    start_line: Option<usize>,
    end_line: Option<usize>,
    rev: Option<&'a str>,
}

pub(crate) struct ProjectText {
    pub(crate) text: String,
    pub(crate) local_keep: bool,
}

pub(crate) fn validate_safe_repo_path(raw: &str) -> Result<String, String> {
    if raw.is_empty() {
        return Err("Missing required repository-relative path".into());
    }
    // The tool contract uses Git's slash-separated paths on every OS. Reject drive
    // prefixes even on Unix and alternate data stream syntax on Windows.
    if raw.contains(['\\', '\0'])
        || (raw.as_bytes().get(1) == Some(&b':') && raw.as_bytes()[0].is_ascii_alphabetic())
        || (cfg!(windows) && raw.contains(':'))
    {
        return Err("Use a repository-relative path with `/` separators".into());
    }
    if raw.split('/').any(|part| matches!(part, "" | "." | "..")) {
        return Err("Directory traversal or an empty path component is not allowed".into());
    }
    parse::relative(raw)?;
    if raw.split('/').any(|part| part.eq_ignore_ascii_case(".git")) {
        return Err("Reading internal `.git` files is not allowed".into());
    }
    Ok(raw.to_owned())
}

pub(crate) fn protected_read_path(path: &str) -> bool {
    is_sensitive_local_file(path)
        || Path::new(path).components().any(|part| {
            [".git", ".picket", ".ssh", ".gnupg", ".aws"]
                .iter()
                .any(|directory| part.as_os_str().eq_ignore_ascii_case(directory))
        })
}

fn resolve_readable_file(root: &Path, path: &str) -> Result<PathBuf, String> {
    let path = validate_safe_repo_path(path)?;
    if protected_read_path(&path) {
        return Err(format!(
            "Refused to read sensitive local credential/environment file: {path}"
        ));
    }
    let resolved = fs::canonicalize(root.join(&path))
        .map_err(|_| format!("File not found in worktree: {path}"))?;
    let relative = resolved
        .strip_prefix(root)
        .map_err(|_| format!("Path escapes worktree boundary: {path}"))?;
    // Check the resolved target as well; a harmless-looking link must not expose
    // Git internals or a credential file in the same project.
    if relative.to_str().is_none_or(protected_read_path) {
        return Err(format!("Refused to read a protected target: {path}"));
    }
    Ok(resolved)
}

pub(crate) fn read_project_text(root: &Path, path: &str) -> Result<String, String> {
    read_project_text_with_local_keep(root, path, None).map(|file| file.text)
}

pub(crate) fn read_project_text_with_local_keep(
    root: &Path,
    path: &str,
    local_keep_paths: Option<&HashSet<String>>,
) -> Result<ProjectText, String> {
    let full = resolve_readable_file(root, path)?;
    let relative_path = full
        .strip_prefix(root)
        .map_err(|_| format!("Path escapes worktree boundary: {path}"))?;
    let file = verified::VerifiedWorktree::open(root)
        .and_then(|worktree| worktree.regular_file(relative_path))
        .map_err(|err| format!("Cannot open verified project file `{path}`: {err}"))?
        .ok_or_else(|| format!("Target path is not a regular file: {path}"))?;
    let metadata = file
        .metadata()
        .map_err(|err| format!("Cannot read file metadata for `{path}`: {err}"))?;
    let local_keep = local_keep_paths.is_some_and(|paths| {
        paths.contains(path)
            || full
                .strip_prefix(root)
                .ok()
                .and_then(Path::to_str)
                .is_some_and(|relative| {
                    paths.contains(relative)
                        || (cfg!(windows) && paths.contains(&relative.replace('\\', "/")))
                })
    });
    let too_large = || format!("File `{path}` exceeds the 1 MB read limit");
    if metadata.len() > MAX_SOURCE_FILE_BYTES {
        return Err(too_large());
    }
    let mut bytes = Vec::new();
    file.take(MAX_SOURCE_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| format!("Cannot read file: {path}"))?;
    if bytes.len() as u64 > MAX_SOURCE_FILE_BYTES {
        return Err(too_large());
    }
    if bytes.contains(&0) {
        return Err(format!("Binary file cannot be read as text: {path}"));
    }
    let text =
        String::from_utf8(bytes).map_err(|_| format!("File is not valid UTF-8 text: {path}"))?;
    Ok(ProjectText { text, local_keep })
}

fn validate_safe_git_rev(rev: &str) -> Result<String, String> {
    let trimmed = rev.trim();
    if trimmed.is_empty() || trimmed.len() > 200 {
        return Err("Invalid Git revision".into());
    }
    if trimmed.starts_with('-')
        || trimmed.contains("..")
        || trimmed
            .bytes()
            .any(|b| b <= 0x20 || b == 0x7f || matches!(b, b':' | b'\\' | b'*' | b'?' | b'['))
    {
        return Err(format!("Unsupported Git revision syntax: {trimmed}"));
    }
    Ok(trimmed.to_owned())
}

fn slice_lines_bounded(content: &str, start_line: usize, end_line: usize) -> String {
    let lines: Vec<&str> = content.lines().collect();
    let total = lines.len();
    if total == 0 {
        return "(empty file)".into();
    }
    let start = start_line.max(1);
    if start > total {
        return format!("End of file: requested line {start}, file has {total} lines.");
    }
    let clamped_end = end_line
        .max(start)
        .min(start.saturating_add(MAX_READ_LINES - 1))
        .min(total);
    let mut out = String::new();
    let mut actual_end = start - 1;
    for (offset, line) in lines[start - 1..clamped_end].iter().enumerate() {
        let lineno = start + offset;
        let prefix = format!("{lineno}: ");
        if out.len() + prefix.len() + line.len() < MAX_READ_BYTES {
            out.push_str(&prefix);
            out.push_str(line);
            out.push('\n');
            actual_end = lineno;
        } else {
            if out.is_empty() {
                // Progress past a single long line without exceeding the output budget.
                let suffix = "… [line truncated]\n";
                let cut = line.floor_char_boundary(MAX_READ_BYTES - prefix.len() - suffix.len());
                out = format!("{prefix}{}{suffix}", &line[..cut]);
                actual_end = lineno;
            }
            break;
        }
    }
    let mut header = format!("Lines {start}-{actual_end} of {total}");
    if actual_end < total {
        header.push_str(&format!(". Continue with startLine={}", actual_end + 1));
    }
    format!("{header}\n{out}")
}

impl RepositoryStore {
    async fn read_repo_file(
        &self,
        target: &ReadTarget,
        request: FileRead<'_>,
        local_keep_paths: Option<&HashSet<String>>,
        locale: LanguageKind,
    ) -> Result<String, String> {
        let path = validate_safe_repo_path(request.path)?;
        if protected_read_path(&path) {
            return Err(format!(
                "Refused to read sensitive local credential/environment file: {path}"
            ));
        }

        let (_, root) = self.registered_worktree_root(target, locale).await?;
        let start = request.start_line.unwrap_or(1).max(1);
        let end = request
            .end_line
            .unwrap_or_else(|| start.saturating_add(MAX_READ_LINES - 1))
            .max(start);

        let (source, file) =
            if let Some(raw_rev) = request.rev.map(str::trim).filter(|s| !s.is_empty()) {
                let safe_rev = validate_safe_git_rev(raw_rev)?;
                let reader = self
                    .inner
                    .reader
                    .with_locale(locale)
                    .for_worktree(&root)
                    .await?;
                let spec = format!("{safe_rev}:{path}");
                let output = reader.run(&root, &["show", &spec]).await?;
                if !output.success {
                    return Err(format!("File not found at revision `{safe_rev}`: {path}"));
                }
                if output.bytes.len() as u64 > MAX_SOURCE_FILE_BYTES {
                    return Err(format!(
                        "File `{path}` at `{safe_rev}` exceeds the 1 MB read limit"
                    ));
                }
                if output.bytes.contains(&0) {
                    return Err(format!("Binary file cannot be read as text: {path}"));
                }
                let text = String::from_utf8(output.bytes)
                    .map_err(|_| format!("File is not valid UTF-8 text: {path}"))?;
                let local_keep = local_keep_paths.is_some_and(|paths| paths.contains(&path));
                (
                    format!("{path} (rev {safe_rev})"),
                    ProjectText { text, local_keep },
                )
            } else {
                let file = read_project_text_with_local_keep(&root, &path, local_keep_paths)?;
                (path, file)
            };
        let note = if file.local_keep {
            "Local Keep: true (reference only; write and commit scope unchanged).\n"
        } else {
            ""
        };
        Ok(format!(
            "File: {source}\n{note}{}",
            slice_lines_bounded(&file.text, start, end)
        ))
    }

    pub async fn execute_read_tool(
        &self,
        target: &ReadTarget,
        tool_name: &str,
        args: &Value,
        locale: LanguageKind,
    ) -> Result<String, String> {
        self.execute_read_tool_in_scope(target, tool_name, args, ReadToolScope::default(), locale)
            .await
    }

    pub(crate) async fn execute_read_tool_in_scope(
        &self,
        target: &ReadTarget,
        tool_name: &str,
        args: &Value,
        scope: ReadToolScope<'_>,
        locale: LanguageKind,
    ) -> Result<String, String> {
        match tool_name {
            "read_repo_file" => {
                let path = args
                    .get("path")
                    .and_then(Value::as_str)
                    .ok_or("Missing `path` argument for read_repo_file")?;
                let start_line = args
                    .get("startLine")
                    .and_then(Value::as_u64)
                    .map(|n| n as usize);
                let end_line = args
                    .get("endLine")
                    .and_then(Value::as_u64)
                    .map(|n| n as usize);
                let rev = args.get("rev").and_then(Value::as_str);
                let request = FileRead {
                    path,
                    start_line,
                    end_line,
                    rev,
                };
                self.read_repo_file(target, request, scope.local_keep_paths, locale)
                    .await
            }
            "search_repo" => {
                let request = serde_json::from_value(args.clone())
                    .map_err(|error| format!("Invalid project search request: {error}"))?;
                self.search_repo(target, request, scope, locale).await
            }
            other => Err(format!("Unsupported repository read tool: {other}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    async fn init_temp_repo() -> (tempfile::TempDir, ReadTarget, RepositoryStore) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for args in [
            vec!["init", "-b", "main"],
            vec!["config", "user.name", "Picket Test"],
            vec!["config", "user.email", "test@picket.local"],
        ] {
            assert!(
                Command::new("/usr/bin/git")
                    .current_dir(root)
                    .args(&args)
                    .status()
                    .unwrap()
                    .success()
            );
        }
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(
            root.join("src/auth.ts"),
            "export function verifyToken(token: string) {\n  return token.length > 0;\n}\n",
        )
        .unwrap();
        fs::write(
            root.join("src/caller.ts"),
            "import { verifyToken } from './auth';\nexport const ok = verifyToken('abc');\n",
        )
        .unwrap();
        fs::write(root.join(".env"), "API_SECRET=super-secret-value\n").unwrap();
        for args in [
            vec!["add", "src/auth.ts", "src/caller.ts"],
            vec!["commit", "-m", "feat: initial"],
        ] {
            assert!(
                Command::new("/usr/bin/git")
                    .current_dir(root)
                    .args(&args)
                    .status()
                    .unwrap()
                    .success()
            );
        }
        let store = RepositoryStore::default();
        let snap = store.open(root).await.unwrap();
        let tree = &snap.worktrees[0];
        let target = ReadTarget {
            repository_id: tree.repository_id.clone(),
            worktree_id: tree.worktree_id.clone(),
            session_id: "read-tools-test".into(),
            scope_version: tree.status_version.clone(),
        };
        (dir, target, store)
    }

    #[test]
    fn supplies_the_next_line_without_repeating_eof_or_exceeding_the_byte_budget() {
        let source = format!("{}\nnext\n", "中".repeat(MAX_READ_BYTES));
        let page = slice_lines_bounded(&source, 1, 2);
        assert!(page.contains("Continue with startLine=2"));
        assert!(page.contains("[line truncated]"));
        assert!(page.split_once('\n').unwrap().1.len() <= MAX_READ_BYTES);
        assert_eq!(
            slice_lines_bounded(&source, 2, 4),
            "Lines 2-2 of 2\n2: next\n"
        );
        assert_eq!(
            slice_lines_bounded(&source, 3, 4),
            "End of file: requested line 3, file has 2 lines."
        );
        assert!(validate_safe_repo_path("C:/src/report").is_err());
        assert!(validate_safe_repo_path(r"a\..\b").is_err());
    }

    #[tokio::test]
    async fn searches_non_ignored_drafts_and_returns_structured_paths_and_limits() {
        let (dir, target, store) = init_temp_repo().await;
        let root = dir.path();
        fs::write(root.join(".gitignore"), "*.tmp\n").unwrap();
        fs::write(
            root.join("src/新 测试.ts"),
            "sample needle\nsample needle\n",
        )
        .unwrap();
        fs::write(root.join("src/skip.tmp"), "sample needle\n").unwrap();
        fs::write(root.join("src/.env.local"), "sample needle\n").unwrap();
        fs::create_dir(root.join(".ssh")).unwrap();
        fs::write(root.join(".ssh/config"), "sample needle\n").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(root.join("src/.env.local"), root.join("src/alias.ts")).unwrap();
        let search = |args: Value| {
            let target = &target;
            let store = &store;
            async move {
                let result = store
                    .execute_read_tool_in_scope(
                        target,
                        "search_repo",
                        &args,
                        ReadToolScope {
                            include_untracked: true,
                            ..Default::default()
                        },
                        LanguageKind::En,
                    )
                    .await
                    .unwrap();
                serde_json::from_str::<Value>(&result).unwrap()
            }
        };
        let content = search(
            serde_json::json!({"query": "sample needle", "glob": "src/**/*.ts", "maxResults": 1}),
        )
        .await;
        assert_eq!(
            content["results"],
            serde_json::json!([{"path":"src/新 测试.ts","line":1,"text":"sample needle"}])
        );
        assert_eq!(content["truncated"], true);
        let paths = search(
            serde_json::json!({"query":"SAMPLE needle", "output":"paths", "caseSensitive":false}),
        )
        .await;
        assert_eq!(
            paths["results"],
            serde_json::json!([{"path":"src/新 测试.ts"}])
        );
        assert_eq!(paths["truncated"], false);
        let files =
            search(serde_json::json!({"mode":"files", "glob":"**/新*.ts", "pathPrefix":"src"}))
                .await;
        assert_eq!(
            files["results"],
            serde_json::json!([{"path":"src/新 测试.ts"}])
        );
        let tracked = store
            .execute_read_tool(
                &target,
                "search_repo",
                &serde_json::json!({"query": "sample needle"}),
                LanguageKind::En,
            )
            .await
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&tracked).unwrap(),
            serde_json::json!({"scope":"trackedFiles","truncated":false,"results":[]})
        );
        let protected = HashSet::from(["src/新 测试.ts".to_owned()]);
        let excluded = store
            .execute_read_tool_in_scope(
                &target,
                "search_repo",
                &serde_json::json!({"query": "sample needle"}),
                ReadToolScope {
                    include_untracked: true,
                    excluded_search_paths: Some(&protected),
                    ..Default::default()
                },
                LanguageKind::En,
            )
            .await
            .unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(&excluded).unwrap()["results"],
            serde_json::json!([])
        );
        #[cfg(unix)]
        assert!(
            store
                .execute_read_tool(
                    &target,
                    "read_repo_file",
                    &serde_json::json!({"path":"src/alias.ts"}),
                    LanguageKind::En
                )
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn search_continues_across_verified_batches_that_have_no_matches() {
        let (dir, target, store) = init_temp_repo().await;
        let directory = dir.path().join("batch");
        fs::create_dir(&directory).unwrap();
        for index in 0..200 {
            fs::write(directory.join(format!("{index:03}.txt")), "ordinary file\n").unwrap();
        }
        fs::write(directory.join("last.txt"), "late match\n").unwrap();
        let result = store.execute_read_tool_in_scope(
            &target, "search_repo", &serde_json::json!({"query": "late match", "pathPrefix": "batch", "output": "paths"}),
            ReadToolScope { include_untracked: true, ..Default::default() }, LanguageKind::En,
        ).await.unwrap();
        let result: Value = serde_json::from_str(&result).unwrap();
        assert_eq!(
            result["results"],
            serde_json::json!([{"path":"batch/last.txt"}])
        );
        assert_eq!(result["truncated"], false);
    }

    #[tokio::test]
    async fn search_keeps_non_utf8_matches_and_marks_their_lossy_display() {
        let (dir, target, store) = init_temp_repo().await;
        fs::write(dir.path().join("src/legacy.txt"), b"legacy marker: \xa3\n").unwrap();
        let result = store
            .execute_read_tool_in_scope(
                &target,
                "search_repo",
                &serde_json::json!({"query": "legacy marker"}),
                ReadToolScope {
                    include_untracked: true,
                    ..Default::default()
                },
                LanguageKind::En,
            )
            .await
            .unwrap();
        let result: Value = serde_json::from_str(&result).unwrap();
        assert_eq!(
            result["results"],
            serde_json::json!([{
                "path": "src/legacy.txt", "line": 1, "text": "legacy marker: �", "textLossy": true,
            }])
        );
        assert_eq!(result["truncated"], false);
    }

    #[tokio::test]
    async fn search_supports_glob_alternatives_and_exclusions_without_widening_scope() {
        let (dir, target, store) = init_temp_repo().await;
        let root = dir.path();
        fs::create_dir(root.join("legacy")).unwrap();
        fs::create_dir(root.join("src/nested")).unwrap();
        for path in [
            "src/cart.test.ts",
            "src/nested/cart.spec.ts",
            "legacy/old.ts",
            "src/.env.local",
        ] {
            fs::write(root.join(path), "limit scenario\n").unwrap();
        }
        let search = |args: Value| {
            let target = &target;
            let store = &store;
            async move {
                store
                    .execute_read_tool_in_scope(
                        target,
                        "search_repo",
                        &args,
                        ReadToolScope {
                            include_untracked: true,
                            ..Default::default()
                        },
                        LanguageKind::En,
                    )
                    .await
            }
        };
        let cases = [
            serde_json::json!({"mode": "files", "glob": "**/*{test,spec}*.ts"}),
            serde_json::json!({"query": "limit scenario", "glob": "!legacy/**", "output": "paths"}),
        ];
        for args in cases {
            let result: Value = serde_json::from_str(&search(args).await.unwrap()).unwrap();
            let mut paths = result["results"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|hit| hit["path"].as_str())
                .collect::<Vec<_>>();
            paths.sort_unstable();
            assert_eq!(paths, ["src/cart.test.ts", "src/nested/cart.spec.ts"]);
            assert_eq!(result["truncated"], false);
        }
        let invalid =
            search(serde_json::json!({"mode": "files", "glob": "**/*{test,spec*.ts"})).await;
        assert!(invalid.unwrap_err().contains("Invalid file glob"));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn reads_files_and_searches_while_blocking_secrets_and_traversal() {
        let (_dir, target, store) = init_temp_repo().await;

        let content = store
            .execute_read_tool(
                &target,
                "read_repo_file",
                &serde_json::json!({"path":"src/auth.ts","startLine":1,"endLine":2}),
                LanguageKind::En,
            )
            .await
            .unwrap();
        assert!(content.contains("1: export function verifyToken"));
        assert!(content.contains("Lines 1-2 of 3"));

        let at_head = store
            .execute_read_tool(
                &target,
                "read_repo_file",
                &serde_json::json!({"path":"src/auth.ts","startLine":1,"endLine":3,"rev":"HEAD"}),
                LanguageKind::En,
            )
            .await
            .unwrap();
        assert!(at_head.contains("(rev HEAD)"));

        let search = store
            .execute_read_tool(
                &target,
                "search_repo",
                &serde_json::json!({"query": "verifyToken", "maxResults": 10}),
                LanguageKind::En,
            )
            .await
            .unwrap();
        let result: Value = serde_json::from_str(&search).unwrap();
        let results = result["results"].as_array().unwrap();
        for path in ["src/auth.ts", "src/caller.ts"] {
            assert!(
                results
                    .iter()
                    .any(|hit| hit["path"] == path && hit["line"] == 1)
            );
        }

        assert!(
            store
                .execute_read_tool(
                    &target,
                    "read_repo_file",
                    &serde_json::json!({"path":".env"}),
                    LanguageKind::En
                )
                .await
                .unwrap_err()
                .contains("sensitive")
        );
        assert!(
            store
                .execute_read_tool(
                    &target,
                    "read_repo_file",
                    &serde_json::json!({"path":"../outside.txt"}),
                    LanguageKind::En
                )
                .await
                .is_err()
        );
        assert!(
            store
                .execute_read_tool(
                    &target,
                    "read_repo_file",
                    &serde_json::json!({"path":".git/config"}),
                    LanguageKind::En
                )
                .await
                .is_err()
        );
        assert!(
            store
                .execute_read_tool(
                    &target,
                    "read_repo_file",
                    &serde_json::json!({"path":"src/auth.ts","rev":"--all"}),
                    LanguageKind::En
                )
                .await
                .is_err()
        );
    }
}
