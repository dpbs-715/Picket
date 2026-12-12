//! Branch writes are separate from commit authorization and never stage, stash,
//! reset, force checkout, fetch, or retry a partially completed operation.

mod guards;

use super::*;
use crate::i18n;
use std::collections::{BTreeMap, BTreeSet};

pub(super) fn split_remote_branch(
    short_name: &str,
    remotes: &[String],
) -> Option<(String, String)> {
    if short_name.is_empty() || short_name.ends_with("/HEAD") {
        return None;
    }
    let mut sorted_remotes: Vec<&str> = remotes.iter().map(String::as_str).collect();
    sorted_remotes.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
    for remote in sorted_remotes {
        if let Some(local) = short_name.strip_prefix(&format!("{remote}/"))
            && !local.is_empty()
            && local != "HEAD"
        {
            return Some((remote.to_owned(), local.to_owned()));
        }
    }
    let (remote, local) = short_name.split_once('/')?;
    if remote.is_empty() || local.is_empty() || local == "HEAD" {
        return None;
    }
    Some((remote.to_owned(), local.to_owned()))
}

pub(super) struct BranchState {
    pub status: Vec<u8>,
    pub branch: String,
    pub head: Option<String>,
    // Fresh write scans always retain the complete index. Read-only snapshots
    // project status paths but still bind the token to *all* logical entries.
    pub index: Vec<u8>,
    index_digest: String,
    worktree_digest: String,
    pub working: Vec<(String, String)>,
    pub working_gitlinks: BTreeMap<String, String>,
}

impl BranchState {
    pub(super) fn from_scan(
        status: Vec<u8>,
        parsed: &parse::Status,
        stage: runner::StageSnapshot,
        working: Vec<(String, String)>,
        working_gitlinks: BTreeMap<String, String>,
    ) -> Result<Self> {
        // Both snapshot and write scans build this on the blocking pool. Hash
        // raw porcelain bytes directly, rather than serializing decimal arrays.
        let worktree_digest = serde_json::to_vec(&(hash(&status), &working, &working_gitlinks))
            .map(hash)
            .map_err(|err| err.to_string())?;
        Ok(Self {
            status,
            branch: parsed.branch.clone(),
            head: parsed.head.clone(),
            index: stage.records,
            index_digest: stage.digest,
            worktree_digest,
            working,
            working_gitlinks,
        })
    }

    pub(super) fn working_hash(&self, path: &str) -> Option<&String> {
        // Scan walks its metadata map in path order, with one digest per path.
        self.working
            .binary_search_by(|(name, _)| name.as_str().cmp(path))
            .ok()
            .map(|index| &self.working[index].1)
    }

    pub fn token(&self) -> Result<String> {
        Ok(hash(
            serde_json::to_vec(&(
                "picket-branch-v2",
                &self.worktree_digest,
                &self.index_digest,
            ))
            .map_err(|error| error.to_string())?,
        ))
    }

    pub(super) fn preserves_changes(&self, next: &Self) -> bool {
        self.working == next.working
            && self.working_gitlinks == next.working_gitlinks
            && if self.head == next.head {
                self.index == next.index
            } else {
                // An ordinary cross-commit switch updates clean index entries. The staged
                // entries at paths that had local drafts must still be identical.
                self.dirty_index_entries().eq(next.dirty_index_entries())
            }
    }

    fn dirty_index_entries(&self) -> impl Iterator<Item = &[u8]> {
        let dirty: BTreeSet<_> = self
            .working
            .iter()
            .map(|(path, _)| path.as_bytes())
            .collect();
        self.index.split(|byte| *byte == 0).filter(move |record| {
            record
                .splitn(2, |byte| *byte == b'\t')
                .nth(1)
                .is_some_and(|path| dirty.contains(path))
        })
    }
}

impl RepositoryStore {
    async fn registered_branch_paths(&self, request: &BranchRequest) -> Result<(PathBuf, PathBuf)> {
        let locale = request.locale;
        let registered = self
            .inner
            .repositories
            .lock()
            .map_err(|_| "Repository registry is unavailable")?
            .get(&request.target.repository_id)
            .cloned()
            .ok_or_else(|| i18n::repository::repo_not_opened_error(locale))?;
        if registered.branch_tokens.get(&request.target.worktree_id) != Some(&request.branch_token)
        {
            return Err(i18n::repository::branch_token_stale_error(locale).into());
        }
        let root = registered
            .paths
            .get(&request.target.worktree_id)
            .cloned()
            .ok_or_else(|| i18n::repository::repo_not_opened_error(locale))?;
        if fs::canonicalize(&root).map_err(|_| "Worktree directory is inaccessible")? != root {
            return Err("Worktree path changed; please reopen the directory".into());
        }
        let reader = self.inner.reader.with_locale(locale);
        let common = reader
            .text(
                &root,
                &["rev-parse", "--path-format=absolute", "--git-common-dir"],
            )
            .await?;
        let common =
            fs::canonicalize(common).map_err(|_| "Git common directory is inaccessible")?;
        let toplevel = reader
            .text(&root, &["rev-parse", "--show-toplevel"])
            .await?;
        if identity("repo", &common) != request.target.repository_id
            || fs::canonicalize(toplevel).map_err(|_| "Git working directory is inaccessible")?
                != root
        {
            return Err(i18n::repository::repo_identity_changed_error(locale).into());
        }
        Ok((root, common))
    }

