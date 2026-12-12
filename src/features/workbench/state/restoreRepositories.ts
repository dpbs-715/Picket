import type { ActionSessionSnapshot } from '../../../../shared/custom-action-protocol';
import type { GitRepositorySnapshot } from '../../../../shared/git-read-protocol';
import type { PersistedWorktreeState, WorkbenchRepositoryBatch } from '../../../../shared/workbench-persistence-protocol';
import { toActiveActionRun, toWorktreeSessionStatus } from './sessionSync';
import { mergeSnapshot } from './snapshotMerge';
import type { WorkbenchState, Worktree } from './types';

function restoreSession(tree: Worktree, saved?: ActionSessionSnapshot): Worktree {
  if (!saved || tree.readError || saved.repositoryId !== tree.repositoryId
    || (saved.gitMetadataId !== undefined && saved.gitMetadataId !== tree.gitMetadataId)
    || (saved.gitMetadataId === undefined && tree.head === null && saved.commits.length > 0)
    || (saved.status === 'idle' && !saved.message)) return tree;
  const keepRun = saved.status !== 'idle' && saved.status !== 'cancelled' && !(saved.status === 'failed' && !saved.message);
  return {
    ...tree, sessionId: saved.sessionId || tree.sessionId, sessionStatus: toWorktreeSessionStatus(saved.status),
    messages: saved.message ? [saved.message] : [], dockExpanded: false,
    // A restored draft may already be intended for the next run. Its fresh
    // revision cannot prove that the restored task is allowed to clear it.
    activeRun: keepRun ? toActiveActionRun(saved, tree.sessionId, tree.scopeVersion) : undefined,
  };
}

export function restoreRepositories(state: WorkbenchState, snapshots: GitRepositorySnapshot[],
  drafts: ReadonlyMap<string, PersistedWorktreeState>, sessions: ActionSessionSnapshot[]): WorkbenchState {
  const next = snapshots.reduce((result, snapshot) => mergeSnapshot(result, snapshot, false, drafts), state);
  if (!sessions.length) return next;
  const known = new Set(state.worktrees.map((tree) => tree.worktreeId));
  const byRun = new Map(sessions.map((item) => [item.worktreeId, item]));
  return {
    ...next,
    worktrees: next.worktrees.map((tree) => known.has(tree.worktreeId) ? tree : restoreSession(tree, byRun.get(tree.worktreeId))),
  };
}

export function finishWorkbenchRestore(state: WorkbenchState, batch: WorkbenchRepositoryBatch): WorkbenchState {
  const pending = state.deferredRestore;
  if (!pending || batch.writerId !== pending.writerId) return state;
  const order = new Map(pending.order.map((id, i) => [id, i]));
  const known = new Set(state.repositories.map((repo) => repo.id));
  const occupied = new Set(state.worktrees.map((tree) => tree.worktreeId));
  // An explicit open, a newer checkout at the same path or a removal takes precedence.
  const incoming = batch.snapshots.filter((snapshot) => order.has(snapshot.repository.id)
    && !known.has(snapshot.repository.id) && !snapshot.worktrees.some((tree) => occupied.has(tree.worktreeId)));
  const next = restoreRepositories(state, incoming, pending.drafts, batch.actionSessions);
  const rank = (id: string) => order.get(id) ?? order.size;
  const repositories = next.repositories.toSorted((a, b) => rank(a.id) - rank(b.id));
  return {
    ...next, deferredRestore: undefined, repositories,
    activeWorktreeId: next.activeWorktreeId ?? next.worktrees.find((tree) => tree.repositoryId === repositories[0]?.id)?.worktreeId ?? null,
  };
}
