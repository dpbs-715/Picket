import { act } from 'react';
import type { ActionCommandReply, ActionSessionSnapshot } from '../../../../../shared/custom-action-protocol';
import { disconnectedBackend } from '../../commands';
import type { WorkbenchEvent } from '../../state/workbench';
import { fixture } from '../fixtures';
import { repositorySnapshot } from '../repository-fixture';
import { assert, click, type BrowserCheckHarness } from './harness';

export async function runMessageDockTransitionChecks(harness: BrowserCheckHarness) {
  const { checks, mount, nextReadSequence, setInstantMotion, waitUntil } = harness;
  const state = fixture('typing');
  const tree = state.worktrees[0];
  tree.prompt = { text: '', revision: 0 };
  let receiveEvent: ((event: WorkbenchEvent) => void) | undefined;
  let finishCommand: ((reply: ActionCommandReply) => void) | undefined;
  let runId = '';

  setInstantMotion(false);
  try {
    await mount(state, {
      ...disconnectedBackend,
      subscribe(receive) { receiveEvent = receive; return () => { receiveEvent = undefined; }; },
      async execute(command) {
        if (command.kind !== 'startAction' || command.profile !== 'cpush') {
          return disconnectedBackend.execute(command);
        }
        runId = command.requestId;
        return new Promise<ActionCommandReply>((resolve) => { finishCommand = resolve; });
      },
    });
    await click('C-Push');
    await click('Collapse Message');
    const footer = document.querySelector('.action-footer')!;
    const summary = document.querySelector('.message-collapsed-wrap')!;
    assert(summary, 'Collapsing a running C-Push must show its summary row');
    await waitUntil(
      () => !document.querySelector('.message-expanded')
        && Math.abs(summary.getBoundingClientRect().bottom - footer.getBoundingClientRect().top) < 0.5,
      'C-Push progress summary entrance',
    );

    const pushingSnapshot = repositorySnapshot(nextReadSequence());
    pushingSnapshot.worktrees[0].files = [];
    const pushedSnapshot = repositorySnapshot(nextReadSequence());
    pushedSnapshot.worktrees[0].files = [];
    pushedSnapshot.worktrees[0].remote = { kind: 'tracked', branch: 'mirror/feat/pay', ahead: 0, behind: 0, localOnly: false };
    const pushing: ActionSessionSnapshot = {
      runId, repositoryId: tree.repositoryId, worktreeId: tree.worktreeId, sessionId: tree.sessionId,
      profile: 'cpush', actionId: 'builtin:cpush', actionLabel: 'C-Push',
      frozenScopeVersion: tree.scopeVersion, modelId: 'test-claude',
      frozenFileIds: tree.selectedIds, committedFileIds: tree.selectedIds, skippedFileIds: [],
      status: 'running', summary: '', canRetryRemaining: false, timeline: [], qaLog: [], links: [],
      commits: [{ oid: 'a19e7c2000', shortOid: 'a19e7c2', title: 'fix: update orders', branch: tree.branch, fileIds: tree.selectedIds }],
      message: { id: `progress-push-${runId}`, kind: 'progress', title: 'Pushing to remote', description: 'Uploading local commits.' },
    };
    const done: ActionSessionSnapshot = {
      ...pushing, status: 'done',
      message: { id: `done-${runId}`, kind: 'done', title: '1 commit pushed to mirror/feat/pay', description: 'Local and remote branches are synchronized.' },
    };

    const changesPanel = document.querySelector('.changes-panel')!;
    const changesHeight = changesPanel.getBoundingClientRect().height;
    await act(async () => {
      receiveEvent!({ type: 'actionProgress', progress: { protocolVersion: 2, session: pushing, repositorySnapshot: pushingSnapshot } });
    });
    assert(document.querySelector('.changes-list > .empty-state'), 'C-Push fixture must show a clean worktree while pushing');
    const heights = [changesPanel.getBoundingClientRect().height];
    await act(async () => {
      receiveEvent!({ type: 'actionProgress', progress: { protocolVersion: 2, session: done, repositorySnapshot: pushedSnapshot } });
    });
    heights.push(changesPanel.getBoundingClientRect().height);
    const summaryCount = document.querySelectorAll('.message-collapsed-wrap').length;
    await act(async () => {
      finishCommand!({ protocolVersion: 2, kind: 'action', requestId: runId, session: done, repositorySnapshot: pushedSnapshot });
    });
    heights.push(changesPanel.getBoundingClientRect().height);

    assert(
      summaryCount === 1
        && document.querySelector('.message-collapsed-wrap.message-done') === summary
        && heights.every((height) => Math.abs(height - changesHeight) < 0.5),
      `C-Push must update a single summary in place (summary rows on completion: ${summaryCount}, changes height: ${changesHeight}px → ${heights.join('px → ')}px)`,
    );
    await click('Dismiss completed notice');
    await waitUntil(() => !document.querySelector('.message-collapsed'), 'C-Push summary dismissal');
    checks.push('Animated C-Push progress and completion keep one summary row and stable changes panel geometry');
  } finally {
    setInstantMotion(true);
  }
}
