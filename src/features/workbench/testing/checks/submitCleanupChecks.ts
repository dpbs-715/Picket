import { act } from 'react';
import { ACTION_PROTOCOL_VERSION } from '../../../../../shared/custom-action-protocol';
import { disconnectedBackend, type WorkbenchCommand, type WorkbenchCommandReply } from '../../commands';
import { fixture } from '../fixtures';
import { assert, button, text, type BrowserCheckHarness } from './harness';

export async function runSubmitCleanupChecks({ mount, checks }: BrowserCheckHarness) {
  const state = fixture('rich-card');
  state.activeModelId = null;
  const tree = state.worktrees[0];
  const run = tree.activeRun!;
  const messageId = `submit-cleanup-${run.runId}`;
  tree.sessionStatus = 'needsDecision';
  tree.messages = [{
    id: messageId,
    kind: 'question',
    title: 'Merge into test recorded. Cleanup pending.',
    description: 'This task reached its 600-second model wait limit',
    options: [
      { id: 'continue-submit-cleanup', label: 'Continue Cleanup', recommended: true },
      { id: 'dismiss-session', label: 'Keep Files and Branches' },
    ],
  }];
  run.timeline = [{
    state: 'failed',
    label: 'Running glab mr list · 2 ms · 2026-12-03T08:36:40Z\nThe requested project does not match a configured remote (cross_repo_mismatch)',
  }];
  const received: WorkbenchCommand[] = [];
  let finish = () => {};
  await mount(state, {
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

  assert(text().includes('cross_repo_mismatch'), 'The expanded action trace must show the recorded failure reason');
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
  checks.push('Submit timeout recovery shows diagnostic details and continues cleanup once without a configured model');
}
