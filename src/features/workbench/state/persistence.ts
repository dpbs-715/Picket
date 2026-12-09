import { DEFAULT_ACTION_APPROVAL_MODE } from '../../../../shared/custom-action-protocol';
import { isValidRepoRelativePath } from '../../../../shared/git-read-protocol';
import { DEFAULT_APP_LOCALE, DEFAULT_COMMIT_LANGUAGE } from '../../../../shared/language-protocol';
import { DEFAULT_APP_THEME } from '../../../../shared/theme-protocol';
import {
  WINDOW_DIMENSIONS,
  type PersistedWindowPreferences,
  type WorkbenchRestoreReply,
  type WorkbenchSaveRequest,
} from '../../../../shared/workbench-persistence-protocol';
import { computeNormalUnselectedIds, defaultWindowPreferences } from './selectors';
import { toActiveActionRun, toWorktreeSessionStatus } from './sessionSync';
import { mergeSnapshot, normalizeWorktreeLocalKeep, projectWorktree, readScopeVersion } from './snapshotMerge';
import type { EditorId, RepositorySettings, WorkbenchState, Worktree } from './types';

export interface PersistenceKeySnapshot {
  locale: WorkbenchState['locale'];
  theme: WorkbenchState['theme'];
  actionApprovalMode: WorkbenchState['actionApprovalMode'];
  editor: WorkbenchState['editor'];
  defaultCommitLanguage: WorkbenchState['defaultCommitLanguage'];
  repositorySettings: WorkbenchState['repositorySettings'];
  windowPrefs: WorkbenchState['windowPrefs'];
  navigationUsage: WorkbenchState['navigationUsage'];
  activeWorktreeId: WorkbenchState['activeWorktreeId'];
  emptyPrompt: WorkbenchState['emptyPrompt'];
  worktreeSlices: Array<{
    repositoryId: string;
    worktreeId: string;
    promptText: string;
    selectedIds: string[];
    unselectedIds: string[] | undefined;
    filesIfNeeded: Worktree['files'] | undefined;
    scopeVersion: string;
  }>;
  persistenceKey: string;
  structuralKey: string;
}

/**
 * Computes persistence & structural dirty-check keys while skipping `JSON.stringify`
 * whenever high-frequency runtime fields (messages, activeRun timeline/commits,
 * dockExpanded, sessionStatus, replies) change without touching any persisted field.
 */
