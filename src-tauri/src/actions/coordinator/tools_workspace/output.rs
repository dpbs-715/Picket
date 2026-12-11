//! One authorization path for writes to existing Git-ignored output files.

use super::{
    ActionToolContext, WorkspaceRevision, WriteConfirmation, edits, ensure_same_revision,
    exec_controlled_git, live_porcelain_status_for_path, push_timeline_step,
    resolve_editable_worktree_file, write_file_atomically,
};
use crate::{
    actions::{coordinator::output_review::OutputDecision, types::ActionApprovalMode},
    i18n,
    pi_runtime::PiToolExecutionResult,
    repository::read_tools::read_project_text,
};
use serde_json::json;

pub(super) async fn is_ignored(ctx: &ActionToolContext, path: &str) -> Result<bool, String> {
    let ignored = exec_controlled_git(
        &ctx.root,
        &[
            "check-ignore".into(),
            "-q".into(),
            "--".into(),
            format!("./{path}"),
        ],
        false,
        true,
    )
    .await?;
    match ignored.exit_code {
        Some(0) if ignored.success => Ok(true),
        Some(1) => Ok(false),
        _ => Err(format!(
            "Cannot verify whether `{path}` is ignored: {}",
            ignored.stderr.trim()
        )),
    }
}

async fn verify_ignored_output(ctx: &ActionToolContext, path: &str) -> Result<(), String> {
    if ctx.live_changes.iter().any(|change| change.path == path) {
        return Err(format!(
            "`{path}` was an ordinary worktree change at the start of this action, not an ignored output."
        ));
    }
    if !is_ignored(ctx, path).await?
        || live_porcelain_status_for_path(&ctx.root, path)
            .await?
            .is_some()
    {
        return Err(format!(
            "`{path}` is not a verified Git-ignored output. Use a scoped edit for an existing project file."
        ));
    }
    Ok(())
}

struct IgnoredOutput<'a> {
    path: &'a str,
    original: String,
    revision: WorkspaceRevision,
}

impl<'a> IgnoredOutput<'a> {
    async fn prepare(
        ctx: &ActionToolContext,
        path: &'a str,
        revision: WorkspaceRevision,
    ) -> Result<Self, String> {
        verify_ignored_output(ctx, path).await?;
        resolve_editable_worktree_file(&ctx.root, path)?;
        let original = read_project_text(&ctx.root, path)?;
        Ok(Self {
            path,
            original,
            revision,
        })
    }

    async fn apply(
        &self,
        ctx: &ActionToolContext,
        call_id: &str,
        content: &str,
    ) -> Result<(), PiToolExecutionResult> {
        let decision = if ctx.approval_mode == ActionApprovalMode::Auto {
            match &ctx.output_reviewer {
                Some(reviewer) => {
                    reviewer
                        .review(&ctx.run_id, call_id, self.path, ctx.locale)
                        .await
                }
                None => OutputDecision::Confirm,
            }
        } else {
            // Do not change the existing explicit approval for ignored outputs
            // in Ask or Always Allow mode.
            OutputDecision::Confirm
        };
        match decision {
            OutputDecision::Allow => {}
            OutputDecision::Confirm => {
                ctx.confirm_explicit_write(
                    call_id,
                    WriteConfirmation::ReplaceOutput(self.path),
                    "User did not authorize replacing the output file.",
                )
                .await?
            }
            OutputDecision::Deny => {
                return Err(PiToolExecutionResult::error(
                    i18n::actions::action_output_review_denied(ctx.locale),
                ));
            }
        }
        verify_ignored_output(ctx, self.path)
            .await
            .map_err(PiToolExecutionResult::error)?;
        ensure_same_revision(ctx, self.path, &self.revision)
            .await
            .map_err(PiToolExecutionResult::error)?;
        let full = resolve_editable_worktree_file(&ctx.root, self.path)
            .map_err(PiToolExecutionResult::error)?;
        let current =
            read_project_text(&ctx.root, self.path).map_err(PiToolExecutionResult::error)?;
        if current != self.original {
            return Err(PiToolExecutionResult::error(format!(
                "`{}` changed while waiting for confirmation; not replaced.",
                self.path
            )));
        }
        write_file_atomically(&full, content.as_bytes()).map_err(PiToolExecutionResult::error)?;
        if let Ok(mut state) = ctx.run_state.lock() {
            state.wrote_repo = true;
            // Neither entry point may authorize an ignored output for later commit.
            state.action_edited_hashes.remove(self.path);
            push_timeline_step(
                &mut state.timeline,
                "done",
                i18n::actions::action_edited_file_label(ctx.locale, self.path),
            );
        }
        ctx.persist("running", String::new()).await;
        Ok(())
    }
}

pub(super) async fn replace_ignored_output(
    ctx: &ActionToolContext,
    call_id: &str,
    path: &str,
    content: &str,
    revision: WorkspaceRevision,
) -> PiToolExecutionResult {
    let output = match IgnoredOutput::prepare(ctx, path, revision).await {
        Ok(output) => output,
        Err(error) => return PiToolExecutionResult::error(error),
    };
    if let Err(error) = output.apply(ctx, call_id, content).await {
        return error;
    }
    PiToolExecutionResult::success(
        json!({"path":path,"replaced":true,"eligibleForCommit":false}).to_string(),
    )
}

pub(super) async fn edit_ignored_output(
    ctx: &ActionToolContext,
    call_id: &str,
    path: &str,
    replacements: &[edits::TextEdit],
    revision: WorkspaceRevision,
) -> PiToolExecutionResult {
    let output = match IgnoredOutput::prepare(ctx, path, revision).await {
        Ok(output) => output,
        Err(error) => return PiToolExecutionResult::error(error),
    };
    let edit = match edits::prepare_edits(&output.original, path, replacements) {
        Ok(edit) => edit,
        Err(error) => return PiToolExecutionResult::error(error),
    };
    if let Err(error) = output.apply(ctx, call_id, &edit.content).await {
        return error;
    }
    PiToolExecutionResult::success(json!({"path":path,"edited":true,"editCount":replacements.len(),"preview":edit.preview,"eligibleForCommit":false}).to_string())
}
