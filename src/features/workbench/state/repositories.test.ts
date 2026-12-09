import { describe, expect, it } from 'vitest';
import { repositoryReply } from '../testing/repository-fixture';
import { fixture } from '../testing/fixtures';
import { emptyWorkbench, targetOf, workbenchReducer } from './workbench';
import type { WorkbenchState } from './workbench';

function open(state = emptyWorkbench(), requestId = 'open-1', sequence = 1) {
  state = workbenchReducer(state, { type: 'repositoryReadStarted', key: 'open', requestId });
  return workbenchReducer(state, { type: 'repositoryReadFinished', key: 'open', reply: repositoryReply(requestId, sequence) });
}
function refresh(state: WorkbenchState, change: (reply: ReturnType<typeof repositoryReply>) => void, requestId = 'refresh', sequence = 2) {
  state = workbenchReducer(state, { type: 'repositoryReadStarted', key: 'orders', requestId });
  const reply = repositoryReply(requestId, sequence); change(reply);
  return workbenchReducer(state, { type: 'repositoryReadFinished', key: 'orders', reply });
}
const active = (state: WorkbenchState) => state.worktrees.find((tree) => tree.worktreeId === 'pay-tree')!;

describe('Removing repositories from the workbench', () => {
  it('keeps project settings and the current worktree when removing a different repository', () => {
    const state = fixture();
    state.repositorySettings.cli.runCommands = [{ id: 'serve', label: 'Serve', command: 'npm start' }];
    const after = workbenchReducer(state, { type: 'repositoryRemoved', repositoryId: 'cli' });
    expect(after.activeWorktreeId).toBe('pay-tree');
    expect(after.worktrees).toEqual(state.worktrees.filter((tree) => tree.repositoryId === 'orders'));
    expect(after.repositorySettings).toBe(state.repositorySettings);
  });

  it('falls back to the first remaining repository and ignores late background results', () => {
    let state = fixture();
    state = workbenchReducer(state, { type: 'repositoryReadStarted', key: 'orders', requestId: 'read' });
    state = workbenchReducer(state, { type: 'repositoryBranchStarted', repositoryId: 'orders', requestId: 'branch' });
    const after = workbenchReducer(state, { type: 'repositoryRemoved', repositoryId: 'orders' });
    expect(after.repositories.map(({ id }) => id)).toEqual(['cli']);
    expect(after.worktrees.map(({ worktreeId }) => worktreeId)).toEqual(['cli-tree']);
    expect(after.activeWorktreeId).toBe('cli-tree');
    expect(after.repositoryReads.orders).toBeUndefined();
    expect(after.repositoryBranches.orders).toBeUndefined();
    const late = repositoryReply('read', 92);
    expect(workbenchReducer(after, { type: 'repositoryReadFinished', key: 'orders', reply: late })).toBe(after);
    expect(workbenchReducer(after, { type: 'repositorySnapshotsSynced', snapshots: [late.snapshot!] })).toBe(after);
    expect(workbenchReducer(after, { type: 'repositoryRemoved', repositoryId: 'cli' }).activeWorktreeId).toBeNull();
    expect(open(after, 'reopen', 93).repositories.map(({ id }) => id)).toEqual(['cli', 'orders']);
  });
});

