//! Local workbench persistence (UI locale, editor preference, default commit language,
//! per-repository settings, opened repositories, and per-worktree extra prompts, selections,
//! tabs, UI scope versions, and menu usage counts).
//! Never stores API keys or Git write tokens; repository paths come only from Rust.
mod appearance;
mod navigation_usage;
mod removal;
mod restore;
mod settings;

pub(crate) use appearance::read_persisted_appearance;

use super::types::*;
use crate::{
    actions::types::{ActionApprovalMode, deserialize_approval_mode_or_default},
    i18n::{LanguageKind, deserialize_language_or_default},
    repository::{
        ExportedLocalKeep, MAX_LOCAL_KEEP_PATHS_PER_REPO, RepositoryStore, display_with_locale,
        file_id_for_path, is_valid_local_keep_path, types::EditorKind,
    },
    storage,
};
use navigation_usage::sanitize_navigation_usage;
use serde::{Deserialize, Serialize};
use settings::{is_valid_window_preferences, sanitize_repository_settings, validate_save};
use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::Arc,
};

type Result<T> = std::result::Result<T, String>;

const STORAGE_VERSION: u8 = 2;
const LEGACY_V1_STORAGE_VERSION: u8 = 1;
const STORAGE_FILE: &str = "workbench-state.json";
const MAX_STORED_REPOSITORIES: usize = 32;
const MAX_STORED_WORKTREES: usize = 128;
#[derive(Default)]
struct WorkbenchWriter {
    id: u32,
    revision: u64,
    deferred: Vec<StoredRepository>,
}

impl WorkbenchWriter {
    fn ensure_current(&self, id: u32) -> Result<()> {
        if id == 0 || self.id != id {
            return Err("The workbench connection has changed".into());
        }
        Ok(())
    }
}

