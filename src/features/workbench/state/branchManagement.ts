import type { Branch, RemoteBranch } from '../../../../shared/generated';
import type { BranchTip, LocalBranchStart, LocalGitOperation, LocalGitRequest, WorktreeBranch, WorktreeParent } from '../../../../shared/local-git-protocol';
import { matchesTarget } from './reducerEvents';
import { isActiveSession, targetOf } from './selectors';
import type { WorkbenchState, Worktree } from './types';

export interface BranchSource {
  id: string;
  label: string;
  start: LocalBranchStart;
  tip?: BranchTip;
  occupied: boolean;
}

export type WorktreeRemovalTarget = Pick<Worktree,
  'worktreeId' | 'gitMetadataId' | 'branchToken' | 'branch' | 'path'
>;

export type BranchManagementIntent =
  | { kind: 'newBranch' | 'newWorktree'; sources: BranchSource[]; defaultSource: string }
  | { kind: 'mergeBranch' | 'mergeRemoteBranch'; source: BranchTip }
  | { kind: 'deleteBranch'; tip: BranchTip }
  | { kind: 'removeWorktree'; tree: WorktreeRemovalTarget }
  | { kind: 'mergeStatus' }
  | { kind: 'continueMerge' | 'abortMerge'; mergeId: string; source: string };

export interface BranchManagementDraft {
  selectedSource: string;
  createNew: boolean;
  name: string;
  folder?: string;
  parent?: WorktreeParent;
}

export function branchCreationIntent(kind: 'newBranch' | 'newWorktree', worktree: Worktree, branches: Branch[], headLabel: string, from?: string | RemoteBranch): BranchManagementIntent {
  const sources: BranchSource[] = branches.flatMap((branch) => {
    if (!branch.head) return [];
    const tip = { name: branch.name, head: branch.head };
    return [{ id: branch.name, label: branch.name, start: { kind: 'branch', tip }, tip, occupied: !!branch.worktreeId || (!worktree.detached && branch.name === worktree.branch) }];
  });
  const current = sources.find((source) => !worktree.detached && source.id === worktree.branch);
  const currentHead = {
    id: ':current-head', label: headLabel, start: { kind: 'currentHead' as const }, occupied: true,
  };
  if (!current) sources.unshift(currentHead);
  let selected = typeof from === 'string' ? sources.find((source) => source.id === from) : undefined;
  if (typeof from === 'object' && from.head) {
    selected = { id: `remote:${from.name}`, label: from.name, occupied: false,
      start: { kind: 'remoteBranch', tip: { name: from.name, head: from.head } } };
    sources.unshift(selected);
  }
  return { kind, sources, defaultSource: (selected ?? current ?? currentHead).id };
}

export function branchDraft(intent: BranchManagementIntent): BranchManagementDraft {
  return { selectedSource: 'defaultSource' in intent ? intent.defaultSource : '', createNew: false, name: '' };
}

function fetchTarget(state: WorkbenchState, owner: Worktree) {
  const active = state.worktrees.find((tree) => tree.worktreeId === state.activeWorktreeId);
  const target = targetOf(owner);
  if (!active || active.readError || active.mergeInProgress || !matchesTarget(active, target)
    || !owner.branchToken || active.branchToken !== owner.branchToken
    || !owner.gitMetadataId || active.gitMetadataId !== owner.gitMetadataId) return;
  return { target, branchToken: owner.branchToken, gitMetadataId: owner.gitMetadataId, locale: state.locale };
}

export function fetchRemoteRequest(state: WorkbenchState, owner: Worktree, remote: string, requestId: string) {
  if (!state.repositories.find((repo) => repo.id === owner.repositoryId)?.remotes?.includes(remote)) return;
  const scope = fetchTarget(state, owner);
  if (scope) return { ...scope, requestId, operation: { kind: 'fetchRemote', remote } } satisfies LocalGitRequest;
}

export type ActivationRead = Pick<Worktree, 'repositoryId' | 'worktreeId' | 'sessionId' | 'gitMetadataId'> & { readSequence: number };

export function activationFetchRequest(state: WorkbenchState, read: ActivationRead, requestId: string) {
  const repo = state.repositories.find((item) => item.id === read.repositoryId);
  const active = state.worktrees.find((tree) => tree.worktreeId === state.activeWorktreeId);
  if (!active || active.worktreeId !== read.worktreeId || active.repositoryId !== read.repositoryId
    || active.sessionId !== read.sessionId || active.gitMetadataId !== read.gitMetadataId
    || repo?.readSequence !== read.readSequence || active.detached || active.remote.kind !== 'tracked'
    || state.repositoryBranches[read.repositoryId] || state.repositoryReads[read.repositoryId]
    || state.worktrees.some((tree) => tree.repositoryId === read.repositoryId && isActiveSession(tree))) return;
  const upstream = active.remote.branch;
  if (!repo.remotes?.some((name) => upstream.startsWith(`${name}/`))) return;
  const scope = fetchTarget(state, active);
  if (scope) return { ...scope, requestId, operation: { kind: 'fetchUpstream', upstream } } satisfies LocalGitRequest;
}

export function describeWorktreeDraft(source: BranchSource, draft: BranchManagementDraft) {
  const mustCreateBranch = !source.tip || source.occupied;
  const createBranch = mustCreateBranch || draft.createNew;
  const branchName = createBranch ? draft.name.trim() : source.tip?.name ?? '';
  const folder = draft.folder ?? branchName.replace(/[/\\:]/g, '-');
  const validFolder = folder !== '' && folder.trim() === folder && !/[/\\:\x00-\x1f\x7f]/.test(folder) && !['.', '..', '.git'].includes(folder.toLowerCase());
  const path = draft.parent && validFolder ? `${draft.parent.path.replace(/\/$/, '')}/${folder}` : undefined;
  const branch: WorktreeBranch | undefined = createBranch ? branchName ? { kind: 'new', name: branchName, start: source.start } : undefined
    : source.tip && { kind: 'existing', tip: source.tip };
  const operation: LocalGitOperation | undefined = draft.parent && validFolder && branch ? {
    kind: 'createWorktree', parentId: draft.parent.id, folder, branch,
  } : undefined;
  return { mustCreateBranch, createBranch, folder, path, operation };
}