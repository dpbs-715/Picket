import type {
  PersistedBranchUsage,
  PersistedRepositorySettings,
  PersistedRepositoryUsage,
  PersistedRunCommandUsage,
  PersistedWindowPreferences,
  PersistedWorktreeState,
  WindowPosition,
  WindowSize,
  WorkbenchRestoreReply,
  WorkbenchSaveRequest,
  WorkbenchRepositoryBatch,
} from './generated';
import {
  CUSTOM_ACTION_LIMITS,
  decodeActionSessionSnapshot,
  decodeCustomActionConfig,
  isActionApprovalMode,
  type CustomActionConfig,
} from './custom-action-protocol';
import {
  RUN_COMMAND_LIMITS,
  decodeDiscoveredCommands,
  decodeRunCommandConfig,
  decodeRunEnvEntries,
  type RunCommandConfig,
  type RunEnvEntry,
} from './run-protocol';
import { decodeGitReadReply, GIT_READ_PROTOCOL_VERSION, isValidRepoRelativePath } from './git-read-protocol';
import type { GitRepositorySnapshot } from './git-read-protocol';
import { isGitEditorId } from './ide-protocol';
import { isAppLocale } from './language-protocol';
import { isAppTheme } from './theme-protocol';
import { decodeSavedModelConfiguration, decodeSavedProviderConnection } from './model-protocol';

export const WORKBENCH_PERSISTENCE_PROTOCOL_VERSION = 2;

export const NAVIGATION_USAGE_LIMITS = {
  maxBranchesPerRepository: 128,
  maxCount: 0xffff_ffff,
} as const;

export const WINDOW_DIMENSIONS = {
  defaultFullWidth: 400,
  defaultFullHeight: 700,
  minFullWidth: 400,
  minFullHeight: 480,
  compactWidth: 400,
  compactDefaultHeight: 86,
  compactMinHeight: 82,
  compactMaxHeight: 280,
  maxStoredDimension: 16_384,
  maxStoredCoordinateAbs: 65_536,
} as const;

export type {
  PersistedBranchUsage,
  PersistedRepositorySettings,
  PersistedRepositoryUsage,
  PersistedRunCommandUsage,
  PersistedWindowPreferences,
  PersistedWorktreeState,
  WindowPosition,
  WindowSize,
  WorkbenchRestoreReply,
  WorkbenchSaveRequest,
  WorkbenchRepositoryBatch,
};

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function isValidStoredDimension(value: unknown, min: number): value is number {
  return typeof value === 'number'
    && Number.isInteger(value)
    && value >= min
    && value <= WINDOW_DIMENSIONS.maxStoredDimension;
}

function isValidStoredCoordinate(value: unknown): value is number {
  return typeof value === 'number'
    && Number.isInteger(value)
    && Math.abs(value) <= WINDOW_DIMENSIONS.maxStoredCoordinateAbs;
}

function decodeWindowSize(value: unknown, fail: () => never): WindowSize {
  if (!record(value)
    || !isValidStoredDimension(value.width, WINDOW_DIMENSIONS.minFullWidth)
    || !isValidStoredDimension(value.height, WINDOW_DIMENSIONS.minFullHeight)) {
    return fail();
  }
  return { width: value.width, height: value.height };
}

function decodeWindowPosition(value: unknown, fail: () => never): WindowPosition {
  if (!record(value) || !isValidStoredCoordinate(value.x) || !isValidStoredCoordinate(value.y)) {
    return fail();
  }
  return { x: value.x, y: value.y };
}

function isUsageCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= NAVIGATION_USAGE_LIMITS.maxCount;
}

function decodeRunCommandUsage(value: unknown, fail: () => never): PersistedRunCommandUsage[] {
  if (!Array.isArray(value) || value.length > RUN_COMMAND_LIMITS.maxPerRepo) return fail();
  const ids = new Set<string>();
  return value.map((entry) => {
    if (!record(entry) || typeof entry.commandId !== 'string' || !entry.commandId || ids.has(entry.commandId)
      || !isUsageCount(entry.starts) || entry.starts === 0) return fail();
    ids.add(entry.commandId);
    return { commandId: entry.commandId, starts: entry.starts };
  });
}