#[derive(Clone, Default)]
pub struct WorkbenchPersistence {
    writer: Arc<tokio::sync::Mutex<WorkbenchWriter>>,
    restore_gate: Arc<tokio::sync::Mutex<()>>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredRepository {
    repository_id: String,
    root_path: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredLocalKeep {
    common_dir: String,
    paths: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredWorkbenchFile {
    version: u8,
    #[serde(default, deserialize_with = "deserialize_language_or_default")]
    locale: LanguageKind,
    #[serde(default, deserialize_with = "deserialize_theme_or_default")]
    theme: ThemeKind,
    #[serde(
        default,
        alias = "trayLiquidGlass",
        skip_serializing_if = "Option::is_none"
    )]
    liquid_glass: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_approval_mode_or_default")]
    action_approval_mode: ActionApprovalMode,
    editor: EditorKind,
    #[serde(default, deserialize_with = "deserialize_language_or_default")]
    default_commit_language: LanguageKind,
    #[serde(default)]
    repository_settings: Vec<PersistedRepositorySettings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    window_preferences: Option<PersistedWindowPreferences>,
    #[serde(default)]
    local_keep: Vec<StoredLocalKeep>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    navigation_usage: Vec<PersistedRepositoryUsage>,
    active_worktree_id: Option<String>,
    empty_prompt: String,
    repositories: Vec<StoredRepository>,
    worktrees: Vec<PersistedWorktreeState>,
}

impl StoredWorkbenchFile {
    fn empty(locale: LanguageKind) -> Self {
        Self {
            version: STORAGE_VERSION,
            locale,
            theme: ThemeKind::System,
            liquid_glass: None,
            action_approval_mode: ActionApprovalMode::Auto,
            editor: EditorKind::Idea,
            default_commit_language: LanguageKind::En,
            repository_settings: Vec::new(),
            window_preferences: None,
            local_keep: Vec::new(),
            navigation_usage: Vec::new(),
            active_worktree_id: None,
            empty_prompt: String::new(),
            repositories: Vec::new(),
            worktrees: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyV1WorktreeState {
    repository_id: String,
    worktree_id: String,
    #[expect(dead_code)]
    draft_text: String,
    #[expect(dead_code)]
    draft_editing: bool,
    #[expect(dead_code)]
    draft_outdated: bool,
    selected_ids: Vec<String>,
    scope_version: String,
    tab: WorkbenchTab,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyV1WorkbenchFile {
    version: u8,
    #[serde(default, deserialize_with = "deserialize_language_or_default")]
    locale: LanguageKind,
    editor: EditorKind,
    #[serde(default, deserialize_with = "deserialize_language_or_default")]
    default_commit_language: LanguageKind,
    #[serde(default)]
    repository_settings: Vec<PersistedRepositorySettings>,
    #[serde(default)]
    local_keep: Vec<StoredLocalKeep>,
    active_worktree_id: Option<String>,
    #[expect(dead_code)]
    empty_draft: String,
    #[expect(dead_code)]
    empty_editing: bool,
    repositories: Vec<StoredRepository>,
    worktrees: Vec<LegacyV1WorktreeState>,
}

fn empty_restore_reply(warning: Option<String>) -> WorkbenchRestoreReply {
    WorkbenchRestoreReply {
        writer_id: 0,
        protocol_version: STORAGE_VERSION,
        locale: LanguageKind::En,
        theme: ThemeKind::System,
        liquid_glass: None,
        action_approval_mode: ActionApprovalMode::Auto,
        editor: EditorKind::Idea,
        default_commit_language: LanguageKind::En,
        repository_settings: Vec::new(),
        window_preferences: None,
        installed_editors: None,
        navigation_usage: Vec::new(),
        active_worktree_id: None,
        empty_prompt: String::new(),
        worktrees: Vec::new(),
        snapshots: Vec::new(),
        repository_order: Vec::new(),
        connections: None,
        models: None,
        active_model_id: None,
        action_sessions: None,
        warning,
    }
}

fn parse_workbench_bytes(bytes: &[u8]) -> Option<StoredWorkbenchFile> {
    if let Ok(parsed) = serde_json::from_slice::<StoredWorkbenchFile>(bytes)
        && parsed.version == STORAGE_VERSION
        && parsed
            .window_preferences
            .as_ref()
            .is_none_or(is_valid_window_preferences)
    {
        return Some(parsed);
    }
    if let Ok(v1) = serde_json::from_slice::<LegacyV1WorkbenchFile>(bytes)
        && v1.version == LEGACY_V1_STORAGE_VERSION
    {
        return Some(StoredWorkbenchFile {
            version: STORAGE_VERSION,
            locale: v1.locale,
            theme: ThemeKind::System,
            liquid_glass: None,
            action_approval_mode: ActionApprovalMode::Auto,
            editor: v1.editor,
            default_commit_language: v1.default_commit_language,
            repository_settings: v1.repository_settings,
            window_preferences: None,
            local_keep: v1.local_keep,
            navigation_usage: Vec::new(),
            active_worktree_id: v1.active_worktree_id,
            // Discard legacy v1 commit message drafts silently upon upgrading to v2:
            empty_prompt: String::new(),
            repositories: v1.repositories,
            worktrees: v1
                .worktrees
                .into_iter()
                .map(|wt| PersistedWorktreeState {
                    repository_id: wt.repository_id,
                    worktree_id: wt.worktree_id,
                    prompt_text: String::new(),
                    selected_ids: wt.selected_ids,
                    unselected_ids: Vec::new(),
                    scope_version: wt.scope_version,
                    tab: Some(wt.tab),
                })
                .collect(),
        });
    }
    None
}

fn read_existing_valid_unlocked(path: &Path) -> Option<StoredWorkbenchFile> {
    let bytes = fs::read(path).ok()?;
    let parsed = parse_workbench_bytes(&bytes);
    if parsed.is_none() {
        storage::backup_corrupt_copy(path, &bytes);
    }
    parsed
}

fn read_existing_valid(path: &Path) -> Option<StoredWorkbenchFile> {
    storage::with_file_lock(path, || Ok(read_existing_valid_unlocked(path)))
        .ok()
        .flatten()
}

async fn read_existing_valid_async(path: PathBuf) -> Option<StoredWorkbenchFile> {
    storage::run_blocking_locked(path.clone(), move || {
        Ok(read_existing_valid_unlocked(&path))
    })
    .await
    .ok()
    .flatten()
}

/// Fast, read-only lookup of persisted window geometry & mode preferences for native startup
/// pre-positioning before the main window becomes visible. Performs zero Git I/O.
pub fn read_persisted_window_preferences(storage_dir: &Path) -> Option<PersistedWindowPreferences> {
    let stored = read_existing_valid(&storage_dir.join(STORAGE_FILE))?;
    stored.window_preferences
}

pub(crate) fn read_persisted_action_approval_mode(
    storage_dir: &Path,
) -> Option<ActionApprovalMode> {
    read_existing_valid(&storage_dir.join(STORAGE_FILE)).map(|stored| stored.action_approval_mode)
}

fn merge_stored_local_keep(
    store: &RepositoryStore,
    previous: Option<&StoredWorkbenchFile>,
    locale: LanguageKind,
) -> Result<Vec<StoredLocalKeep>> {
    let ExportedLocalKeep {
        entries: live_entries,
        known_common_dirs,
    } = store.export_persisted_local_keep(locale)?;
    let mut merged = BTreeMap::<String, Vec<String>>::new();
    for (common_dir, paths) in live_entries {
        merged.insert(common_dir, paths);
    }
    if let Some(prev) = previous {
        for existing in &prev.local_keep {
            if merged.len() >= MAX_STORED_REPOSITORIES * 2 {
                break;
            }
            if existing.common_dir.is_empty() || known_common_dirs.contains(&existing.common_dir) {
                continue;
            }
            let canon_known = fs::canonicalize(&existing.common_dir)
                .ok()
                .and_then(|canon| canon.to_str().map(str::to_owned))
                .is_some_and(|canon_str| known_common_dirs.contains(&canon_str));
            if canon_known {
                continue;
            }
            let sanitized: BTreeSet<String> = existing
                .paths
                .iter()
                .filter(|path| is_valid_local_keep_path(path))
                .take(MAX_LOCAL_KEEP_PATHS_PER_REPO)
                .cloned()
                .collect();
            if !sanitized.is_empty() {
                merged.insert(existing.common_dir.clone(), sanitized.into_iter().collect());
            }
        }
    }
    Ok(merged
        .into_iter()
        .map(|(common_dir, paths)| StoredLocalKeep { common_dir, paths })
        .collect())
}

// Use the same membership merge for an autosave and an immediate Local Keep write.
// A partially scanned registry must not move the selected repository to the front on disk.
fn saved_repositories(
    store: &RepositoryStore,
    previous: Option<&StoredWorkbenchFile>,
    locale: LanguageKind,
    restoring: bool,
) -> Result<(Vec<StoredRepository>, HashSet<String>)> {
    let mut repositories = Vec::new();
    let mut opened = HashSet::new();
    for (repository_id, root) in store.registered_roots()? {
        opened.insert(repository_id.clone());
        repositories.push(StoredRepository {
            repository_id,
            root_path: display_with_locale(&root, locale)?,
        });
    }
    if let Some(previous) = previous {
        for existing in &previous.repositories {
            if repositories.len() >= MAX_STORED_REPOSITORIES {
                break;
            }
            if !opened.contains(&existing.repository_id) {
                repositories.push(existing.clone());
            }
        }
        if restoring {
            let rank: BTreeMap<_, _> = previous
                .repositories
                .iter()
                .enumerate()
                .map(|(i, repo)| (&repo.repository_id, i))
                .collect();
            repositories
                .sort_by_key(|repo| rank.get(&repo.repository_id).copied().unwrap_or(usize::MAX));
        }
    }
    Ok((repositories, opened))
}

async fn write_workbench_file_async(
    storage_dir: &Path,
    file_path: &Path,
    payload: StoredWorkbenchFile,
) -> Result<()> {
    let dir = storage_dir.to_path_buf();
    let target = file_path.to_path_buf();
    storage::run_blocking_locked(target.clone(), move || {
        storage::write_json_atomic(&dir, &target, &payload, false)
    })
    .await
}

impl WorkbenchPersistence {
    pub async fn save(
        &self,
        storage_dir: &Path,
        store: &RepositoryStore,
        request: WorkbenchSaveRequest,
    ) -> Result<bool> {
        let locale = request.locale;
        validate_save(&request)?;
        let mut writer = self.writer.lock().await;
        if request.writer_id != writer.id || request.revision <= writer.revision {
            return Ok(false);
        }

        let file_path = storage_dir.join(STORAGE_FILE);
        let previous = read_existing_valid_async(file_path.clone()).await;
        let (repositories, opened_repo_ids) = saved_repositories(
            store,
            previous.as_ref(),
            locale,
            !writer.deferred.is_empty(),
        )?;

        let mut repository_settings = sanitize_repository_settings(request.repository_settings);
        if let Some(previous_state) = &previous {
            let incoming_setting_ids: HashSet<String> = repository_settings
                .iter()
                .map(|item| item.repository_id.clone())
                .collect();
            for existing_setting in &previous_state.repository_settings {
                if repository_settings.len() >= MAX_STORED_REPOSITORIES {
                    break;
                }
                if !existing_setting.repository_id.is_empty()
                    && !incoming_setting_ids.contains(&existing_setting.repository_id)
                {
                    let mut cloned = existing_setting.clone();
                    cloned.local_keep_paths.clear();
                    repository_settings.push(cloned);
                }
            }
        }

        let local_keep = merge_stored_local_keep(store, previous.as_ref(), locale)?;
        let liquid_glass = previous.as_ref().and_then(|prev| prev.liquid_glass);

        let window_preferences = request.window_preferences.or_else(|| {
            previous
                .as_ref()
                .and_then(|prev| prev.window_preferences.clone())
        });

        let mut worktrees = request.worktrees;
        if let Some(previous_state) = previous {
            // An autosave can race a completed scan before the window receives it.
            // Only retire missing trees for a repository actually included in this save.
            let presented: HashSet<_> = worktrees
                .iter()
                .map(|tree| tree.repository_id.clone())
                .collect();
            let incoming_ids: HashSet<String> = worktrees
                .iter()
                .map(|item| item.worktree_id.clone())
                .collect();
            for existing_tree in previous_state.worktrees {
                if worktrees.len() >= MAX_STORED_WORKTREES {
                    break;
                }
                if (!opened_repo_ids.contains(&existing_tree.repository_id)
                    || !presented.contains(&existing_tree.repository_id))
                    && !incoming_ids.contains(&existing_tree.worktree_id)
                {
                    worktrees.push(existing_tree);
                }
            }
        }

        let navigation_usage = sanitize_navigation_usage(
            request.navigation_usage,
            &repositories,
            &repository_settings,
        );
        let payload = StoredWorkbenchFile {
            version: STORAGE_VERSION,
            locale,
            theme: request.theme,
            liquid_glass,
            action_approval_mode: request.action_approval_mode,
            editor: request.editor,
            default_commit_language: request.default_commit_language,
            repository_settings,
            window_preferences,
            local_keep,
            navigation_usage,
            active_worktree_id: request.active_worktree_id,
            empty_prompt: request.empty_prompt,
            repositories,
            worktrees,
        };
        write_workbench_file_async(storage_dir, &file_path, payload).await?;
        writer.revision = request.revision;
        Ok(true)
    }

    pub async fn sync_local_keep(
        &self,
        storage_dir: &Path,
        store: &RepositoryStore,
        repository_id: &str,
        removed_selection_paths: &[String],
        locale: LanguageKind,
    ) -> Result<()> {
        let writer = self.writer.lock().await;
        let file_path = storage_dir.join(STORAGE_FILE);
        let previous = read_existing_valid_async(file_path.clone()).await;
        let (repositories, _) = saved_repositories(
            store,
            previous.as_ref(),
            locale,
            !writer.deferred.is_empty(),
        )?;

        let local_keep = merge_stored_local_keep(store, previous.as_ref(), locale)?;
        let removed_ids: HashSet<String> = removed_selection_paths
            .iter()
            .map(|path| file_id_for_path(path))
            .collect();

        let payload = if let Some(mut prev) = previous {
            prev.repositories = repositories;
            prev.local_keep = local_keep;
            prev.repository_settings = sanitize_repository_settings(prev.repository_settings);
            if !removed_ids.is_empty() {
                for tree in &mut prev.worktrees {
                    if tree.repository_id == repository_id {
                        tree.selected_ids.retain(|id| !removed_ids.contains(id));
                        tree.unselected_ids.retain(|id| !removed_ids.contains(id));
                    }
                }
            }
            prev
        } else {
            StoredWorkbenchFile {
                local_keep,
                repositories,
                ..StoredWorkbenchFile::empty(locale)
            }
        };
        write_workbench_file_async(storage_dir, &file_path, payload).await
    }
}
