//! Local cleanup after a verified promotion. Live requests and explicit recovery
//! share branch checks; removing a worktree never proves its branch was deleted.
use super::{
    context::{ActionToolContext, push_timeline_step},
    durability::StepError,
    tools_finalize_submit::verify_live_target,
    tools_submit::WorktreeRemoval,
};
use crate::{
    actions::{
        cli_env::redact_sensitive_cli_output,
        session_store::{PendingLocalCleanup, SubmitGroupCheckpoint, SubmitSessionLedger},
        submit_worktree::{
            isolated_submit_dir, local_branch_tip, run_git_bytes, try_safe_delete_local_branch,
        },
        types::{ActionPhase, StoredActionSession},
    },
    i18n::actions::{self as copy, submit},
};
use std::{collections::BTreeMap, path::Path};

fn unavailable(ctx: &ActionToolContext) -> StepError {
    StepError::Failed(copy::submit_cleanup_unavailable(ctx.locale).into())
}

impl PendingLocalCleanup {
    fn matches(
        &self,
        run_id: &str,
        ledger: &SubmitSessionLedger,
        group: &SubmitGroupCheckpoint,
    ) -> bool {
        self.run_id == run_id
            && group.branch.as_ref() == Some(&self.branch)
            && group.verified_head_sha.as_ref() == Some(&self.head)
            && group.worktree_path.as_ref() == Some(&self.worktree_path)
            && group.remote.as_ref() == Some(&self.remote)
            && group.issue_closed
            && group.pr_state.as_deref() == Some("merged")
            && ledger.promotion.as_ref().is_some_and(|p| {
                p.source_branch == self.source
                    && p.target_branch == self.target
                    && p.pr_state.as_deref() == Some("merged")
            })
    }
}

/// Called only after live ancestry checks and confirmation of every remote deletion.
/// Legacy groups without host commit receipts keep the strict clean-only path.
pub(super) async fn record_promoted_groups(
    ctx: &ActionToolContext,
    verified: &SubmitSessionLedger,
) -> Result<(), StepError> {
    let promotion = verified
        .promotion
        .as_ref()
        .ok_or_else(|| unavailable(ctx))?;
    let dir = isolated_submit_dir(&ctx.storage_dir, &ctx.target.repository_id);
    let Ok(dir) = dir.canonicalize() else {
        return Ok(());
    };
    let mut pending = BTreeMap::new();
    {
        let mut state = ctx.run_state.lock().map_err(|_| unavailable(ctx))?;
        if !state.running()
            || state.submit_ledger.groups != verified.groups
            || state.submit_ledger.promotion != verified.promotion
        {
            return Err(unavailable(ctx));
        }
        for group in verified.groups.iter().filter(|g| !g.worktree_removed) {
            let (Some(branch), Some(head), Some(path), Some(remote)) = (
                &group.branch,
                &group.verified_head_sha,
                &group.worktree_path,
                &group.remote,
            ) else {
                return Err(unavailable(ctx));
            };
            if Path::new(path).parent() != Some(&dir)
                || group.preflight_snapshots.is_empty()
                || !group.has_complete_receipts()
                || !state
                    .commits
                    .iter()
                    .any(|c| &c.branch == branch && &c.oid == head)
            {
                return Ok(());
            }
            pending.insert(
                group.group_id.clone(),
                PendingLocalCleanup {
                    run_id: ctx.run_id.clone(),
                    branch: branch.clone(),
                    head: head.clone(),
                    worktree_path: path.clone(),
                    remote: remote.clone(),
                    source: promotion.source_branch.clone(),
                    target: promotion.target_branch.clone(),
                    delete_branch: None,
                    branch_blocker: None,
                    worktree_blocker: None,
                },
            );
        }
        if pending.is_empty() {
            return Ok(());
        }
        state.submit_ledger.pending_local_cleanup = pending;
    }
    ctx.save_checkpoint().await
}