function decodeNavigationUsage(value: unknown, fail: () => never): PersistedRepositoryUsage[] {
  if (!Array.isArray(value)) return fail();
  const repositoryIds = new Set<string>();
  return value.map((entry) => {
    if (!record(entry) || typeof entry.repositoryId !== 'string' || !entry.repositoryId
      || repositoryIds.has(entry.repositoryId) || !isUsageCount(entry.visits)
      || !Array.isArray(entry.branches) || entry.branches.length > NAVIGATION_USAGE_LIMITS.maxBranchesPerRepository) {
      return fail();
    }
    repositoryIds.add(entry.repositoryId);
    const names = new Set<string>();
    const branches = entry.branches.map((branch) => {
      if (!record(branch) || typeof branch.name !== 'string' || !branch.name || names.has(branch.name)
        || !isUsageCount(branch.visits) || branch.visits === 0) return fail();
      names.add(branch.name);
      return { name: branch.name, visits: branch.visits };
    });
    const runCommands = entry.runCommands === undefined ? undefined : decodeRunCommandUsage(entry.runCommands, fail);
    return { repositoryId: entry.repositoryId, visits: entry.visits, branches, ...(runCommands?.length ? { runCommands } : {}) };
  });
}

function validWriterId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 0xffff_ffff;
}

function decodeSnapshots(raw: unknown[]): GitRepositorySnapshot[] {
  const ids = new Set<string>();
  return raw.map((snapshot) => {
    const decoded = decodeGitReadReply({ protocolVersion: GIT_READ_PROTOCOL_VERSION, requestId: 'restore', snapshot }).snapshot;
    if (!decoded || ids.has(decoded.repository.id)) throw new Error('Invalid workbench repository snapshot.');
    ids.add(decoded.repository.id);
    return decoded;
  });
}

export function decodeWorkbenchRepositoryBatch(value: unknown, writerId: number): WorkbenchRepositoryBatch {
  if (!record(value) || !validWriterId(value.writerId) || value.writerId !== writerId
    || !Array.isArray(value.snapshots) || !Array.isArray(value.actionSessions)
    || !(value.warning === null || typeof value.warning === 'string')) {
    throw new Error('Desktop workbench background restore mismatch.');
  }
  const snapshots = decodeSnapshots(value.snapshots);
  const actionSessions = value.actionSessions.map(decodeActionSessionSnapshot);
  if (actionSessions.some((session) => !snapshots.some((repo) => repo.repository.id === session.repositoryId
    && repo.worktrees.some((tree) => tree.worktreeId === session.worktreeId)))) {
    throw new Error('Background action session does not match the restored checkout.');
  }
  return { writerId, snapshots, actionSessions, warning: value.warning };
}

