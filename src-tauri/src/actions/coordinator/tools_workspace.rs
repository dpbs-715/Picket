//! Controlled repository file editing (`edit_repo_file`) and creation (`write_repo_file`)
//! handlers for Custom Actions, plus verified hash hydration across resumed runs.

mod edits;
mod output;

use super::context::{ActionToolContext, Tier2RiskLevel, WriteConfirmation, push_timeline_step};
use crate::{
    actions::{executor::exec_controlled_git, types::ActionSessionStatus},
    i18n,
    pi_runtime::PiToolExecutionResult,
    repository::{
        WorkspaceRevision, ai_context::is_sensitive_local_file, read_tools::validate_safe_repo_path,
    },
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
};
use tempfile::NamedTempFile;

pub(super) const MAX_EDIT_FILE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_EDIT_TEXT_BYTES: usize = 256 * 1024;
const MAX_PREVIEW_CHARS: usize = 1600;

pub(super) fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hasher
        .finalize()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn format_edit_preview(path: &str, original: &str, old_text: &str, new_text: &str) -> String {
    let start_byte = original.find(old_text).unwrap_or(0);
    let start_line = original[..start_byte]
        .bytes()
        .filter(|&b| b == b'\n')
        .count()
        + 1;
    let old_lines: Vec<&str> = old_text.lines().collect();
    let new_lines: Vec<&str> = new_text.lines().collect();
    let end_line = start_line.saturating_add(old_lines.len().saturating_sub(1));

    let mut out = format!("File: {path} (L{start_line}-L{end_line})\n");
    for line in old_lines.iter().take(24) {
        out.push_str("- ");
        out.push_str(line);
        out.push('\n');
    }
    if old_lines.len() > 24 {
        out.push_str(&format!(
            "- … ({} more removed lines)\n",
            old_lines.len() - 24
        ));
    }
    for line in new_lines.iter().take(24) {
        out.push_str("+ ");
        out.push_str(line);
        out.push('\n');
    }
    if new_lines.len() > 24 {
        out.push_str(&format!(
            "+ … ({} more added lines)\n",
            new_lines.len() - 24
        ));
    }
    if out.chars().count() > MAX_PREVIEW_CHARS {
        let head: String = out.chars().take(MAX_PREVIEW_CHARS).collect();
        format!("{head}\n… (preview truncated)")
    } else {
        out.trim_end().to_owned()
    }
}

fn resolve_editable_worktree_file(root: &Path, path: &str) -> Result<std::path::PathBuf, String> {
    let canon_root = fs::canonicalize(root)
        .map_err(|_| "Cannot verify active worktree root directory.".to_owned())?;
    let full = canon_root.join(path);
    let meta =
        fs::symlink_metadata(&full).map_err(|_| format!("File not found in worktree: `{path}`"))?;
    if meta.file_type().is_symlink() {
        return Err(format!(
            "Refused to edit symlink `{path}`; only regular repository files can be edited."
        ));
    }
    if !meta.is_file() {
        return Err(format!("Target path is not a regular file: `{path}`"));
    }
    let parent = full
        .parent()
        .ok_or_else(|| format!("Invalid parent directory for `{path}`"))?;
    let canon_parent = fs::canonicalize(parent)
        .map_err(|_| format!("Cannot verify parent directory for `{path}`"))?;
    if canon_parent != parent {
        return Err(format!(
            "Refused to edit `{path}` through a symlinked parent directory."
        ));
    }
    if meta.len() > MAX_EDIT_FILE_BYTES {
        return Err(format!("File `{path}` exceeds the 4 MB edit safety limit."));
    }
    Ok(full)
}

async fn live_porcelain_status_for_path(root: &Path, path: &str) -> Result<Option<String>, String> {
    let out = exec_controlled_git(
        root,
        &[
            "--literal-pathspecs".into(),
            "status".into(),
            "--porcelain=v1".into(),
            "--untracked-files=all".into(),
            "-z".into(),
            "--".into(),
            path.into(),
        ],
        false,
        true,
    )
    .await?;
    if !out.success {
        return Err(format!(
            "Failed to verify live Git status for `{path}`: {}",
            out.stderr.trim()
        ));
    }
    let entry = out
        .stdout
        .split('\0')
        .find(|segment| !segment.is_empty())
        .map(str::to_owned);
    Ok(entry)
}

