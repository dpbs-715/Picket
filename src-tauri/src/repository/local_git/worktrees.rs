use super::types::{WorktreeBranch, WorktreeParent};
use super::{
    CHECKOUT_HOOKS, LocalGitOutcome, Operation, reject_config, require_success, storage_error,
};
use crate::{
    error::{AppError, AppErrorCode},
    i18n::{
        LanguageKind,
        repository::local_git::{Text, message, worktree_removal_paths},
    },
    repository::{
        RepositoryStore, Result, clone::destination::SelectedDirectory, commit,
        display_with_locale, hash, identity, init::check_init_target, parse, types::ReadTarget,
    },
};
use std::{
    collections::BTreeSet,
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
};

#[derive(Clone)]
pub(super) struct SelectedParent {
    directory: SelectedDirectory,
    repository_id: String,
    worktree_id: String,
    session_id: String,
    metadata_id: String,
}

impl RepositoryStore {
    pub(crate) async fn select_worktree_parent(
        &self,
        target: &ReadTarget,
        path: &Path,
        locale: LanguageKind,
    ) -> std::result::Result<WorktreeParent, AppError> {
        let invalid = |err| AppError::repository(AppErrorCode::RepoInvalidTarget, err);
        let (_, metadata_id) = self
            .worktree_checkout(target, locale)
            .await
            .map_err(invalid)?;
        let directory = SelectedDirectory::capture(path)
            .map_err(|_| invalid(message(locale, Text::ParentChanged).into()))?;
        check_init_target(
            &self.inner.reader.with_locale(locale),
            &directory.path,
            locale,
        )
        .await?;
        let path = display_with_locale(&directory.path, locale).map_err(invalid)?;
        let mut bytes = [0; 16];
        rustls::crypto::ring::default_provider()
            .secure_random
            .fill(&mut bytes)
            .map_err(|_| AppError::internal("Cannot create a worktree destination identity"))?;
        let id = hash(bytes);
        self.inner
            .local_git
            .parents
            .lock()
            .map_err(|_| AppError::internal(storage_error()))?
            .insert(
                id.clone(),
                SelectedParent {
                    directory,
                    repository_id: target.repository_id.clone(),
                    worktree_id: target.worktree_id.clone(),
                    session_id: target.session_id.clone(),
                    metadata_id,
                },
            );
        Ok(WorktreeParent { id, path })
    }
}

