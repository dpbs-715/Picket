import { describe, expect, it } from 'vitest';
import type { GitBranchReply } from '../../../../shared/git-branch-protocol';
import type { LocalGitReply } from '../../../../shared/local-git-protocol';
import { repositoryReply } from '../testing/repository-fixture';
import { emptyWorkbench, targetOf, workbenchReducer } from './workbench';
import type { WorkbenchState } from './workbench';

function initial() {
  let state = workbenchReducer(emptyWorkbench(), { type: 'repositoryReadStarted', key: 'open', requestId: 'open' });
  state = workbenchReducer(state, { type: 'repositoryReadFinished', key: 'open', reply: repositoryReply('open') });
  state = workbenchReducer(state, { type: 'prompt', worktreeId: 'pay-tree', text: 'extra instruction preserved across branch switch' });
  return workbenchReducer(state, { type: 'select', worktreeId: 'pay-tree', fileId: 'pay' });
}
function started(state: WorkbenchState) { return workbenchReducer(state, { type: 'repositoryBranchStarted', repositoryId: 'orders', requestId: 'branch' }); }
const source = (state: WorkbenchState) => state.worktrees.find((tree) => tree.worktreeId === 'pay-tree')!;
function reply(state: WorkbenchState, jumpToOtherWorktree = false): GitBranchReply {
  const snapshot = repositoryReply('branch', 2).snapshot!;
  if (jumpToOtherWorktree) {
    snapshot.activeWorktreeId = 'fix-tree';
  } else {
    snapshot.worktrees[0].branch = 'feat/existing';
    snapshot.worktrees[0].branchToken = 'new-rust-token';
  }
  return { protocolVersion: 1, kind: 'branch', requestId: 'branch', target: targetOf(source(state)), action: 'switchBranch', outcome: 'completed', snapshot };
}
function finish(state: WorkbenchState, result: GitBranchReply | LocalGitReply = reply(state)) { return workbenchReducer(state, { type: 'repositoryBranchFinished', repositoryId: 'orders', reply: result }); }

