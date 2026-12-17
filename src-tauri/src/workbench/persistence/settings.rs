//! Validate incoming saves strictly. Recovery of older preferences is deliberately lossy
//! only for individual invalid entries, not the whole configuration.
use super::{MAX_STORED_REPOSITORIES, MAX_STORED_WORKTREES};
use crate::{
    actions::types::{PersistedCustomAction, compute_prompt_hash},
    i18n::repository as copy,
    repository::{MAX_LOCAL_KEEP_PATHS_PER_REPO, is_valid_local_keep_path},
    runner,
    workbench::types::{
        PersistedRepositorySettings, PersistedWindowPreferences, WorkbenchSaveRequest,
    },
};
use std::collections::HashSet;

const MAX_PROMPT_BYTES: usize = 1024 * 1024;
const MAX_SELECTION_IDS: usize = 10_000;
const MIN_FULL_WINDOW_WIDTH: u32 = 400;
const MIN_FULL_WINDOW_HEIGHT: u32 = 480;
const MAX_STORED_WINDOW_DIMENSION: u32 = 16_384;
const MAX_STORED_WINDOW_COORD_ABS: i32 = 65_536;
const MAX_CUSTOM_ACTIONS_PER_REPO: usize = 30;
const MAX_CUSTOM_ACTION_ID_CHARS: usize = 64;
const MAX_CUSTOM_ACTION_LABEL_CHARS: usize = 48;
const MAX_CUSTOM_ACTION_PROMPT_CHARS: usize = 4_000;

fn valid_action_fields(action: &PersistedCustomAction) -> bool {
    let prompt = action.prompt.replace("\r\n", "\n");
    [
        (action.id.trim(), MAX_CUSTOM_ACTION_ID_CHARS),
        (action.label.trim(), MAX_CUSTOM_ACTION_LABEL_CHARS),
        (prompt.trim(), MAX_CUSTOM_ACTION_PROMPT_CHARS),
    ]
    .iter()
    .all(|(text, max)| !text.is_empty() && text.chars().count() <= *max)
}

fn sanitize_custom_action(raw: PersistedCustomAction) -> Option<PersistedCustomAction> {
    if !valid_action_fields(&raw) {
        return None;
    }
    let prompt = raw.prompt.replace("\r\n", "\n").trim().to_owned();
    let template_key = raw
        .template_key
        .map(|key| key.trim().to_owned())
        .filter(|key| !key.is_empty() && key.chars().count() <= MAX_CUSTOM_ACTION_ID_CHARS);
    let expected_hash = compute_prompt_hash(&prompt);
    let trusted = raw.skip_write_confirm == Some(true)
        && raw.trusted_prompt_hash.as_deref() == Some(expected_hash.as_str());
    Some(PersistedCustomAction {
        id: raw.id.trim().into(),
        label: raw.label.trim().into(),
        prompt,
        template_key,
        thinking_level: raw.thinking_level,
        skip_write_confirm: trusted.then_some(true),
        trusted_prompt_hash: trusted.then_some(expected_hash),
    })
}

fn validate_custom_actions(actions: &[PersistedCustomAction]) -> bool {
    let mut seen = HashSet::new();
    actions.len() <= MAX_CUSTOM_ACTIONS_PER_REPO
        && actions.iter().all(|action| {
            valid_action_fields(action)
                && seen.insert(action.id.trim())
                && action
                    .template_key
                    .as_ref()
                    .is_none_or(|key| key.trim().chars().count() <= MAX_CUSTOM_ACTION_ID_CHARS)
        })
}

pub(super) fn is_valid_window_preferences(prefs: &PersistedWindowPreferences) -> bool {
    prefs.full_size.is_none_or(|size| {
        (MIN_FULL_WINDOW_WIDTH..=MAX_STORED_WINDOW_DIMENSION).contains(&size.width)
            && (MIN_FULL_WINDOW_HEIGHT..=MAX_STORED_WINDOW_DIMENSION).contains(&size.height)
    }) && [prefs.full_position, prefs.compact_position]
        .into_iter()
        .flatten()
        .all(|pos| {
            pos.x.saturating_abs() <= MAX_STORED_WINDOW_COORD_ABS
                && pos.y.saturating_abs() <= MAX_STORED_WINDOW_COORD_ABS
        })
}

pub(super) fn validate_save(request: &WorkbenchSaveRequest) -> Result<(), String> {
    let locale = request.locale;
    if request.empty_prompt.len() > MAX_PROMPT_BYTES
        || request.worktrees.len() > MAX_STORED_WORKTREES
        || !request
            .window_preferences
            .as_ref()
            .is_none_or(is_valid_window_preferences)
    {
        return Err(copy::persistence_exceeds_limits(locale).into());
    }
    if request.repository_settings.len() > MAX_STORED_REPOSITORIES * 2 {
        return Err(copy::persistence_invalid_repo_settings_entry(locale).into());
    }
    let mut seen_settings = HashSet::new();
    for setting in &request.repository_settings {
        if setting.repository_id.is_empty()
            || setting.local_keep_paths.len() > MAX_LOCAL_KEEP_PATHS_PER_REPO
            || !setting
                .local_keep_paths
                .iter()
                .all(|path| is_valid_local_keep_path(path))
            || !validate_custom_actions(&setting.custom_actions)
            || !runner::validate_run_commands(&setting.run_commands)
            || !runner::validate_run_env_entries(&setting.run_shared_env)
            || !seen_settings.insert(&setting.repository_id)
        {
            return Err(copy::persistence_invalid_repo_settings_entry(locale).into());
        }
    }
    let mut seen_trees = HashSet::new();
    for tree in &request.worktrees {
        if tree.repository_id.is_empty()
            || tree.worktree_id.is_empty()
            || tree.prompt_text.len() > MAX_PROMPT_BYTES
            || tree.selected_ids.len() > MAX_SELECTION_IDS
            || tree.unselected_ids.len() > MAX_SELECTION_IDS
            || tree
                .run_discovery
                .as_ref()
                .is_some_and(|cache| !cache.is_valid())
            || !seen_trees.insert(&tree.worktree_id)
        {
            return Err(copy::persistence_invalid_worktree_entry(locale).into());
        }
    }
    Ok(())
}

pub(super) fn sanitize_repository_settings(
    entries: Vec<PersistedRepositorySettings>,
) -> Vec<PersistedRepositorySettings> {
    let mut seen = HashSet::new();
    entries
        .into_iter()
        .filter(|entry| !entry.repository_id.is_empty() && seen.insert(entry.repository_id.clone()))
        .map(|mut entry| {
            entry.local_keep_paths.clear();
            let mut seen_actions = HashSet::new();
            entry.custom_actions = entry
                .custom_actions
                .into_iter()
                .filter_map(sanitize_custom_action)
                .filter(|action| seen_actions.insert(action.id.clone()))
                .take(MAX_CUSTOM_ACTIONS_PER_REPO)
                .collect();
            entry.active_action_id = entry
                .active_action_id
                .map(|id| id.trim().to_owned())
                .filter(|id| !id.is_empty() && entry.custom_actions.iter().any(|a| a.id == *id));
            let mut seen_commands = HashSet::new();
            entry.run_commands = entry
                .run_commands
                .into_iter()
                .filter_map(runner::sanitize_run_command)
                .filter(|cmd| seen_commands.insert(cmd.id.clone()))
                .take(runner::types::MAX_RUN_COMMANDS_PER_REPO)
                .collect();
            entry.run_shared_env = runner::sanitize_run_env_entries(entry.run_shared_env);
            entry
        })
        .collect()
}