async fn workspace_revision(
    ctx: &ActionToolContext,
    path: &str,
) -> Result<WorkspaceRevision, String> {
    let revision = ctx
        .store
        .workspace_revision(&ctx.target, path, ctx.locale)
        .await?;
    if fs::canonicalize(&ctx.root).ok().as_ref() != Some(&revision.root)
        || ctx
            .run_state
            .lock()
            .map_err(|_| "Action run state lock is unavailable")?
            .git_metadata_id
            .as_deref()
            .is_some_and(|id| id != revision.metadata_id)
    {
        return Err("The action worktree changed; no file was written.".into());
    }
    Ok(revision)
}

async fn ensure_same_revision(
    ctx: &ActionToolContext,
    path: &str,
    expected: &WorkspaceRevision,
) -> Result<(), String> {
    if workspace_revision(ctx, path).await? != *expected {
        return Err(i18n::actions::action_workspace_revision_changed(ctx.locale).into());
    }
    Ok(())
}

async fn editable_status(
    ctx: &ActionToolContext,
    path: &str,
    previously_edited: bool,
) -> Result<Option<String>, String> {
    let initial = ctx.live_changes.iter().find(|change| change.path == path);
    if !previously_edited && let Some(change) = initial {
        if !ctx
            .frozen_selections
            .iter()
            .any(|selection| selection.file_id == change.id)
        {
            return Err(format!(
                "Refused to edit `{path}` because it already had unselected local modifications before this action started. Never overwrite unselected user drafts."
            ));
        }
        if matches!(change.range.kind.as_str(), "partial" | "staged") {
            return Err(format!(
                "Refused to edit `{path}` because it is already staged or partially staged. Editing it could diverge from the selected content."
            ));
        }
    }
    let live = live_porcelain_status_for_path(&ctx.root, path).await?;
    if let Some(entry) = &live {
        if entry
            .as_bytes()
            .first()
            .is_some_and(|&b| b != b' ' && b != b'?')
        {
            return Err(format!(
                "Refused to edit `{path}` because it has staged changes."
            ));
        }
        if !previously_edited && initial.is_none() {
            return Err(format!(
                "Refused to edit `{path}` because it has uncommitted local modifications that were not present or selected when the action started."
            ));
        }
    }
    Ok(live)
}

fn write_file_atomically(full: &Path, bytes: &[u8]) -> Result<(), String> {
    let perms = fs::metadata(full)
        .map_err(|err| format!("Cannot read file permissions: {err}"))?
        .permissions();
    let parent = full
        .parent()
        .ok_or_else(|| "Missing parent directory for atomic write".to_owned())?;
    let mut temp = NamedTempFile::new_in(parent)
        .map_err(|err| format!("Cannot create temporary file for atomic edit: {err}"))?;
    temp.write_all(bytes)
        .map_err(|err| format!("Failed writing edited content: {err}"))?;
    temp.as_file()
        .sync_all()
        .map_err(|err| format!("Failed syncing edited file to disk: {err}"))?;
    fs::set_permissions(temp.path(), perms)
        .map_err(|err| format!("Failed preserving file permissions: {err}"))?;
    temp.persist(full)
        .map_err(|err| format!("Failed persisting edited file atomically: {}", err.error))?;
    Ok(())
}

