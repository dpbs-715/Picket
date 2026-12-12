//! Assemble the restricted Pi command separately from the Rust-only tool context.
use super::{
    Run, action_error,
    dispatch::dispatch,
    preparation::{Prepared, Scope},
};
use crate::{
    actions::{
        coordinator::{
            CustomActionCoordinator,
            context::{
                ActionRunState, ActionToolContext, ProgressEmitFn, RawEventEmitFn,
                SessionPersistMeta, push_timeline_step,
            },
            output_review::OutputReviewer,
            session_helpers::scope_badge,
        },
        types::*,
    },
    error::AppError,
    i18n,
    pi_runtime::{
        CustomActionRunMode, OutputReviewIntent, PiCommand, PiPlanFileEntry, RequestContext,
    },
    repository::ai_context::FrozenCPushFile,
};
use std::sync::{Arc, Mutex};

impl Run<'_> {
    pub(super) async fn execute(
        &self,
        mut prepared: Prepared,
        raw_emit: RawEventEmitFn,
    ) -> Result<ActionCommandReply, AppError> {
        // A failed remote verification must leave the previous checkpoint intact.
        let checked = prepared
            .checkpoint
            .recheck_recorded_gitlab_mrs(
                &prepared.root,
                &prepared.remotes,
                self.coordinator.override_cli_dirs().as_deref(),
                self.request.locale,
            )
            .await?;
        let checkpoint = std::mem::take(&mut prepared.checkpoint).prepare();
        let (command, context, reviewer) = self.command(&prepared, checkpoint.summary);
        let state = self.initial_state(
            &mut prepared,
            checked,
            checkpoint.ledger,
            checkpoint.edited_hashes,
        );
        let key = std::mem::take(&mut prepared.model.api_key);
        let ctx = self.tool_context(prepared, state, reviewer, raw_emit);
        let initial = ctx.stored()?;
        self.coordinator
            .persist_session(self.storage_dir, &initial)
            .await
            .map_err(AppError::storage)?;
        self.coordinator
            .save_session_in_memory(&initial)
            .map_err(action_error)?;
        (ctx.raw_emit)(ActionProgressEvent {
            protocol_version: ACTION_PROTOCOL_VERSION,
            session: initial.to_public(),
            trusted_action_update: None,
            repository_snapshot: None,
        });
        drop(initial);
        let tools = Arc::clone(&ctx);
        let outcome = self
            .supervisor
            .run_task_with_tools(
                self.paths,
                ctx.run_id.clone(),
                context,
                &command,
                self.profile.idle_timeout,
                (!key.trim().is_empty()).then_some(key.as_str()),
                |_| Ok(()),
                move |call_id, name, args| dispatch(Arc::clone(&tools), call_id, name, args),
            )
            .await;
        ctx.settle(outcome).await
    }

    fn command(
        &self,
        prepared: &Prepared,
        previous_checkpoint: Option<String>,
    ) -> (PiCommand, RequestContext, Option<OutputReviewer>) {
        let req = self.request;
        let scope = &prepared.scope;
        let context = RequestContext {
            repository_id: req.target.repository_id.clone(),
            worktree_id: req.target.worktree_id.clone(),
            session_id: req.target.session_id.clone(),
            scope_version: req.target.scope_version.clone(),
        };
        let follow_up_prompt = req
            .follow_up_prompt
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_owned);
        let reviewer =
            (!self.is_cpush() && req.approval_mode == ActionApprovalMode::Auto).then(|| {
                OutputReviewer {
                    supervisor: self.supervisor.clone(),
                    paths: self.paths.clone(),
                    model: prepared.model.to_pi_spec(),
                    context: context.clone(),
                    intent: OutputReviewIntent {
                        action_prompt: prepared.action.prompt.clone(),
                        extra_prompt: req.extra_prompt.clone(),
                        follow_up_prompt: follow_up_prompt.clone(),
                    },
                }
            });
        let command = PiCommand::RunCustomAction {
            mode: self.is_cpush().then_some(CustomActionRunMode::Cpush),
            request_id: req.request_id.clone(),
            context: Box::new(context.clone()),
            model: Box::new(prepared.model.to_pi_spec()),
            branch: scope.branch.clone(),
            detached: scope.detached,
            remote_branches: scope.remote_branches.clone(),
            action_label: prepared.action.label.clone(),
            action_prompt: prepared.action.prompt.clone(),
            extra_prompt: req.extra_prompt.clone(),
            selected_files: scope.files.iter().map(plan_file).collect(),
            unselected_paths: scope.unselected_paths.clone(),
            local_keep_paths: scope.local_keep_paths.clone(),
            recent_commits: (!scope.recent_commits.is_empty())
                .then(|| scope.recent_commits.clone()),
            push_authorized: self.is_cpush().then(|| self.push_authorized()),
            upstream: scope.upstream.clone(),
            commits: None,
            conflict_files: None,
            locale: req.locale,
            commit_language: req.commit_language,
            approval_mode: (!self.is_cpush()).then_some(req.approval_mode),
            previous_checkpoint,
            follow_up_prompt,
            skill_overrides: prepared.skills.catalog_option(),
        };
        (command, context, reviewer)
    }

    fn initial_state(
        &self,
        prepared: &mut Prepared,
        checked: usize,
        ledger: crate::actions::session_store::SubmitSessionLedger,
        edited_hashes: std::collections::HashMap<String, String>,
    ) -> ActionRunState {
        let req = self.request;
        let (timeline, message) =
            self.opening_message(&prepared.scope, &prepared.action.label, checked);
        ActionRunState {
            git_metadata_id: Some(std::mem::take(&mut prepared.metadata_id)),
            status: ActionSessionStatus::Running,
            timeline,
            message: Some(message),
            frozen_files: std::mem::take(&mut prepared.scope.files),
            action_edited_hashes: edited_hashes,
            submit_ledger: ledger,
            prompt_counts: (!self.is_cpush()).then_some(PromptCounts {
                approval_mode: req.approval_mode,
                ..Default::default()
            }),
            branch: std::mem::take(&mut prepared.scope.branch),
            initial_head: prepared.scope.head.take(),
            prompt: req.extra_prompt.clone(),
            recent_commits: std::mem::take(&mut prepared.scope.recent_commits),
            unselected_paths: std::mem::take(&mut prepared.scope.unselected_paths),
            model_id: req.model_id.clone(),
            push_authorized: self.push_authorized(),
            ..Default::default()
        }
    }

    fn opening_message(
        &self,
        scope: &Scope,
        label: &str,
        checked: usize,
    ) -> (Vec<WorkflowTimelineItem>, WorkflowUiMessage) {
        let locale = self.request.locale;
        let mut timeline = Vec::new();
        let (title, description, scope, progress) = if self.is_cpush() {
            let badge = scope_badge(locale, &scope.files);
            push_timeline_step(
                &mut timeline,
                "done",
                i18n::cpush::cpush_timeline_scope_frozen(locale, &badge),
            );
            push_timeline_step(
                &mut timeline,
                "active",
                i18n::cpush::cpush_timeline_planning(locale).into(),
            );
            (
                i18n::cpush::cpush_progress_planning_title(locale).to_owned(),
                i18n::cpush::cpush_progress_planning_desc(locale),
                Some(badge),
                i18n::cpush::cpush_progress_planning_steps(locale),
            )
        } else {
            if checked > 0 {
                push_timeline_step(
                    &mut timeline,
                    "done",
                    i18n::actions::action_gitlab_resume_mrs_checked(locale, checked),
                );
            }
            push_timeline_step(
                &mut timeline,
                "active",
                i18n::actions::action_preparing_label(locale, label),
            );
            (
                label.to_owned(),
                i18n::actions::action_analyzing_desc(locale),
                None,
                i18n::actions::action_started_label(locale),
            )
        };
        (
            timeline,
            WorkflowUiMessage {
                id: format!("progress-{}", self.request.request_id),
                kind: "progress".into(),
                title,
                description: description.into(),
                scope,
                files: None,
                commits: None,
                options: None,
                links: None,
                card: None,
                questionnaire: None,
                progress: Some(WorkflowMessageProgress::stage(progress)),
            },
        )
    }

    fn tool_context(
        &self,
        prepared: Prepared,
        state: ActionRunState,
        output_reviewer: Option<OutputReviewer>,
        raw_emit: RawEventEmitFn,
    ) -> Arc<ActionToolContext> {
        let req = self.request;
        let run_state = Arc::new(Mutex::new(state));
        let meta = SessionPersistMeta {
            run_id: req.request_id.clone(),
            repository_id: req.target.repository_id.clone(),
            worktree_id: req.target.worktree_id.clone(),
            session_id: req.target.session_id.clone(),
            action_id: prepared.action.id.clone(),
            action_label: prepared.action.label.clone(),
            profile: req.profile,
            action_prompt_hash: prepared.action.hash.clone(),
            frozen_scope_version: req.target.scope_version.clone(),
            locale: req.locale,
            commit_language: req.commit_language,
        };
        let emit = progress_emitter(
            self.coordinator.clone(),
            run_state.clone(),
            meta,
            raw_emit.clone(),
        );
        Arc::new(ActionToolContext {
            coordinator: self.coordinator.clone(),
            store: self.store.clone(),
            profile: self.profile,
            emit,
            raw_emit,
            run_state,
            grants: Default::default(),
            skills: prepared.skills,
            root: prepared.root,
            storage_dir: self.storage_dir.to_owned(),
            bundled_node_path: self.paths.node.clone(),
            output_reviewer,
            remotes: prepared.remotes,
            frozen_selections: prepared.scope.selections,
            live_changes: prepared.scope.changes,
            local_keep_paths: prepared.kept_paths,
            target: req.target.clone(),
            request_id: req.request_id.clone(),
            run_id: req.request_id.clone(),
            action_id: prepared.action.id,
            action_label: prepared.action.label,
            expected_hash: prepared.action.hash,
            locale: req.locale,
            commit_language: req.commit_language,
            approval_mode: req.approval_mode,
        })
    }
}

