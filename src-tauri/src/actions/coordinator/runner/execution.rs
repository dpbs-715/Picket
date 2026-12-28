//! Assemble the restricted Pi command separately from the Rust-only tool context.
use super::{
    Run, action_error,
    dispatch::dispatch_with_budget,
    preparation::{Prepared, Scope},
};
use crate::{
    actions::{
        coordinator::{
            context::{
                ActionRunState, ActionToolContext, RawEventEmitFn, SessionPersistMeta,
                push_timeline_step,
            },
            session_helpers::scope_badge,
        },
        types::*,
    },
    error::AppError,
    i18n,
    pi_runtime::{CustomActionRunMode, PiCommand, PiPlanFileEntry, RequestContext},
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
        if checkpoint.reconcile_only {
            prepared.scope.restrict_to_cleanup(&checkpoint.ledger);
        }
        let (command, context) = self.command(&prepared, checkpoint.summary);
        let mut state = self.initial_state(
            &mut prepared,
            checked,
            checkpoint.ledger,
            checkpoint.edited_hashes,
        );
        state.commits = checkpoint.submitted;
        state.reconcile_only = checkpoint.reconcile_only;
        let key = std::mem::take(&mut prepared.model.api_key);
        let ctx = self.tool_context(prepared, state, raw_emit);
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
                move |call_id, name, args, checkpoint_due| {
                    dispatch_with_budget(Arc::clone(&tools), call_id, name, args, checkpoint_due)
                },
            )
            .await;
        ctx.settle(outcome).await
    }

    fn command(
        &self,
        prepared: &Prepared,
        previous_checkpoint: Option<String>,
    ) -> (PiCommand, RequestContext) {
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
        let command = PiCommand::RunCustomAction {
            mode: match self.profile.kind {
                ActionProfileKind::Cpush => Some(CustomActionRunMode::Cpush),
                ActionProfileKind::Assistance => Some(CustomActionRunMode::Assistance),
                _ => None,
            },
            request_id: req.request_id.clone(),
            context: Box::new(context.clone()),
            model: Box::new(prepared.model.to_pi_spec()),
            branch: scope.branch.clone(),
            detached: scope.detached,
            remote_branches: scope.remote_branches.clone(),
            action_label: prepared.action.label.clone(),
            action_prompt: prepared.action.prompt.clone(),
            extra_prompt: req.extra_prompt.clone(),
            selected_files: if scope.selections.is_empty() {
                vec![]
            } else {
                scope.files.iter().map(plan_file).collect()
            },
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
            previous_checkpoint,
            follow_up_prompt,
            skill_overrides: prepared.skills.catalog_option(),
        };
        (command, context)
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
            timeline,
            message: Some(message),
            frozen_files: std::mem::take(&mut prepared.scope.files),
            action_edited_hashes: edited_hashes,
            submit_ledger: ledger,
            prompt_counts: (!self.is_cpush()).then_some(PromptCounts {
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
        let emit =
            self.coordinator
                .progress_emitter(run_state.clone(), meta, None, raw_emit.clone());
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
        })
    }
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
