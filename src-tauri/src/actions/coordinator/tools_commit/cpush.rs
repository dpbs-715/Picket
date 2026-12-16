//! C-Push requires exact coverage and handles sensitive-file questions before execution.
use super::super::session_helpers::{
    build_sensitive_questionnaire, resolve_frozen_file_token, summarize_user_response,
};
use super::{ActionToolContext, PiToolExecutionResult, Value, string_list};
use crate::{
    actions::{profile::SensitiveFileGuardPolicy, types::*},
    i18n,
    repository::ai_context::FrozenCPushFile,
};
use serde_json::json;
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};

pub(super) async fn commit(
    ctx: &ActionToolContext,
    call_id: &str,
    args: &Value,
) -> PiToolExecutionResult {
    let locale = ctx.locale;
    let (frozen_files, qa_confirmed) = {
        let Ok(st) = ctx.run_state.lock() else {
            return PiToolExecutionResult::error("Action run state lock is unavailable.");
        };
        if !st.running() {
            return PiToolExecutionResult::error("Commits were already settled in this run.");
        }
        (st.frozen_files.clone(), st.qa_confirmed)
    };

    let raw_skipped = string_list(args.get("skippedFileIds"));

    if !qa_confirmed && !raw_skipped.is_empty() {
        return PiToolExecutionResult::error(format!(
            "Validation error: `skippedFileIds` MUST be empty before the user confirms via `message_user`. Either include ALL {} authorized files (@1..@{}) in `groups[].fileIds`, OR call `message_user` with `questions` first.",
            frozen_files.len(),
            frozen_files.len()
        ));
    }

    let raw_groups: Vec<(String, Vec<String>, String)> = if let Some(groups_arr) =
        args.get("groups").and_then(Value::as_array)
    {
        let mut parsed = Vec::with_capacity(groups_arr.len());
        for (idx, item) in groups_arr.iter().enumerate() {
            let Some(obj) = item.as_object() else {
                return PiToolExecutionResult::error(format!(
                    "Validation error: groups[{idx}] must be an object with `fileIds` and `message`."
                ));
            };
            let g_id = obj
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.chars().take(64).collect())
                .unwrap_or_else(|| format!("group-{}", idx + 1));
            let g_files = string_list(obj.get("fileIds"));
            let g_msg = obj
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_owned();
            if g_files.is_empty() || g_msg.is_empty() {
                return PiToolExecutionResult::error(i18n::cpush::cpush_plan_empty_group_error(
                    locale,
                ));
            }
            parsed.push((g_id, g_files, g_msg));
        }
        parsed
    } else {
        let g_files = string_list(args.get("fileIds"));
        let g_msg = args
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_owned();
        if g_files.is_empty() || g_msg.is_empty() {
            return PiToolExecutionResult::error(i18n::cpush::cpush_plan_empty_group_error(locale));
        }
        vec![("group-1".into(), g_files, g_msg)]
    };

    let mut seen_ids: HashSet<String> = HashSet::with_capacity(frozen_files.len());
    let mut skipped_file_ids: Vec<String> = Vec::with_capacity(raw_skipped.len());
    for token in &raw_skipped {
        let Some(matched) = resolve_frozen_file_token(token, &frozen_files) else {
            return PiToolExecutionResult::error(format!(
                "Validation error: unauthorized skipped file reference `{token}`."
            ));
        };
        if !seen_ids.insert(matched.file_id.clone()) {
            return PiToolExecutionResult::error(format!(
                "Validation error: file `{}` appeared more than once across skippedFileIds/groups.",
                matched.path
            ));
        }
        skipped_file_ids.push(matched.file_id.clone());
    }

    let mut groups: Vec<CPushCommitGroup> = Vec::with_capacity(raw_groups.len());
    for (g_id, g_tokens, g_msg) in raw_groups {
        let mut canonical_ids = Vec::with_capacity(g_tokens.len());
        for token in &g_tokens {
            let Some(matched) = resolve_frozen_file_token(token, &frozen_files) else {
                return PiToolExecutionResult::error(format!(
                    "Validation error: unauthorized file reference `{token}` is outside the user's selected scope. Only @1..@{} are authorized.",
                    frozen_files.len()
                ));
            };
            if !seen_ids.insert(matched.file_id.clone()) {
                return PiToolExecutionResult::error(format!(
                    "Validation error: authorized file `{}` (fileId={}) was assigned to multiple commit groups. Each file must appear in exactly one group.",
                    matched.path, matched.file_id
                ));
            }
            canonical_ids.push(matched.file_id.clone());
        }
        groups.push(CPushCommitGroup {
            id: g_id,
            message: g_msg,
            file_ids: canonical_ids,
            step_request_id: None,
        });
    }

    if groups.is_empty() && skipped_file_ids.is_empty() {
        return PiToolExecutionResult::error(i18n::cpush::cpush_plan_empty_group_error(locale));
    }

    let missing: Vec<String> = frozen_files
        .iter()
        .enumerate()
        .filter(|(_, f)| !seen_ids.contains(&f.file_id))
        .map(|(idx, f)| {
            format!(
                "- @{} | fileId={} | status={} | path={}",
                idx + 1,
                f.file_id,
                f.status,
                f.path
            )
        })
        .collect();
    if !missing.is_empty() {
        return PiToolExecutionResult::error(format!(
            "Validation error: commit_exact_scope omitted {} authorized selected file(s):\n{}\nEvery authorized file (@1..@{}) must appear once in groups[].fileIds (or confirmed skippedFileIds). Re-call commit_exact_scope with all missing files included.",
            missing.len(),
            missing.join("\n"),
            frozen_files.len()
        ));
    }

    // Hard Rust sensitive-file safety net (enabled only when profile requires HardIntercept):
    if ctx.profile.sensitive_file_guard == SensitiveFileGuardPolicy::HardIntercept && !qa_confirmed
    {
        let by_id: HashMap<&str, &FrozenCPushFile> = frozen_files
            .iter()
            .map(|f| (f.file_id.as_str(), f))
            .collect();
        let sensitive_files: Vec<&FrozenCPushFile> = groups
            .iter()
            .flat_map(|g| g.file_ids.iter())
            .filter_map(|id| by_id.get(id.as_str()).copied())
            .filter(|f| crate::repository::ai_context::is_sensitive_local_file(&f.path))
            .collect();
        if !sensitive_files.is_empty() {
            let has_other = sensitive_files.len() < frozen_files.len();
            let (q_req, chips, q_title, q_scope, q_desc) =
                build_sensitive_questionnaire(locale, &sensitive_files, has_other);
            let sensitive_call_id = format!("sensitive-{call_id}");
            let (question_id, stored) = {
                let meta = ctx.persist_meta();
                let Ok(mut st) = ctx.run_state.lock() else {
                    return PiToolExecutionResult::error("Action run state lock is unavailable.");
                };
                let q_id = format!("q-{}-{}", ctx.run_id, st.qa_log.len() + 1);
                let card = q_req.to_card(&q_title);
                if !st.apply_progress(
                    ActionSessionStatus::NeedsDecision,
                    Some(sensitive_call_id.clone()),
                    None,
                ) {
                    return PiToolExecutionResult::error("Action is not running.");
                }
                st.timeline = vec![
                    WorkflowTimelineItem {
                        state: "done".into(),
                        label: i18n::cpush::cpush_timeline_frozen_count(
                            locale,
                            st.frozen_files.len(),
                        ),
                    },
                    WorkflowTimelineItem {
                        state: "active".into(),
                        label: i18n::cpush::cpush_timeline_waiting_decision(locale, &q_title),
                    },
                ];
                st.message = Some(WorkflowUiMessage {
                    id: q_id.clone(),
                    kind: "question".into(),
                    title: q_title.clone(),
                    description: q_desc,
                    scope: Some(q_scope),
                    files: Some(chips),
                    commits: None,
                    options: None,
                    links: None,
                    card: Some(card),
                    questionnaire: Some(q_req.clone()),
                    progress: None,
                });
                let stored = st.to_stored_session(&meta);
                let _ = ctx.coordinator.save_session_in_memory(&stored);
                (q_id, stored)
            };
            let waiter = match ctx.coordinator.register_pending_question(
                &ctx.run_id,
                &sensitive_call_id,
                &q_req,
                Arc::clone(&ctx.grants),
            ) {
                Ok(w) => w,
                Err(err) => return PiToolExecutionResult::error(err),
            };
            let _ = ctx
                .coordinator
                .persist_session(&ctx.storage_dir, &stored)
                .await;
            (ctx.raw_emit)(ActionProgressEvent {
                protocol_version: ACTION_PROTOCOL_VERSION,
                session: stored.to_public(),
                trusted_action_update: None,
                repository_snapshot: None,
            });

            match waiter.wait().await {
                Ok(resp) => {
                    if resp.cancelled {
                        if let Ok(mut st) = ctx.run_state.lock() {
                            st.cancel();
                        }
                        return PiToolExecutionResult {
                            ok: true,
                            content: "User cancelled sensitive-file confirmation.".into(),
                            details: Some(json!({
                                "stopAgent": true,
                                "summary": "",
                                "links": []
                            })),
                            is_error: false,
                        };
                    }
                    let (answer_label, option_id) = summarize_user_response(&q_req, &resp);
                    let chose_skip = option_id.as_deref() == Some("skip")
                        || resp.answers.iter().any(|a| {
                            a.selected_option_ids.iter().any(|id| id == "skip")
                                || a.custom_text.as_deref().is_some_and(|t| {
                                    let low = t.to_ascii_lowercase();
                                    low.contains("skip")
                                        || low.contains("exclude")
                                        || t.contains("排除")
                                        || t.contains("跳过")
                                })
                        });
                    if chose_skip {
                        let sensitive_id_set: HashSet<String> =
                            sensitive_files.iter().map(|f| f.file_id.clone()).collect();
                        for group in &mut groups {
                            group.file_ids.retain(|id| !sensitive_id_set.contains(id));
                        }
                        groups.retain(|g| !g.file_ids.is_empty());
                        for f in &sensitive_files {
                            if !skipped_file_ids.contains(&f.file_id) {
                                skipped_file_ids.push(f.file_id.clone());
                            }
                        }
                    }
                    if let Ok(mut st) = ctx.run_state.lock() {
                        st.qa_confirmed = true;
                        st.answer_call(&sensitive_call_id);
                        st.qa_log.push(CPushQaItem {
                            question_id,
                            question: q_title,
                            answer: answer_label,
                            option_id,
                        });
                    }
                }
                Err(err) => return PiToolExecutionResult::error(err),
            }
        }
    }

    let requested_push = args.get("push").and_then(Value::as_bool);
    let summary_hint = args
        .get("summary")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);

    let mut session = {
        let meta = ctx.persist_meta();
        let Ok(mut st) = ctx.run_state.lock() else {
            return PiToolExecutionResult::error("Action run state lock is unavailable.");
        };
        if requested_push == Some(false) {
            st.push_authorized = false;
        }
        if !st.running() {
            return PiToolExecutionResult::error("Action is not running.");
        }
        st.planned_groups = groups;
        st.skipped_file_ids = skipped_file_ids;
        st.next_step_index = 0;
        st.to_stored_session(&meta)
    };

    let raw_emit = Arc::clone(&ctx.raw_emit);
    let mut forward_progress = |event: ActionProgressEvent| {
        raw_emit(event);
        Ok(())
    };

    match ctx
        .coordinator
        .execute_planned_groups(
            &ctx.storage_dir,
            &ctx.store,
            &ctx.request_id,
            &mut session,
            &mut forward_progress,
        )
        .await
    {
        Ok(reply) => {
            let final_summary = summary_hint
                .or_else(|| reply.session.message.as_ref().map(|m| m.title.clone()))
                .unwrap_or_else(|| "C-Push settled.".into());
            if let Err(reason) = ctx.accept_tool_reply(reply) {
                return PiToolExecutionResult::checkpoint_failure(&reason);
            }
            if session.status == ActionSessionStatus::Failed {
                return PiToolExecutionResult::checkpoint_failure(&session.summary);
            }
            PiToolExecutionResult {
                ok: true,
                content: final_summary.clone(),
                details: Some(json!({
                    "stopAgent": true,
                    "summary": final_summary,
                    "links": []
                })),
                is_error: false,
            }
        }
        Err(err) => PiToolExecutionResult::error(err),
    }
}
