import type { Branch, RemoteBranch } from '../../../../shared/generated';
import type { BranchTip, LocalBranchStart, LocalGitOperation, LocalGitRequest, WorktreeBranch, WorktreeParent } from '../../../../shared/local-git-protocol';
import { matchesTarget } from './reducerEvents';
import { targetOf } from './selectors';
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

export function fetchRemoteRequest(state: WorkbenchState, owner: Worktree, remote: string, requestId: string): LocalGitRequest | undefined {
  const active = state.worktrees.find((tree) => tree.worktreeId === state.activeWorktreeId);
  const target = targetOf(owner);
  if (!active || active.readError || active.mergeInProgress || !matchesTarget(active, target)
    || !owner.branchToken || active.branchToken !== owner.branchToken
    || !owner.gitMetadataId || active.gitMetadataId !== owner.gitMetadataId
    || !state.repositories.find((repo) => repo.id === target.repositoryId)?.remotes?.includes(remote)) return;
  return {
    target, requestId, branchToken: owner.branchToken, gitMetadataId: owner.gitMetadataId, locale: state.locale,
    operation: { kind: 'fetchRemote', remote },
  };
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