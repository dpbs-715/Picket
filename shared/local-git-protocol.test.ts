import { describe, expect, it } from 'vitest';
import { decodeLocalGitReply, decodeWorktreeParentReply, type LocalGitRequest } from './local-git-protocol';
import { repositorySnapshot } from '../src/features/workbench/testing/repository-fixture';

const target = { repositoryId: 'orders', worktreeId: 'pay-tree', sessionId: 'view', scopeVersion: 'scope' };
const head = 'a'.repeat(40);
const request: LocalGitRequest = { requestId: 'request', target, branchToken: 'rust-token', gitMetadataId: 'checkout', operation: { kind: 'mergeBranch', source: { name: 'feat/source', head } } };

function reply() {
  const snapshot = repositorySnapshot();
  snapshot.worktrees[0].gitMetadataId = 'checkout';
  snapshot.worktrees[0].mergeInProgress = true;
  snapshot.worktrees[0].pendingMerge = { id: 'request', source: 'feat/source', canContinue: false, canAbort: true };
  return { protocolVersion: 1, kind: 'localGit', requestId: 'request', target, outcome: 'mergePending', snapshot };
}

describe('Local Git protocol', () => {
  it('accepts a worktree parent only on the matching pick request', () => {
    const picked = { protocolVersion: 1, requestId: 'request', target, parent: { id: 'native-selection', path: '/tmp/worktrees' } };
    expect(decodeWorktreeParentReply(picked, request).parent).toEqual(picked.parent);
    expect(decodeWorktreeParentReply({ ...picked, parent: null }, request).parent).toBeNull();
    expect(() => decodeWorktreeParentReply({ ...picked, target: { ...target, worktreeId: 'other' } }, request)).toThrow('identity mismatch');
    expect(() => decodeWorktreeParentReply({ ...picked, parent: { ...picked.parent, path: '../relative' } }, request)).toThrow('identity mismatch');
  });

  it('requires the requested merge in the original worktree', () => {
    expect(decodeLocalGitReply(reply(), request).outcome).toBe('mergePending');
    const differentMerge = reply();
    differentMerge.snapshot.worktrees[0].pendingMerge!.id = 'different';
    expect(() => decodeLocalGitReply(differentMerge, request)).toThrow('identity mismatch');
    expect(() => decodeLocalGitReply({ ...reply(), target: { ...target, scopeVersion: 'different' } }, request)).toThrow('identity mismatch');
  });

  it.each(['fetchRemote', 'fetchBranchList'] as const)('checks the remote and worktree for %s', (kind) => {
    const fetch: LocalGitRequest = { ...request, operation: { kind, remote: 'origin' } };
    const result = { ...reply(), outcome: 'completed' };
    result.snapshot.repository.remotes = ['origin'];
    expect(decodeLocalGitReply(result, fetch).snapshot.activeWorktreeId).toBe('pay-tree');
    result.snapshot.activeWorktreeId = 'fix-tree';
    expect(() => decodeLocalGitReply(result, fetch)).toThrow('identity mismatch');
    result.snapshot.activeWorktreeId = 'pay-tree';
    result.snapshot.repository.remotes = ['different'];
    expect(() => decodeLocalGitReply(result, fetch)).toThrow('identity mismatch');
  });

  it('accepts only a verified refresh of the requested upstream on activation', () => {
    const fetch: LocalGitRequest = { ...request, operation: { kind: 'fetchUpstream', upstream: 'mirror/feat/pay' } };
    const result = { ...reply(), outcome: 'completed' };
    const owner = result.snapshot.worktrees[0];
    owner.mergeInProgress = false;
    delete owner.pendingMerge;
    expect(() => decodeLocalGitReply(result, fetch)).toThrow('identity mismatch');
    owner.remote = { kind: 'tracked', branch: 'mirror/feat/pay', ahead: 1, behind: 2, localOnly: false };
    expect(decodeLocalGitReply(result, fetch).snapshot.activeWorktreeId).toBe(target.worktreeId);
    owner.remote.branch = 'other/feat/pay';
    expect(() => decodeLocalGitReply(result, fetch)).toThrow('identity mismatch');
  });

  it('uses the verified absence of the removed worktree, not a row name', () => {
    const remove: LocalGitRequest = { ...request, operation: { kind: 'removeWorktree', worktreeId: 'fix-tree', worktreeToken: 'fix-token', worktreeMetadataId: 'fix-checkout' } };
    const stillPresent = { ...reply(), removedWorktreeId: 'fix-tree', outcome: 'completed' };
    expect(() => decodeLocalGitReply(stillPresent, remove)).toThrow('identity mismatch');
    stillPresent.snapshot.worktrees = stillPresent.snapshot.worktrees.filter((tree) => tree.worktreeId !== 'fix-tree');
    expect(decodeLocalGitReply(stillPresent, remove).removedWorktreeId).toBe('fix-tree');
  });
});
