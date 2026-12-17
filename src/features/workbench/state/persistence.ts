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
import { restoreRepositories } from './restoreRepositories';
import type { EditorId, RepositorySettings, WorkbenchState, Worktree } from './types';

interface PersistenceInputs {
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
    runDiscovery: Worktree['runDiscovery'];
    selectedIds: string[];
    unselectedIds: string[] | undefined;
    filesIfNeeded: Worktree['files'] | undefined;
    scopeVersion: string;
  }>;
}

export interface PersistenceKeySnapshot {
  persistenceKey: PersistenceInputs;
  structuralKey: string;
}

// The effect tracks immutable inputs, not the serialized request. Materialize
// the exact save key only at hydration or flush, after draft edits coalesce.
export function resolvePersistenceKeys(
  state: WorkbenchState,
  previous: PersistenceKeySnapshot | null,
): PersistenceKeySnapshot {
  const prev = previous?.persistenceKey;
  const sameStructure = prev
    && prev.locale === state.locale
    && prev.theme === state.theme
    && prev.actionApprovalMode === state.actionApprovalMode
    && prev.editor === state.editor
    && prev.defaultCommitLanguage === state.defaultCommitLanguage
    && prev.repositorySettings === state.repositorySettings
    && prev.windowPrefs.pinned === state.windowPrefs.pinned
    && prev.windowPrefs.compactMode === state.windowPrefs.compactMode
    && prev.windowPrefs.pinnedExpanded === state.windowPrefs.pinnedExpanded
    && prev.activeWorktreeId === state.activeWorktreeId
    && prev.worktreeSlices.length === state.worktrees.length
    && state.worktrees.every((tree, i) => {
      const slice = prev.worktreeSlices[i];
      return slice.worktreeId === tree.worktreeId
        && slice.selectedIds === tree.selectedIds
        && slice.scopeVersion === tree.scopeVersion;
    });
  if (sameStructure
    && prev.windowPrefs === state.windowPrefs
    && prev.navigationUsage === state.navigationUsage
    && prev.emptyPrompt === state.emptyPrompt
    && state.worktrees.every((tree, i) => {
      const slice = prev.worktreeSlices[i];
      return slice.repositoryId === tree.repositoryId
        && slice.promptText === tree.prompt.text
        && slice.runDiscovery === tree.runDiscovery
        && slice.unselectedIds === tree.unselectedIds
        && slice.filesIfNeeded === (tree.unselectedIds === undefined ? tree.files : undefined);
    })
  ) return previous;

  const structuralKey = sameStructure ? previous.structuralKey : JSON.stringify([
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

  const persistenceKey = {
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
      runDiscovery: tree.runDiscovery,
      selectedIds: tree.selectedIds,
      unselectedIds: tree.unselectedIds,
      filesIfNeeded: tree.unselectedIds === undefined ? tree.files : undefined,
      scopeVersion: tree.scopeVersion,
    })),
  };
  return { persistenceKey, structuralKey };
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
      ...(tree.runDiscovery ? { runDiscovery: tree.runDiscovery } : {}),
      selectedIds: [...tree.selectedIds],
      unselectedIds: [...(tree.unselectedIds ?? computeNormalUnselectedIds(tree.files, tree.selectedIds))],
      scopeVersion: tree.scopeVersion,
    })),
  };
}

export function hydrateWorkbench(state: WorkbenchState, restored: WorkbenchRestoreReply): WorkbenchState {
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
  const unavailableEditors = new Map<string | null, EditorId>();
  function resolveEditor(desired: EditorId, repositoryId: string | null): EditorId {
    if (installedEditors?.length && !installedEditors.includes(desired)) {
      unavailableEditors.set(repositoryId, desired);
      return installedEditors[0];
    }
    unavailableEditors.delete(repositoryId);
    return desired;
  }
  const restoredLocale = restored.locale ?? DEFAULT_APP_LOCALE;
  const restoredTheme = restored.theme ?? DEFAULT_APP_THEME;
  const restoredApprovalMode = restored.actionApprovalMode ?? DEFAULT_ACTION_APPROVAL_MODE;
  const restoredDefaultCommitLang = restored.defaultCommitLanguage ?? DEFAULT_COMMIT_LANGUAGE;
  const locale = state.settingsModified ? state.locale : restoredLocale;
  const theme = state.settingsModified ? state.theme : restoredTheme;
  const actionApprovalMode = state.settingsModified ? state.actionApprovalMode : restoredApprovalMode;
  const defaultCommitLanguage = state.settingsModified ? state.defaultCommitLanguage : restoredDefaultCommitLang;
  const desiredEditor = state.settingsModified ? state.editor : restored.editor;
  const effectiveEditor = resolveEditor(desiredEditor, null);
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
      editor: resolveEditor(entry.editor, entry.repositoryId),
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
      editor: existing?.editor ?? resolveEditor(restored.editor, snapshot.repository.id),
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
        editor: resolveEditor(cfg.editor, repositoryId),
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
    unavailableEditors: unavailableEditors.size ? unavailableEditors : undefined,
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
  const drafts = new Map(restored.worktrees.map((tree) => [tree.worktreeId, tree]));
  next = restoreRepositories(next, restored.snapshots, drafts, restored.actionSessions ?? []);
  // A folder whose .git is gone may not have a startup snapshot. Keep its saved
  // draft available by path ID until the user can open it again.
  const openIds = new Set(next.worktrees.map((tree) => tree.worktreeId));
  const unopenedPrompts = Object.fromEntries(restored.worktrees.flatMap((tree) =>
    !openIds.has(tree.worktreeId) && tree.promptText ? [[tree.worktreeId, tree.promptText]] : []));
  if (Object.keys(unopenedPrompts).length) next = { ...next, unopenedPrompts };
  next.deferredRestore = restored.writerId && restored.repositoryOrder?.length ? {
    writerId: restored.writerId,
    order: restored.repositoryOrder,
    drafts,
  } : undefined;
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
