import { describe, expect, it } from 'vitest';
import { BUILTIN_CPUSH_ACTION_ID, decodeActionCommandReply, type ActionSessionSnapshot } from '../../../../shared/custom-action-protocol';
import { decodeWorkbenchRestoreReply } from '../../../../shared/workbench-persistence-protocol';
import { repositoryReply } from '../testing/repository-fixture';
import {
  emptyWorkbench,
  orderedMessages,
  targetOf,
  workbenchReducer,
} from './workbench';

function openedWorkbench() {
  let state = workbenchReducer(emptyWorkbench(), { type: 'repositoryReadStarted', key: 'open', requestId: 'open-1' });
  state = workbenchReducer(state, { type: 'repositoryReadFinished', key: 'open', reply: repositoryReply('open-1') });
  return workbenchReducer(state, {
    type: 'catalogSynced',
    connections: [{ id: 'conn-1', name: 'Anthropic', provider: 'anthropic' }],
    models: [{ id: 'model-1', connectionId: 'conn-1', name: 'Claude Sonnet 4', provider: 'anthropic', modelId: 'claude-sonnet-4-20250514' }],
    activeModelId: 'model-1',
  });
}

function makeCPushSession(overrides: Partial<ActionSessionSnapshot> = {}): ActionSessionSnapshot {
  return {
    runId: 'run-1',
    repositoryId: 'orders',
    worktreeId: 'pay-tree',
    sessionId: 'sess-frozen',
    actionId: BUILTIN_CPUSH_ACTION_ID,
    actionLabel: 'C-Push',
    profile: 'cpush',
    frozenScopeVersion: 'scope-frozen',
    modelId: 'model-1',
    frozenFileIds: ['order', 'pay', 'retry', 'release'],
    committedFileIds: [],
    skippedFileIds: [],
    status: 'needsDecision',
    summary: '',
    message: {
      id: 'q-run-1-1',
      kind: 'question',
      title: 'Include release notes in this commit?',
      scope: 'Affects commit 2/2 "docs"',
      description: 'Confirm how to group RELEASE_NOTES.md:',
      options: [
        { id: 'merge', label: 'Merge into commit 1' },
        { id: 'split', label: 'Commit separately & push together', recommended: true },
        { id: 'skip', label: 'Skip for now' },
      ],
    },
    timeline: [
      { state: 'done', label: 'Froze scope for 4 selected files' },
      { state: 'active', label: 'Waiting for decision: Include release notes in this commit?' },
    ],
    qaLog: [],
    commits: [],
    links: [],
    canRetryRemaining: false,
    ...overrides,
  };
}

