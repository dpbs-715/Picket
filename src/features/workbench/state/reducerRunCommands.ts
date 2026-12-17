import {
  RUN_COMMAND_LIMITS,
  sanitizeRunCommandConfig,
  sanitizeRunEnvEntries,
  type RunCommandConfig,
  type RunEnvEntry,
} from '../../../../shared/run-protocol';
import { forgetRunCommandUsage, recordRunCommandStart } from './navigationUsage';
import {
  effectiveCommitLanguageFor,
  effectiveEditorFor,
  localKeepPathsFor,
} from './selectors';
import type { WorkbenchAction, WorkbenchState } from './types';

export type RunCommandWorkbenchAction = Extract<
  WorkbenchAction,
  { type: 'saveRunCommand' | 'addRunCommands' | 'runCommandStarted' | 'deleteRunCommand' | 'setRunSharedEnv' | 'cacheRunDiscovery' }
>;

export function isRunCommandWorkbenchAction(
  action: WorkbenchAction,
): action is RunCommandWorkbenchAction {
  return (
    action.type === 'saveRunCommand'
    || action.type === 'addRunCommands'
    || action.type === 'runCommandStarted'
    || action.type === 'cacheRunDiscovery'
    || action.type === 'deleteRunCommand'
    || action.type === 'setRunSharedEnv'
  );
}

function withUpdatedRunSettings(
  state: WorkbenchState,
  repositoryId: string,
  nextCommands: RunCommandConfig[],
  nextSharedEnv: RunEnvEntry[],
): WorkbenchState {
  const prev = state.repositorySettings[repositoryId];
  const keepPaths = localKeepPathsFor(state, repositoryId);
  return {
    ...state,
    repositorySettings: {
      ...state.repositorySettings,
      [repositoryId]: {
        editor: effectiveEditorFor(state, repositoryId),
        commitLanguage: effectiveCommitLanguageFor(state, repositoryId),
        ...(keepPaths.length ? { localKeepPaths: keepPaths } : {}),
        ...(prev?.customActions?.length ? { customActions: prev.customActions } : {}),
        ...(prev?.activeActionId ? { activeActionId: prev.activeActionId } : {}),
        ...(nextCommands.length ? { runCommands: nextCommands } : {}),
        ...(nextSharedEnv.length ? { runSharedEnv: nextSharedEnv } : {}),
      },
    },
    settingsModified: true,
  };
}

// Keep the discovery receipt and the reducer's accepted command set identical.
export function additionalRunCommands(existing: readonly RunCommandConfig[], incoming: readonly RunCommandConfig[]) {
  const additions: RunCommandConfig[] = [];
  const seenIds = new Set(existing.map((item) => item.id));
  const seenKeys = new Set(existing.map((item) => `${item.cwd ?? '.'}::${item.command.trim()}`));
  for (const raw of incoming) {
    if (existing.length + additions.length >= RUN_COMMAND_LIMITS.maxPerRepo) break;
    let command: RunCommandConfig;
    try { command = sanitizeRunCommandConfig(raw); } catch { continue; }
    if (!command.id || !command.label || !command.command) continue;
    const key = `${command.cwd ?? '.'}::${command.command}`;
    if (seenIds.has(command.id) || seenKeys.has(key)) continue;
    seenIds.add(command.id);
    seenKeys.add(key);
    additions.push(command);
  }
  return additions;
}

export function reduceRunCommands(
  state: WorkbenchState,
  action: RunCommandWorkbenchAction,
): WorkbenchState {
  if (action.type === 'cacheRunDiscovery') {
    const { repositoryId, worktreeId, sessionId } = action.target;
    const target = state.worktrees.find((tree) => tree.worktreeId === worktreeId
      && tree.repositoryId === repositoryId && tree.sessionId === sessionId);
    if (!target || state.activeWorktreeId !== worktreeId) return state;
    const runDiscovery = { gitMetadataId: target.gitMetadataId, commands: action.commands };
    return { ...state, worktrees: state.worktrees.map((tree) => tree === target ? { ...tree, runDiscovery } : tree) };
  }
  if (action.type === 'runCommandStarted') {
    const { repositoryId, worktreeId, sessionId } = action.target;
    if (!state.worktrees.some((tree) =>
      tree.repositoryId === repositoryId && tree.worktreeId === worktreeId && tree.sessionId === sessionId,
    ) || !state.repositorySettings[repositoryId]?.runCommands?.some((cmd) => cmd.id === action.commandId)) {
      return state;
    }
    return recordRunCommandStart(state, repositoryId, action.commandId);
  }
  const existing = state.repositorySettings[action.repositoryId]?.runCommands ?? [];
  const existingSharedEnv = state.repositorySettings[action.repositoryId]?.runSharedEnv ?? [];

  if (action.type === 'setRunSharedEnv') {
    const cleanEnv = sanitizeRunEnvEntries(action.env);
    return withUpdatedRunSettings(state, action.repositoryId, existing, cleanEnv);
  }
  if (action.type === 'saveRunCommand') {
    let sanitized: RunCommandConfig;
    try {
      sanitized = sanitizeRunCommandConfig(action.command);
    } catch {
      return state;
    }
    if (!sanitized.id || !sanitized.label || !sanitized.command) return state;
    const idx = existing.findIndex((item) => item.id === sanitized.id);
    if (idx >= 0) {
      const next = existing.map((item, i) => (i === idx ? sanitized : item));
      return withUpdatedRunSettings(state, action.repositoryId, next, existingSharedEnv);
    }
    if (existing.length >= RUN_COMMAND_LIMITS.maxPerRepo) return state;
    return withUpdatedRunSettings(state, action.repositoryId, [...existing, sanitized], existingSharedEnv);
  }
  if (action.type === 'addRunCommands') {
    const additions = additionalRunCommands(existing, action.commands);
    if (!additions.length) return state;
    return withUpdatedRunSettings(state, action.repositoryId, [...existing, ...additions], existingSharedEnv);
  }
  const next = existing.filter((item) => item.id !== action.commandId);
  if (next.length === existing.length) return state;
  return withUpdatedRunSettings(
    forgetRunCommandUsage(state, action.repositoryId, action.commandId), action.repositoryId, next, existingSharedEnv,
  );
}