    pub(super) async fn validate_branch_name(&self, root: &Path, branch: &str) -> Result<()> {
        if branch.is_empty()
            || branch.starts_with('-')
            || branch.trim() != branch
            || branch.chars().any(char::is_control)
        {
            return Err("Invalid branch name; enter a valid local Git branch name".into());
        }
        let checked = self
            .inner
            .reader
            .run(root, &["check-ref-format", "--branch", branch])
            .await?;
        if !checked.success || checked.bytes != format!("{branch}\n").as_bytes() {
            return Err(
                "Invalid branch name; check for spaces, special characters, or path syntax".into(),
            );
        }
        Ok(())
    }

    pub async fn change_branch(&self, request: &BranchRequest) -> Result<RepositorySnapshot> {
        let locale = request.locale;
        validate_request_id_with_locale(&request.request_id, locale)?;
        let _repo_lease = self
            .inner
            .write_coordinator
            .try_acquire(
                &request.target.repository_id,
                crate::repo_lock::RepoWriteKind::BranchSwitch,
                locale,
            )
            .map_err(|err| err.message)?;
        if !self
            .inner
            .branch_requests
            .lock()
            .map_err(|_| "Branch request registry is unavailable")?
            .insert(request.request_id.clone())
        {
            return Err(i18n::repository::branch_duplicate_request_error(locale).into());
        }
        let _guard = self
            .repository_gate(&request.target.repository_id)?
            .lock_owned()
            .await;
        let _write_guard = self.track_write();
        let (root, common) = self.registered_branch_paths(request).await?;
        self.ensure_branch_base_write_allowed(&root, locale).await?;
        let before = self
            .branch_state(&root, locale)
            .await
            .map_err(|e| e.to_string())?;
        if before.token()? != request.branch_token {
            return Err(i18n::repository::branch_token_stale_error(locale).into());
        }
        let head = before
            .head
            .as_deref()
            .ok_or_else(|| i18n::repository::branch_unborn_head_error(locale))?;
        let reader = self.inner.reader.with_locale(locale);
        let entries = parse::worktrees(
            &reader
                .bytes(&root, &["worktree", "list", "--porcelain", "-z"])
                .await?,
        )?;
        let (target_branch, checkout_head, switch_args): (String, String, Vec<String>) =
            match request.action {
                BranchAction::SwitchBranch => {
                    self.validate_branch_name(&root, &request.branch).await?;
                    if let Some(entry) = entries.iter().find(|entry| entry.branch == request.branch)
                    {
                        let destination = fs::canonicalize(&entry.path).map_err(|_| {
                            "Worktree occupied by target branch is inaccessible; repair that worktree first"
                        })?;
                        // An occupied branch is a navigation result, never a forced checkout.
                        return self.read_repository_locked(&destination, locale).await;
                    }
                    let oid = reader
                        .text(
                            &root,
                            &[
                                "rev-parse",
                                "--verify",
                                &format!("refs/heads/{}^{{commit}}", request.branch),
                            ],
                        )
                        .await
                        .map_err(
                            |_| "Selected local branch no longer exists; refresh branch list",
                        )?;
                    (
                        request.branch.clone(),
                        oid,
                        vec![
                            "switch".into(),
                            "--no-guess".into(),
                            "--no-overwrite-ignore".into(),
                            request.branch.clone(),
                        ],
                    )
                }
                BranchAction::CheckoutRemoteBranch => {
                    if request.branch.is_empty()
                        || request.branch.starts_with('-')
                        || request.branch.trim() != request.branch
                        || request.branch.chars().any(char::is_control)
                    {
                        return Err(
                            "Invalid remote branch name; select a specific remote branch".into(),
                        );
                    }
                    let remotes = self.list_remotes_unlocked(&root).await?;
                    let (remote_name, local_branch) = split_remote_branch(
                        &request.branch,
                        &remotes,
                    )
                    .filter(|(remote, _)| remotes.contains(remote))
                    .ok_or(
                        "Invalid remote branch name; select a branch from a configured remote",
                    )?;
                    self.validate_branch_name(&root, &local_branch).await?;
                    let remote_ref = format!("refs/remotes/{}", request.branch);
                    if reader
                        .run(&root, &["symbolic-ref", "-q", &remote_ref])
                        .await?
                        .success
                    {
                        return Err(
                            "Cannot check out symbolic remote HEAD directly; select a specific remote branch"
                                .into(),
                        );
                    }
                    let remote_head = reader
                        .text(
                            &root,
                            &["rev-parse", "--verify", &format!("{remote_ref}^{{commit}}")],
                        )
                        .await
                        .map_err(|_| {
                            "Selected remote branch does not exist in local tracking refs; sync or refresh first"
                        })?;
                    if (entries.iter().any(|entry| entry.branch == local_branch)
                        || reader
                            .run(
                                &root,
                                &[
                                    "show-ref",
                                    "--verify",
                                    "--quiet",
                                    &format!("refs/heads/{local_branch}"),
                                ],
                            )
                            .await?
                            .success)
                        && self
                            .branch_upstream_spec(&root, &local_branch)
                            .await?
                            .is_none_or(|upstream| upstream.tracking_ref != remote_ref)
                    {
                        return Err(i18n::repository::remote_checkout_name_in_use(locale).into());
                    }
                    if let Some(entry) = entries.iter().find(|entry| entry.branch == local_branch) {
                        let destination = fs::canonicalize(&entry.path).map_err(|_| {
                            "Worktree occupied by target branch is inaccessible; repair that worktree first"
                        })?;
                        return self.read_repository_locked(&destination, locale).await;
                    }
                    if let Ok(local_head) = reader
                        .text(
                            &root,
                            &[
                                "rev-parse",
                                "--verify",
                                &format!("refs/heads/{local_branch}^{{commit}}"),
                            ],
                        )
                        .await
                    {
                        (
                            local_branch.clone(),
                            local_head,
                            vec![
                                "switch".into(),
                                "--no-guess".into(),
                                "--no-overwrite-ignore".into(),
                                local_branch,
                            ],
                        )
                    } else {
                        let has_remote_fetch = remotes.contains(&remote_name)
                            && reader
                                .run(
                                    &root,
                                    &[
                                        "config",
                                        "--get-all",
                                        &format!("remote.{remote_name}.fetch"),
                                    ],
                                )
                                .await?
                                .success;
                        let mut args = vec![
                            "switch".to_owned(),
                            "--no-guess".to_owned(),
                            "--no-overwrite-ignore".to_owned(),
                        ];
                        if has_remote_fetch {
                            args.push("--track".to_owned());
                        }
                        args.extend(["-c".to_owned(), local_branch.clone(), remote_ref]);
                        (local_branch, remote_head, args)
                    }
                }
            };
        // Recheck after all validation and any slow filesystem inspection.
        self.ensure_branch_base_write_allowed(&root, locale).await?;
        self.ensure_branch_target_write_allowed(
            &root,
            &common,
            head,
            &checkout_head,
            &before,
            locale,
        )
        .await?;
        if self
            .branch_state(&root, locale)
            .await
            .map_err(|e| e.to_string())?
            .token()?
            != request.branch_token
        {
            return Err(i18n::repository::branch_token_stale_error(locale).into());
        }
        let writer = reader.for_checkout(&root).await?;
        let args_ref: Vec<&str> = switch_args.iter().map(String::as_str).collect();
        let output = writer
            .write(&root, &args_ref)
            .await
            .map_err(|error| i18n::repository::branch_switch_failed_error(locale, &error))?;
        if !output.success {
            return Err(i18n::repository::branch_switch_failed_error(
                locale,
                String::from_utf8_lossy(&output.stderr).trim(),
            ));
        }
        let after = self
            .branch_state(&root, locale)
            .await
            .map_err(|e| e.to_string())?;
        if !before.working.is_empty() && !before.preserves_changes(&after) {
            return Err(
                "Staging area or working draft after Git branch operation did not match expectation; stopped without automatic rollback. Refresh and verify in Git / IDE"
                    .into(),
            );
        }
        if after.branch != target_branch || after.head.as_deref() != Some(checkout_head.as_str()) {
            return Err(
                "Branch or HEAD after Git operation did not match expectation; refresh to verify (no automatic retry)"
                    .into(),
            );
        }
        self.read_repository_locked(&root, locale)
            .await
            .map_err(|error| i18n::repository::branch_switched_read_failed_error(locale, &error))
    }
}