export function resolvePersistenceKeys(
  state: WorkbenchState,
  previous: PersistenceKeySnapshot | null,
): PersistenceKeySnapshot {
  if (
    previous
    && previous.locale === state.locale
    && previous.theme === state.theme
    && previous.actionApprovalMode === state.actionApprovalMode
    && previous.editor === state.editor
    && previous.defaultCommitLanguage === state.defaultCommitLanguage
    && previous.repositorySettings === state.repositorySettings
    && previous.windowPrefs === state.windowPrefs
    && previous.navigationUsage === state.navigationUsage
    && previous.activeWorktreeId === state.activeWorktreeId
    && previous.emptyPrompt === state.emptyPrompt
    && previous.worktreeSlices.length === state.worktrees.length
  ) {
    let allSlicesUnchanged = true;
    for (let i = 0; i < state.worktrees.length; i += 1) {
      const tree = state.worktrees[i];
      const prev = previous.worktreeSlices[i];
      const filesIfNeeded = tree.unselectedIds === undefined ? tree.files : undefined;
      if (
        prev.repositoryId !== tree.repositoryId
        || prev.worktreeId !== tree.worktreeId
        || prev.promptText !== tree.prompt.text
        || prev.selectedIds !== tree.selectedIds
        || prev.unselectedIds !== tree.unselectedIds
        || prev.filesIfNeeded !== filesIfNeeded
        || prev.scopeVersion !== tree.scopeVersion
      ) {
        allSlicesUnchanged = false;
        break;
      }
    }
    if (allSlicesUnchanged) {
      return previous;
    }
  }

  const persistenceKey = JSON.stringify(serializeWorkbenchPersistence(state, 0));
  const structuralKey = JSON.stringify([
    state.locale,
    state.theme,
    state.actionApprovalMode,
    state.editor,
    state.defaultCommitLanguage,
    state.repositorySettings,
    state.windowPrefs.pinned,
    state.windowPrefs.compactMode,
    state.windowPrefs.pinnedExpanded,
    state.activeWorktreeId,
    state.worktrees.map((tree) => [tree.worktreeId, tree.selectedIds, tree.scopeVersion]),
  ]);

  return {
    locale: state.locale,
    theme: state.theme,
    actionApprovalMode: state.actionApprovalMode,
    editor: state.editor,
    defaultCommitLanguage: state.defaultCommitLanguage,
    repositorySettings: state.repositorySettings,
    windowPrefs: state.windowPrefs,
    navigationUsage: state.navigationUsage,
    activeWorktreeId: state.activeWorktreeId,
    emptyPrompt: state.emptyPrompt,
    worktreeSlices: state.worktrees.map((tree) => ({
      repositoryId: tree.repositoryId,
      worktreeId: tree.worktreeId,
      promptText: tree.prompt.text,
      selectedIds: tree.selectedIds,
      unselectedIds: tree.unselectedIds,
      filesIfNeeded: tree.unselectedIds === undefined ? tree.files : undefined,
      scopeVersion: tree.scopeVersion,
    })),
    persistenceKey,
    structuralKey,
  };
}

export function serializeWorkbenchPersistence(state: WorkbenchState, revision: number): WorkbenchSaveRequest {
  const windowPreferences: PersistedWindowPreferences = {
    pinned: state.windowPrefs.pinned,
    compactMode: state.windowPrefs.compactMode,
    pinnedExpanded: state.windowPrefs.pinnedExpanded,
    ...(state.windowPrefs.fullSize ? { fullSize: { ...state.windowPrefs.fullSize } } : {}),
    ...(state.windowPrefs.fullPosition ? { fullPosition: { ...state.windowPrefs.fullPosition } } : {}),
    ...(state.windowPrefs.compactPosition ? { compactPosition: { ...state.windowPrefs.compactPosition } } : {}),
  };
  return {
    revision,
    locale: state.locale,
    theme: state.theme,
    actionApprovalMode: state.actionApprovalMode,
    editor: state.editor,
    defaultCommitLanguage: state.defaultCommitLanguage,
    repositorySettings: Object.entries(state.repositorySettings).map(([repositoryId, cfg]) => ({
      repositoryId,
      editor: cfg.editor,
      commitLanguage: cfg.commitLanguage,
      ...(cfg.localKeepPaths?.length ? { localKeepPaths: [...cfg.localKeepPaths] } : {}),
      ...(cfg.customActions?.length ? { customActions: cfg.customActions.map((item) => ({ ...item })) } : {}),
      ...(cfg.activeActionId ? { activeActionId: cfg.activeActionId } : {}),
      ...(cfg.runCommands?.length ? { runCommands: cfg.runCommands.map((item) => ({ ...item, ...(item.env?.length ? { env: item.env.map((e) => ({ ...e })) } : {}) })) } : {}),
      ...(cfg.runSharedEnv?.length ? { runSharedEnv: cfg.runSharedEnv.map((e) => ({ ...e })) } : {}),
    })),
    windowPreferences,
    ...(state.navigationUsage.length ? { navigationUsage: state.navigationUsage } : {}),
    activeWorktreeId: state.activeWorktreeId,
    emptyPrompt: state.emptyPrompt,
    worktrees: state.worktrees.map((tree) => ({
      repositoryId: tree.repositoryId,
      worktreeId: tree.worktreeId,
      promptText: tree.prompt.text,
      selectedIds: [...tree.selectedIds],
      unselectedIds: [...(tree.unselectedIds ?? computeNormalUnselectedIds(tree.files, tree.selectedIds))],
      scopeVersion: tree.scopeVersion,
    })),
  };
}