describe('M4 C-Push session state, scope freezing, and recovery isolation', () => {
  it('keeps frozen session target and fileIds immutable when selection or worktree changes mid-run (W03)', () => {
    let state = openedWorkbench();
    state = workbenchReducer(state, { type: 'select', worktreeId: 'pay-tree', fileId: 'lock' });
    const tree = state.worktrees.find((w) => w.worktreeId === 'pay-tree')!;
    const frozenTarget = targetOf(tree);

    state = workbenchReducer(state, {
      type: 'actionStarted',
      worktreeId: 'pay-tree',
      profile: 'cpush',
      runId: 'run-1',
      actionId: BUILTIN_CPUSH_ACTION_ID,
      actionLabel: 'C-Push',
      frozenTarget,
      frozenFileIds: ['order', 'pay', 'retry', 'release'],
      modelId: 'model-1',
      expandDock: false,
    });

    // User ticks `lock` and switches worktrees mid-run:
    state = workbenchReducer(state, { type: 'select', worktreeId: 'pay-tree', fileId: 'lock' });
    state = workbenchReducer(state, { type: 'switch', worktreeId: 'fix-tree' });

    const payAfterSelect = state.worktrees.find((w) => w.worktreeId === 'pay-tree')!;
    expect(payAfterSelect.selectedIds).toContain('lock');
    expect(payAfterSelect.scopeVersion).not.toBe(frozenTarget.scopeVersion);
    // Frozen C-Push target & authorized fileIds remain strictly immutable:
    expect(payAfterSelect.activeRun?.profile).toBe('cpush');
    expect(payAfterSelect.activeRun?.frozenTarget).toEqual(frozenTarget);
    expect(payAfterSelect.activeRun?.frozenFileIds).toEqual(['order', 'pay', 'retry', 'release']);

    // Question arrives while viewing `fix-tree`: updates ONLY `pay-tree`, never auto-expands dock!
    state = workbenchReducer(state, {
      type: 'event',
      event: {
        type: 'actionProgress',
        progress: {
          protocolVersion: 2,
          session: makeCPushSession({ sessionId: frozenTarget.sessionId, frozenScopeVersion: frozenTarget.scopeVersion }),
        },
      },
    });
    expect(state.activeWorktreeId).toBe('fix-tree');
    const payWaiting = state.worktrees.find((w) => w.worktreeId === 'pay-tree')!;
    expect(payWaiting.sessionStatus).toBe('needsDecision');
    expect(payWaiting.dockExpanded).toBe(false);
    expect(orderedMessages(payWaiting.messages)[0].title).toBe('Include release notes in this commit?');
  });

  it('consumes instructions even if commits stay local and never clears a newer draft', () => {
    let stateA = openedWorkbench();
    stateA = workbenchReducer(stateA, { type: 'prompt', worktreeId: 'pay-tree', text: 'split lockfile separately' });
    const treeA = stateA.worktrees.find((w) => w.worktreeId === 'pay-tree')!;
    const frozenTargetA = targetOf(treeA);
    stateA = workbenchReducer(stateA, {
      type: 'actionStarted',
      worktreeId: 'pay-tree',
      profile: 'cpush',
      runId: 'run-a',
      actionId: BUILTIN_CPUSH_ACTION_ID,
      actionLabel: 'C-Push',
      frozenTarget: frozenTargetA,
      frozenFileIds: ['order', 'retry'],
      modelId: 'model-1',
      expandDock: false,
    });
    const kept = workbenchReducer(stateA, {
      type: 'actionSettled',
      reply: {
        protocolVersion: 2, kind: 'action', requestId: 'dismiss',
        session: makeCPushSession({
          runId: 'run-a', sessionId: frozenTargetA.sessionId, frozenScopeVersion: frozenTargetA.scopeVersion,
          status: 'done', activity: { kind: 'done', outcome: 'keptLocal', clearPrompt: false },
          commits: [{ oid: 'c1', shortOid: 'c1', title: 'feat: local', branch: 'feat/pay', fileIds: ['order'] }],
          message: { id: 'opaque', kind: 'done', title: 'Kept locally', description: 'Done' },
        }),
      },
    });
    expect(kept.worktrees[0].prompt.text).toBe('');
    expect(kept.worktrees[0].activeRun?.extraPrompt).toBe('split lockfile separately');
    const snapDoneA = repositoryReply('done-a', 2).snapshot!;
    stateA = workbenchReducer(stateA, {
      type: 'actionSettled',
      reply: {
        protocolVersion: 2,
        kind: 'action',
        requestId: 'run-a',
        repositorySnapshot: snapDoneA,
        session: makeCPushSession({
          runId: 'run-a',
          sessionId: frozenTargetA.sessionId,
          frozenScopeVersion: frozenTargetA.scopeVersion,
          status: 'done',
          activity: { kind: 'done', outcome: 'pushed', clearPrompt: true },
          committedFileIds: ['order', 'retry'],
          commits: [{ oid: 'c1', shortOid: 'c1', title: 'feat(order): split commit 1', branch: 'feat/pay', fileIds: ['order', 'retry'] }],
          message: { id: 'done-local-opaque', kind: 'done', title: '1 commit pushed to origin/feat/pay', description: 'Done' },
        }),
      },
    });
    expect(stateA.worktrees.find((w) => w.worktreeId === 'pay-tree')!.prompt.text).toBe('');

    // A replacement draft must not be consumed by an older reply.
    let state = openedWorkbench();
    state = workbenchReducer(state, { type: 'prompt', worktreeId: 'pay-tree', text: 'initial extra instruction' });
    const tree = state.worktrees.find((w) => w.worktreeId === 'pay-tree')!;
    const frozenTarget = targetOf(tree);

    state = workbenchReducer(state, {
      type: 'actionStarted',
      worktreeId: 'pay-tree',
      profile: 'cpush',
      runId: 'run-1',
      actionId: BUILTIN_CPUSH_ACTION_ID,
      actionLabel: 'C-Push',
      frozenTarget,
      frozenFileIds: ['order', 'retry'],
      modelId: 'model-1',
      expandDock: false,
    });
    state = { ...state, worktrees: state.worktrees.map((item) => item.worktreeId === tree.worktreeId
      ? { ...item, prompt: { text: 'extra instruction for next C-Push', revision: item.prompt.revision + 1 } } : item) };

    const snapAfter = repositoryReply('after-cpush', 2).snapshot!;
    snapAfter.worktrees[0].files = snapAfter.worktrees[0].files.filter((f) => f.id !== 'retry');
    state = workbenchReducer(state, {
      type: 'actionSettled',
      reply: {
        protocolVersion: 2,
        kind: 'action',
        requestId: 'run-1',
        repositorySnapshot: snapAfter,
        session: makeCPushSession({
          sessionId: frozenTarget.sessionId,
          frozenScopeVersion: frozenTarget.scopeVersion,
          status: 'done',
          activity: { kind: 'done', outcome: 'committedOnly', clearPrompt: true },
          committedFileIds: ['order', 'retry'],
          commits: [{ oid: 'c1', shortOid: 'c1', title: 'feat(order): split commit 1', branch: 'feat/pay', fileIds: ['order', 'retry'] }],
          message: { id: 'done-run-1', kind: 'done', title: 'Completed 1 local split commit', description: 'Done' },
        }),
      },
    });

    const settled = state.worktrees.find((w) => w.worktreeId === 'pay-tree')!;
    expect(settled.sessionStatus).toBe('done');
    expect(settled.prompt.text).toBe('extra instruction for next C-Push');
    expect(settled.messages.map((m) => m.kind)).toEqual(['done']);
  });

  it('keeps the saved next draft and later edits when Retry Push finishes a cold-restored first push', () => {
    const snapshot = repositoryReply('restore', 1).snapshot!;
    const tree = snapshot.worktrees[0];
    tree.gitMetadataId = 'checkout-id';
    const failed = makeCPushSession({
      gitMetadataId: tree.gitMetadataId, status: 'pushFailed', extraPrompt: 'Original push instructions', committedFileIds: ['order'],
      commits: [{ oid: 'approved', shortOid: 'approved', branch: tree.branch, title: 'feat: first commit', fileIds: ['order'] }],
      message: { id: 'push-failed', kind: 'pushFailed', title: 'Push failed', description: 'Retry the existing commit.' },
    });
    let state = workbenchReducer(emptyWorkbench(), { type: 'workbenchHydrated', restored: decodeWorkbenchRestoreReply({
      protocolVersion: 2, editor: 'idea', activeWorktreeId: tree.worktreeId, emptyPrompt: '', warning: null,
      snapshots: [snapshot], actionSessions: [failed], worktrees: [{
        repositoryId: tree.repositoryId, worktreeId: tree.worktreeId, selectedIds: ['order'],
        promptText: 'For the next operation', scopeVersion: 'saved-scope',
      }],
    }) });
    expect(state.worktrees[0].activeRun?.promptRevisionAtStart).toBeUndefined();
    expect(state.worktrees[0].activeRun?.extraPrompt).toBe('Original push instructions');
    const later = repositoryReply('retry', 2).snapshot!;
    later.worktrees[0].gitMetadataId = tree.gitMetadataId;
    later.worktrees[0].files[0].contentVersion = 'a-later-edit';
    const reply = decodeActionCommandReply({
      protocolVersion: 2, kind: 'action', requestId: 'retry', repositorySnapshot: later,
      session: { ...failed, status: 'done', activity: { kind: 'done', outcome: 'pushed', clearPrompt: true }, message: { id: 'done-retry', kind: 'done', title: 'Pushed', description: 'Done' } },
    });
    state = workbenchReducer(state, { type: 'actionSettled', reply });
    expect(state.worktrees[0].sessionStatus).toBe('done');
    expect(state.worktrees[0].prompt.text).toBe('For the next operation');
    expect(state.worktrees[0].selectedIds).toContain('order');
  });

  it('changes selection only for a newly committed remainder of the matching file version', () => {
    const state = openedWorkbench();
    const afterCommit = repositoryReply('local-commit', 2).snapshot!;
    afterCommit.worktrees[0].files[0].contentVersion = 'remaining-draft';
    afterCommit.commitSelection = { worktreeId: 'pay-tree', remaining: [{ fileId: 'order', contentVersion: 'remaining-draft' }] };
    const apply = (snapshot: typeof afterCommit) => workbenchReducer(state, { type: 'repositorySnapshotsSynced', snapshots: [snapshot] });
    expect(apply(afterCommit).worktrees[0].selectedIds).not.toContain('order');
    afterCommit.worktrees[0].files[0].contentVersion = 'later-draft';
    expect(apply(afterCommit).worktrees[0].selectedIds).toContain('order');
    const receiptSeen = apply(afterCommit);
    const selected = workbenchReducer(receiptSeen, { type: 'select', worktreeId: 'pay-tree', fileId: 'order' });
    expect(workbenchReducer(selected, { type: 'repositorySnapshotsSynced', snapshots: [afterCommit] })).toBe(selected);
  });

  it('hydrates interrupted C-Push session on cold start with collapsed dock and aligned sessionId', () => {
    const snap = repositoryReply('restore', 1).snapshot!;
    const interrupted = makeCPushSession({
      status: 'needsDecision',
      canRetryRemaining: true,
      commits: [{ oid: 'oid-1', shortOid: 'oid-1', title: 'feat: step 1', branch: 'feat/pay', fileIds: ['order'] }],
      message: {
        id: 'interrupted-run-1',
        kind: 'error',
        title: 'Previous session interrupted after 1 commit',
        description: 'Confirm whether to continue remaining steps',
        options: [{ id: 'retry-remaining', label: 'Continue remaining commits', recommended: true }],
      },
    });
    const hydrated = workbenchReducer(emptyWorkbench(), {
      type: 'workbenchHydrated',
      restored: {
        protocolVersion: 2,
        editor: 'idea',
        activeWorktreeId: 'pay-tree',
        emptyPrompt: '',
        worktrees: [],
        snapshots: [snap],
        actionSessions: [interrupted],
        warning: null,
      },
    });
    const pay = hydrated.worktrees.find((w) => w.worktreeId === 'pay-tree')!;
    expect(pay.sessionId).toBe('sess-frozen');
    expect(pay.sessionStatus).toBe('needsDecision');
    expect(pay.dockExpanded).toBe(false);
    expect(pay.activeRun?.profile).toBe('cpush');
    expect(pay.activeRun?.canRetryRemaining).toBe(true);
    expect(pay.activeRun?.commits).toHaveLength(1);
  });
});
