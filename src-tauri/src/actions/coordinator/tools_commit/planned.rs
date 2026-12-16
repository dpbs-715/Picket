//! C-Push and retry share the same attempt journal and durable boundaries.
use super::super::{
    CustomActionCoordinator,
    session_helpers::{file_basename, summarize_commits},
};
use crate::{
    actions::types::*,
    error::{AppError, AppErrorCode},
    i18n,
    repository::{
        RepositoryStore,
        ai_context::FrozenCPushFile,
        remote::PushDestination,
        types::{CommitRequest, RepositorySnapshot},
    },
};
use std::{collections::HashMap, path::Path};

impl CustomActionCoordinator {
    /// Deterministic sequential execution of planned commit groups (used by C-Push fast path and
    /// `RetryRemainingCommits` host recovery).
    pub(in crate::actions::coordinator) async fn execute_planned_groups(
        &self,
        storage_dir: &Path,
        repo_store: &RepositoryStore,
        request_id: &str,
        session: &mut StoredActionSession,
        on_progress: &mut (impl FnMut(ActionProgressEvent) -> Result<(), String> + Send),
    ) -> Result<ActionCommandReply, String> {
        let locale = session.locale;
        let total = session.planned_groups.len();
        if total == 0 {
            let read_target = session.read_target();
            if session.can_push()
                && let Ok((live_remote, snap)) = repo_store
                    .inspect_live_remote_status(&read_target, false, locale)
                    .await
                && live_remote.ahead > 0
            {
                return self
                    .sync_and_push_session(
                        storage_dir,
                        repo_store,
                        request_id,
                        session,
                        PushDestination::Untracked(None),
                        Some(snap),
                        on_progress,
                    )
                    .await;
            }
            session.finish(ActionOutcome::Skipped);
            session.timeline = vec![WorkflowTimelineItem {
                state: "done".into(),
                label: i18n::cpush::cpush_timeline_all_skipped(locale).into(),
            }];
            let title: String = i18n::cpush::cpush_all_skipped_title(locale).into();
            session.summary = title.clone();
            session.message = Some(WorkflowUiMessage {
                id: format!("done-skipped-{}", session.run_id),
                kind: "done".into(),
                title,
                description: i18n::cpush::cpush_all_skipped_desc(locale).into(),
                scope: Some(session.branch.clone()),
                files: None,
                commits: None,
                options: None,
                links: None,
                card: None,
                questionnaire: None,
                progress: None,
            });
            self.publish_outcome(storage_dir, session).await?;
            let public = session.to_public();
            let _ = on_progress(ActionProgressEvent {
                protocol_version: ACTION_PROTOCOL_VERSION,
                session: public.clone(),
                trusted_action_update: None,
                repository_snapshot: None,
            });
            return Ok(ActionCommandReply {
                protocol_version: ACTION_PROTOCOL_VERSION,
                kind: "action",
                request_id: request_id.to_owned(),
                session: public,
                trusted_action_update: None,
                repository_snapshot: None,
            });
        }

        let by_id: HashMap<String, usize> = session
            .frozen_files
            .iter()
            .enumerate()
            .map(|(index, file)| (file.file_id.clone(), index))
            .collect();
        // A missing frozen file must never silently shrink a retried group.
        if session.commits.len() != session.next_step_index
            || session.next_step_index >= total
            || session.planned_groups[session.next_step_index..]
                .iter()
                .any(|g| {
                    g.file_ids.is_empty() || g.file_ids.iter().any(|id| !by_id.contains_key(id))
                })
        {
            return Err(i18n::cpush::cpush_no_retry_remaining_error(locale).into());
        }
        let read_target = session.read_target();
        let mut latest_snapshot: Option<RepositorySnapshot> = None;

        while session.next_step_index < total {
            let step_idx = session.next_step_index;
            let step_id = format!("{request_id}-s{}", step_idx + 1);
            session.planned_groups[step_idx].step_request_id = Some(step_id.clone());
            let group = session.planned_groups[step_idx].clone();
            let step_title = group
                .message
                .lines()
                .next()
                .unwrap_or_else(|| i18n::cpush::cpush_commit_changes_fallback(locale))
                .to_owned();

            session.begin_phase(ActionPhase::Committing)?;
            let mut timeline: Vec<WorkflowTimelineItem> = session
                .commits
                .iter()
                .enumerate()
                .map(|(i, c)| WorkflowTimelineItem {
                    state: "done".into(),
                    label: i18n::cpush::cpush_timeline_step_done(
                        locale,
                        i + 1,
                        total,
                        &c.short_oid,
                        &c.title,
                    ),
                })
                .collect();
            timeline.push(WorkflowTimelineItem {
                state: "active".into(),
                label: i18n::cpush::cpush_timeline_step_writing(
                    locale,
                    step_idx + 1,
                    total,
                    &step_title,
                ),
            });
            session.timeline = timeline;
            session.message = Some(WorkflowUiMessage {
                id: format!("progress-{}-step-{}", session.run_id, step_idx + 1),
                kind: "progress".into(),
                title: i18n::cpush::cpush_progress_step_title(locale, step_idx + 1, total),
                description: step_title.clone(),
                scope: Some(i18n::cpush::cpush_progress_step_scope(
                    locale,
                    &session.branch,
                    group.file_ids.len(),
                )),
                files: None,
                commits: (!session.commits.is_empty()).then(|| summarize_commits(&session.commits)),
                options: None,
                links: None,
                card: None,
                questionnaire: None,
                progress: Some(WorkflowMessageProgress {
                    completed: step_idx as u32,
                    total: total as u32,
                    label: i18n::cpush::cpush_progress_step_label(locale, step_idx + 1, total),
                }),
            });
            // Persist the plan and the actual attempt ID before touching Git, even on step one.
            if self.persist_session(storage_dir, session).await.is_err() {
                return self.stop_after_checkpoint_failure(session, request_id, latest_snapshot);
            }
            self.save_session_in_memory(session)?;
            let _ = on_progress(ActionProgressEvent {
                protocol_version: ACTION_PROTOCOL_VERSION,
                session: session.to_public(),
                trusted_action_update: None,
                repository_snapshot: latest_snapshot.clone(),
            });

            let expected_head = if step_idx == 0 {
                session.initial_head.clone()
            } else {
                Some(session.commits[step_idx - 1].oid.clone())
            };
            let step_frozen_files: Vec<FrozenCPushFile> = group
                .file_ids
                .iter()
                .map(|id| session.frozen_files[by_id[id]].clone())
                .collect();

            let step_outcome = async {
                let (_, selections) = repo_store
                    .resolve_cpush_step_selections(
                        &read_target,
                        &session.branch,
                        expected_head.as_deref(),
                        &step_frozen_files,
                        locale,
                    )
                    .await
                    .map_err(|msg| AppError::git(AppErrorCode::CommitScopeChanged, msg))?;
                let step_req = CommitRequest {
                    request_id: step_id,
                    target: read_target.clone(),
                    selections,
                    message: group.message.clone(),
                    push: false,
                    locale,
                };
                repo_store.commit(&step_req).await
            }
            .await;

            match step_outcome {
                Ok((snapshot, commit_info)) => {
                    latest_snapshot = Some(snapshot);
                    session.commits.push(CPushLandedCommit {
                        oid: commit_info.oid,
                        short_oid: commit_info.short_oid,
                        title: commit_info.title,
                        branch: commit_info.branch,
                        file_ids: group.file_ids.clone(),
                    });
                    session.committed_file_ids.extend(group.file_ids.clone());
                    session.next_step_index = step_idx + 1;
                    if self.persist_session(storage_dir, session).await.is_err() {
                        return self.stop_after_checkpoint_failure(
                            session,
                            request_id,
                            latest_snapshot,
                        );
                    }
                    self.save_session_in_memory(session)?;
                }
                Err(err) => {
                    let refreshed = repo_store
                        .refresh_with_locale(&read_target, locale)
                        .await
                        .ok();
                    let retryable = !err.is_unsupported_commit_guard()
                        && refreshed.as_ref().is_some_and(|snapshot| {
                            snapshot
                                .worktrees
                                .iter()
                                .any(|tree| session.plan_matches_tree(tree))
                        });
                    latest_snapshot = refreshed.or(latest_snapshot);
                    let failed_chips: Vec<WorkflowMessageFileChip> = step_frozen_files
                        .iter()
                        .map(|f| WorkflowMessageFileChip {
                            id: f.file_id.clone(),
                            label: file_basename(&f.path),
                            badge: (f.range_kind == "partial")
                                .then(|| i18n::cpush::cpush_partial_badge(locale).into()),
                        })
                        .collect();
                    let commit_summaries = summarize_commits(&session.commits);
                    let mut failed_timeline: Vec<WorkflowTimelineItem> = session
                        .commits
                        .iter()
                        .enumerate()
                        .map(|(i, c)| WorkflowTimelineItem {
                            state: "done".into(),
                            label: i18n::cpush::cpush_timeline_step_done(
                                locale,
                                i + 1,
                                total,
                                &c.short_oid,
                                &c.title,
                            ),
                        })
                        .collect();
                    failed_timeline.push(WorkflowTimelineItem {
                        state: "failed".into(),
                        label: i18n::cpush::cpush_timeline_step_paused(
                            locale,
                            step_idx + 1,
                            total,
                            &step_title,
                        ),
                    });

                    session.pause_commits(retryable);
                    let options = super::super::recovery_options::commit_options(session, false);
                    let err_message = err.message;
                    let description = if session.can_retry_remaining() {
                        i18n::cpush::cpush_step_paused_desc(locale, &err_message, step_idx > 0)
                    } else {
                        i18n::cpush::cpush_step_blocked_desc(locale, &err_message, step_idx > 0)
                    };
                    let title = i18n::cpush::cpush_step_paused_title(locale, step_idx, total);

                    session.timeline = failed_timeline;
                    session.summary = title.clone();
                    session.message = Some(WorkflowUiMessage {
                        id: format!("err-{request_id}-step-{}", step_idx + 1),
                        kind: "error".into(),
                        title,
                        description,
                        scope: Some(i18n::cpush::cpush_step_scope(locale, step_idx + 1, total)),
                        files: (!failed_chips.is_empty()).then_some(failed_chips),
                        commits: (!commit_summaries.is_empty()).then_some(commit_summaries),
                        options: Some(options),
                        links: None,
                        card: None,
                        questionnaire: None,
                        progress: None,
                    });
                    self.publish_outcome(storage_dir, session).await?;
                    let public = session.to_public();
                    let _ = on_progress(ActionProgressEvent {
                        protocol_version: ACTION_PROTOCOL_VERSION,
                        session: public.clone(),
                        trusted_action_update: None,
                        repository_snapshot: latest_snapshot.clone(),
                    });
                    return Ok(ActionCommandReply {
                        protocol_version: ACTION_PROTOCOL_VERSION,
                        kind: "action",
                        request_id: request_id.to_owned(),
                        session: public,
                        trusted_action_update: None,
                        repository_snapshot: latest_snapshot,
                    });
                }
            }
        }

        if !session.can_push() {
            session.finish(ActionOutcome::CommittedOnly);
            let commit_summaries = summarize_commits(&session.commits);
            let mut done_timeline: Vec<WorkflowTimelineItem> = session
                .commits
                .iter()
                .enumerate()
                .map(|(i, c)| WorkflowTimelineItem {
                    state: "done".into(),
                    label: i18n::cpush::cpush_timeline_step_done(
                        locale,
                        i + 1,
                        total,
                        &c.short_oid,
                        &c.title,
                    ),
                })
                .collect();
            done_timeline.push(WorkflowTimelineItem {
                state: "done".into(),
                label: i18n::cpush::cpush_timeline_local_only_done(locale).into(),
            });
            session.timeline = done_timeline;
            let title = i18n::cpush::cpush_local_only_done_title(locale, session.commits.len());
            session.summary = title.clone();
            session.message = Some(WorkflowUiMessage {
                id: format!("done-commit-only-{}", session.run_id),
                kind: "done".into(),
                title,
                description: i18n::cpush::cpush_local_only_done_desc(locale).into(),
                scope: Some(session.branch.clone()),
                files: None,
                commits: Some(commit_summaries),
                options: None,
                links: None,
                card: None,
                questionnaire: None,
                progress: None,
            });
            self.publish_outcome(storage_dir, session).await?;
            let public = session.to_public();
            let _ = on_progress(ActionProgressEvent {
                protocol_version: ACTION_PROTOCOL_VERSION,
                session: public.clone(),
                trusted_action_update: None,
                repository_snapshot: latest_snapshot.clone(),
            });
            return Ok(ActionCommandReply {
                protocol_version: ACTION_PROTOCOL_VERSION,
                kind: "action",
                request_id: request_id.to_owned(),
                session: public,
                trusted_action_update: None,
                repository_snapshot: latest_snapshot,
            });
        }

        self.sync_and_push_session(
            storage_dir,
            repo_store,
            request_id,
            session,
            PushDestination::Untracked(None),
            latest_snapshot,
            on_progress,
        )
        .await
    }
}