fn progress_emitter(
    coordinator: CustomActionCoordinator,
    state: Arc<Mutex<ActionRunState>>,
    meta: SessionPersistMeta<String>,
    send: RawEventEmitFn,
) -> ProgressEmitFn {
    Arc::new(move |status, call, message, repository_snapshot| {
        let (stored, trusted_action_update) = {
            let Ok(mut state) = state.lock() else { return };
            if state.settled_reply.is_some() {
                return;
            }
            state.apply_progress(status, call, message);
            (
                state.to_stored_session(&meta),
                state.trusted_action_update.clone(),
            )
        };
        let _ = coordinator.save_session_in_memory(&stored);
        send(ActionProgressEvent {
            protocol_version: ACTION_PROTOCOL_VERSION,
            session: stored.to_public(),
            trusted_action_update,
            repository_snapshot,
        });
    })
}

fn plan_file(file: &FrozenCPushFile) -> PiPlanFileEntry {
    PiPlanFileEntry {
        file_id: file.file_id.clone(),
        path: file.path.clone(),
        previous_path: file.previous_path.clone(),
        status: file.status.clone(),
        range_kind: file.range_kind.clone(),
        added: file.added,
        removed: file.removed,
        ignored_for_review: file.ignored_for_review,
        binary: file.binary,
        patch: file.patch.clone(),
        skip_reason: file.skip_reason.clone(),
    }
}