pub(super) async fn handle_edit_repo_file(
    ctx: &ActionToolContext,
    call_id: &str,
    args: &Value,
) -> PiToolExecutionResult {
    let raw_path = args.get("path").and_then(Value::as_str).unwrap_or("");
    let path = match validate_safe_repo_path(raw_path) {
        Ok(clean) => clean,
        Err(err) => return PiToolExecutionResult::error(err),
    };
    if is_sensitive_local_file(&path) {
        return PiToolExecutionResult::error(format!(
            "Refused to edit sensitive local credential/environment file: `{path}`"
        ));
    }
    if ctx.local_keep_paths.contains(&path) {
        return PiToolExecutionResult::error(format!(
            "Refused to edit `{path}` because it is in Local Keep."
        ));
    }

    let edits = match edits::parse_edits(args) {
        Ok(edits) => edits,
        Err(err) => return PiToolExecutionResult::error(err),
    };
    let revision = match workspace_revision(ctx, &path).await {
        Ok(revision) => revision,
        Err(err) => return PiToolExecutionResult::error(err),
    };
    match output::is_ignored(ctx, &path).await {
        Ok(true) => {
            return output::edit_ignored_output(ctx, call_id, &path, &edits, revision).await;
        }
        Ok(false) => {}
        Err(err) => return PiToolExecutionResult::error(err),
    }
    let full = match resolve_editable_worktree_file(&ctx.root, &path) {
        Ok(f) => f,
        Err(err) => return PiToolExecutionResult::error(err),
    };

    let prior_action_hash = ctx
        .run_state
        .lock()
        .ok()
        .and_then(|st| st.action_edited_hashes.get(&path).cloned());

    let initial_status = match editable_status(ctx, &path, prior_action_hash.is_some()).await {
        Ok(status) => status,
        Err(err) => return PiToolExecutionResult::error(err),
    };
    let original_bytes = match fs::read(&full) {
        Ok(bytes) => bytes,
        Err(err) => return PiToolExecutionResult::error(format!("Cannot read `{path}`: {err}")),
    };
    if original_bytes.contains(&0) {
        return PiToolExecutionResult::error(format!("Refused to edit binary file `{path}`."));
    }
    let original_hash = sha256_hex(&original_bytes);
    if let Some(expected_prev) = prior_action_hash.as_deref()
        && expected_prev != original_hash
    {
        return PiToolExecutionResult::error(format!(
            "Refused to edit `{path}` because it was modified externally after an earlier edit in this run."
        ));
    }

    let original_text = match String::from_utf8(original_bytes) {
        Ok(text) => text,
        Err(_) => {
            return PiToolExecutionResult::error(format!("File `{path}` is not valid UTF-8 text."));
        }
    };

    let prepared = match edits::prepare_edits(&original_text, &path, &edits) {
        Ok(prepared) => prepared,
        Err(err) => return PiToolExecutionResult::error(err),
    };
    if let Err(err_result) = ctx
        .confirm_write(
            call_id,
            Tier2RiskLevel::RoutineWrite,
            WriteConfirmation::EditFile(&path),
            "User declined to edit the repository file.",
        )
        .await
    {
        return err_result;
    }

    // Recheck the approved checkout and file before applying the batch.
    if let Err(err) = ensure_same_revision(ctx, &path, &revision).await {
        return PiToolExecutionResult::error(err);
    }
    match editable_status(ctx, &path, prior_action_hash.is_some()).await {
        Ok(status) if status == initial_status => {}
        Ok(_) => {
            return PiToolExecutionResult::error(format!(
                "Git status for `{path}` changed while waiting for confirmation."
            ));
        }
        Err(err) => return PiToolExecutionResult::error(err),
    }
    let full = match resolve_editable_worktree_file(&ctx.root, &path) {
        Ok(full) => full,
        Err(err) => return PiToolExecutionResult::error(err),
    };
    let current_bytes = match fs::read(&full) {
        Ok(bytes) => bytes,
        Err(err) => return PiToolExecutionResult::error(format!("Cannot re-read `{path}`: {err}")),
    };
    if sha256_hex(&current_bytes) != original_hash {
        return PiToolExecutionResult::error(format!(
            "Aborted editing `{path}` because the file changed on disk while waiting for confirmation."
        ));
    }

    let updated_bytes = prepared.content.as_bytes();
    if let Err(err) = write_file_atomically(&full, updated_bytes) {
        return PiToolExecutionResult::error(err);
    }
    let written_hash = sha256_hex(updated_bytes);

    if let Ok(mut st) = ctx.run_state.lock() {
        st.wrote_repo = true;
        st.action_edited_hashes.insert(path.clone(), written_hash);
        st.committed_edited_paths.remove(&path);
        push_timeline_step(
            &mut st.timeline,
            "done",
            i18n::actions::action_edited_file_label(ctx.locale, &path),
        );
    }

    let refreshed_snapshot = ctx
        .store
        .refresh_with_locale(&ctx.target, ctx.locale)
        .await
        .ok();
    (ctx.emit)(ActionSessionStatus::Running, None, None, refreshed_snapshot);
    if let Err(error) = ctx.checkpoint().await {
        return error;
    }

    PiToolExecutionResult::success(
        json!({
            "edited": true,
            "path": path,
            "editCount": edits.len(),
            "preview": prepared.preview,
        })
        .to_string(),
    )
}

