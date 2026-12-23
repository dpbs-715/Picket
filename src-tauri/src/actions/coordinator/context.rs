//! Unified runtime state, host-verified recovery handles, tool execution context,
//! Tier-2 confirmation helper, and timeline formatters shared across all action profiles.

mod live;
use super::{CustomActionCoordinator, SessionAuthGrants};
use crate::{
    actions::{
        cli_env::redact_sensitive_cli_output, profile::ExecutionProfile,
        session_store::SubmitSessionLedger, types::*,
    },
    i18n::{self, LanguageKind},
    pi_runtime::PiToolExecutionResult,
    repository::{
        RepositoryStore,
        ai_context::FrozenCPushFile,
        remote::ConflictedFileSummary,
        types::{Change, CommitSelection, ReadTarget, RepositorySnapshot},
    },
    skills::RuntimeSkillSnapshot,
};
use live::LiveRun;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};

pub(super) type ProgressEmitFn = Arc<
    dyn Fn(
            ActionSessionStatus,
            Option<String>,
            Option<WorkflowUiMessage>,
            Option<RepositorySnapshot>,
        ) + Send
        + Sync,
>;

pub(super) type RawEventEmitFn = Arc<dyn Fn(ActionProgressEvent) + Send + Sync>;

#[derive(Clone, Copy)]
pub(super) enum WriteConfirmation<'a> {
    Command {
        directory: &'a Path,
        command: &'a str,
        reason: Option<&'a str>,
    },
    EditFile(&'a str),
    CreateFile(&'a str),
    ReplaceOutput(&'a str),
    #[cfg(target_os = "macos")]
    IsolatedShell {
        script: &'a str,
        input_files: &'a [String],
        local_keep_inputs: &'a [&'a str],
    },
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Tier2RiskLevel {
    /// Routine in-scope repository edits, local commands, and standard Git/platform CLI writes.
    /// Prompted in `Ask`, auto-allowed in `Auto` and `AllowAll`.
    RoutineWrite,
    /// High-risk or unconventional Git/platform CLI writes (`RequireConfirmTier2`).
    /// Prompted in `Ask` and `Auto`, auto-allowed in `AllowAll`.
    HighRiskWrite,
}

/// Host-verified recovery snapshot issued ONLY when a real Git sync/push/rebase boundary occurs
/// under `RecoveryHandoffPolicy::AgentFirst`. Validated on `handoff_to_recovery({ handleId })`
/// so models can never fabricate fake recovery states.
#[derive(Clone, Debug)]
pub(super) enum RecoveryHandlePayload {
    PushFailed {
        tracked_push: Option<crate::repository::remote::BoundRemotePush>,
        remote_target: String,
        reason: String,
        title_override: Option<String>,
    },
    MissingUpstream {
        remotes: Vec<String>,
    },
    Conflict {
        conflict: crate::repository::remote::RebaseConflict,
        upstream: String,
        conflicted_files: Vec<ConflictedFileSummary>,
    },
}

#[derive(Default)]
pub(super) struct ActionRunState {
    pub(super) git_metadata_id: Option<String>,
    pub(super) cli_env: Option<CliEnvSnapshot>,
    pub(super) live: LiveRun,
    pub(super) running_phase: Option<ActionPhase>,
    pub(super) message: Option<WorkflowUiMessage>,
    pub(super) summary: String,
    pub(super) timeline: Vec<WorkflowTimelineItem>,
    pub(super) qa_log: Vec<CPushQaItem>,
    pub(super) commits: Vec<CPushLandedCommit>,
    pub(super) links: Vec<WorkflowLink>,
    pub(super) published_card: Option<MessageUserCard>,
    pub(super) frozen_files: Vec<FrozenCPushFile>,
    pub(super) planned_groups: Vec<CPushCommitGroup>,
    pub(super) skipped_file_ids: Vec<String>,
    pub(super) next_step_index: usize,
    pub(super) committed_file_ids: HashSet<String>,
    pub(super) committed_file_order: Vec<String>,
    pub(super) action_edited_hashes: HashMap<String, String>,
    pub(super) committed_edited_paths: HashSet<String>,
    pub(super) trusted_action_update: Option<TrustedActionUpdate>,
    pub(super) wrote_repo: bool,
    pub(super) submit_ledger: SubmitSessionLedger,
    pub(super) submit_cleanup_started: bool,
    // Resolution authority and text are never serialized or inherited by another run.
    pub(super) transfer_conflict: Option<super::tools_submit::TransferDecision>,
    // One run only. A persisted cleanup or a model checkpoint cannot authorize a branch write.
    pub(super) pending_upstream: Option<super::submit_sync::ApprovedUpstream>,
    /// First redacted reason per policy; later attempts must not hide the original blocker.
    pub(super) tool_policy_rejections: HashMap<String, String>,
    pub(super) prompt_counts: Option<PromptCounts>,
    pub(super) branch: String,
    pub(super) initial_head: Option<String>,
    pub(super) prompt: String,
    pub(super) recent_commits: Vec<String>,
    pub(super) unselected_paths: Vec<String>,
    pub(super) model_id: String,
    pub(super) push_authorized: bool,
    pub(super) qa_confirmed: bool,
    pub(super) recovery_handles: HashMap<String, RecoveryHandlePayload>,
    pub(super) next_recovery_seq: u32,
}

impl ActionRunState {
    pub(super) fn to_stored_session(
        &self,
        meta: &SessionPersistMeta<impl AsRef<str>>,
    ) -> StoredActionSession {
        let (status, step) = self.project_run(meta.profile);
        StoredActionSession {
            run_id: meta.run_id.as_ref().to_owned(),
            repository_id: meta.repository_id.as_ref().to_owned(),
            worktree_id: meta.worktree_id.as_ref().to_owned(),
            session_id: meta.session_id.as_ref().to_owned(),
            git_metadata_id: self.git_metadata_id.clone(),
            action_id: meta.action_id.as_ref().to_owned(),
            action_label: meta.action_label.as_ref().to_owned(),
            profile: meta.profile,
            action_prompt_hash: meta.action_prompt_hash.as_ref().to_owned(),
            frozen_scope_version: meta.frozen_scope_version.as_ref().to_owned(),
            model_id: self.model_id.clone(),
            branch: self.branch.clone(),
            initial_head: self.initial_head.clone(),
            prompt: self.prompt.clone(),
            recent_commits: self.recent_commits.clone(),
            unselected_paths: self.unselected_paths.clone(),
            frozen_files: self.frozen_files.clone(),
            planned_groups: self.planned_groups.clone(),
            skipped_file_ids: self.skipped_file_ids.clone(),
            next_step_index: self.next_step_index,
            committed_file_ids: self.committed_file_order.clone(),
            status,
            step,
            pending_call_id: self.pending_call().map(str::to_owned),
            updated_at_ms: crate::actions::session_store::now_millis(),
            summary: self.summary.clone(),
            card: self.published_card.clone(),
            message: self.message.clone(),
            timeline: self.timeline.clone(),
            qa_log: self.qa_log.clone(),
            commits: self.commits.clone(),
            links: self.links.clone(),
            // Retry choices, first-push bindings and collapse hints belong to the
            // host session after handoff, never to the live tool loop.
            push_authorized: self.push_authorized,
            first_remote_push: None,
            tracked_push: None,
            auto_collapse: false,
            notice_dismissed: false,
            dismissed_message_id: None,
            edited_file_hashes: self
                .action_edited_hashes
                .iter()
                .filter(|(path, _)| !self.committed_edited_paths.contains(*path))
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect(),
            submit_ledger: self.submit_ledger.clone(),
            prompt_counts: self.prompt_counts,
            locale: meta.locale,
            commit_language: meta.commit_language,
        }
    }

    /// Resume the same verified submission, not a new Agent run. History and
    /// evidence survive; live questions, approvals and recovery handles do not.
    pub(super) fn resume_submit_cleanup(session: &StoredActionSession) -> Self {
        Self {
            live: LiveRun::Running,
            running_phase: Some(ActionPhase::SubmitCleanup),
            git_metadata_id: session.git_metadata_id.clone(),
            branch: session.branch.clone(),
            initial_head: session.initial_head.clone(),
            model_id: session.model_id.clone(),
            prompt: session.prompt.clone(),
            recent_commits: session.recent_commits.clone(),
            unselected_paths: session.unselected_paths.clone(),
            frozen_files: session.frozen_files.clone(),
            planned_groups: session.planned_groups.clone(),
            skipped_file_ids: session.skipped_file_ids.clone(),
            next_step_index: session.next_step_index,
            committed_file_order: session.committed_file_ids.clone(),
            committed_file_ids: session.committed_file_ids.iter().cloned().collect(),
            action_edited_hashes: session
                .edited_file_hashes
                .iter()
                .map(|(path, hash)| (path.clone(), hash.clone()))
                .collect(),
            submit_ledger: session.submit_ledger.clone(),
            commits: session.commits.clone(),
            links: session.links.clone(),
            summary: session.summary.clone(),
            timeline: session.timeline.clone(),
            qa_log: session.qa_log.clone(),
            prompt_counts: session.prompt_counts,

            // Exhaustive by design: new run fields must choose a restore policy.
            cli_env: None,
            message: None,
            published_card: None,
            qa_confirmed: false,
            push_authorized: false,
            pending_upstream: None,
            trusted_action_update: None,
            recovery_handles: HashMap::new(),
            next_recovery_seq: 0,
            tool_policy_rejections: HashMap::new(),
            committed_edited_paths: HashSet::new(),
            wrote_repo: false,
            submit_cleanup_started: false,
            transfer_conflict: None,
        }
    }

    pub(super) fn record_committed_file_id(&mut self, file_id: String) {
        if self.committed_file_ids.insert(file_id.clone()) {
            self.committed_file_order.push(file_id);
        }
    }
}

pub(super) struct ActionToolContext {
    pub(super) coordinator: CustomActionCoordinator,
    pub(super) store: RepositoryStore,
    pub(super) profile: ExecutionProfile,
    pub(super) emit: ProgressEmitFn,
    pub(super) raw_emit: RawEventEmitFn,
    pub(super) run_state: Arc<Mutex<ActionRunState>>,
    pub(super) grants: Arc<Mutex<SessionAuthGrants>>,
    pub(super) skills: Arc<RuntimeSkillSnapshot>,
    pub(super) root: PathBuf,
    pub(super) storage_dir: PathBuf,
    pub(super) bundled_node_path: PathBuf,
    pub(super) output_reviewer: Option<super::output_review::OutputReviewer>,
    pub(super) remotes: Vec<RemoteRepoIdentity>,
    pub(super) frozen_selections: Vec<CommitSelection>,
    pub(super) live_changes: Vec<Change>,
    pub(super) local_keep_paths: HashSet<String>,
    pub(super) target: ReadTarget,
    pub(super) request_id: String,
    pub(super) run_id: String,
    pub(super) action_id: String,
    pub(super) action_label: String,
    pub(super) expected_hash: String,
    pub(super) locale: LanguageKind,
    pub(super) commit_language: LanguageKind,
    pub(super) approval_mode: ActionApprovalMode,
}

/// Borrowed by tool handlers, owned by the progress callback for the life of a run.
pub(super) struct SessionPersistMeta<S> {
    pub(super) run_id: S,
    pub(super) repository_id: S,
    pub(super) worktree_id: S,
    pub(super) session_id: S,
    pub(super) action_id: S,
    pub(super) action_label: S,
    pub(super) profile: ActionProfileKind,
    pub(super) action_prompt_hash: S,
    pub(super) frozen_scope_version: S,
    pub(super) locale: LanguageKind,
    pub(super) commit_language: LanguageKind,
}

impl From<&StoredActionSession> for SessionPersistMeta<String> {
    fn from(session: &StoredActionSession) -> Self {
        Self {
            run_id: session.run_id.clone(),
            repository_id: session.repository_id.clone(),
            worktree_id: session.worktree_id.clone(),
            session_id: session.session_id.clone(),
            action_id: session.action_id.clone(),
            action_label: session.action_label.clone(),
            profile: session.profile,
            action_prompt_hash: session.action_prompt_hash.clone(),
            frozen_scope_version: session.frozen_scope_version.clone(),
            locale: session.locale,
            commit_language: session.commit_language,
        }
    }
}

impl ActionToolContext {
    pub(super) fn persist_meta(&self) -> SessionPersistMeta<&str> {
        SessionPersistMeta {
            run_id: &self.run_id,
            repository_id: &self.target.repository_id,
            worktree_id: &self.target.worktree_id,
            session_id: &self.target.session_id,
            action_id: &self.action_id,
            action_label: &self.action_label,
            profile: self.profile.kind,
            action_prompt_hash: &self.expected_hash,
            frozen_scope_version: &self.target.scope_version,
            locale: self.locale,
            commit_language: self.commit_language,
        }
    }

    /// Display-only progress may be lost on exit; use `checkpoint` after a write.
    pub(super) async fn persist_progress(&self, summary: String) {
        let record = {
            let meta = self.persist_meta();
            let Ok(mut st) = self.run_state.lock() else {
                return;
            };
            if !st.accepts_progress() {
                return;
            }
            if !summary.is_empty() {
                st.summary = summary;
            }
            let record = st.to_stored_session(&meta);
            let _ = self.coordinator.save_session_in_memory(&record);
            record
        };
        let state = self.run_state.clone();
        let _ =
            crate::actions::session_store::save_if_current(&self.storage_dir, record, move || {
                state.lock().is_ok_and(|st| st.accepts_progress())
            })
            .await;
    }

    pub(super) fn register_recovery_handle(&self, payload: RecoveryHandlePayload) -> Value {
        let (handle_id, kind, reason, actions): (String, &str, String, Vec<&str>) = {
            let Ok(mut st) = self.run_state.lock() else {
                return json!(null);
            };
            st.next_recovery_seq = st.next_recovery_seq.saturating_add(1);
            let id = format!("rh-{}", st.next_recovery_seq);
            let (kind, reason, actions) = match &payload {
                RecoveryHandlePayload::PushFailed {
                    reason,
                    tracked_push,
                    ..
                } => (
                    "pushFailed",
                    reason.clone(),
                    if tracked_push.is_some() {
                        vec!["retryPush", "dismissSession"]
                    } else {
                        vec!["dismissSession"]
                    },
                ),
                RecoveryHandlePayload::MissingUpstream { remotes, .. } => (
                    "missingUpstream",
                    format!("Branch has no upstream configured (remotes: {remotes:?})."),
                    vec!["retryPush", "setUpstreamFreeText", "dismissSession"],
                ),
                RecoveryHandlePayload::Conflict {
                    upstream,
                    conflicted_files,
                    ..
                } => (
                    "conflict",
                    format!(
                        "Rebase onto {upstream} hit conflicts in {} file(s).",
                        conflicted_files.len()
                    ),
                    vec!["agentConflictMerge", "manualMerge", "abortRebase"],
                ),
            };
            st.recovery_handles.insert(id.clone(), payload);
            (id, kind, reason, actions)
        };
        json!({
            "handleId": handle_id,
            "kind": kind,
            "reason": reason,
            "availableRecoveryActions": actions,
            "hint": "You may handle this yourself per the button instructions OR call handoff_to_recovery({ handleId }) to hand control to Picket's zero-token recovery UI."
        })
    }

    pub(super) async fn confirm_write(
        &self,
        call_id: &str,
        risk: Tier2RiskLevel,
        operation: WriteConfirmation<'_>,
        declined_error: &'static str,
    ) -> Result<(), PiToolExecutionResult> {
        match (self.approval_mode, risk) {
            (ActionApprovalMode::AllowAll, _) => return Ok(()),
            (ActionApprovalMode::Auto, Tier2RiskLevel::RoutineWrite) => return Ok(()),
            (ActionApprovalMode::Auto, Tier2RiskLevel::HighRiskWrite)
            | (ActionApprovalMode::Ask, _) => {}
        }
        self.confirm_explicit_write(call_id, operation, declined_error)
            .await
    }

    pub(super) async fn confirm_explicit_write(
        &self,
        call_id: &str,
        operation: WriteConfirmation<'_>,
        declined_error: &'static str,
    ) -> Result<(), PiToolExecutionResult> {
        let q = build_write_questionnaire(self.locale, &self.root, &self.action_label, operation);
        let resp = self
            .request_host_confirmation(call_id, q)
            .await
            .map_err(PiToolExecutionResult::error)?;
        let approved = !resp.cancelled
            && resp.answers.iter().any(|ans| {
                ans.selected_option_ids
                    .iter()
                    .any(|id| id == "approve-write")
            });
        if !approved {
            return Err(PiToolExecutionResult::error(declined_error));
        }
        Ok(())
    }

    pub(super) async fn request_host_confirmation(
        &self,
        call_id: &str,
        question: MessageUserRequest,
    ) -> Result<MessageUserResponse, String> {
        let confirm_call_id = format!("confirm-{call_id}");
        let first_q = &question.questions_slice()[0];
        let title = question
            .title
            .clone()
            .unwrap_or_else(|| first_q.header.clone());
        let description = first_q.question.clone();
        let card = question.to_card(&title);
        let waiter = self.coordinator.register_pending_question(
            &self.run_id,
            &confirm_call_id,
            &question,
            Arc::clone(&self.grants),
        )?;
        let counts = self.run_state.lock().ok().and_then(|mut state| {
            let counts = state.prompt_counts.as_mut()?;
            counts.host_execution_confirmations =
                counts.host_execution_confirmations.saturating_add(1);
            Some(*counts)
        });
        (self.emit)(
            ActionSessionStatus::NeedsDecision,
            Some(confirm_call_id.clone()),
            Some(WorkflowUiMessage {
                id: format!("ask-{}-{confirm_call_id}", self.run_id),
                kind: "question".into(),
                title,
                description,
                scope: Some(self.action_label.clone()),
                files: None,
                commits: None,
                options: None,
                links: None,
                card: Some(card),
                questionnaire: Some(question),
                progress: None,
            }),
            None,
        );
        if let Some(counts) = counts {
            // Flush the count while waiting, without writing the confirmation details to disk.
            let _ = crate::actions::session_store::save_prompt_counts(
                &self.storage_dir,
                &self.run_id,
                counts,
            )
            .await;
        }
        let result = waiter.wait().await;
        if let Ok(mut state) = self.run_state.lock() {
            state.answer_call(&confirm_call_id);
        }
        result
    }
}

fn build_write_questionnaire(
    locale: LanguageKind,
    root: &Path,
    action_label: &str,
    operation: WriteConfirmation<'_>,
) -> MessageUserRequest {
    let (header, question, approve_label) = match operation {
        WriteConfirmation::Command {
            directory,
            command,
            reason,
        } => (
            i18n::actions::action_tier2_header(locale),
            i18n::actions::action_write_command_details(
                locale,
                &directory.to_string_lossy(),
                &redact_sensitive_cli_output(command),
                reason,
            ),
            i18n::actions::action_tier2_approve_label(locale),
        ),
        WriteConfirmation::EditFile(path) => (
            i18n::actions::action_tier2_edit_header(locale),
            i18n::actions::action_write_file_details(locale, &root.to_string_lossy(), path),
            i18n::actions::action_tier2_edit_approve_label(locale),
        ),
        WriteConfirmation::CreateFile(path) => (
            i18n::actions::action_tier2_create_header(locale),
            i18n::actions::action_write_file_details(locale, &root.to_string_lossy(), path),
            i18n::actions::action_tier2_create_approve_label(locale),
        ),
        WriteConfirmation::ReplaceOutput(path) => {
            let (title, hint) = i18n::actions::action_replace_output_copy(locale);
            let path_details =
                i18n::actions::action_write_file_details(locale, &root.to_string_lossy(), path);
            (title, format!("{path_details}\n\n{hint}"), title)
        }
        #[cfg(target_os = "macos")]
        WriteConfirmation::IsolatedShell {
            script,
            input_files,
            local_keep_inputs,
        } => {
            let (title, approve, scope, files) = i18n::actions::action_shell_confirmation(locale);
            let input_paths = if input_files.is_empty() {
                i18n::actions::action_shell_no_files(locale).to_owned()
            } else {
                input_files
                    .iter()
                    .map(|path| {
                        let display = path.replace(char::is_control, "�");
                        if local_keep_inputs.contains(&path.as_str()) {
                            format!(
                                "{display} ({})",
                                i18n::actions::action_shell_local_keep_input(locale)
                            )
                        } else {
                            display
                        }
                    })
                    .collect::<Vec<_>>()
                    .join("\n")
            };
            let question = format!(
                "{scope}\n\n{files}\n{input_paths}\n\n{}",
                redact_sensitive_cli_output(script)
            );
            (title, question, approve)
        }
    };
    MessageUserRequest {
        title: Some(header.into()),
        subtitle: Some(action_label.to_owned()),
        tone: Some(MessageTone::Warning),
        blocks: None,
        links: None,
        questions: Some(vec![MessageQuestionItem {
            id: "confirm-write".into(),
            header: header.into(),
            question,
            multi_select: None,
            options: vec![
                MessageQuestionOption {
                    id: "approve-write".into(),
                    label: approve_label.into(),
                    description: String::new(),
                    recommended: None,
                    preview: None,
                },
                MessageQuestionOption {
                    id: "cancel-write".into(),
                    label: i18n::actions::action_tier2_cancel_label(locale).into(),
                    description: String::new(),
                    recommended: None,
                    preview: None,
                },
            ],
        }]),
        context: Some(MessageQuestionContext {
            scope: Some(action_label.to_owned()),
            affected_file_ids: None,
            links: None,
            allow_dont_ask_again: None,
            dont_ask_again_label: None,
        }),
    }
}

const TIMELINE_MAX_ITEMS: usize = 60;
const TIMELINE_DETAIL_MAX_CHARS: usize = 48;

pub(super) fn push_timeline_step(
    timeline: &mut Vec<WorkflowTimelineItem>,
    state: &str,
    label: String,
) {
    if let Some(last) = timeline.last_mut()
        && last.state == "active"
        && state != "active"
    {
        last.state = state.to_owned();
        last.label = label;
        return;
    }
    if state == "active" {
        for item in timeline.iter_mut() {
            if item.state == "active" {
                item.state = "done".into();
            }
        }
    }
    // Keep an early failure visible through long reviews without starving recent progress.
    const RECENT_STEPS: usize = TIMELINE_MAX_ITEMS / 2;
    while timeline.len() >= TIMELINE_MAX_ITEMS {
        let older = &timeline[..=timeline.len() - RECENT_STEPS];
        let evict = older
            .iter()
            .position(|item| item.state != "failed")
            .unwrap_or(0);
        timeline.remove(evict);
    }
    timeline.push(WorkflowTimelineItem {
        state: state.to_owned(),
        label,
    });
}

pub(super) fn append_unique_links(target: &mut Vec<WorkflowLink>, incoming: Vec<WorkflowLink>) {
    for link in incoming {
        if !target.iter().any(|existing| existing.url == link.url) {
            target.push(link);
        }
    }
}

fn truncate_timeline_text(input: &str, max_chars: usize) -> String {
    let mut chars = input.chars();
    let collected: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{collected}…")
    } else {
        collected
    }
}

fn is_short_identifier_token(token: &str) -> bool {
    !token.is_empty()
        && token.len() <= 24
        && !token.starts_with('-')
        && token.chars().all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, '#' | '-' | '_' | '.' | '/' | ':' | '*')
        })
}

