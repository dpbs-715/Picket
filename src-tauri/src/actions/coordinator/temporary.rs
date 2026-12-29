//! Host-only receipts for fresh temporary checkouts. A model-supplied path, group checkpoint
//! or previous action is never proof that this run created a verification worktree.
use super::{
    context::{ActionRunState, ActionToolContext, push_timeline_step},
    durability::StepError,
    tools_cli::execute_action_git,
};
use crate::{
    actions::{
        profile::ActionProfileKind,
        session_store::PendingLocalCleanup,
        submit_worktree::{
            BeforeCommand, Owner, RemovalCheck, RemoveSubmitWorktreeResult, TemporaryWorktree,
            parse_worktree_list, remove_verification_tree, run_git_bytes, verification_entry,
        },
    },
    i18n::actions::submit,
    pi_runtime::PiToolExecutionResult,
};
use std::{
    fs,
    os::unix::fs::{DirBuilderExt, MetadataExt},
    path::{Path, PathBuf},
};

pub(super) fn active(ctx: &ActionToolContext) -> bool {
    !ctx.coordinator
        .request_cancelled(&ctx.run_id, &ctx.request_id)
        && ctx.run_state.lock().is_ok_and(|st| st.running())
}

pub(super) fn removal_check<'a>(
    ctx: &'a ActionToolContext,
    promotion: Option<&'a PendingLocalCleanup>,
    evidence: Option<&'a TemporaryWorktree>,
    active: &'a (dyn Fn() -> bool + Sync),
) -> RemovalCheck<'a> {
    RemovalCheck {
        promotion,
        evidence,
        run_id: &ctx.run_id,
        storage_dir: &ctx.storage_dir,
        keep: &ctx.local_keep_paths,
        locale: ctx.locale,
        active,
    }
}

pub(super) fn record_removal(
    ctx: &ActionToolContext,
    state: &mut ActionRunState,
    result: &RemoveSubmitWorktreeResult,
) {
    state.wrote_repo = true;
    state
        .submit_ledger
        .temporary_worktrees
        .remove(Path::new(&result.worktree_path));
    if let Some(dir) = &result.output_backup_dir {
        let note = submit::output_backup(ctx.locale, &dir.to_string_lossy());
        push_timeline_step(&mut state.timeline, "done", note.clone());
        state.local_branch_notes.push(note);
    }
}

pub(super) struct Observation {
    root: PathBuf,
    tree: TemporaryWorktree,
    before: BeforeCommand,
}

/// The command still runs in the original checkout. Only observe a fresh tree explicitly
/// targeted by a discrete absolute path (e.g. a manifest), never every open checkout.
pub(super) async fn before_command(
    ctx: &ActionToolContext,
    args: &[String],
) -> Option<Observation> {
    let trees = {
        let state = ctx.run_state.lock().ok()?;
        if state.reconcile_only || state.submit_ledger.temporary_worktrees.is_empty() {
            return None;
        }
        state.submit_ledger.temporary_worktrees.clone()
    };
    let targets: Vec<_> = args
        .iter()
        .map(Path::new)
        .filter(|p| p.is_absolute())
        .filter_map(|p| p.canonicalize().ok())
        .collect();
    let mut matching = trees.into_iter().filter(|(root, tree)| {
        targets.iter().any(|p| p.starts_with(root)) && tree.matches(root, &ctx.run_id)
    });
    let (root, tree) = matching.next()?;
    if matching.next().is_some() {
        return None;
    }
    let before = tree.before_command(&root).await?;
    Some(Observation { root, tree, before })
}

pub(super) async fn after_command(
    ctx: &ActionToolContext,
    observation: Option<Observation>,
) -> bool {
    let Some(Observation { root, tree, before }) = observation else {
        return false;
    };
    let mut updated = tree.clone();
    updated
        .after_command(&root, before, &ctx.local_keep_paths)
        .await;
    if updated != tree
        && active(ctx)
        && let Ok(mut state) = ctx.run_state.lock()
        && let Some(live) = state.submit_ledger.temporary_worktrees.get_mut(&root)
        && *live == tree
    {
        *live = updated;
        return true;
    }
    false
}

fn temp_path(path: &str) -> Option<PathBuf> {
    let path = Path::new(path);
    if !path.is_absolute()
        || path
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return None;
    }
    // Canonicalize the parent only: /tmp is an alias on macOS, but the leaf cannot be one.
    let name = path.file_name()?;
    let parent = path.parent()?.canonicalize().ok()?;
    [std::env::temp_dir(), PathBuf::from("/tmp")]
        .iter()
        .any(|base| base.canonicalize().is_ok_and(|dir| parent.starts_with(dir)))
        .then(|| parent.join(name))
}