impl Operation<'_> {
    pub(super) async fn create_worktree(
        &self,
        branch: &WorktreeBranch,
        parent_id: &str,
        folder: &str,
    ) -> Result<(PathBuf, LocalGitOutcome)> {
        let locale = self.locale();
        let target = &self.request.target;
        let parent = self
            .store
            .inner
            .local_git
            .parents
            .lock()
            .map_err(|_| storage_error())?
            .get(parent_id)
            .cloned()
            .filter(|parent| {
                parent.repository_id == target.repository_id
                    && parent.worktree_id == target.worktree_id
                    && parent.session_id == target.session_id
                    && self.registered.metadata_id_for(&target.worktree_id)
                        == Some(parent.metadata_id.as_str())
            })
            .ok_or_else(|| message(locale, Text::ParentChanged))?;
        if folder.is_empty()
            || folder.len() > 255
            || folder.trim() != folder
            || folder.contains(['/', '\\', ':'])
            || folder.chars().any(char::is_control)
            || matches!(folder, "." | "..")
            || folder.eq_ignore_ascii_case(".git")
        {
            return Err(message(locale, Text::FolderInvalid).into());
        }
        let destination = parent.directory.path.join(folder);
        let (name, head, new_branch) = self.worktree_branch(branch).await?;
        // A newly created checkout can activate different conditional configuration. Do not
        // check out until that configuration can be supported without running user helpers.
        reject_config(
            &self.reader,
            &self.root,
            r"^(includeif\..*\.path|core\.hookspath|extensions\.worktreeconfig)$",
            locale,
            Text::CheckoutConfiguration,
        )
        .await?;
        if commit::is_sparse_checkout_enabled(&self.reader, &self.root, locale).await? {
            return Err(message(locale, Text::CheckoutConfiguration).into());
        }
        self.store
            .ensure_git_hooks_allowed(&self.reader, &self.root, head, CHECKOUT_HOOKS, locale)
            .await?;
        let tree = self
            .reader
            .bytes(&self.root, &["ls-tree", "-r", "--full-tree", "-z", head])
            .await?;
        let mut paths = BTreeSet::new();
        for entry in tree
            .split(|byte| *byte == 0)
            .filter(|entry| !entry.is_empty())
        {
            let entry = parse::utf8_with_locale(entry, locale)?;
            let (metadata, path) = entry.split_once('\t').ok_or("Missing path in Git tree")?;
            if metadata.starts_with("160000 ") {
                return Err(message(locale, Text::CheckoutConfiguration).into());
            }
            parse::relative(path)?;
            paths.insert(path.to_owned());
        }
        self.store
            .ensure_checkout_filters_allowed(&self.root, head, &paths, locale)
            .await?;
        let writer = self.reader.for_checkout(&self.root).await?;
        self.recheck().await?;
        self.worktree_branch(branch).await?;
        if !parent.directory.is_current() {
            return Err(message(locale, Text::ParentChanged).into());
        }
        check_init_target(&self.reader, &parent.directory.path, locale)
            .await
            .map_err(|err| err.message)?;
        if !parent.directory.is_current() {
            return Err(message(locale, Text::ParentChanged).into());
        }
        // Reserve a new empty directory. Never reuse an existing empty or occupied folder.
        fs::create_dir(&destination).map_err(|_| message(locale, Text::DestinationExists))?;
        if !parent.directory.is_current()
            || fs::symlink_metadata(&destination).is_ok_and(|meta| !meta.is_dir())
            || fs::read_dir(&destination)
                .map_err(|_| message(locale, Text::DestinationExists))?
                .next()
                .is_some()
        {
            return Err(message(locale, Text::DestinationExists).into());
        }
        let path = display_with_locale(&destination, locale)?;
        let mut args = vec![
            "-c",
            "submodule.recurse=false",
            "worktree",
            "add",
            "--no-guess-remote",
        ];
        if new_branch {
            args.extend(["--no-track", "-b", name]);
        }
        args.extend(["--", &path, if new_branch { head } else { name }]);
        require_success(writer.write(&self.root, &args).await?, locale)?;
        let root =
            fs::canonicalize(&destination).map_err(|_| message(locale, Text::ReadBackFailed))?;
        let created = self
            .store
            .branch_state(&root, locale)
            .await
            .map_err(|err| err.to_string())?;
        if self.store.checkout_metadata(&root, locale).await?.common != self.registered.common_dir
            || created.branch != name
            || created.head.as_deref() != Some(head)
            || !created.working.is_empty()
        {
            return Err(message(locale, Text::ReadBackFailed).into());
        }
        Ok((root, LocalGitOutcome::Completed))
    }

    async fn worktree_branch<'a>(
        &'a self,
        branch: &'a WorktreeBranch,
    ) -> Result<(&'a str, &'a str, bool)> {
        match branch {
            WorktreeBranch::Existing { tip } => {
                self.verify_tip(tip).await?;
                self.require_unoccupied(&tip.name).await?;
                Ok((&tip.name, &tip.head, false))
            }
            WorktreeBranch::New { name, start } => {
                self.store.validate_branch_name(&self.root, name).await?;
                self.require_unoccupied(name).await?;
                if self
                    .reader
                    .run(
                        &self.root,
                        &[
                            "show-ref",
                            "--verify",
                            "--quiet",
                            &format!("refs/heads/{name}"),
                        ],
                    )
                    .await?
                    .code
                    != Some(1)
                {
                    return Err(message(self.locale(), Text::BranchMoved).into());
                }
                Ok((name, self.start_head(start).await?, true))
            }
        }
    }

    pub(super) async fn remove_worktree(
        &self,
        id: &str,
        token: &str,
        metadata_id: &str,
    ) -> Result<(PathBuf, LocalGitOutcome)> {
        let locale = self.locale();
        let unavailable = || message(locale, Text::WorktreeUnavailable);
        let dirty = || message(locale, Text::WorktreeNotClean);
        let path = self.registered.paths.get(id).ok_or_else(unavailable)?;
        if self.registered.metadata_id_for(id) != Some(metadata_id) {
            return Err(crate::i18n::repository::repo_identity_changed_error(locale).into());
        }
        if self.registered.branch_tokens.get(id).map(String::as_str) != Some(token) {
            return Err(crate::i18n::repository::branch_token_stale_error(locale).into());
        }
        let target = ReadTarget {
            worktree_id: id.into(),
            ..self.request.target.clone()
        };
        self.store.registered_worktree_root(&target, locale).await?;
        let entries = self.worktrees().await?;
        let (index, entry) = entries
            .iter()
            .enumerate()
            .find(|(_, entry)| {
                !entry.bare && fs::canonicalize(&entry.path).is_ok_and(|root| &root == path)
            })
            .ok_or_else(unavailable)?;
        if index == 0 {
            return Err(message(locale, Text::WorktreePrimary).into());
        }
        if entry.locked {
            return Err(message(locale, Text::WorktreeLocked).into());
        }
        let head = entry
            .head
            .as_deref()
            .filter(|_| entry.branch != "(detached)")
            .ok_or_else(unavailable)?;
        self.verify_tip(&super::types::BranchTip {
            name: entry.branch.clone(),
            head: head.into(),
        })
        .await?;
        let fallback = if path != &self.root {
            self.root.clone()
        } else {
            entries
                .iter()
                .filter(|entry| !entry.bare)
                .filter_map(|entry| fs::canonicalize(&entry.path).ok())
                .find(|root| {
                    root != path && self.registered.paths.contains_key(&identity("wt", root))
                })
                .ok_or_else(unavailable)?
        };
        let fallback_target = ReadTarget {
            worktree_id: identity("wt", &fallback),
            ..self.request.target.clone()
        };
        self.store
            .registered_worktree_root(&fallback_target, locale)
            .await?;
        self.store
            .ensure_branch_base_write_allowed(path, locale)
            .await?;
        self.store
            .ensure_git_hooks_allowed(&self.reader, &fallback, head, super::REF_HOOKS, locale)
            .await?;
        if commit::is_sparse_checkout_enabled(&self.reader, path, locale).await?
            || !commit::hidden_index_flag_paths(&self.reader, path, locale)
                .await?
                .is_empty()
        {
            return Err(dirty().into());
        }
        self.recheck().await?;
        self.store.registered_worktree_root(&target, locale).await?;
        let current = self
            .store
            .branch_state(path, locale)
            .await
            .map_err(|err| err.to_string())?;
        if current.token()? != token
            || current.branch != entry.branch
            || current.head.as_deref() != Some(head)
        {
            return Err(crate::i18n::repository::branch_token_stale_error(locale).into());
        }
        let reader = self.reader.for_worktree(path).await?;
        let mut status_args = parse::WORKTREE_STATUS_ARGS.to_vec();
        status_args.push("--ignored=matching");
        let status = reader.bytes(path, &status_args).await?;
        let normal = parse::status_with_locale(&status, locale)?;
        let ignored: Vec<_> = status
            .split(|byte| *byte == 0)
            .filter_map(|record| record.strip_prefix(b"! "))
            .collect();
        let gitlinks = commit::gitlink_entries_from_stage(&current.index)?;
        if !normal.entries.is_empty()
            || !ignored.is_empty()
            || !current.working.is_empty()
            || !gitlinks.is_empty()
        {
            let ignored = ignored
                .into_iter()
                .filter_map(|path| std::str::from_utf8(path).ok());
            let paths = normal
                .entries
                .iter()
                .map(|entry| entry.path.as_str())
                .chain(ignored)
                .chain(gitlinks.keys().map(String::as_str))
                .filter(|path| !path.is_empty())
                .take(4)
                .map(|path| {
                    path.chars()
                        .take(240)
                        .flat_map(char::escape_debug)
                        .collect()
                })
                .collect::<Vec<_>>();
            return Err(worktree_removal_paths(locale, &paths));
        }
        let path_str = display_with_locale(path, locale)?;
        require_success(
            reader
                .write(&fallback, &["worktree", "remove", "--", &path_str])
                .await?,
            locale,
        )?;
        if !matches!(fs::symlink_metadata(path), Err(err) if err.kind() == ErrorKind::NotFound) {
            return Err(message(locale, Text::ReadBackFailed).into());
        }
        Ok((fallback, LocalGitOutcome::Completed))
    }
}
