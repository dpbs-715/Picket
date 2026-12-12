import { act, createElement, StrictMode } from 'react';
import type { ActionProgressEvent, ActionSessionSnapshot } from '../../../../../shared/custom-action-protocol';
import type { WorkbenchRepositoryBatch } from '../../../../../shared/workbench-persistence-protocol';
import { Workbench, disconnectedBackend, type WorkbenchBackend } from '../backend';
import { releaseQuestion } from '../fixtures';
import { repositorySnapshot } from '../repository-fixture';
import { assert, clickElement, text, tick, type, type BrowserCheckHarness } from './harness';

export async function checkWorkbenchReconnect({ root, checks, nextKey }: BrowserCheckHarness) {
  const session: ActionSessionSnapshot = {
    runId: 'running-before-reload', repositoryId: 'orders', worktreeId: 'pay-tree', sessionId: 'session',
    frozenScopeVersion: 'original', actionId: 'builtin:cpush', actionLabel: 'C-Push', profile: 'cpush',
    modelId: 'model', frozenFileIds: ['order'], committedFileIds: [], skippedFileIds: [],
    status: 'running', summary: '', canRetryRemaining: false, links: [], commits: [], qaLog: [], timeline: [],
    message: { id: 'initial', kind: 'progress', title: 'Loading plan', description: 'Loading plan' },
  };
  let connections = 0;
  let receive!: (event: ActionProgressEvent) => void;
  const backend: WorkbenchBackend = {
    ...disconnectedBackend,
    async loadWorkbenchState(onResume) {
      connections++;
      receive = onResume!;
      // A question arrived after the host captured its snapshot but before IPC resolved.
      receive({ protocolVersion: 2, session: {
        ...session, status: 'needsDecision', pendingCallId: 'live-call', message: releaseQuestion(),
      } });
      return {
        protocolVersion: 2, writerId: 7, editor: 'idea', locale: 'en', activeWorktreeId: 'pay-tree',
        emptyPrompt: '', worktrees: [], snapshots: [repositorySnapshot()], actionSessions: [session], warning: null,
      };
    },
  };
  await act(async () => {
    root.render(createElement(StrictMode, { key: nextKey() }, createElement(Workbench, { backend })));
  });
  await tick();
  assert(connections === 1 && text().includes('Include release notes in this commit?'), 'Reconnect dropped a live question or attached twice');
  await act(async () => {
    receive({ protocolVersion: 2, session: {
      ...session, status: 'done', message: { id: 'done-resumed', kind: 'done', title: 'Reconnected task finished', description: 'Completed' },
    } });
    receive({ protocolVersion: 2, session: { ...session, runId: 'unrelated-old-run' } });
  });
  await tick();
  assert(text().includes('Reconnected task finished'), 'The replacement window lost the final reply or accepted another run');
  checks.push('Workbench reload: one writer, buffered question, reconnected completion and stale run isolation');

  let finish!: (batch: WorkbenchRepositoryBatch) => void;
  const delayed: WorkbenchBackend = {
    ...disconnectedBackend,
    async loadWorkbenchState() {
      return {
        protocolVersion: 2, writerId: 8, repositoryOrder: ['late', 'orders'], editor: 'idea', locale: 'en',
        activeWorktreeId: 'pay-tree', emptyPrompt: '', snapshots: [repositorySnapshot()], worktrees: [], warning: null,
      };
    },
    finishWorkbenchRestore(writerId) {
      assert(writerId === 8, 'Deferred restore must use the connected writer');
      return new Promise((resolve) => { finish = resolve; });
    },
  };
  await act(async () => { root.render(createElement(Workbench, { key: nextKey(), backend: delayed })); });
  await tick();
  await clickElement(document.querySelector<HTMLButtonElement>('.prompt-footer-toggle')!);
  const draft = document.querySelector<HTMLTextAreaElement>('.prompt-textarea')!;
  draft.focus();
  type(draft, 'Keep typing during restore');
  await tick();
  const late = repositorySnapshot(4);
  late.repository = { id: 'late', name: 'Other project', branches: [], remoteBranches: [] };
  late.activeWorktreeId = 'late-tree';
  late.worktrees = [{ ...late.worktrees[0], worktreeId: 'late-tree', repositoryId: 'late' }];
  await act(async () => { finish({ writerId: 8, snapshots: [late], actionSessions: [], warning: null }); });
  await tick();
  assert(document.activeElement === draft && draft.value === 'Keep typing during restore' && text().includes('real-contract-fixture'),
    'Background restore changed the active repository or replaced the focused draft');
  await clickElement(document.querySelector<HTMLButtonElement>('.repository-button')!);
  assert(text().includes('Other project'), 'Deferred repository was not added to the picker');
  checks.push('Active repository remains usable and prompt focus survives background repository restore');
}