describe('Real repository snapshot merged with local prompt state', () => {
  it('displays Git snapshot on open, seeds repositorySettings, and selects all normal changes including lockfiles by default', () => {
    const state = open();
    expect(state.activeWorktreeId).toBe('pay-tree'); expect(state.repositories[0].name).toBe('real-contract-fixture');
    expect(state.repositorySettings.orders).toEqual({ editor: 'idea', commitLanguage: 'en' });
    expect(state.navigationUsage).toEqual([{ repositoryId: 'orders', visits: 1, branches: [] }]);
    expect(active(state).selectedIds).toEqual(['order', 'pay', 'retry', 'release', 'lock']);
    expect(active(state).unselectedIds).toEqual([]);
    expect(active(state).files[0].range).toEqual({ kind: 'partial', added: 28, removed: 4 });
    expect(active(state).prompt.text).toBe(''); expect(active(state).messages).toEqual([]);
  });

  it('migrates prompt typed before opening the first repository', () => {
    const state = open({ ...emptyWorkbench(), emptyPrompt: 'pre-open extra instruction' });
    expect(active(state).prompt.text).toBe('pre-open extra instruction');
  });

  it('preserves existing prompt, repository, and selection when open is cancelled or fails', () => {
    let state = open(); state = workbenchReducer(state, { type: 'prompt', worktreeId: 'pay-tree', text: 'extra instruction' });
    const before = active(state);
    state = workbenchReducer(state, { type: 'repositoryReadStarted', key: 'open', requestId: 'cancel' });
    state = workbenchReducer(state, { type: 'repositoryReadFinished', key: 'open', reply: { protocolVersion: 1, requestId: 'cancel', snapshot: null } });
    expect(active(state)).toEqual(before);
    expect(state.navigationUsage[0].visits).toBe(1);
    state = workbenchReducer(state, { type: 'repositoryReadStarted', key: 'open', requestId: 'fail' });
    state = workbenchReducer(state, { type: 'repositoryReadFailed', key: 'open', requestId: 'fail' });
    expect(active(state)).toEqual(before);
  });

  it('keeps manually unchecked files unselected without invalidating scope, while auto-selecting newly appearing normal files', () => {
    let state = open();
    state = workbenchReducer(state, { type: 'select', worktreeId: 'pay-tree', fileId: 'lock' });
    expect(active(state).selectedIds).toEqual(['order', 'pay', 'retry', 'release']);
    expect(active(state).unselectedIds).toEqual(['lock']);

    state = workbenchReducer(state, { type: 'prompt', worktreeId: 'pay-tree', text: 'keep instruction' });
    const scope = active(state).scopeVersion;

    // Manually unchecked lockfile changing on disk does NOT invalidate scope:
    state = refresh(state, (reply) => {
      reply.snapshot!.worktrees[0].files[4].contentVersion = 'changed-lock';
    });
    expect(active(state).prompt.text).toBe('keep instruction');
    expect(active(state).scopeVersion).toBe(scope);
    expect(active(state).selectedIds).not.toContain('lock');

    // Newly appearing normal file IS automatically selected and updates scopeVersion:
    state = refresh(state, (reply) => {
      reply.snapshot!.worktrees[0].files[4].contentVersion = 'changed-lock';
      reply.snapshot!.worktrees[0].files.push({ ...reply.snapshot!.worktrees[0].files[1], id: 'new-file', path: 'new.ts' });
    }, 'refresh-2', 3);
    expect(active(state).selectedIds).toContain('new-file');
    expect(active(state).selectedIds).not.toContain('lock');
    expect(active(state).scopeVersion).not.toBe(scope);
  });

  it('invalidates scope on selected content change while preserving prompt text and selection', () => {
    let state = open();
    state = workbenchReducer(state, { type: 'prompt', worktreeId: 'pay-tree', text: 'manual instruction' });
    const oldScope = active(state).scopeVersion;
    state = refresh(state, (reply) => { reply.snapshot!.worktrees[0].files[0].contentVersion = 'changed-staged-content'; });
    expect(active(state).prompt.text).toBe('manual instruction');
    expect(active(state).scopeVersion).not.toBe(oldScope);
    expect(active(state).selectedIds).toHaveLength(5);
  });

  it('honors latest selection changed while refresh is in flight', () => {
    let state = open(); state = workbenchReducer(state, { type: 'repositoryReadStarted', key: 'orders', requestId: 'refresh' });
    state = workbenchReducer(state, { type: 'select', worktreeId: 'pay-tree', fileId: 'order' });
    state = workbenchReducer(state, { type: 'repositoryReadFinished', key: 'orders', reply: repositoryReply('refresh', 2) });
    expect(active(state).selectedIds).not.toContain('order');
  });

  it('keeps active view when switching worktrees while open or refresh is in flight', () => {
    let state = open(); state = workbenchReducer(state, { type: 'repositoryReadStarted', key: 'open', requestId: 'open-late' });
    state = workbenchReducer(state, { type: 'switch', worktreeId: 'fix-tree' });
    state = workbenchReducer(state, { type: 'repositoryReadFinished', key: 'open', reply: repositoryReply('open-late', 2) });
    expect(state.activeWorktreeId).toBe('fix-tree');
    state = refresh(state, () => {}, 'refresh', 3); expect(state.activeWorktreeId).toBe('fix-tree');
    expect(state.navigationUsage).toEqual([{ repositoryId: 'orders', visits: 1, branches: [{ name: 'fix/npe', visits: 1 }] }]);
  });

  it('rejects superseded requestId and older readSequence', () => {
    let state = open();
    state = workbenchReducer(state, { type: 'repositoryReadStarted', key: 'orders', requestId: 'old' });
    state = workbenchReducer(state, { type: 'repositoryReadStarted', key: 'orders', requestId: 'new' });
    state = workbenchReducer(state, { type: 'repositoryReadFinished', key: 'orders', reply: repositoryReply('old', 99) });
    expect(state.repositories[0].readSequence).toBe(1);
    state = workbenchReducer(state, { type: 'repositoryReadFinished', key: 'orders', reply: repositoryReply('new', 3) });
    state = refresh(state, (reply) => { reply.snapshot!.worktrees[0].branch = 'obsolete'; }, 'late', 2);
    expect(active(state).branch).toBe('feat/pay'); expect(state.repositories[0].readSequence).toBe(3);
  });

  it('preserves prompt on refresh failure and clears readError on subsequent successful retry', () => {
    let state = open(); state = workbenchReducer(state, { type: 'prompt', worktreeId: 'pay-tree', text: 'original instruction' });
    state = workbenchReducer(state, { type: 'repositoryReadStarted', key: 'orders', requestId: 'failed' });
    state = workbenchReducer(state, { type: 'repositoryReadFailed', key: 'orders', requestId: 'failed',
      failure: { target: targetOf(active(state)), issue: { kind: 'readFailed', detail: 'Working directory unreadable' } },
    });
    expect(active(state).readError).toEqual({ kind: 'readFailed', detail: 'Working directory unreadable' });
    expect(active(state).prompt.text).toBe('original instruction');
    state = refresh(state, () => {}); expect(active(state).readError).toBeNull(); expect(active(state).prompt.text).toBe('original instruction');
  });

  it('keeps the not-initialized issue on the originating worktree and stops offering recovery once Git reads succeed', () => {
    const opened = open();
    const state = workbenchReducer(opened, { type: 'repositoryReadStarted', key: 'orders', requestId: 'failed' });
    const target = targetOf(active(state));
    const fail = (sessionId: string) => workbenchReducer(state, {
      type: 'repositoryReadFailed', key: 'orders', requestId: 'failed',
      failure: { target: { ...target, sessionId }, issue: { kind: 'notInitialized' } },
    });
    expect(active(fail('obsolete')).readError).toBeNull();
    const plain = fail(target.sessionId);
    expect(active(plain).readError).toEqual({ kind: 'notInitialized' });
    expect(plain.worktrees.find((tree) => tree.worktreeId === 'fix-tree')?.readError).toBeNull();
    expect(active(refresh(plain, () => {})).readError).toBeNull();
  });

  it('orders refresh failures and tray successes on the same clock, without clearing another worktree', () => {
    let state = open();
    const begin = (requestId: string) => { state = workbenchReducer(state, { type: 'repositoryReadStarted', key: 'orders', requestId }); };
    const fail = (requestId: string, readSequence: number) => {
      state = workbenchReducer(state, { type: 'repositoryReadFailed', key: 'orders', requestId,
        failure: { target: targetOf(active(state)), issue: { kind: 'notInitialized' }, readSequence },
      });
    };
    const tray = (sequence: number) => {
      state = workbenchReducer(state, { type: 'repositorySnapshotsSynced', snapshots: [repositoryReply('tray', sequence).snapshot!] });
    };
    begin('failed-new'); fail('failed-new', 3);
    tray(2);
    expect(active(state).readError?.kind).toBe('notInitialized');
    expect(state.worktrees.find((tree) => tree.worktreeId === 'fix-tree')?.readError).toBeNull();
    begin('failed-late');
    tray(5);
    fail('failed-late', 4);
    expect(active(state).readError).toBeNull();
  });

  it('reopens the same Git metadata with its task, but never attaches it to replacement metadata', () => {
    let state = open();
    state = refresh(state, (reply) => { reply.snapshot!.worktrees[0].gitMetadataId = 'original-git'; });
    const tree = active(state);
    state = workbenchReducer(state, { type: 'prompt', worktreeId: tree.worktreeId, text: 'keep my next draft' });
    state = workbenchReducer(state, { type: 'actionStarted', worktreeId: tree.worktreeId,
      profile: 'cpush', runId: 'old-run', actionId: 'builtin:cpush', actionLabel: 'C-Push',
      frozenTarget: targetOf(tree), frozenFileIds: ['order'], modelId: 'model', expandDock: true });
    const reopen = (requestId: string, sequence: number, metadata: string, head: string | null) => {
      state = workbenchReducer(state, { type: 'repositoryReadStarted', key: 'open', requestId });
      const reply = repositoryReply(requestId, sequence);
      Object.assign(reply.snapshot!.worktrees[0], { gitMetadataId: metadata, head });
      state = workbenchReducer(state, { type: 'repositoryReadFinished', key: 'open', reply });
    };
    reopen('same', 3, 'original-git', 'head-2');
    expect(active(state).activeRun?.runId).toBe('old-run');
    reopen('reinitialized', 4, 'new-git', null);
    expect(active(state)).toMatchObject({ prompt: { text: 'keep my next draft' }, sessionStatus: 'idle', messages: [], dockExpanded: false });
    expect(active(state).activeRun).toBeUndefined();
    expect(active(state).sessionId).not.toBe(tree.sessionId);
  });

  it('does not keep a linked worktree task when its shared Git metadata is replaced', () => {
    let state = open();
    state.repositories[0].gitMetadataId = 'common-original';
    const linked = state.worktrees[1];
    state = workbenchReducer(state, { type: 'prompt', worktreeId: linked.worktreeId, text: 'keep linked draft' });
    state = workbenchReducer(state, { type: 'actionStarted', worktreeId: linked.worktreeId,
      profile: 'cpush', runId: 'old-linked-run', actionId: 'builtin:cpush', actionLabel: 'C-Push',
      frozenTarget: targetOf(linked), frozenFileIds: [], modelId: 'model', expandDock: false });
    state = refresh(state, (reply) => {
      reply.snapshot!.repository.gitMetadataId = 'common-replacement';
      reply.snapshot!.worktrees = reply.snapshot!.worktrees.slice(0, 1);
    });
    expect(state.worktrees.find((tree) => tree.worktreeId === linked.worktreeId)).toMatchObject({
      prompt: { text: 'keep linked draft' }, sessionStatus: 'idle', messages: [], activeRun: undefined,
    });
  });

  it('restores a saved prompt when Git was missing at startup and the folder is opened later', () => {
    const restored = workbenchReducer(emptyWorkbench(), { type: 'workbenchHydrated', restored: {
      protocolVersion: 2, editor: 'idea', activeWorktreeId: 'pay-tree', emptyPrompt: '', warning: 'Repository unavailable',
      snapshots: [], worktrees: [{ repositoryId: 'orders', worktreeId: 'pay-tree', selectedIds: ['order'],
        promptText: 'Keep even when Git is gone', scopeVersion: 'old' }],
    } });
    expect(restored.worktrees).toHaveLength(0);
    expect(active(open(restored)).prompt.text).toBe('Keep even when Git is gone');
  });

  it('selects the new owner of a former linked worktree path without reviving the old entry', () => {
    let state = open();
    state = workbenchReducer(state, { type: 'prompt', worktreeId: 'fix-tree', text: 'draft at this path' });
    const replacement = repositoryReply('new-owner', 3).snapshot!;
    replacement.repository = { ...replacement.repository, id: 'new-repo', branches: [{ name: 'main', worktreeId: 'fix-tree' }] };
    replacement.activeWorktreeId = 'fix-tree';
    replacement.worktrees = [{ ...replacement.worktrees[1], repositoryId: 'new-repo', gitMetadataId: 'fresh-git', branch: 'main', head: null }];
    state = workbenchReducer(state, { type: 'repositoryReadStarted', key: 'open', requestId: 'new-owner' });
    state = workbenchReducer(state, { type: 'repositoryReadFinished', key: 'open',
      reply: { protocolVersion: 1, requestId: 'new-owner', snapshot: replacement } });
    const late = repositoryReply('old-tray', 2).snapshot!;
    const unavailable = repositoryReply('new-tray', 4).snapshot!;
    unavailable.worktrees[1].readError = 'This is no longer the linked checkout';
    state = workbenchReducer(state, { type: 'repositorySnapshotsSynced', snapshots: [late, unavailable] });
    expect(state.activeWorktreeId).toBe('fix-tree');
    expect(state.worktrees.filter((tree) => tree.worktreeId === 'fix-tree')).toEqual([
      expect.objectContaining({ repositoryId: 'new-repo', prompt: { text: 'draft at this path', revision: 1 }, sessionStatus: 'idle' }),
    ]);
    expect(state.repositories.find((repo) => repo.id === 'orders')?.branches.find((branch) => branch.name === 'fix/npe')?.worktreeId).toBeUndefined();
  });

  it('marks removed worktrees with readError when they carry unsaved prompts, and prunes cleanly removed idle worktrees', () => {
    let state = open(); state = workbenchReducer(state, { type: 'prompt', worktreeId: 'fix-tree', text: 'other worktree prompt' });
    state = refresh(state, (reply) => { reply.snapshot!.worktrees = reply.snapshot!.worktrees.slice(0, 1); });
    const missing = state.worktrees.find((tree) => tree.worktreeId === 'fix-tree')!;
    expect(missing.readError).toMatchObject({ kind: 'readFailed', detail: expect.stringContaining('no longer in Git') });
    expect(missing.prompt.text).toBe('other worktree prompt');

    // Clean idle worktree removed externally is pruned immediately on refresh:
    let cleanState = open();
    expect(cleanState.worktrees.map((tree) => tree.worktreeId)).toEqual(['pay-tree', 'fix-tree']);
    cleanState = refresh(cleanState, (reply) => { reply.snapshot!.worktrees = reply.snapshot!.worktrees.slice(0, 1); });
    expect(cleanState.worktrees.map((tree) => tree.worktreeId)).toEqual(['pay-tree']);

    // Newly added worktree appears immediately on refresh:
    cleanState = refresh(cleanState, (reply) => {
      reply.snapshot!.worktrees.push({
        ...reply.snapshot!.worktrees[0],
        worktreeId: 'hot-tree',
        label: 'hot-worktree',
        branch: 'feat/hot',
        files: [],
      });
    }, 'refresh-add', 3);
    expect(cleanState.worktrees.map((tree) => tree.worktreeId)).toEqual(['pay-tree', 'fix-tree', 'hot-tree']);

    // If the currently active worktree is deleted, it stays visible with readError until the user switches away:
    cleanState = workbenchReducer(cleanState, { type: 'switch', worktreeId: 'hot-tree' });
    cleanState = refresh(cleanState, (reply) => {
      reply.snapshot!.worktrees = reply.snapshot!.worktrees.slice(0, 1);
    }, 'refresh-del-active', 4);
    expect(cleanState.worktrees.find((tree) => tree.worktreeId === 'hot-tree')?.readError)
      .toMatchObject({ kind: 'readFailed', detail: expect.stringContaining('no longer in Git') });
    cleanState = workbenchReducer(cleanState, { type: 'switch', worktreeId: 'pay-tree' });
    cleanState = refresh(cleanState, (reply) => {
      reply.snapshot!.worktrees = reply.snapshot!.worktrees.slice(0, 1);
    }, 'refresh-prune-after-switch', 5);
    expect(cleanState.worktrees.map((tree) => tree.worktreeId)).toEqual(['pay-tree']);
  });

  it('invalidates scope when HEAD or branch changes without fabricating push completion', () => {
    let state = open();
    const scope = active(state).scopeVersion;
    state = refresh(state, (reply) => { reply.snapshot!.worktrees[0].branch = 'another'; reply.snapshot!.worktrees[0].head = 'head-2'; });
    expect(active(state).scopeVersion).not.toBe(scope);
    expect(active(state).messages).toEqual([]);
    expect(active(state).sessionStatus).toBe('idle');
  });
});
