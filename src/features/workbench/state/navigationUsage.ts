import type { RunCommandConfig } from '../../../../shared/run-protocol';
import {
  NAVIGATION_USAGE_LIMITS,
  type PersistedBranchUsage,
  type PersistedRepositoryUsage,
  type PersistedRunCommandUsage,
} from '../../../../shared/workbench-persistence-protocol';
import type { Repository, WorkbenchState, Worktree } from './types';

// Usage lists are kept in most-recent-first order, so ties need no wall clock.
function incrementCount(count = 0): number {
  return Math.min(count + 1, NAVIGATION_USAGE_LIMITS.maxCount);
}

function repositoryUsage(state: WorkbenchState, repositoryId: string): PersistedRepositoryUsage {
  return state.navigationUsage.find((entry) => entry.repositoryId === repositoryId)
    ?? { repositoryId, visits: 0, branches: [] };
}

function updateRepositoryUsage(state: WorkbenchState, usage: PersistedRepositoryUsage): WorkbenchState {
  const { repositoryId } = usage;
  if (!usage.visits && !usage.branches.length && !usage.runCommands?.length) {
    return { ...state, navigationUsage: state.navigationUsage.filter((entry) => entry.repositoryId !== repositoryId) };
  }
  // Visiting a branch or starting a command must not change the project's recency in the project picker.
  const index = state.navigationUsage.findIndex((entry) => entry.repositoryId === repositoryId);
  return {
    ...state,
    navigationUsage: index === -1 ? [...state.navigationUsage, usage] : state.navigationUsage.with(index, usage),
  };
}

export function recordRepositoryVisit(state: WorkbenchState, repositoryId: string): WorkbenchState {
  const previous = repositoryUsage(state, repositoryId);
  return {
    ...state,
    navigationUsage: [
      { ...previous, visits: incrementCount(previous.visits) },
      ...state.navigationUsage.filter((entry) => entry.repositoryId !== repositoryId),
    ],
  };
}

export function recordBranchVisit(state: WorkbenchState, worktree: Worktree): WorkbenchState {
  if (worktree.detached || worktree.readError || !worktree.branch) return state;
  const { repositoryId, branch } = worktree;
  const previous = repositoryUsage(state, repositoryId);
  const branches = [
    { name: branch, visits: incrementCount(previous.branches.find((entry) => entry.name === branch)?.visits) },
    ...previous.branches.filter((entry) => entry.name !== branch),
  ].slice(0, NAVIGATION_USAGE_LIMITS.maxBranchesPerRepository);
  return updateRepositoryUsage(state, { ...previous, branches });
}

export function recordWorktreeVisit(state: WorkbenchState, destination: Worktree): WorkbenchState {
  if (destination.readError || destination.worktreeId === state.activeWorktreeId) return state;
  const current = state.worktrees.find((tree) => tree.worktreeId === state.activeWorktreeId);
  return current?.repositoryId === destination.repositoryId
    ? recordBranchVisit(state, destination)
    : recordRepositoryVisit(state, destination.repositoryId);
}

export function recordRunCommandStart(state: WorkbenchState, repositoryId: string, commandId: string): WorkbenchState {
  const previous = repositoryUsage(state, repositoryId);
  const recorded = previous.runCommands ?? [];
  const runCommands = [
    { commandId, starts: incrementCount(recorded.find((entry) => entry.commandId === commandId)?.starts) },
    ...recorded.filter((entry) => entry.commandId !== commandId),
  ];
  return updateRepositoryUsage(state, { ...previous, runCommands });
}

export function forgetRunCommandUsage(state: WorkbenchState, repositoryId: string, commandId: string): WorkbenchState {
  const { runCommands, ...usage } = repositoryUsage(state, repositoryId);
  if (!runCommands) return state;
  const remaining = runCommands.filter((entry) => entry.commandId !== commandId);
  if (remaining.length === runCommands.length) return state;
  return updateRepositoryUsage(state, remaining.length ? { ...usage, runCommands: remaining } : usage);
}

function compareUsage<T>(history: readonly T[], keyOf: (entry: T) => string, countOf: (entry: T) => number) {
  const byKey = new Map(history.map((entry, index) => [keyOf(entry), { count: countOf(entry), index }]));
  return (a: string, b: string): number => {
    const left = byKey.get(a);
    const right = byKey.get(b);
    return (right?.count ?? 0) - (left?.count ?? 0)
      || (left?.count && right?.count ? left.index - right.index : 0);
  };
}

export function sortRepositoriesByUsage(repositories: readonly Repository[], usage: readonly PersistedRepositoryUsage[]) {
  if (!usage.length) return repositories;
  const compare = compareUsage(usage, (entry) => entry.repositoryId, (entry) => entry.visits);
  return repositories.toSorted((a, b) => compare(a.id, b.id));
}

export function compareBranchUsage(usage: readonly PersistedBranchUsage[]) {
  return compareUsage(usage, (entry) => entry.name, (entry) => entry.visits);
}

export function sortLocalBranchesByUsage(branches: Repository['branches'] = [], usage?: readonly PersistedBranchUsage[]) {
  if (!usage?.length) return branches;
  const compare = compareBranchUsage(usage);
  return branches.toSorted((a, b) => compare(a.name, b.name));
}

export function compareRunCommandsByUsage(usage?: readonly PersistedRunCommandUsage[]) {
  if (!usage?.length) return undefined;
  const compare = compareUsage(usage, (entry) => entry.commandId, (entry) => entry.starts);
  return (a: RunCommandConfig, b: RunCommandConfig) => compare(a.id, b.id);
}
