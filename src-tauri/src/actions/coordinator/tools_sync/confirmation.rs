//! A conversation authorizes inspection, not a Git write. Only a tool request
//! for a real operation can open this confirmation. Never parse the chat reply.
use super::{ActionToolContext, BoundRemotePush};
use crate::{actions::types::*, i18n, repository::types::Remote};

#[derive(PartialEq, Eq)]
struct PullTarget {
    branch: String,
    upstream: String,
    checkout: String,
}

async fn current_target(ctx: &ActionToolContext) -> Result<PullTarget, String> {
    let changed = i18n::repository::remote_rebase_scope_changed_error(ctx.locale);
    let snapshot = ctx
        .store
        .refresh_with_locale(&ctx.target, ctx.locale)
        .await
        .map_err(|err| err.message)?;
    let tree = snapshot
        .worktrees
        .iter()
        .find(|tree| tree.worktree_id == ctx.target.worktree_id)
        .ok_or(changed)?;
    {
        let state = ctx.run_state.lock().map_err(|_| changed)?;
        if !state.running()
            || tree.read_error.is_some()
            || tree.detached
            || tree.merge_in_progress == Some(true)
            || tree.git_metadata_id.is_none()
            || tree.git_metadata_id != state.git_metadata_id
            || tree.branch != state.branch
            || tree.head != state.initial_head
        {
            return Err(changed.into());
        }
    }
    let Remote::Tracked {
        branch: upstream, ..
    } = &tree.remote
    else {
        return Err(i18n::cpush::pull_rebase_missing_upstream_error(
            ctx.locale,
            snapshot.repository.remotes.as_deref().unwrap_or_default(),
        ));
    };
    Ok(PullTarget {
        branch: tree.branch.clone(),
        upstream: upstream.clone(),
        checkout: tree.branch_token.clone().ok_or(changed)?,
    })
}

pub(super) async fn confirm_pull(
    ctx: &ActionToolContext,
    call_id: &str,
) -> Result<BoundRemotePush, String> {
    // Reuse the sync engine's tracked target checks. This binding stays local
    // to the pull call and never becomes a session push approval.
    let binding = ctx
        .store
        .prepare_tracked_push(&ctx.target, ctx.locale)
        .await?;
    let target = current_target(ctx).await?;
    let binding = binding.ok_or_else(|| {
        i18n::repository::remote_rebase_scope_changed_error(ctx.locale).to_owned()
    })?;
    {
        let mut state = ctx.run_state.lock().map_err(|_| "Action unavailable")?;
        if !state.running() || state.requested_pull {
            return Err(
                "The pull was already requested. Check the result; do not repeat it.".into(),
            );
        }
        state.requested_pull = true;
    }
    let (label, question, decline) =
        i18n::cpush::confirm_pull(ctx.locale, &target.branch, &target.upstream);
    let option = |id: &str, text: &str| MessageQuestionOption {
        id: id.into(),
        label: text.into(),
        description: String::new(),
        recommended: None,
        preview: None,
    };
    let answer = ctx
        .request_host_confirmation(
            call_id,
            MessageUserRequest {
                title: Some(label.into()),
                subtitle: None,
                tone: Some(MessageTone::Warning),
                blocks: None,
                links: None,
                context: None,
                questions: Some(vec![MessageQuestionItem {
                    id: "pull".into(),
                    header: label.into(),
                    question,
                    multi_select: None,
                    options: vec![
                        option("confirm-pull", label),
                        option("decline-pull", decline),
                    ],
                }]),
            },
        )
        .await?;
    if answer.cancelled
        || !matches!(answer.answers.as_slice(), [choice] if choice.question_id == "pull" && choice.selected_option_ids == ["confirm-pull"])
    {
        return Err("The user declined the pull. Do not retry it.".into());
    }
    if current_target(ctx).await? != target
        || ctx
            .coordinator
            .request_cancelled(&ctx.run_id, &ctx.request_id)
    {
        return Err(i18n::repository::remote_rebase_scope_changed_error(ctx.locale).into());
    }
    Ok(binding)
}