pub(super) async fn prepare_removal(
    ctx: &ActionToolContext,
    ledger: &SubmitSessionLedger,
    group: &SubmitGroupCheckpoint,
    request: &WorktreeRemoval<'_>,
) -> Result<Option<PendingLocalCleanup>, StepError> {
    let Some(mut pending) = ledger.pending_local_cleanup.get(&group.group_id).cloned() else {
        return Ok(None);
    };
    if !pending.matches(&ctx.run_id, ledger, group)
        || !ledger.groups.contains(group)
        || request.group_id.is_some_and(|id| id != group.group_id)
        || request
            .expected_head_sha
            .is_some_and(|sha| sha != pending.head)
        || request
            .worktree_path
            .is_some_and(|path| path != pending.worktree_path)
        || group.worktree_removed
            && Path::new(&pending.worktree_path)
                .try_exists()
                .unwrap_or(true)
        || ctx
            .coordinator
            .request_cancelled(&ctx.run_id, &ctx.request_id)
    {
        return Err(unavailable(ctx));
    }
    if group.worktree_removed && !request.delete_local_branch && pending.delete_branch == Some(true)
    {
        return Err(unavailable(ctx));
    }
    if pending.delete_branch != Some(request.delete_local_branch) {
        pending.delete_branch = Some(request.delete_local_branch);
        pending.branch_blocker = None;
        {
            let mut state = ctx.run_state.lock().map_err(|_| unavailable(ctx))?;
            if !state.running() || &state.submit_ledger != ledger {
                return Err(unavailable(ctx));
            }
            state
                .submit_ledger
                .pending_local_cleanup
                .insert(group.group_id.clone(), pending.clone());
        }
        // A crash between worktree removal and its receipt must not lose branch intent.
        ctx.save_checkpoint().await?;
    }
    Ok(Some(pending))
}

/// Continue only local work. A branch recreated on the remote after deletion is
/// not part of this request, even if its tip happens to be the original commit.
pub(super) async fn verify_remaining_groups(
    ctx: &ActionToolContext,
    ledger: &SubmitSessionLedger,
) -> Result<(), StepError> {
    for (id, pending) in &ledger.pending_local_cleanup {
        let group = ledger
            .groups
            .iter()
            .find(|g| &g.group_id == id)
            .ok_or_else(|| unavailable(ctx))?;
        if !pending.matches(&ctx.run_id, ledger, group) {
            return Err(unavailable(ctx));
        }
        if !group.worktree_removed || pending.delete_branch == Some(true) {
            verify_live_target(ctx, &pending.remote, &pending.target, &pending.head).await?;
        }
    }
    Ok(())
}

/// Only the user's explicit, model-free Continue Cleanup can finish pending work
/// after the live loop. A prior cleanup receipt never grants another fast-forward.
pub(super) async fn resume_updates(ctx: &ActionToolContext) -> Vec<String> {
    ctx.finish_upstream_update().await;
    let ledger = {
        let Ok(state) = ctx.run_state.lock() else {
            return vec![];
        };
        if state.submit_ledger.pending_local_cleanup.is_empty() {
            return vec![];
        }
        state.submit_ledger.clone()
    };
    let mut notes = Vec::new();
    for (id, pending) in &ledger.pending_local_cleanup {
        let Some(group) = ledger.groups.iter().find(|g| &g.group_id == id) else {
            continue;
        };
        if !group.worktree_removed || pending.delete_branch != Some(true) {
            continue;
        }
        // Save the sync result and any preceding deletions before the next write.
        if checkpoint_pending_branches(ctx).await.is_err() {
            if let Ok(mut state) = ctx.run_state.lock() {
                push_timeline_step(
                    &mut state.timeline,
                    "failed",
                    copy::checkpoint_save_failed(ctx.locale).into(),
                );
            }
            break;
        }
        if let Ok(note) = finish_requested_branch(ctx, group, pending).await {
            notes.push(note);
        }
    }
    notes
}

async fn checkpoint_pending_branches(ctx: &ActionToolContext) -> Result<(), String> {
    let mut session = ctx
        .run_state
        .lock()
        .map_err(|_| "Action state is unavailable")?
        .to_stored_session(&ctx.persist_meta());
    session.begin_phase(ActionPhase::SubmitCleanup)?;
    session.message = None;
    session.card = None;
    let mut summary = pending_note(&session).unwrap_or_default();
    super::submit_sync::apply_sync_notice(&mut session, &mut summary);
    session.summary = summary;
    ctx.coordinator
        .persist_session(&ctx.storage_dir, &session)
        .await
}

pub(super) async fn finish_requested_branch(
    ctx: &ActionToolContext,
    group: &SubmitGroupCheckpoint,
    pending: &PendingLocalCleanup,
) -> Result<String, String> {
    let result = finish_branch(ctx, group, pending).await;
    let mut state = ctx
        .run_state
        .lock()
        .map_err(|_| "Action state is unavailable")?;
    if state
        .submit_ledger
        .pending_local_cleanup
        .get(&group.group_id)
        != Some(pending)
    {
        return Err(submit::branch_pending(ctx.locale, &pending.branch));
    }
    match result {
        Ok(()) => {
            state
                .submit_ledger
                .pending_local_cleanup
                .remove(&group.group_id);
            let note = submit::branch_absent(ctx.locale, &pending.branch);
            push_timeline_step(&mut state.timeline, "done", note.clone());
            state.local_branch_notes.push(note.clone());
            Ok(note)
        }
        Err(reason) => {
            let reason = redact_sensitive_cli_output(&reason);
            if let Some(record) = state
                .submit_ledger
                .pending_local_cleanup
                .get_mut(&group.group_id)
            {
                record.branch_blocker = Some(reason.clone());
            }
            push_timeline_step(&mut state.timeline, "failed", reason.clone());
            Err(reason)
        }
    }
}