fn format_create_preview(path: &str, content: &str) -> String {
    let lines: Vec<&str> = content.lines().collect();
    let mut out = format!("New file: {path} ({} lines)\n", lines.len());
    for line in lines.iter().take(32) {
        out.push_str("+ ");
        out.push_str(line);
        out.push('\n');
    }
    if lines.len() > 32 {
        out.push_str(&format!("+ … ({} more lines)\n", lines.len() - 32));
    }
    if out.chars().count() > MAX_PREVIEW_CHARS {
        let head: String = out.chars().take(MAX_PREVIEW_CHARS).collect();
        format!("{head}\n… (preview truncated)")
    } else {
        out.trim_end().to_owned()
    }
}

fn resolve_creatable_worktree_file(root: &Path, path: &str) -> Result<PathBuf, String> {
    let canon_root = fs::canonicalize(root)
        .map_err(|_| "Cannot verify active worktree root directory.".to_owned())?;
    let rel = Path::new(path);
    let mut components = rel.components().peekable();
    let mut cursor = canon_root.clone();
    while let Some(comp) = components.next() {
        let Component::Normal(seg) = comp else {
            return Err(format!("Invalid repository path: `{path}`"));
        };
        cursor.push(seg);
        let is_last = components.peek().is_none();
        if is_last {
            if fs::symlink_metadata(&cursor).is_ok() {
                return Err(format!(
                    "File `{path}` already exists. Use `edit_repo_file` for targeted edits to existing files."
                ));
            }
            break;
        }
        if let Ok(meta) = fs::symlink_metadata(&cursor) {
            if meta.file_type().is_symlink() {
                return Err(format!(
                    "Refused to create `{path}` through symlinked parent directory."
                ));
            }
            if !meta.is_dir() {
                return Err(format!(
                    "Cannot create `{path}` because a parent path component is not a directory."
                ));
            }
            let canon_dir = fs::canonicalize(&cursor)
                .map_err(|_| format!("Cannot verify parent directory for `{path}`"))?;
            if !canon_dir.starts_with(&canon_root) {
                return Err(format!("Path escapes active worktree boundary: `{path}`"));
            }
        } else {
            break;
        }
    }
    Ok(canon_root.join(rel))
}

fn create_new_file_atomically(full: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = full
        .parent()
        .ok_or_else(|| "Missing parent directory for atomic file creation".to_owned())?;
    fs::create_dir_all(parent)
        .map_err(|err| format!("Failed creating parent directories: {err}"))?;
    let mut temp = NamedTempFile::new_in(parent)
        .map_err(|err| format!("Cannot create temporary file for atomic write: {err}"))?;
    temp.write_all(bytes)
        .map_err(|err| format!("Failed writing new file content: {err}"))?;
    temp.as_file()
        .sync_all()
        .map_err(|err| format!("Failed syncing new file to disk: {err}"))?;
    temp.persist_noclobber(full).map_err(|err| {
        format!(
            "Failed creating file atomically without overwriting existing file: {}",
            err.error
        )
    })?;
    Ok(())
}

