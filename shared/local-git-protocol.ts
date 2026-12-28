import type { LocalGitReply, LocalGitRequest, ReadTarget, RefreshRequest, WorktreeParentReply } from './generated';
import { decodeGitReadReply, isGitObjectId } from './git-read-protocol';

export type { BranchTip, LocalBranchStart, LocalGitOperation, LocalGitReply, LocalGitRequest, PendingLocalMerge, WorktreeBranch, WorktreeParent } from './generated';

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function matchesIdentity(value: Record<string, unknown>, request: { requestId: string; target: ReadTarget }) {
  const target = value.target;
  return value.protocolVersion === 1 && value.requestId === request.requestId && record(target)
    && (['repositoryId', 'worktreeId', 'sessionId', 'scopeVersion'] as const).every((key) => target[key] === request.target[key]);
}

export function decodeWorktreeParentReply(value: unknown, request: RefreshRequest): WorktreeParentReply {
  if (!record(value) || !matchesIdentity(value, request)
    || (value.parent !== null && (!record(value.parent) || typeof value.parent.id !== 'string' || !value.parent.id
      || typeof value.parent.path !== 'string' || !value.parent.path.startsWith('/')))) {
    throw new Error('Desktop worktree picker reply identity mismatch. Choose the folder again.');
  }
  return value as unknown as WorktreeParentReply;
}

export function decodeLocalGitReply(value: unknown, request: LocalGitRequest): LocalGitReply {
  const { operation, target } = request;
  const mismatch = () => new Error('Desktop local Git reply identity mismatch. Refresh Git status before retrying.');
  if (!record(value) || value.kind !== 'localGit' || !matchesIdentity(value, request)) throw mismatch();
  const reply = decodeGitReadReply(value);
  const snapshot = reply.snapshot;
  const landed = snapshot?.worktrees.find((tree) => tree.worktreeId === snapshot.activeWorktreeId);
  if (!snapshot || snapshot.repository.id !== target.repositoryId || !landed || landed.readError) throw mismatch();
  const branch = (name: string) => snapshot.repository.branches.find((item) => item.name === name);
  const removed = operation.kind === 'removeWorktree';
  const removedOrigin = removed && operation.worktreeId === target.worktreeId;
  if (!removedOrigin && !snapshot.worktrees.some((tree) => tree.worktreeId === target.worktreeId && tree.gitMetadataId === request.gitMetadataId)) throw mismatch();
  if (removed ? value.removedWorktreeId !== operation.worktreeId || snapshot.worktrees.some((tree) => tree.worktreeId === operation.worktreeId)
    : value.removedWorktreeId !== undefined) throw mismatch();
  if (operation.kind === 'mergeBranch' || operation.kind === 'mergeRemoteBranch') {
    if (!['alreadyMerged', 'fastForwarded', 'merged', 'mergePending'].some((outcome) => outcome === value.outcome)
      || (value.outcome === 'mergePending' && landed.pendingMerge?.id !== request.requestId)) throw mismatch();
  } else if (value.outcome !== (operation.kind === 'continueMerge' ? 'merged' : 'completed')) throw mismatch();
  if (operation.kind === 'createWorktree') {
    const name = operation.branch.kind === 'existing' ? operation.branch.tip.name : operation.branch.name;
    if (landed.worktreeId === target.worktreeId || landed.branch !== name || !isGitObjectId(landed.head)) throw mismatch();
  } else if (!removedOrigin && landed.worktreeId !== target.worktreeId) throw mismatch();
  if (operation.kind === 'createBranch' && (!isGitObjectId(branch(operation.name)?.head) || (operation.checkout && landed.branch !== operation.name))) throw mismatch();
  if (operation.kind === 'deleteBranch' && branch(operation.tip.name)) throw mismatch();
  if ((operation.kind === 'fetchRemote' || operation.kind === 'fetchBranchList')
    && !snapshot.repository.remotes?.includes(operation.remote)) throw mismatch();
  if (operation.kind === 'fetchUpstream' && (landed.detached || landed.remote.kind !== 'tracked'
    || landed.remote.branch !== operation.upstream || landed.remote.localOnly)) throw mismatch();
  return value as unknown as LocalGitReply;
}