describe('Branch switching merged with local prompts and view state', () => {
  it('applies Git snapshot on switch, preserves latest prompt and selection, and updates scopeVersion', () => {
    let state = initial();
    const previous = source(state);
    state = started(state);
    state = workbenchReducer(state, { type: 'prompt', worktreeId: 'pay-tree', text: 'newer prompt typed while branch switch is in flight' });
    state = finish(state);
    expect(source(state).branch).toBe('feat/existing');
    expect(source(state).branchToken).toBe('new-rust-token');
    expect(source(state).prompt.text).toBe('newer prompt typed while branch switch is in flight');
    expect(source(state).selectedIds).toEqual(previous.selectedIds);
    expect(source(state).scopeVersion).not.toBe(previous.scopeVersion);
    expect(state.repositoryBranches).toEqual({});
    expect(state.navigationUsage).toEqual([
      { repositoryId: 'orders', visits: 1, branches: [{ name: 'feat/existing', visits: 1 }] },
    ]);
  });

  it('records a remote checkout under the confirmed local branch name', () => {
    const state = started(initial());
    const result = reply(state);
    result.action = 'checkoutRemoteBranch';
    result.snapshot.worktrees[0].branch = 'feat/reconcile';
    const finished = finish(state, result);
    expect(finished.navigationUsage[0].branches).toEqual([{ name: 'feat/reconcile', visits: 1 }]);
    expect(finish(finished, result)).toBe(finished);
  });

  it('jumps to occupied worktree without migrating source worktree prompt or selection', () => {
    let state = started(initial()); const before = source(state);
    state = finish(state, reply(state, true));
    expect(state.activeWorktreeId).toBe('fix-tree');
    expect(source(state)).toMatchObject({ branch: before.branch, head: before.head, scopeVersion: before.scopeVersion, prompt: before.prompt, selectedIds: before.selectedIds, sessionId: before.sessionId });
  });

  it('updates only source repository when worktree is switched mid-flight without stealing active view', () => {
    let state = started(initial()); const result = reply(state);
    state = workbenchReducer(state, { type: 'switch', worktreeId: 'fix-tree' });
    const usage = state.navigationUsage;
    state = finish(state, result);
    expect(state.activeWorktreeId).toBe('fix-tree'); expect(source(state).branch).toBe('feat/existing');
    expect(state.navigationUsage).toBe(usage);
  });

  it('keeps latest selection changed while branch switch is in flight', () => {
    let state = started(initial()); const result = reply(state);
    state = workbenchReducer(state, { type: 'select', worktreeId: 'pay-tree', fileId: 'order' });
    state = finish(state, result); expect(source(state).selectedIds).not.toContain('order');
  });

  it('a background fetch never claims navigation or follows a worktree switch', () => {
    const before = initial();
    const fetching = workbenchReducer(before, { type: 'repositoryBranchStarted', repositoryId: 'orders', requestId: 'fetch', fetching: true, background: true });
    expect(fetching.navigationRevision).toBe(before.navigationRevision);
    const switched = workbenchReducer(fetching, { type: 'switch', worktreeId: 'fix-tree' });
    const snapshot = repositoryReply('fetch', 2).snapshot!;
    snapshot.worktrees[0].remote = { kind: 'tracked', branch: 'mirror/feat/pay', ahead: 1, behind: 5, localOnly: false };
    const finished = finish(switched, { protocolVersion: 1, kind: 'localGit', requestId: 'fetch', target: targetOf(source(before)), outcome: 'completed', snapshot });
    expect(finished.activeWorktreeId).toBe('fix-tree');
    expect(finished.navigationUsage).toBe(switched.navigationUsage);
    expect(source(finished)).toMatchObject({ prompt: source(before).prompt, selectedIds: source(before).selectedIds, remote: { behind: 5 } });
    expect(finished.repositoryBranches).toEqual({});
  });

  it('shows Fetch progress only for the matching repository request', () => {
    const fetching = workbenchReducer(initial(), { type: 'repositoryBranchStarted', repositoryId: 'orders', requestId: 'fetch', fetching: true });
    expect(fetching.repositoryBranches.orders.fetching).toBe(true);
    expect(workbenchReducer(fetching, { type: 'repositoryBranchFailed', repositoryId: 'orders', requestId: 'older' })).toBe(fetching);
    expect(finish(fetching, reply(fetching))).toBe(fetching);
    const failed = workbenchReducer(fetching, { type: 'repositoryBranchFailed', repositoryId: 'orders', requestId: 'fetch' });
    expect(failed.repositoryBranches.orders).toBeUndefined();
    expect(started(failed).repositoryBranches.orders.fetching).toBe(false);
  });

  it('preserves original branch, prompt, and selection on failure', () => {
    let state = started(initial()); const before = source(state);
    state = workbenchReducer(state, { type: 'repositoryBranchFailed', repositoryId: 'orders', requestId: 'branch' });
    expect(source(state)).toEqual(before); expect(state.repositoryBranches).toEqual({});
    expect(state.navigationUsage[0].branches).toEqual([]);
  });

  it('rejects stale requestId and older readSequence snapshots', () => {
    let state = started(initial());
    expect(finish(state, { ...reply(state), requestId: 'wrong' })).toBe(state);
    const old = reply(state);
    state = workbenchReducer(state, { type: 'repositoryReadStarted', key: 'orders', requestId: 'new-read' });
    const newer = repositoryReply('new-read', 3); newer.snapshot!.worktrees[0].branch = 'feat/newer';
    state = workbenchReducer(state, { type: 'repositoryReadFinished', key: 'orders', reply: newer });
    state = finish(state, old); expect(source(state).branch).toBe('feat/newer');
    expect(state.navigationUsage[0].branches).toEqual([]);
  });

  it('drops the explicitly removed directory and falls back without moving its draft', () => {
    let state = workbenchReducer(initial(), { type: 'switch', worktreeId: 'fix-tree' });
    state = workbenchReducer(state, { type: 'prompt', worktreeId: 'fix-tree', text: 'keep separately' });
    state = started(state);
    const snapshot = repositoryReply('branch', 2).snapshot!;
    snapshot.worktrees = snapshot.worktrees.filter((tree) => tree.worktreeId !== 'fix-tree');
    snapshot.repository.branches = snapshot.repository.branches.map((branch) => branch.worktreeId === 'fix-tree' ? { name: branch.name } : branch);
    const removed: LocalGitReply = { protocolVersion: 1, kind: 'localGit', requestId: 'branch',
      target: targetOf(state.worktrees.find((tree) => tree.worktreeId === 'fix-tree')!), outcome: 'completed', snapshot, removedWorktreeId: 'fix-tree' };
    const next = finish(state, removed);
    expect(next.worktrees.some((tree) => tree.worktreeId === 'fix-tree')).toBe(false);
    expect(next.activeWorktreeId).toBe('pay-tree');
    expect(next.unopenedPrompts?.['fix-tree']).toBe('keep separately');
    expect(source(next).prompt).toEqual(source(state).prompt);
    expect(next.repositories[0].branches.some((branch) => branch.name === 'fix/npe')).toBe(true);
  });

  it('honors newer openRepository navigation revision over earlier branch switch', () => {
    let state = started(initial()); const branchResult = reply(state, true);
    state = workbenchReducer(state, { type: 'repositoryReadStarted', key: 'open', requestId: 'later-open' });
    state = finish(state, branchResult); expect(state.activeWorktreeId).toBe('pay-tree');
    state = workbenchReducer(state, { type: 'repositoryReadFinished', key: 'open', reply: repositoryReply('later-open', 3) });
    expect(state.activeWorktreeId).toBe('pay-tree');

    state = workbenchReducer(state, { type: 'repositoryReadStarted', key: 'open', requestId: 'earlier-open' });
    state = started(state); const newerBranch = reply(state, true); newerBranch.snapshot!.readSequence = 5;
    state = finish(state, newerBranch); expect(state.activeWorktreeId).toBe('fix-tree');
    state = workbenchReducer(state, { type: 'repositoryReadFinished', key: 'open', reply: repositoryReply('earlier-open', 4) });
    expect(state.activeWorktreeId).toBe('fix-tree');
  });
});
