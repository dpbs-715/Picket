//! Read-only commit history scoped to a registered worktree.

pub(super) mod changes;
mod log;
#[cfg(test)]
mod tests;
pub mod types;

use super::{RepositoryStore, Result, hash, validate_request_id_with_locale};
use crate::i18n::repository as copy;
use log::{exact_commit, list_commits, read_refs, read_tip, revision_for};
use types::{
    GitHistoryContext, GitHistoryDetail, GitHistoryDetailRequest, GitHistoryListRequest,
    GitHistoryPage, OpenGitHistoryRequest,
};

const PAGE_SIZE: usize = 60;
const MAX_QUERY_BYTES: usize = 512;

pub(super) fn is_commit_oid(oid: &str) -> bool {
    matches!(oid.len(), 40 | 64)
        && oid
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

impl RepositoryStore {
    pub async fn git_history_context(
        &self,
        request: OpenGitHistoryRequest,
    ) -> Result<GitHistoryContext> {
        validate_request_id_with_locale(&request.request_id, request.locale)?;
        let (registration, _) = self
            .registered_worktree_root(&request.target, request.locale)
            .await?;
        let worktree_label = registration
            .last_snapshot
            .worktrees
            .iter()
            .find(|tree| tree.worktree_id == request.target.worktree_id)
            .map(|tree| tree.label.clone())
            .ok_or_else(|| copy::repo_not_opened_error(request.locale))?;
        Ok(GitHistoryContext {
            target: request.target,
            repository_name: registration.last_snapshot.repository.name.clone(),
            worktree_label,
            editor: request.editor,
        })
    }

    pub async fn list_git_history(&self, request: GitHistoryListRequest) -> Result<GitHistoryPage> {
        let locale = request.locale;
        validate_request_id_with_locale(&request.request_id, locale)?;
        let query = request.query.trim();
        if query.len() > MAX_QUERY_BYTES || query.contains(['\0', '\n', '\r']) {
            return Err(copy::history_invalid_query(locale).into());
        }
        let root = self
            .worktree_root_for_target(&request.target, locale)
            .await?;
        let reader = self.inner.reader.with_locale(locale);
        let (refs, (head_oid, head_ref)) = tokio::try_join!(
            read_refs(&reader, &root, locale),
            read_tip(&reader, &root, locale),
        )?;
        let tip = revision_for(
            &request.scope,
            &refs,
            head_oid.as_deref(),
            head_ref.as_deref(),
            locale,
        )?;
        // Freeze the query's reference set across pages. We never hand a WebView-supplied
        // revision expression to Git, or append pages from a different ref snapshot.
        let snapshot_id = hash(
            serde_json::to_vec(&(
                &request.target,
                &request.scope,
                query,
                &head_oid,
                &head_ref,
                &refs,
            ))
            .map_err(|_| copy::history_read_failed(locale))?,
        );
        if request.offset != 0 && request.snapshot_id.as_deref() != Some(snapshot_id.as_str()) {
            return Err(copy::history_changed(locale).into());
        }
        let mut commits = match tip {
            Some(tip) => list_commits(&reader, &root, tip, query, request.offset, locale).await?,
            None => Vec::new(),
        };
        let next_offset =
            (commits.len() > PAGE_SIZE).then(|| request.offset.saturating_add(PAGE_SIZE as u32));
        commits.truncate(PAGE_SIZE);
        Ok(GitHistoryPage {
            request_id: request.request_id,
            target: request.target,
            snapshot_id,
            head_oid,
            head_ref,
            refs,
            commits,
            next_offset,
        })
    }

    pub async fn git_history_detail(
        &self,
        request: GitHistoryDetailRequest,
    ) -> Result<GitHistoryDetail> {
        let locale = request.locale;
        validate_request_id_with_locale(&request.request_id, locale)?;
        if !is_commit_oid(&request.oid) {
            return Err(copy::history_commit_unavailable(locale).into());
        }
        let root = self
            .worktree_root_for_target(&request.target, locale)
            .await?;
        let reader = self.inner.reader.with_locale(locale);
        let (mut commit, message) = exact_commit(&reader, &root, &request.oid, locale).await?;
        let (parents, files) =
            changes::read_commit_changes(&reader, &root, &request.oid, locale).await?;
        let comparison_parent = parents.first().cloned();
        commit.parents = parents;
        Ok(GitHistoryDetail {
            request_id: request.request_id,
            target: request.target,
            commit,
            message,
            comparison_parent,
            files: files.into_iter().map(|change| change.file).collect(),
        })
    }
}
