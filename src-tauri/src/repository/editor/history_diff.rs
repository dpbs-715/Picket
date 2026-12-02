use super::{
    EditorLauncher,
    snapshot::{build_diff_args, ensure_safe_repo_path},
};
use crate::{
    i18n::{LanguageKind, repository as copy},
    repository::{
        RepositoryStore, Result,
        history::{
            changes::{GitHistoryObject, read_commit_changes},
            types::OpenGitHistoryDiffRequest,
        },
        runner::GitReader,
        validate_request_id_with_locale,
    },
};
use std::path::Path;

impl RepositoryStore {
    pub async fn open_git_history_diff(
        &self,
        launcher: &EditorLauncher,
        request: &OpenGitHistoryDiffRequest,
    ) -> Result<()> {
        let locale = request.locale;
        validate_request_id_with_locale(&request.request_id, locale)?;
        ensure_safe_repo_path(&request.path)?;
        let root = self
            .worktree_root_for_target(&request.target, locale)
            .await?;
        let reader = self.inner.reader.with_locale(locale);
        let (parents, changes) = read_commit_changes(&reader, &root, &request.oid, locale).await?;
        let change = changes
            .into_iter()
            .find(|change| change.file.path == request.path)
            .ok_or_else(|| copy::history_file_unavailable(locale))?;
        let executable = launcher.resolve_executable_with_locale(request.editor, locale)?;
        let (before, after) = tokio::try_join!(
            historical_snapshot_bytes(&reader, &root, change.before, locale),
            historical_snapshot_bytes(&reader, &root, change.after, locale),
        )?;
        let before_role = parents
            .first()
            .map_or_else(|| "EMPTY".to_owned(), |oid| format!("PARENT-{}", &oid[..8]));
        let after_role = format!("COMMIT-{}", &request.oid[..8]);
        let before_path = change
            .file
            .previous_path
            .as_deref()
            .unwrap_or(&request.path);
        let left = launcher.write_snapshot(&before_role, before_path, &before)?;
        let right = launcher.write_snapshot(&after_role, &request.path, &after)?;
        let args = build_diff_args(request.editor, &left, &right);
        launcher
            .launch(request.editor, &executable, &root, &args, locale)
            .await
    }
}

async fn historical_snapshot_bytes(
    reader: &GitReader,
    root: &Path,
    object: Option<GitHistoryObject>,
    locale: LanguageKind,
) -> Result<Vec<u8>> {
    let Some(object) = object else {
        return Ok(Vec::new());
    };
    if object.gitlink {
        return Ok(format!("Subproject commit {}\n", object.oid).into_bytes());
    }
    let output = reader
        .run(
            root,
            &["--no-replace-objects", "cat-file", "blob", &object.oid],
        )
        .await?;
    if !output.success {
        return Err(copy::history_comparison_unavailable(locale).into());
    }
    Ok(output.bytes)
}