export function hydrateWorkbench(state: WorkbenchState, restored: WorkbenchRestoreReply): WorkbenchState {
  const persistedByWorktree = new Map(restored.worktrees.map((item) => [item.worktreeId, item]));
  const actionByWorktree = new Map((restored.actionSessions ?? []).map((item) => [item.worktreeId, item]));
  const userEditedEmpty = state.emptyPrompt.length > 0;
  const hydratedConnections = restored.connections === undefined
    ? state.connections
    : state.connections.length > 0
      ? [...restored.connections.filter((item) => !state.connections.some((existing) => existing.id === item.id)), ...state.connections]
      : restored.connections;
  const hydratedModels = restored.models === undefined
    ? state.models
    : state.models.length > 0
      ? [...restored.models.filter((item) => !state.models.some((existing) => existing.id === item.id)), ...state.models]
      : restored.models;
  const hydratedActiveModelId = restored.models === undefined
    ? state.activeModelId
    : state.activeModelId ?? restored.activeModelId ?? hydratedModels[0]?.id ?? null;
  const installedEditors = restored.installedEditors ?? state.installedEditors;
  const resolveEditor = (desired: EditorId): EditorId =>
    installedEditors && installedEditors.length > 0 && !installedEditors.includes(desired)
      ? installedEditors[0]
      : desired;
  const restoredLocale = restored.locale ?? DEFAULT_APP_LOCALE;
  const restoredTheme = restored.theme ?? DEFAULT_APP_THEME;
  const restoredApprovalMode = restored.actionApprovalMode ?? DEFAULT_ACTION_APPROVAL_MODE;
  const restoredDefaultCommitLang = restored.defaultCommitLanguage ?? DEFAULT_COMMIT_LANGUAGE;
  const locale = state.settingsModified ? state.locale : restoredLocale;
  const theme = state.settingsModified ? state.theme : restoredTheme;
  const actionApprovalMode = state.settingsModified ? state.actionApprovalMode : restoredApprovalMode;
  const defaultCommitLanguage = state.settingsModified ? state.defaultCommitLanguage : restoredDefaultCommitLang;
  const desiredEditor = state.settingsModified ? state.editor : restored.editor;
  const effectiveEditor = resolveEditor(desiredEditor);
  const repositorySettings: Record<string, RepositorySettings> = {};
  for (const entry of restored.repositorySettings ?? []) {
    const keepPaths = entry.localKeepPaths?.filter(isValidRepoRelativePath) ?? [];
    const customActions = entry.customActions?.length ? entry.customActions : undefined;
    const runCommands = entry.runCommands?.length ? entry.runCommands : undefined;
    const runSharedEnv = entry.runSharedEnv?.length ? entry.runSharedEnv : undefined;
    const activeActionId = entry.activeActionId && customActions?.some((item) => item.id === entry.activeActionId)
      ? entry.activeActionId
      : undefined;
    repositorySettings[entry.repositoryId] = {
      editor: resolveEditor(entry.editor),
      commitLanguage: entry.commitLanguage,
      ...(keepPaths.length ? { localKeepPaths: [...new Set(keepPaths)].sort() } : {}),
      ...(customActions ? { customActions } : {}),
      ...(activeActionId ? { activeActionId } : {}),
      ...(runCommands ? { runCommands } : {}),
      ...(runSharedEnv ? { runSharedEnv } : {}),
    };
  }
  for (const snapshot of restored.snapshots) {
    const snapKeep = snapshot.repository.localKeepPaths?.filter(isValidRepoRelativePath);
    const existing = repositorySettings[snapshot.repository.id];
    const mergedKeep = snapKeep !== undefined
      ? [...new Set(snapKeep)].sort()
      : existing?.localKeepPaths;
    repositorySettings[snapshot.repository.id] = {
      editor: existing?.editor ?? resolveEditor(restored.editor),
      commitLanguage: existing?.commitLanguage ?? restoredDefaultCommitLang,
      ...(mergedKeep?.length ? { localKeepPaths: mergedKeep } : {}),
      ...(existing?.customActions?.length ? { customActions: existing.customActions } : {}),
      ...(existing?.activeActionId ? { activeActionId: existing.activeActionId } : {}),
      ...(existing?.runCommands?.length ? { runCommands: existing.runCommands } : {}),
      ...(existing?.runSharedEnv?.length ? { runSharedEnv: existing.runSharedEnv } : {}),
    };
  }
  if (state.settingsModified) {
    for (const [repositoryId, cfg] of Object.entries(state.repositorySettings)) {
      const existing = repositorySettings[repositoryId];
      const keepPaths = cfg.localKeepPaths ?? existing?.localKeepPaths;
      const customActions = cfg.customActions ?? existing?.customActions;
      const runCommands = cfg.runCommands ?? existing?.runCommands;
      const runSharedEnv = cfg.runSharedEnv ?? existing?.runSharedEnv;
      const activeActionId = cfg.activeActionId !== undefined ? cfg.activeActionId : existing?.activeActionId;
      repositorySettings[repositoryId] = {
        editor: resolveEditor(cfg.editor),
        commitLanguage: cfg.commitLanguage,
        ...(keepPaths?.length ? { localKeepPaths: keepPaths } : {}),
        ...(customActions?.length ? { customActions } : {}),
        ...(activeActionId ? { activeActionId } : {}),
        ...(runCommands?.length ? { runCommands } : {}),
        ...(runSharedEnv?.length ? { runSharedEnv } : {}),
      };
    }
  }
  const restoredWindowPrefs = restored.windowPreferences
    ? {
        ...defaultWindowPreferences(),
        ...restored.windowPreferences,
        fullSize: restored.windowPreferences.fullSize
          ? {
              width: Math.max(WINDOW_DIMENSIONS.minFullWidth, restored.windowPreferences.fullSize.width),
              height: Math.max(WINDOW_DIMENSIONS.minFullHeight, restored.windowPreferences.fullSize.height),
            }
          : defaultWindowPreferences().fullSize,
      }
    : state.windowPrefs;
  let next: WorkbenchState = {
    ...state,
    locale,
    theme,
    liquidGlass: state.liquidGlass ?? restored.liquidGlass,
    actionApprovalMode,
    editor: effectiveEditor,
    defaultCommitLanguage,
    repositorySettings,
    navigationUsage: restored.navigationUsage ?? state.navigationUsage,
    windowPrefs: state.settingsModified ? state.windowPrefs : restoredWindowPrefs,
    ...(installedEditors !== undefined ? { installedEditors } : {}),
    emptyPrompt: userEditedEmpty ? state.emptyPrompt : restored.emptyPrompt,
    connections: hydratedConnections,
    models: hydratedModels,
    activeModelId: hydratedActiveModelId,
  };
  for (const snapshot of restored.snapshots) {
    if (next.repositories.some((repo) => repo.id === snapshot.repository.id)) {
      next = mergeSnapshot(next, snapshot, false);
      continue;
    }
    const repoKeepPaths = repositorySettings[snapshot.repository.id]?.localKeepPaths ?? [];
    const keepSet = new Set(repoKeepPaths);
    const hasSnapshotKeepList = snapshot.repository.localKeepPaths !== undefined || repoKeepPaths.length > 0;
    const worktrees = snapshot.worktrees.map((rawIncoming): Worktree => {
      const incoming = normalizeWorktreeLocalKeep(rawIncoming, keepSet, hasSnapshotKeepList);
      const base = projectWorktree(incoming);
      const saved = persistedByWorktree.get(incoming.worktreeId);
      const savedAction = actionByWorktree.get(incoming.worktreeId);
      const withSavedPrompt: Worktree = !saved ? base : incoming.readError || saved.repositoryId !== incoming.repositoryId
        ? { ...base, prompt: { text: saved.promptText, revision: 0 } }
        : (() => {
        let selectedIds = saved.unselectedIds !== undefined
          ? (() => {
              const savedSelectedSet = new Set(saved.selectedIds);
              const savedUnselectedSet = new Set(saved.unselectedIds);
              return incoming.files
                .filter((file) => (file.localKeep || file.submodule ? savedSelectedSet.has(file.id) : !savedUnselectedSet.has(file.id)))
                .map((file) => file.id);
            })()
          : saved.selectedIds.filter((id) => incoming.files.some((file) => file.id === id));
        const submoduleIds = new Set(incoming.files.filter((file) => file.submodule).map((file) => file.id));
        if (submoduleIds.size && readScopeVersion({ ...base, selectedIds }) !== saved.scopeVersion) {
          selectedIds = selectedIds.filter((id) => !submoduleIds.has(id));
        }
        const unselectedIds = computeNormalUnselectedIds(incoming.files, selectedIds);
        const scopeVersion = readScopeVersion({ ...base, selectedIds });
        return {
          ...base,
          selectedIds,
          unselectedIds,
          scopeVersion,
          prompt: { text: saved.promptText, revision: 0 },
        };
      })();
      if (savedAction && !incoming.readError && savedAction.repositoryId === incoming.repositoryId
        && (savedAction.gitMetadataId === undefined || savedAction.gitMetadataId === incoming.gitMetadataId)
        && (savedAction.gitMetadataId !== undefined || incoming.head !== null || !savedAction.commits.length)
        && (savedAction.status !== 'idle' || Boolean(savedAction.message))) {
        const nextStatus = toWorktreeSessionStatus(savedAction.status);
        const keepRun = savedAction.status !== 'idle'
          && savedAction.status !== 'cancelled'
          && !(savedAction.status === 'failed' && !savedAction.message);
        return {
          ...withSavedPrompt,
          sessionId: savedAction.sessionId || withSavedPrompt.sessionId,
          sessionStatus: nextStatus,
          messages: savedAction.message ? [savedAction.message] : [],
          dockExpanded: false,
          activeRun: keepRun
            // The restored draft may have been written for the next run. Its new
            // in-memory revision cannot prove it was the draft used by this run.
            ? toActiveActionRun(savedAction, withSavedPrompt.sessionId, withSavedPrompt.scopeVersion)
            : undefined,
        };
      }
      return withSavedPrompt;
    });
    next = {
      ...next,
      repositories: [
        ...next.repositories,
        {
          ...snapshot.repository,
          ...(repoKeepPaths.length ? { localKeepPaths: repoKeepPaths } : { localKeepPaths: undefined }),
          readSequence: snapshot.readSequence,
        },
      ],
      worktrees: [...next.worktrees, ...worktrees],
    };
  }
  // A folder whose .git is gone may not have a startup snapshot. Keep its saved
  // draft available by path ID until the user can open it again.
  const openIds = new Set(next.worktrees.map((tree) => tree.worktreeId));
  const unopenedPrompts = Object.fromEntries(restored.worktrees.flatMap((tree) =>
    !openIds.has(tree.worktreeId) && tree.promptText ? [[tree.worktreeId, tree.promptText]] : []));
  if (Object.keys(unopenedPrompts).length) next = { ...next, unopenedPrompts };
  if (state.navigationRevision === 0 && state.activeWorktreeId === null) {
    next = {
      ...next,
      activeWorktreeId: restored.activeWorktreeId && next.worktrees.some((tree) => tree.worktreeId === restored.activeWorktreeId)
        ? restored.activeWorktreeId
        : next.worktrees[0]?.worktreeId ?? null,
    };
  }
  return next;
}
