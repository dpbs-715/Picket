import { describe, expect, it } from 'vitest';
import { NAVIGATION_USAGE_LIMITS } from '../../../../shared/workbench-persistence-protocol';
import { fixture } from '../testing/fixtures';
import {
  compareRunCommandsByUsage,
  recordBranchVisit,
  recordRepositoryVisit,
  sortLocalBranchesByUsage,
  sortRepositoriesByUsage,
} from './navigationUsage';
import { targetOf, workbenchReducer, type WorkbenchState } from './workbench';

const switchTo = (state: WorkbenchState, worktreeId: string) => workbenchReducer(state, { type: 'switch', worktreeId });

function projectOrder(state: WorkbenchState) {
  return sortRepositoriesByUsage(state.repositories, state.navigationUsage).map((repo) => repo.id);
}

function branchOrder(state: WorkbenchState, repositoryId: string) {
  const repository = state.repositories.find((repo) => repo.id === repositoryId);
  const branches = state.navigationUsage.find((entry) => entry.repositoryId === repositoryId)?.branches;
  return sortLocalBranchesByUsage(repository?.branches, branches).map((branch) => branch.name);
}

describe('Navigation usage', () => {
  it('ranks projects by visit count before recency and preserves the order of unused projects', () => {
    let state = fixture();
    const [orders, cli] = state.repositories;
    state.repositories = [orders, { ...orders, id: 'unused-b' }, cli, { ...orders, id: 'unused-a' }];
    const originalOrder = ['orders', 'unused-b', 'cli', 'unused-a'];
    expect(projectOrder(state)).toEqual(originalOrder);

    state = switchTo(state, 'cli-tree');
    expect(projectOrder(state)).toEqual(['cli', 'orders', 'unused-b', 'unused-a']);
    state = switchTo(state, 'pay-tree');
    expect(projectOrder(state)).toEqual(['orders', 'cli', 'unused-b', 'unused-a']);
    state = recordRepositoryVisit(state, 'cli');
    expect(projectOrder(state)).toEqual(['cli', 'orders', 'unused-b', 'unused-a']);
    state = recordRepositoryVisit(recordRepositoryVisit(state, 'cli'), 'orders');
    expect(projectOrder(state)).toEqual(['cli', 'orders', 'unused-b', 'unused-a']);
    expect(state.repositories.map((repo) => repo.id)).toEqual(originalOrder);
  });

  it('counts jumps between branches independently of project visits and other repositories', () => {
    let state = fixture();
    state.repositories[1].branches = [{ name: 'other' }, { name: 'main', worktreeId: 'cli-tree' }];
    for (const id of ['fix-tree', 'main-tree', 'fix-tree', 'main-tree', 'fix-tree', 'pay-tree', 'cli-tree', 'main-tree']) {
      state = switchTo(state, id);
    }
    expect(branchOrder(state, 'orders')).toEqual(['fix/npe', 'main', 'feat/pay', 'feat/invoice']);
    expect(branchOrder(state, 'cli')).toEqual(['other', 'main']);
    expect(state.navigationUsage).toEqual([
      { repositoryId: 'orders', visits: 1, branches: [{ name: 'feat/pay', visits: 1 }, { name: 'fix/npe', visits: 3 }, { name: 'main', visits: 2 }] },
      { repositoryId: 'cli', visits: 1, branches: [] },
    ]);
    state = switchTo(state, 'pay-tree');
    expect(branchOrder(state, 'orders')).toEqual(['fix/npe', 'feat/pay', 'main', 'feat/invoice']);
    expect(projectOrder(state)).toEqual(['orders', 'cli']);
  });

  it('does not count the current or unavailable worktree and forgets a removed project', () => {
    const state = switchTo(fixture(), 'fix-tree');
    expect(switchTo(state, 'fix-tree').navigationUsage).toBe(state.navigationUsage);
    expect(switchTo(state, 'missing-tree')).toBe(state);
    state.worktrees.find((tree) => tree.worktreeId === 'cli-tree')!.readError = { kind: 'readFailed', detail: 'Unavailable' };
    expect(switchTo(state, 'cli-tree').navigationUsage).toBe(state.navigationUsage);
    expect(workbenchReducer(state, { type: 'repositoryRemoved', repositoryId: 'orders' }).navigationUsage).toEqual([]);
  });

  it('ranks commands by starts, sharing counts across worktrees but not across repositories', () => {
    const commands = ['web', 'unused-b', 'api', 'unused-a'].map((id) => ({ id, label: id, command: `pnpm ${id}` }));
    let state = fixture();
    state.repositorySettings.orders.runCommands = commands;
    state.repositorySettings.cli.runCommands = commands;
    const [pay, fix] = state.worktrees;
    const start = (commandId: string, tree = pay) => {
      state = workbenchReducer(state, { type: 'runCommandStarted', target: targetOf(tree), commandId });
    };
    const order = (repositoryId: string) => {
      const history = state.navigationUsage.find((entry) => entry.repositoryId === repositoryId)?.runCommands;
      const compare = compareRunCommandsByUsage(history);
      return (compare ? commands.toSorted(compare) : commands).map((cmd) => cmd.id);
    };
    start('api');
    start('api', fix);
    state = switchTo(state, 'cli-tree');
    start('web');
    expect(order('orders')).toEqual(['api', 'web', 'unused-b', 'unused-a']);
    expect(order('cli')).toEqual(['web', 'unused-b', 'api', 'unused-a']);
    start('web', fix);
    expect(order('orders')).toEqual(['web', 'api', 'unused-b', 'unused-a']);
    expect(projectOrder(state)).toEqual(['cli', 'orders']);
  });

  it('ignores a stale worktree session and forgets the counts of deleted commands', () => {
    const state = fixture();
    state.repositorySettings.orders.runCommands = [{ id: 'api', label: 'API', command: 'pnpm dev' }];
    const start = { type: 'runCommandStarted', target: targetOf(state.worktrees[0]), commandId: 'api' } as const;
    expect(workbenchReducer(state, { ...start, target: { ...start.target, sessionId: 'previous-session' } })).toBe(state);
    const used = workbenchReducer(state, start);
    expect(used.navigationUsage[0].runCommands).toEqual([{ commandId: 'api', starts: 1 }]);
    const removed = workbenchReducer(used, { type: 'deleteRunCommand', repositoryId: 'orders', commandId: 'api' });
    expect(removed.navigationUsage).toEqual([]);
    expect(workbenchReducer(removed, start)).toBe(removed);
  });

  it('keeps bounded branch history and does not lose a count when revisiting a branch', () => {
    let state = fixture();
    const source = state.worktrees[0];
    const limit = NAVIGATION_USAGE_LIMITS.maxBranchesPerRepository;
    for (let i = 0; i <= limit; i += 1) state = recordBranchVisit(state, { ...source, branch: `branch-${i}` });
    state = recordBranchVisit(state, { ...source, branch: 'branch-1' });
    const branches = state.navigationUsage[0].branches;
    expect(branches).toHaveLength(limit);
    expect(branches[0]).toEqual({ name: 'branch-1', visits: 2 });
    expect(branches.some((entry) => entry.name === 'branch-0')).toBe(false);
  });
});
