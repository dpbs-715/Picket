import { describe, expect, it } from 'vitest';
import type { ActionSessionSnapshot } from '../../../../shared/custom-action-protocol';
import { fixture } from '../testing/fixtures';
import { serializeWorkbenchPersistence } from './persistence';
import { targetOf, workbenchReducer, type WorkbenchState } from './workbench';

function start(profile: 'customAction' | 'cpush' | 'assistance' = 'customAction', followUp = false) {
  const state = fixture('typing');
  const tree = state.worktrees[0];
  const { worktreeId } = tree;
  const draft = tree.prompt.text;
  const action = {
    type: 'actionStarted' as const, worktreeId, profile, runId: 'run-one', followUp,
    actionId: profile === 'cpush' ? 'builtin:cpush' : 'review', actionLabel: 'Review',
    modelId: 'model', frozenTarget: targetOf(tree), frozenFileIds: [], expandDock: true,
  };
  const pending = workbenchReducer(state, action);
  const session: ActionSessionSnapshot = {
    ...action.frozenTarget, profile, runId: action.runId, actionId: action.actionId, actionLabel: action.actionLabel,
    frozenScopeVersion: tree.scopeVersion, modelId: action.modelId, frozenFileIds: [], committedFileIds: [], skippedFileIds: [],
    status: 'running', summary: '', message: { id: 'm', kind: 'progress', title: 'Review', description: '' },
    timeline: [], qaLog: [], commits: [], links: [], canRetryRemaining: false,
    ...(!followUp && profile !== 'assistance' ? { extraPrompt: draft } : {}),
  };
  const progress = (current: WorkbenchState, patch: Partial<ActionSessionSnapshot> = {}) => workbenchReducer(current, {
    type: 'event', event: { type: 'actionProgress', progress: { protocolVersion: 2, session: { ...session, ...patch } } },
  });
  const reuse = { type: 'reusePrompt' as const, worktreeId, runId: session.runId };
  const failure = { type: 'actionStartFailed' as const, worktreeId, runId: session.runId, message: 'Unavailable' };
  return { pending, progress, draft, worktreeId, reuse, failure };
}

describe.each(['customAction', 'cpush'] as const)('%s one-off instructions', (profile) => {
  it('locks while pending, keeps rejected drafts, and consumes only on matching host confirmation', () => {
    const { pending, progress, draft, worktreeId, failure } = start(profile);
    expect(pending.worktrees[0].prompt.text).toBe(draft);
    expect(pending.worktrees[0].activeRun?.extraPrompt).toBeUndefined();
    expect(workbenchReducer(pending, { type: 'prompt', worktreeId, text: 'late edit' }).worktrees[0].prompt.text).toBe(draft);
    expect(workbenchReducer(pending, { type: 'clearPrompt', worktreeId }).worktrees[0].prompt.text).toBe(draft);
    expect(progress(pending, { runId: 'other' })).toBe(pending);
    expect(progress(pending, { frozenScopeVersion: 'stale' })).toBe(pending);
    const rejected = workbenchReducer(pending, failure);
    expect(rejected.worktrees[0].prompt.text).toBe(draft);
    expect(rejected.worktrees[0].activeRun?.extraPrompt).toBeUndefined();
    const other = pending.worktrees[1];
    const accepted = progress(workbenchReducer(pending, { type: 'switch', worktreeId: other.worktreeId }));
    expect(accepted.worktrees[0].activeRun?.extraPrompt).toBe(draft);
    expect(accepted.worktrees[0].prompt.text).toBe('');
    expect(serializeWorkbenchPersistence(accepted, 1).worktrees.find((item) => item.worktreeId === worktreeId)?.promptText).toBe('');
    expect(accepted.worktrees[1].prompt).toEqual(other.prompt);
    expect(progress(accepted).worktrees[0].prompt).toBe(accepted.worktrees[0].prompt);
  });

  it('retains a stopped run without a host message; only explicit reuse fills an empty draft', () => {
    const { pending, progress, draft, reuse, worktreeId } = start(profile);
    const running = progress(pending);
    const stopped = progress(running, { status: profile === 'cpush' ? 'idle' : 'cancelled', message: null });
    expect(stopped.worktrees[0].messages[0]?.kind).toBe('stopped');
    expect(stopped.worktrees[0].prompt.text).toBe('');
    expect(stopped.worktrees[0].activeRun?.extraPrompt).toBe(draft);
    expect(progress(stopped)).toBe(stopped);
    expect(workbenchReducer(stopped, { ...reuse, runId: 'other' }).worktrees[0].prompt.text).toBe('');
    const newer = workbenchReducer(stopped, { type: 'prompt', worktreeId, text: 'mine' });
    expect(workbenchReducer(newer, reuse).worktrees[0].prompt.text).toBe('mine');
    const reused = workbenchReducer(stopped, reuse);
    expect(reused.worktrees[0]).toMatchObject({ sessionStatus: 'idle', dockExpanded: false, prompt: { text: draft } });
    expect(progress(reused)).toBe(reused);
  });

  it('preserves accepted instructions across a transport failure or terminal error without refilling', () => {
    const { pending, progress, draft, reuse, failure } = start(profile);
    const running = progress(pending);
    for (const failed of [workbenchReducer(running, failure), progress(running, { status: 'failed', message: null })]) {
      expect(failed.worktrees[0].messages[0]?.kind).toBe('error');
      expect(failed.worktrees[0].prompt.text).toBe('');
      expect(workbenchReducer(failed, reuse).worktrees[0].prompt.text).toBe(draft);
    }
  });
});

it('keeps assistance separate from the C-Push draft and ignores late errors for another checkout', () => {
  const { pending, progress, draft } = start('assistance');
  const tree = pending.worktrees[0];
  const failed = { type: 'operationFailed' as const, target: targetOf(tree), requestId: 'old-pull',
    operation: 'Pull', title: 'Pull failed', message: 'Offline', expandDock: true };
  expect(workbenchReducer(pending, failed).worktrees[0]).toBe(tree);
  const done = progress(pending, { status: 'done', message: { id: 'done', kind: 'done', title: 'Diagnosis', description: '' } });
  expect(done.worktrees[0].prompt.text).toBe(draft);
  expect(done.worktrees[0].activeRun?.extraPrompt).toBeUndefined();
  const late = workbenchReducer(done, { ...failed, target: { ...failed.target, sessionId: 'replaced' } });
  expect(late.worktrees[0]).toBe(done.worktrees[0]);
  const editing = workbenchReducer(done, { ...failed, expandDock: false });
  expect(editing.worktrees[0]).toMatchObject({ dockExpanded: false, prompt: { text: draft }, messages: [{ description: 'Offline' }] });
});

it('does not consume the next draft when following up on a Custom Action', () => {
  const { pending, progress, draft } = start('customAction', true);
  const done = progress(pending, { status: 'done', message: { id: 'done', kind: 'done', title: 'Done', description: '' } });
  expect(done.worktrees[0].prompt.text).toBe(draft);
  expect(done.worktrees[0].activeRun?.extraPrompt).toBeUndefined();
});
