import { act } from 'react';
import { ACTION_PROTOCOL_VERSION, decodeActionSessionSnapshot } from '../../../../../shared/custom-action-protocol';
import cleanupFixture from '../../../../../shared/fixtures/submit-cleanup.json';
import { disconnectedBackend, type WorkbenchCommand, type WorkbenchCommandReply } from '../backend';
import { fixture } from '../fixtures';
import { assert, button, text, type BrowserCheckHarness } from './harness';

export async function runSubmitCleanupChecks({ mount, checks }: BrowserCheckHarness) {
  const state = fixture('rich-card');
  state.activeModelId = null;
  const tree = state.worktrees[0];
  const run = tree.activeRun!;
  const pending = decodeActionSessionSnapshot(cleanupFixture);
  const messageId = pending.message!.id;
  run.activity = pending.activity;
  tree.sessionStatus = 'needsDecision';
  tree.messages = [{ ...pending.message!, description: 'This task reached its 600-second model wait limit' }];
  run.timeline = [{
    state: 'failed',
    label: 'Running node -e · Simulate scenarios · exit 1 · 49 ms · 2026-12-03T08:36:39Z\nModule not found. Check dependencies and import paths in this worktree.',
  }, {
    state: 'failed',
    label: 'Running glab mr list · 2 ms · 2026-12-03T08:36:40Z\nThe requested project does not match a configured remote (cross_repo_mismatch)',
  }];
  const received: WorkbenchCommand[] = [];
  let finish = () => {};
  const mountPending = () => mount(state, {
    ...disconnectedBackend,
    execute(command) {
      if (command.kind !== 'runRecovery') return disconnectedBackend.execute(command);
      received.push(command);
      return new Promise<WorkbenchCommandReply>((resolve) => {
        finish = () => resolve({
          protocolVersion: ACTION_PROTOCOL_VERSION,
          kind: 'action',
          requestId: command.requestId,
          session: {
            ...run.frozenTarget,
            frozenScopeVersion: run.frozenTarget.scopeVersion,
            runId: run.runId,
            actionId: run.actionId,
            actionLabel: run.actionLabel,
            profile: 'customAction',
            modelId: '',
            frozenFileIds: [], committedFileIds: [], skippedFileIds: [],
            status: 'done',
            summary: 'Submission cleanup finished',
            message: {
              id: `done-${messageId}`, kind: 'done', title: 'Submission cleanup finished', description: '',
            },
            timeline: run.timeline,
            qaLog: [], commits: [], links: [], canRetryRemaining: false,
          },
        });
      });
    },
  });

  await mountPending();
  assert(!document.querySelector('.d2-composer'), 'A cleanup decision must not offer free text');
  assert(text().includes('cross_repo_mismatch'), 'The expanded action trace must show the recorded failure reason');
  const diagnosis = document.querySelector<HTMLElement>('.timeline-failure-detail');
  assert(diagnosis?.textContent === run.timeline[0].label && diagnosis.scrollWidth <= diagnosis.clientWidth + 1,
    'The command purpose and multi-line diagnosis must fit in the expanded action trace');
  const resume = button('Continue Cleanup');
  const keep = button('Keep Files and Branches');
  await act(async () => { resume.click(); resume.click(); keep.click(); });
  const command = received[0];
  assert(received.length === 1 && command.kind === 'runRecovery' && command.action.kind === 'continueSubmitCleanup'
    && command.runId === run.runId && command.messageId === messageId && !command.modelId
    && command.target.scopeVersion === run.frozenTarget.scopeVersion, 'Cleanup must run once against the recorded worktree without an active model');
  assert(resume.disabled && keep.disabled && resume.getAttribute('aria-busy') === 'true', 'Cleanup must lock competing actions until recovery settles');
  await act(async () => { finish(); });
  assert(text().includes('Submission cleanup finished'), 'The sheet must render the native cleanup result');
  await mountPending();
  await act(async () => { button('Keep Files and Branches').click(); });
  const dismissed = received.at(-1);
  assert(dismissed?.kind === 'runRecovery' && dismissed.action.kind === 'dismissSession'
    && dismissed.messageId === messageId && dismissed.runId === run.runId
    && dismissed.target.sessionId === run.frozenTarget.sessionId, 'Keeping files must dismiss only the current cleanup decision');
  await act(async () => { finish(); });
  checks.push('Submit timeout recovery uses typed continue and keep choices with opaque IDs and no configured model');
}
