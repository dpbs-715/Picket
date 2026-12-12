import { describe, expect, it } from 'vitest';
import type { WorkbenchRepositoryBatch, WorkbenchRestoreReply } from '../../../../shared/workbench-persistence-protocol';
import { repositorySnapshot } from '../testing/repository-fixture';
import { readScopeVersion, serializeWorkbenchPersistence } from './repositories';
import { emptyWorkbench, workbenchReducer } from './workbench';

function startup() {
  const active = repositorySnapshot(2);
  const other = repositorySnapshot(1);
  other.repository = { id: 'api', name: 'API', branches: [], remoteBranches: [], localKeepPaths: ['src/api/pay.ts'] };
  other.activeWorktreeId = 'api-tree';
  other.worktrees = [{ ...other.worktrees[0], repositoryId: 'api', worktreeId: 'api-tree', gitMetadataId: 'checkout-api' }];
  const restored: WorkbenchRestoreReply = {
    protocolVersion: 2, writerId: 7, repositoryOrder: ['api', 'orders'], snapshots: [active], warning: null,
    editor: 'idea', emptyPrompt: '', activeWorktreeId: active.activeWorktreeId,
    repositorySettings: [{ repositoryId: 'api', editor: 'cursor', commitLanguage: 'zh' }],
    worktrees: [{ repositoryId: 'api', worktreeId: 'api-tree', promptText: 'saved api draft', selectedIds: ['order'], unselectedIds: ['lock'], scopeVersion: 'saved' }],
  };
  const state = workbenchReducer(emptyWorkbench(), { type: 'workbenchHydrated', restored });
  const batch: WorkbenchRepositoryBatch = { writerId: 7, snapshots: [other], warning: null, actionSessions: [{
    runId: 'api-run', sessionId: 'api-session', repositoryId: 'api', worktreeId: 'api-tree', gitMetadataId: 'checkout-api',
    profile: 'customAction', actionId: 'review', actionLabel: 'Review', status: 'done', summary: 'Complete', message: { id: 'm', kind: 'done', title: 'Review complete', description: '' },
    frozenScopeVersion: 'v1', modelId: 'model', frozenFileIds: [], committedFileIds: [], skippedFileIds: [],
    timeline: [], qaLog: [], commits: [], links: [], canRetryRemaining: false,
  }] };
  return { state, batch, other };
}

describe('deferred repository recovery', () => {
  it('only adds new verified checkouts, preserving input, focus, usage and the saved repository order', () => {
    const { state, batch } = startup();
    expect(state.repositories.map((repo) => repo.id)).toEqual(['orders']);
    const switched = workbenchReducer(state, { type: 'switch', worktreeId: 'fix-tree' });
    const edited = workbenchReducer(switched, { type: 'prompt', worktreeId: 'fix-tree', text: 'still typing' });
    const newest = workbenchReducer(edited, { type: 'editor', repositoryId: 'orders', editor: 'vscode' });
    const result = workbenchReducer(newest, { type: 'workbenchRepositoriesRestored', batch });
    expect(result.repositories.map((repo) => repo.id)).toEqual(['api', 'orders']);
    expect(result.activeWorktreeId).toBe('fix-tree');
    expect(result.worktrees.find((tree) => tree.worktreeId === 'fix-tree')).toBe(newest.worktrees.find((tree) => tree.worktreeId === 'fix-tree'));
    expect(result.navigationUsage).toEqual(newest.navigationUsage);
    expect(result.repositorySettings.orders.editor).toBe('vscode');
    expect(result.repositorySettings.api).toMatchObject({ editor: 'cursor', localKeepPaths: ['src/api/pay.ts'] });
    const api = result.worktrees.find((tree) => tree.worktreeId === 'api-tree')!;
    expect(api.prompt.text).toBe('saved api draft');
    expect(api.selectedIds).not.toContain('lock');
    expect(api.selectedIds).not.toContain('pay');
    expect(api.activeRun?.runId).toBe('api-run');
    expect(api.activeRun?.frozenTarget.scopeVersion).toBe('v1');
    expect(api.dockExpanded).toBe(false);
    expect(workbenchReducer(result, { type: 'workbenchRepositoriesRestored', batch })).toBe(result);
  });

  it('restores unchecked files before a manual open can be saved, without replaying them over newer edits', () => {
    const { state, batch, other } = startup();
    const opening = workbenchReducer(state, { type: 'repositoryReadStarted', key: 'open', requestId: 'open-api' });
    const opened = workbenchReducer(opening, {
      type: 'repositoryReadFinished', key: 'open',
      reply: { protocolVersion: 1, requestId: 'open-api', snapshot: { ...other, readSequence: 4 } },
    });
    const tree = opened.worktrees.find((item) => item.worktreeId === 'api-tree')!;
    expect(opened.activeWorktreeId).toBe('api-tree');
    expect(tree.prompt.text).toBe('saved api draft');
    expect(tree.selectedIds).toEqual(['order', 'retry', 'release']);
    expect(tree.scopeVersion).toBe(readScopeVersion(tree));
    expect(serializeWorkbenchPersistence(opened, 1).worktrees.find((item) => item.worktreeId === 'api-tree')?.unselectedIds).toEqual(['lock']);

    const rechecked = workbenchReducer(opened, { type: 'select', worktreeId: 'api-tree', fileId: 'lock' });
    const edited = workbenchReducer(rechecked, { type: 'prompt', worktreeId: 'api-tree', text: 'new draft' });
    const arrived = workbenchReducer(edited, { type: 'workbenchRepositoriesRestored', batch });
    const current = arrived.worktrees.find((item) => item.worktreeId === 'api-tree')!;
    expect(current.selectedIds).toContain('lock');
    expect(current.prompt.text).toBe('new draft');
    expect(current.activeRun).toBeUndefined();
  });

  it('ignores a replaced window, manually opened repositories, removed repositories and mismatched sessions', () => {
    const { state, batch, other } = startup();
    expect(workbenchReducer(state, { type: 'workbenchRepositoriesRestored', batch: { ...batch, writerId: 6 } })).toBe(state);
    const opened = workbenchReducer(state, { type: 'repositoryCloneOpened', snapshot: { ...other, readSequence: 4 }, focusAtRevision: 0 });
    const edited = workbenchReducer(opened, { type: 'prompt', worktreeId: 'api-tree', text: 'new draft' });
    const arrived = workbenchReducer(edited, { type: 'workbenchRepositoriesRestored', batch });
    expect(arrived.worktrees.find((tree) => tree.worktreeId === 'api-tree')?.prompt.text).toBe('new draft');
    const removed = workbenchReducer(edited, { type: 'repositoryRemoved', repositoryId: 'api' });
    expect(workbenchReducer(removed, { type: 'workbenchRepositoriesRestored', batch }).repositories.map((r) => r.id)).toEqual(['orders']);
    const replaced = workbenchReducer(state, { type: 'workbenchRepositoriesRestored', batch: {
      ...batch, actionSessions: [{ ...batch.actionSessions[0], gitMetadataId: 'different-checkout' }],
    } });
    expect(replaced.worktrees.find((tree) => tree.worktreeId === 'api-tree')?.activeRun).toBeUndefined();
  });
});