pub(super) fn hydrate_verified_edited_hashes(
    root: &Path,
    persisted: &BTreeMap<String, String>,
    local_keep_paths: &HashSet<String>,
) -> HashMap<String, String> {
    let mut verified = HashMap::new();
    for (path, expected_hash) in persisted {
        let Ok(clean) = validate_safe_repo_path(path) else {
            continue;
        };
        if clean != *path || is_sensitive_local_file(&clean) || local_keep_paths.contains(&clean) {
            continue;
        }
        let Ok(full) = resolve_editable_worktree_file(root, &clean) else {
            continue;
        };
        let Ok(bytes) = fs::read(&full) else {
            continue;
        };
        if sha256_hex(&bytes) == *expected_hash {
            verified.insert(clean, expected_hash.clone());
        }
    }
    verified
}

pub(super) async fn handle_write_repo_file(
    ctx: &ActionToolContext,
    call_id: &str,
    args: &Value,
) -> PiToolExecutionResult {
    let raw_path = args.get("path").and_then(Value::as_str).unwrap_or("");
    let path = match validate_safe_repo_path(raw_path) {
        Ok(clean) => clean,
        Err(err) => return PiToolExecutionResult::error(err),
    };
    if is_sensitive_local_file(&path) {
        return PiToolExecutionResult::error(format!(
            "Refused to create sensitive local credential/environment file: `{path}`"
        ));
    }
    if ctx.local_keep_paths.contains(&path) {
        return PiToolExecutionResult::error(format!(
            "Refused to create `{path}` because it is in Local Keep."
        ));
    }

    let Some(content) = args.get("content").and_then(Value::as_str) else {
        return PiToolExecutionResult::error(
            "Missing required `content` string for `write_repo_file`.",
        );
    };
    if content.contains('\0') {
        return PiToolExecutionResult::error("`content` cannot contain NUL bytes.");
    }
    if content.len() > MAX_EDIT_TEXT_BYTES {
        return PiToolExecutionResult::error(
            "New file content exceeds the 256 KB per-file creation limit.",
        );
    }

    let revision = match workspace_revision(ctx, &path).await {
        Ok(revision) => revision,
        Err(err) => return PiToolExecutionResult::error(err),
    };
    if args.get("replaceOutput").and_then(Value::as_bool) == Some(true) {
        return output::replace_ignored_output(ctx, call_id, &path, content, revision).await;
    }
    if let Err(err) = resolve_creatable_worktree_file(&ctx.root, &path) {
        return PiToolExecutionResult::error(err);
    }

    if let Err(err_result) = ctx
        .confirm_write(
            call_id,
            Tier2RiskLevel::RoutineWrite,
            WriteConfirmation::CreateFile(&path),
            "User declined to create the repository file.",
        )
        .await
    {
        return err_result;
    }

    // Recheck the checkout and path after confirmation.
    if let Err(err) = ensure_same_revision(ctx, &path, &revision).await {
        return PiToolExecutionResult::error(err);
    }
    let full = match resolve_creatable_worktree_file(&ctx.root, &path) {
        Ok(f) => f,
        Err(err) => return PiToolExecutionResult::error(err),
    };

    let bytes = content.as_bytes();
    if let Err(err) = create_new_file_atomically(&full, bytes) {
        return PiToolExecutionResult::error(err);
    }
    let written_hash = sha256_hex(bytes);

    if let Ok(mut st) = ctx.run_state.lock() {
        st.wrote_repo = true;
        st.action_edited_hashes.insert(path.clone(), written_hash);
        st.committed_edited_paths.remove(&path);
        push_timeline_step(
            &mut st.timeline,
            "done",
            i18n::actions::action_created_file_label(ctx.locale, &path),
        );
    }

    let refreshed_snapshot = ctx
        .store
        .refresh_with_locale(&ctx.target, ctx.locale)
        .await
        .ok();
    (ctx.emit)(ActionSessionStatus::Running, None, None, refreshed_snapshot);
    if let Err(error) = ctx.checkpoint().await {
        return error;
    }

    PiToolExecutionResult::success(
        json!({
            "created": true,
            "path": path,
            "preview": format_create_preview(&path, content),
        })
        .to_string(),
    )
}