async fn finish_branch(
    ctx: &ActionToolContext,
    group: &SubmitGroupCheckpoint,
    pending: &PendingLocalCleanup,
) -> Result<(), String> {
    let refused = || submit::branch_pending(ctx.locale, &pending.branch);
    let (root, metadata) = ctx.store.worktree_checkout(&ctx.target, ctx.locale).await?;
    let (resumed, sync) = {
        let state = ctx.run_state.lock().map_err(|_| refused())?;
        if !group.worktree_removed
            || pending.delete_branch != Some(true)
            || root != ctx.root
            || state.git_metadata_id.as_ref() != Some(&metadata)
            || !state.may_finish_update()
            || !pending.matches(&ctx.run_id, &state.submit_ledger, group)
            || !state.submit_ledger.groups.contains(group)
            || state
                .submit_ledger
                .pending_local_cleanup
                .get(&group.group_id)
                != Some(pending)
            || !state
                .commits
                .iter()
                .any(|c| c.branch == pending.branch && c.oid == pending.head)
        {
            return Err(refused());
        }
        (
            state.running_phase == Some(ActionPhase::SubmitCleanup),
            state
                .submit_ledger
                .cleanup
                .as_ref()
                .and_then(|c| c.sync.clone()),
        )
    };
    if Path::new(&pending.worktree_path)
        .try_exists()
        .unwrap_or(true)
    {
        return Err(refused());
    }
    match local_branch_tip(&root, &pending.branch).await? {
        None => return Ok(()),
        Some(tip) if tip != pending.head => {
            return Err(submit::changed_tip(
                ctx.locale,
                &pending.branch,
                &pending.head,
                &tip,
            ));
        }
        Some(_) => {}
    }
    if let Some(reference) = ctx.fast_forward_ref()
        && !run_git_bytes(
            &root,
            &["merge-base", "--is-ancestor", &pending.head, "HEAD"],
            false,
            true,
        )
        .await?
        .0
    {
        return Err(submit::checkout_behind(
            ctx.locale,
            &pending.branch,
            &pending.head,
            &reference,
        ));
    }
    if let Some(sync) = &sync {
        // A failed or uncertain sync cannot trigger automatic deletion. An explicit
        // continuation re-verifies the promotion and the current original branch.
        let original = format!("refs/heads/{}", pending.source);
        if (sync.is_warning() && !resumed)
            || !run_git_bytes(&root, &["symbolic-ref", "-q", "HEAD"], false, true)
                .await
                .is_ok_and(|(ok, out, _)| {
                    ok && out.strip_suffix(b"\n") == Some(original.as_bytes())
                })
            || !run_git_bytes(
                &root,
                &["merge-base", "--is-ancestor", &pending.head, &original],
                false,
                true,
            )
            .await?
            .0
        {
            return Err(refused());
        }
    }
    if ctx
        .coordinator
        .request_cancelled(&ctx.run_id, &ctx.request_id)
        || !ctx.run_state.lock().is_ok_and(|state| {
            state.may_finish_update()
                && state
                    .submit_ledger
                    .pending_local_cleanup
                    .get(&group.group_id)
                    == Some(pending)
                && state.submit_ledger.groups.contains(group)
        })
    {
        return Err(refused());
    }
    let (_, note) = try_safe_delete_local_branch(
        &root,
        group,
        Some(&pending.head),
        sync.is_none().then_some(pending),
    )
    .await;
    note.map_or(Ok(()), Err)
}

pub(super) fn pending_note(session: &StoredActionSession) -> Option<String> {
    let ledger = &session.submit_ledger;
    let mut reasons = Vec::new();
    for (id, pending) in &ledger.pending_local_cleanup {
        if ledger
            .groups
            .iter()
            .any(|g| &g.group_id == id && g.worktree_removed)
        {
            if pending.delete_branch == Some(true) {
                reasons.push(
                    pending
                        .branch_blocker
                        .clone()
                        .unwrap_or_else(|| submit::branch_pending(session.locale, &pending.branch)),
                );
            }
        } else {
            reasons.push(
                pending
                    .worktree_blocker
                    .clone()
                    .unwrap_or_else(|| submit::worktree_pending(session.locale, &pending.branch)),
            );
        }
    }
    (!reasons.is_empty()).then(|| reasons.join("\n"))
}