export function decodeWorkbenchRestoreReply(value: unknown): WorkbenchRestoreReply {
  const fail = (): never => {
    throw new Error('Desktop workbench persistence protocol mismatch. Ignored corrupted restore reply.');
  };
  if (!record(value) || value.protocolVersion !== WORKBENCH_PERSISTENCE_PROTOCOL_VERSION
    || !(value.writerId === undefined || validWriterId(value.writerId))
    || !(value.repositoryOrder === undefined || (validWriterId(value.writerId) && Array.isArray(value.repositoryOrder)
      && value.repositoryOrder.every((id) => typeof id === 'string' && id.length > 0)
      && new Set(value.repositoryOrder).size === value.repositoryOrder.length))
    || !(value.locale === undefined || value.locale === null || isAppLocale(value.locale))
    || !(value.theme === undefined || value.theme === null || isAppTheme(value.theme))
    || !(value.liquidGlass === undefined || typeof value.liquidGlass === 'boolean')
    || !(value.actionApprovalMode === undefined || value.actionApprovalMode === null || isActionApprovalMode(value.actionApprovalMode))
    || !isGitEditorId(value.editor)
    || !(value.defaultCommitLanguage === undefined || value.defaultCommitLanguage === null || isAppLocale(value.defaultCommitLanguage))
    || !(value.activeWorktreeId === null || typeof value.activeWorktreeId === 'string')
    || typeof value.emptyPrompt !== 'string'
    || !(value.warning === null || typeof value.warning === 'string')
    || !Array.isArray(value.worktrees) || !Array.isArray(value.snapshots)) {
    return fail();
  }
  const repositorySettings = value.repositorySettings === undefined ? undefined : (() => {
    if (!Array.isArray(value.repositorySettings)) return fail();
    const seen = new Set<string>();
    return value.repositorySettings.map((entry) => {
      if (!record(entry)
        || typeof entry.repositoryId !== 'string' || !entry.repositoryId
        || seen.has(entry.repositoryId)
        || !isGitEditorId(entry.editor)
        || !isAppLocale(entry.commitLanguage)
        || !(entry.localKeepPaths === undefined || (Array.isArray(entry.localKeepPaths) && entry.localKeepPaths.every(isValidRepoRelativePath)))
        || !(entry.customActions === undefined || Array.isArray(entry.customActions))
        || !(entry.activeActionId === undefined || entry.activeActionId === null || typeof entry.activeActionId === 'string')
        || !(entry.runCommands === undefined || Array.isArray(entry.runCommands))
        || !(entry.runSharedEnv === undefined || Array.isArray(entry.runSharedEnv))) {
        return fail();
      }
      seen.add(entry.repositoryId);
      const localKeepPaths = Array.isArray(entry.localKeepPaths)
        ? [...new Set(entry.localKeepPaths)]
        : undefined;
      let customActions: CustomActionConfig[] | undefined;
      if (Array.isArray(entry.customActions)) {
        if (entry.customActions.length > CUSTOM_ACTION_LIMITS.maxPerRepo) return fail();
        const seenActionIds = new Set<string>();
        customActions = entry.customActions.map((rawAction) => {
          const decoded = decodeCustomActionConfig(rawAction);
          if (seenActionIds.has(decoded.id)) return fail();
          seenActionIds.add(decoded.id);
          return decoded;
        });
      }
      let runCommands: RunCommandConfig[] | undefined;
      if (Array.isArray(entry.runCommands)) {
        if (entry.runCommands.length > RUN_COMMAND_LIMITS.maxPerRepo) return fail();
        const seenRunIds = new Set<string>();
        runCommands = entry.runCommands.map((rawCmd) => {
          const decoded = decodeRunCommandConfig(rawCmd);
          if (seenRunIds.has(decoded.id)) return fail();
          seenRunIds.add(decoded.id);
          return decoded;
        });
      }
      const runSharedEnv: RunEnvEntry[] | undefined = Array.isArray(entry.runSharedEnv)
        ? decodeRunEnvEntries(entry.runSharedEnv)
        : undefined;
      const rawActiveActionId = typeof entry.activeActionId === 'string' && entry.activeActionId.trim()
        ? entry.activeActionId.trim()
        : null;
      const activeActionId = rawActiveActionId && customActions?.some((item) => item.id === rawActiveActionId)
        ? rawActiveActionId
        : undefined;
      return {
        repositoryId: entry.repositoryId,
        editor: entry.editor,
        commitLanguage: entry.commitLanguage,
        ...(localKeepPaths !== undefined ? { localKeepPaths } : {}),
        ...(customActions !== undefined && customActions.length > 0 ? { customActions } : {}),
        ...(activeActionId !== undefined ? { activeActionId } : {}),
        ...(runCommands !== undefined && runCommands.length > 0 ? { runCommands } : {}),
        ...(runSharedEnv !== undefined && runSharedEnv.length > 0 ? { runSharedEnv } : {}),
      };
    });
  })();
  const worktrees = value.worktrees.map((item): PersistedWorktreeState => {
    if (!record(item) || typeof item.repositoryId !== 'string' || !item.repositoryId
      || typeof item.worktreeId !== 'string' || !item.worktreeId
      || typeof item.promptText !== 'string'
      || typeof item.scopeVersion !== 'string'
      || !(item.tab === undefined || item.tab === null || ['commit', 'review'].includes(item.tab as string))
      || !Array.isArray(item.selectedIds) || !item.selectedIds.every((id) => typeof id === 'string')
      || !(item.unselectedIds === undefined || (Array.isArray(item.unselectedIds) && item.unselectedIds.every((id) => typeof id === 'string')))) {
      return fail();
    }
    const { runDiscovery, ...draft } = item as PersistedWorktreeState;
    if (runDiscovery && record(runDiscovery) && (runDiscovery.gitMetadataId === undefined
      || (typeof runDiscovery.gitMetadataId === 'string' && runDiscovery.gitMetadataId.length <= 256))) {
      try {
        return { ...draft, runDiscovery: {
          ...(runDiscovery.gitMetadataId ? { gitMetadataId: runDiscovery.gitMetadataId } : {}),
          commands: decodeDiscoveredCommands(runDiscovery.commands),
        } };
      } catch {
        // A bad scan cache must not invalidate the user's drafts and settings.
      }
    }
    return draft;
  });
  const snapshots = decodeSnapshots(value.snapshots);
  const connections = value.connections === undefined ? undefined : (() => {
    if (!Array.isArray(value.connections)) return fail();
    return value.connections.map(decodeSavedProviderConnection);
  })();
  const models = value.models === undefined ? undefined : (() => {
    if (!Array.isArray(value.models)) return fail();
    return value.models.map(decodeSavedModelConfiguration);
  })();
  if (!(value.activeModelId === undefined || value.activeModelId === null || typeof value.activeModelId === 'string')) {
    return fail();
  }
  const actionSessions = value.actionSessions === undefined ? undefined : (() => {
    if (!Array.isArray(value.actionSessions)) return fail();
    return value.actionSessions.map(decodeActionSessionSnapshot);
  })();
  const installedEditors = value.installedEditors === undefined ? undefined : (() => {
    if (!Array.isArray(value.installedEditors) || !value.installedEditors.every(isGitEditorId)) return fail();
    return [...new Set(value.installedEditors)];
  })();
  const windowPreferences = value.windowPreferences === undefined || value.windowPreferences === null ? undefined : (() => {
    const raw = value.windowPreferences;
    if (!record(raw)
      || typeof raw.pinned !== 'boolean'
      || typeof raw.compactMode !== 'boolean'
      || typeof raw.pinnedExpanded !== 'boolean') {
      return fail();
    }
    const fullSize = raw.fullSize === undefined || raw.fullSize === null ? undefined : decodeWindowSize(raw.fullSize, fail);
    const fullPosition = raw.fullPosition === undefined || raw.fullPosition === null ? undefined : decodeWindowPosition(raw.fullPosition, fail);
    const compactPosition = raw.compactPosition === undefined || raw.compactPosition === null ? undefined : decodeWindowPosition(raw.compactPosition, fail);
    return {
      pinned: raw.pinned,
      compactMode: raw.compactMode,
      pinnedExpanded: raw.pinnedExpanded,
      ...(fullSize ? { fullSize } : {}),
      ...(fullPosition ? { fullPosition } : {}),
      ...(compactPosition ? { compactPosition } : {}),
    };
  })();
  const navigationUsage = value.navigationUsage === undefined ? undefined : decodeNavigationUsage(value.navigationUsage, fail);
  return {
    protocolVersion: WORKBENCH_PERSISTENCE_PROTOCOL_VERSION,
    ...(value.writerId !== undefined ? { writerId: value.writerId } : {}),
    ...(value.repositoryOrder !== undefined ? { repositoryOrder: value.repositoryOrder } : {}),
    ...(navigationUsage?.length ? { navigationUsage } : {}),
    ...(isAppLocale(value.locale) ? { locale: value.locale } : {}),
    ...(isAppTheme(value.theme) ? { theme: value.theme } : {}),
    ...(typeof value.liquidGlass === 'boolean' ? { liquidGlass: value.liquidGlass } : {}),
    ...(isActionApprovalMode(value.actionApprovalMode) ? { actionApprovalMode: value.actionApprovalMode } : {}),
    editor: value.editor,
    ...(isAppLocale(value.defaultCommitLanguage) ? { defaultCommitLanguage: value.defaultCommitLanguage } : {}),
    ...(repositorySettings !== undefined ? { repositorySettings } : {}),
    ...(windowPreferences !== undefined ? { windowPreferences } : {}),
    ...(installedEditors !== undefined ? { installedEditors } : {}),
    activeWorktreeId: value.activeWorktreeId,
    emptyPrompt: value.emptyPrompt,
    worktrees,
    snapshots,
    ...(connections !== undefined ? { connections } : {}),
    ...(models !== undefined ? { models } : {}),
    ...(value.activeModelId !== undefined ? { activeModelId: value.activeModelId } : {}),
    ...(actionSessions !== undefined ? { actionSessions } : {}),
    warning: value.warning,
  };
}