fn format_git_detail(raw_args: &[&str]) -> String {
    let mut idx = 0;
    while idx < raw_args.len() {
        let tok = raw_args[idx];
        if matches!(tok, "-C" | "-c" | "--git-dir" | "--work-tree") {
            idx += 2;
        } else if tok.starts_with('-') {
            idx += 1;
        } else {
            break;
        }
    }
    let Some(&sub) = raw_args.get(idx) else {
        return "command".into();
    };
    let mut parts: Vec<String> = vec![sub.to_owned()];
    let mut skip_next = false;
    let mut target_tokens: Vec<String> = Vec::new();
    let mut hint_flag: Option<String> = None;

    for &arg in raw_args.iter().skip(idx + 1) {
        if skip_next {
            skip_next = false;
            continue;
        }
        if matches!(
            arg,
            "-m" | "--message"
                | "-F"
                | "--file"
                | "-c"
                | "--format"
                | "--pretty"
                | "-S"
                | "-G"
                | "--grep"
        ) {
            skip_next = true;
            continue;
        }
        if arg == "--" {
            continue;
        }
        if arg == "--help" || arg == "-h" {
            hint_flag = Some("--help".into());
            break;
        }
        if arg == "-n" {
            skip_next = false;
            hint_flag = hint_flag.or_else(|| Some("-n".into()));
            continue;
        }
        if arg.starts_with('-') {
            if hint_flag.is_none()
                && matches!(
                    arg,
                    "--cached" | "--staged" | "--stat" | "--name-only" | "--oneline"
                )
            {
                hint_flag = Some(arg.to_owned());
            }
            continue;
        }
        if hint_flag.as_deref() == Some("-n")
            && target_tokens.is_empty()
            && arg.chars().all(|c| c.is_ascii_digit())
        {
            hint_flag = Some(format!("-n {arg}"));
            continue;
        }
        let compact = if arg.contains('/')
            && arg
                .rsplit('/')
                .next()
                .is_some_and(|leaf| leaf.contains('.'))
        {
            arg.rsplit('/').next().unwrap_or(arg)
        } else {
            arg
        };
        if !compact.is_empty() && target_tokens.len() < 2 {
            target_tokens.push(truncate_timeline_text(compact, 24));
        }
    }

    if let Some(flag) = hint_flag
        && (target_tokens.is_empty()
            || flag == "--help"
            || matches!(flag.as_str(), "--cached" | "--staged"))
    {
        parts.push(flag);
    }
    parts.extend(target_tokens);
    truncate_timeline_text(&parts.join(" "), TIMELINE_DETAIL_MAX_CHARS)
}