pub(super) async fn verification_request(
    ctx: &ActionToolContext,
    cwd: &Path,
    rest: &[String],
    label: &str,
) -> Option<PiToolExecutionResult> {
    if ctx.profile.kind != ActionProfileKind::CustomAction {
        return None;
    }
    let (op, tail) = rest.split_first()?;
    let adding = op == "add" && tail.first().is_some_and(|s| s == "--detach" || s == "-d");
    if !adding && op != "remove" {
        return None;
    }
    let tail = if adding { &tail[1..] } else { tail };
    let tail = if tail.first().is_some_and(|s| s == "--") {
        &tail[1..]
    } else {
        tail
    };
    let (name, revision) = tail.split_first()?;
    let root = temp_path(name)?;
    let fail = |reason: &str| Some(PiToolExecutionResult::error(reason));
    if cwd != ctx.root {
        return fail("Manage verification checkouts from the original checkout only.");
    }
    if adding {
        if revision.len() > 1 || ctx.run_state.lock().ok()?.reconcile_only {
            return None;
        }
        let rev = revision.first().map_or("HEAD", String::as_str);
        let result = create_verification(ctx, &root, rev, label).await;
        return Some(result.unwrap_or_else(Into::into));
    }
    let tree = {
        let state = ctx.run_state.lock().ok()?;
        let ledger = &state.submit_ledger;
        if ledger
            .groups
            .iter()
            .any(|g| g.worktree_path.as_deref().map(Path::new) == Some(&root))
        {
            return None;
        }
        ledger.temporary_worktrees.get(&root).cloned()
    };
    let Some(tree) = tree else {
        return fail(
            "No verification worktree created by this run matches that temporary path. Keep it in place.",
        );
    };
    if !revision.is_empty()
        || !matches!(tree.owner, Owner::Verification { .. })
        || !tree.matches(&root, &ctx.run_id)
    {
        return fail("Verification checkout identity changed. Keep it in place.");
    }
    let still_active = || {
        active(ctx)
            && ctx
                .run_state
                .lock()
                .is_ok_and(|st| st.submit_ledger.temporary_worktrees.get(&root) == Some(&tree))
    };
    let check = removal_check(ctx, None, Some(&tree), &still_active);
    let result = match remove_verification_tree(&ctx.root, &root, &check).await {
        Ok(result) => result,
        Err(reason) => return fail(&reason),
    };
    if let Ok(mut state) = ctx.run_state.lock() {
        push_timeline_step(&mut state.timeline, "done", label.to_owned());
        record_removal(ctx, &mut state, &result);
    }
    if let Err(error) = ctx.checkpoint().await {
        return Some(error);
    }
    Some(PiToolExecutionResult::success(
        serde_json::json!(result).to_string(),
    ))
}

async fn create_verification(
    ctx: &ActionToolContext,
    root: &Path,
    revision: &str,
    label: &str,
) -> Result<PiToolExecutionResult, StepError> {
    let (ok, sha, _) = run_git_bytes(
        &ctx.root,
        &[
            "rev-parse",
            "--verify",
            "--end-of-options",
            &format!("{revision}^{{commit}}"),
        ],
        false,
        true,
    )
    .await?;
    let head = String::from_utf8_lossy(&sha).trim().to_owned();
    if !ok || !crate::actions::policy::is_40_hex_sha(&head) || !active(ctx) {
        return Err(StepError::Failed(
            "Cannot verify the requested baseline commit.".into(),
        ));
    }
    if root.starts_with(&ctx.storage_dir)
        || parse_worktree_list(&ctx.root, &[])
            .await?
            .iter()
            .any(|entry| root.starts_with(&entry.path))
    {
        return Err(StepError::Failed(
            "Choose a temporary path outside existing worktrees and Picket storage.".into(),
        ));
    }
    // Reserve an absent leaf atomically. Git itself also accepts pre-existing empty folders,
    // which would not prove ownership. Pin the resolved path and commit, not mutable aliases.
    fs::DirBuilder::new()
        .mode(0o700)
        .create(root)
        .map_err(|e| {
            StepError::Failed(format!(
                "Cannot reserve a fresh verification directory: {e}"
            ))
        })?;
    let directory = fs::symlink_metadata(root).map_err(|e| e.to_string())?;
    let same_dir = || {
        root.symlink_metadata()
            .is_ok_and(|m| m.is_dir() && m.dev() == directory.dev() && m.ino() == directory.ino())
    };
    let args = [
        "worktree".into(),
        "add".into(),
        "--detach".into(),
        "--".into(),
        root.to_string_lossy().into_owned(),
        head.clone(),
    ];
    let output = execute_action_git(ctx, &ctx.root, &args, false, label.into()).await?;
    if !output.success {
        if same_dir() {
            let _ = fs::remove_dir(root);
        }
        return Ok(ctx.outputs().cli_result(&output, &serde_json::Value::Null));
    }
    verification_entry(&ctx.root, root, &head).await?;
    let Some(receipt) = TemporaryWorktree::created(
        root,
        &ctx.run_id,
        Owner::Verification { head: head.clone() },
    )
    .filter(|_| same_dir() && active(ctx)) else {
        return Err(StepError::Failed("Git created a worktree but its identity could not be verified. Keep it and inspect the worktree list.".into()));
    };
    ctx.run_state
        .lock()
        .map_err(|_| StepError::Checkpoint("Action state unavailable".into()))?
        .submit_ledger
        .temporary_worktrees
        .insert(root.to_owned(), receipt);
    ctx.save_checkpoint().await?;
    Ok(PiToolExecutionResult::success(
        serde_json::json!({"verificationWorktree": root, "head":head}).to_string(),
    ))
}
