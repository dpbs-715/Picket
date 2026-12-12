import { describe, expect, it } from 'vitest';
import type { TrayRepositorySummary } from '../../../shared/tray-protocol';
import trayFixture from '../../../shared/fixtures/tray-state.json';
import { isTrayRepoNeedsDock, partitionTrayRepositories, sortTrayRepositories } from './trayModel';

function makeRepo(
  name: string,
  overrides: Partial<TrayRepositorySummary> = {},
): TrayRepositorySummary {
  return {
    repositoryId: `repo:${name}`,
    worktreeId: `wt:${name}`,
    name,
    branch: 'main',
    detached: false,
    ahead: 0,
    behind: 0,
    hasUpstream: true,
    changeCount: 0,
    localKeepCount: 0,
    worktreeCount: 1,
    active: false,
    sessionStatus: 'idle',
    ...overrides,
  };
}

describe('tray menu bar state sorting and clean-workspace auto-folding', () => {
  it('orders urgent sessions before dirty/syncing repos and clean idle repos last', () => {
    const items = [
      makeRepo('clean-a'),
      makeRepo('dirty-b', { changeCount: 3 }),
      makeRepo('running-c', { sessionStatus: 'running', changeCount: 1 }),
      makeRepo('decision-d', { sessionStatus: 'needsDecision', changeCount: 2 }),
      makeRepo('active-dirty-e', { changeCount: 1, active: true }),
      makeRepo('conflict-f', { sessionStatus: 'conflict', changeCount: 1 }),
      makeRepo('ahead-g', { ahead: 2 }),
    ];

    const sorted = sortTrayRepositories(items).map((item) => item.name);
    expect(sorted).toEqual([
      'conflict-f',
      'decision-d',
      'running-c',
      'active-dirty-e',
      'dirty-b',
      'ahead-g',
      'clean-a',
    ]);
  });

  it('shows all repositories directly when 5 or fewer are open', () => {
    const items = [
      makeRepo('dirty-1', { changeCount: 2 }),
      makeRepo('clean-1'),
      makeRepo('clean-2'),
      makeRepo('clean-3'),
      makeRepo('clean-4'),
    ];
    const result = partitionTrayRepositories(items);
    expect(result.primary).toHaveLength(5);
    expect(result.foldedClean).toHaveLength(0);
  });

  it('auto-folds clean idle repositories into one collapsible group when more than 5 are open', () => {
    const items = [
      makeRepo('clean-1'),
      makeRepo('dirty-1', { changeCount: 4 }),
      makeRepo('clean-2'),
      makeRepo('decision-1', { sessionStatus: 'needsDecision', changeCount: 1 }),
      makeRepo('clean-3'),
      makeRepo('clean-4'),
    ];
    const result = partitionTrayRepositories(items);
    expect(result.primary.map((r) => r.name)).toEqual(['decision-1', 'dirty-1']);
    expect(result.foldedClean.map((r) => r.name)).toEqual([
      'clean-1',
      'clean-2',
      'clean-3',
      'clean-4',
    ]);
  });

  it('keeps the active repository visible and folds the rest when all 6+ repositories are clean', () => {
    const items = [
      makeRepo('clean-1'),
      makeRepo('clean-2', { active: true }),
      makeRepo('clean-3'),
      makeRepo('clean-4'),
      makeRepo('clean-5'),
      makeRepo('clean-6'),
    ];
    const result = partitionTrayRepositories(items);
    expect(result.primary.map((r) => r.name)).toEqual(['clean-2']);
    expect(result.foldedClean.map((r) => r.name)).toEqual([
      'clean-1',
      'clean-3',
      'clean-4',
      'clean-5',
      'clean-6',
    ]);
  });

  it('never replaces a single clean repository with a fold toggle', () => {
    const items = [
      makeRepo('dirty-1', { changeCount: 1 }),
      makeRepo('dirty-2', { changeCount: 2 }),
      makeRepo('dirty-3', { ahead: 1 }),
      makeRepo('dirty-4', { changeCount: 1 }),
      makeRepo('dirty-5', { behind: 2 }),
      makeRepo('clean-only'),
    ];
    const result = partitionTrayRepositories(items);
    expect(result.primary).toHaveLength(6);
    expect(result.foldedClean).toHaveLength(0);
  });

  it('prioritizes the Rust tray snapshot without recomputing its target, status or Local Keep counts', () => {
    const urgent = trayFixture.repositories[0] as TrayRepositorySummary;
    const { primary } = partitionTrayRepositories([makeRepo('changed', { changeCount: 5 }), urgent]);
    expect(primary[0]).toBe(urgent);
    expect(isTrayRepoNeedsDock(primary[0])).toBe(true);
    expect(primary[0]).toMatchObject({
      worktreeId: 'wt-orders-main', branch: 'feat/pay', changeCount: 1, localKeepCount: 2,
      sessionStatus: 'needsDecision', statusDetail: 'Include release notes in this commit?',
    });
  });
});
