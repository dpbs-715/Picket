import type { WorkbenchState } from './types';

export function removeRepositoryFromWorkbench(state: WorkbenchState, repositoryId: string): WorkbenchState {
  if (!state.repositories.some((repository) => repository.id === repositoryId)) return state;
  const repositories = state.repositories.filter((repository) => repository.id !== repositoryId);
  const worktrees = state.worktrees.filter((tree) => tree.repositoryId !== repositoryId);
  const wasActive = state.worktrees.some((tree) =>
    tree.repositoryId === repositoryId && tree.worktreeId === state.activeWorktreeId,
  );
  const repositoryReads = { ...state.repositoryReads };
  const repositoryBranches = { ...state.repositoryBranches };
  delete repositoryReads[repositoryId];
  delete repositoryBranches[repositoryId];
  return {
    ...state,
    deferredRestore: state.deferredRestore && {
      ...state.deferredRestore,
      order: state.deferredRestore.order.filter((id) => id !== repositoryId),
    },
    repositories,
    worktrees,
    repositoryReads,
    repositoryBranches,
    navigationUsage: state.navigationUsage.filter((entry) => entry.repositoryId !== repositoryId),
    activeWorktreeId: wasActive
      ? worktrees.find((tree) => tree.repositoryId === repositories[0]?.id)?.worktreeId ?? null
      : state.activeWorktreeId,
    navigationRevision: state.navigationRevision + (wasActive ? 1 : 0),
  };
}