fn format_platform_cli_detail(cli: &str, raw_args: &[&str]) -> String {
    let mut parts: Vec<String> = vec![cli.to_owned()];
    if let Some(&first) = raw_args.first() {
        parts.push(truncate_timeline_text(first, 20));
        if let Some(&second) = raw_args.get(1) {
            if second == "--help" || second == "-h" {
                parts.push("--help".into());
            } else if !second.starts_with('-') {
                parts.push(truncate_timeline_text(second, 24));
                if let Some(&third) = raw_args.get(2)
                    && is_short_identifier_token(third)
                {
                    parts.push(truncate_timeline_text(third, 18));
                }
            }
        }
    }
    truncate_timeline_text(&parts.join(" "), TIMELINE_DETAIL_MAX_CHARS)
}

pub(super) fn format_tool_status_label(
    locale: LanguageKind,
    tool_name: &str,
    args: &Value,
) -> String {
    match tool_name {
        "install_platform_cli" => {
            let tool = args.get("tool").and_then(Value::as_str).unwrap_or("CLI");
            i18n::actions::action_tool_status_label(locale, tool_name, tool)
        }
        "run_git" => {
            let arg_list: Vec<&str> = args
                .get("args")
                .and_then(Value::as_array)
                .map(|arr| arr.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();
            let detail = format_git_detail(&arg_list);
            i18n::actions::action_tool_status_label(locale, tool_name, &detail)
        }
        "run_platform_cli" => {
            let cli = args.get("cli").and_then(Value::as_str).unwrap_or("cli");
            let arg_list: Vec<&str> = args
                .get("args")
                .and_then(Value::as_array)
                .map(|arr| arr.iter().filter_map(Value::as_str).collect())
                .unwrap_or_default();
            let detail = format_platform_cli_detail(cli, &arg_list);
            i18n::actions::action_tool_status_label(locale, tool_name, detail.trim())
        }
        "read_repo_file"
        | "read_scope_diff"
        | "edit_repo_file"
        | "write_repo_file"
        | "read_conflict_file"
        | "write_conflict_resolution" => {
            let path = args.get("path").and_then(Value::as_str).unwrap_or("file");
            i18n::actions::action_tool_status_label(locale, tool_name, path)
        }
        "run_repo_command" => super::command_trace::label(locale, args),
        "manage_submit_worktree" => {
            let op = args.get("op").and_then(Value::as_str).unwrap_or("worktree");
            i18n::actions::action_tool_status_label(locale, tool_name, op)
        }
        _ => i18n::actions::action_tool_status_label(locale, tool_name, ""),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn write_confirmation_names_the_target_without_previews_or_recommendations() {
        let root = Path::new("/test/repo");
        let command = build_write_questionnaire(
            LanguageKind::En,
            root,
            "Release",
            WriteConfirmation::Command {
                directory: Path::new("/test/linked-worktree"),
                command: "git tag -a v1.2.3 -m 'ghp_example_token'",
                reason: None,
            },
        );
        let question = &command.questions_slice()[0];
        assert_eq!(
            question.question,
            "Working directory: /test/linked-worktree\nCommand: git tag -a v1.2.3 -m '[REDACTED]'"
        );
        assert_eq!(question.options[0].id, "approve-write");
        assert_eq!(question.options[1].label, "Skip this step");
        assert!(
            question
                .options
                .iter()
                .all(|option| option.preview.is_none() && option.recommended.is_none())
        );

        for operation in [
            WriteConfirmation::EditFile("src/file.ts"),
            WriteConfirmation::CreateFile("src/file.ts"),
        ] {
            let file = build_write_questionnaire(LanguageKind::En, root, "Release", operation);
            let question = &file.questions_slice()[0];
            assert_eq!(
                question.question,
                "Working directory: /test/repo\nFile: src/file.ts"
            );
            assert!(
                question
                    .options
                    .iter()
                    .all(|option| option.preview.is_none() && option.recommended.is_none())
            );
        }
    }

    #[test]
    fn formats_second_level_platform_cli_and_git_subcommands() {
        assert_eq!(
            format_tool_status_label(
                LanguageKind::Zh,
                "run_platform_cli",
                &json!({"cli": "glab", "args": ["issue", "create", "--title", "fix"]})
            ),
            "执行 glab issue create"
        );
        assert_eq!(
            format_tool_status_label(
                LanguageKind::Zh,
                "run_platform_cli",
                &json!({"cli": "glab", "args": ["issue", "view", "220"]})
            ),
            "执行 glab issue view 220"
        );
        assert_eq!(
            format_tool_status_label(
                LanguageKind::Zh,
                "run_platform_cli",
                &json!({"cli": "glab", "args": ["mr", "merge", "42", "--sha", "abcdef"]})
            ),
            "执行 glab mr merge 42"
        );
        assert_eq!(
            format_tool_status_label(
                LanguageKind::Zh,
                "run_platform_cli",
                &json!({"cli": "glab", "args": ["issue", "--help"]})
            ),
            "执行 glab issue --help"
        );
        assert_eq!(
            format_tool_status_label(
                LanguageKind::Zh,
                "run_git",
                &json!({"args": ["log", "-n", "5", "--oneline"]})
            ),
            "执行 git log -n 5"
        );
        assert_eq!(
            format_tool_status_label(
                LanguageKind::Zh,
                "run_git",
                &json!({"args": ["push", "origin", "220-fix-report"]})
            ),
            "执行 git push origin 220-fix-report"
        );
        assert_eq!(
            format_tool_status_label(
                LanguageKind::Zh,
                "run_git",
                &json!({"args": ["diff", "--cached", "--", "src/main/java/FooService.java"]})
            ),
            "执行 git diff --cached FooService.java"
        );
        assert_eq!(
            format_tool_status_label(
                LanguageKind::Zh,
                "run_git",
                &json!({"args": ["tag", "-a", "v0.2.0", "-m", "secret message body"]})
            ),
            "执行 git tag v0.2.0"
        );
    }

    #[test]
    fn promotion_timeline_keeps_early_failures_without_losing_recent_progress() {
        let mut timeline = Vec::new();
        push_timeline_step(&mut timeline, "failed", "permission_denied".into());
        for n in 0..120 {
            push_timeline_step(&mut timeline, "active", "checking".into());
            push_timeline_step(&mut timeline, "done", n.to_string());
        }
        assert_eq!(timeline.len(), TIMELINE_MAX_ITEMS);
        assert_eq!(timeline.first().unwrap().label, "permission_denied");
        assert_eq!(timeline.last().unwrap().label, "119");
        for n in 0..120 {
            push_timeline_step(&mut timeline, "failed", n.to_string());
        }
        push_timeline_step(&mut timeline, "done", "complete".into());
        assert_eq!(timeline.len(), TIMELINE_MAX_ITEMS);
        assert_eq!(timeline.last().unwrap().label, "complete");
    }

    #[test]
    fn retains_up_to_sixty_timeline_steps_and_updates_active_in_place() {
        let mut timeline = Vec::new();
        for idx in 1..=65 {
            push_timeline_step(&mut timeline, "active", format!("step {idx}"));
            push_timeline_step(&mut timeline, "done", format!("step {idx}"));
        }
        assert_eq!(timeline.len(), TIMELINE_MAX_ITEMS);
        assert_eq!(timeline.first().unwrap().label, "step 6");
        assert_eq!(timeline.last().unwrap().label, "step 65");
        assert_eq!(timeline.last().unwrap().state, "done");
    }
}
