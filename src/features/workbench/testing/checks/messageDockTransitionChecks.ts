import { act } from 'react';
import type { ActionCommandReply, ActionSessionSnapshot } from '../../../../../shared/custom-action-protocol';
import type { AppLocale } from '../../../../../shared/language-protocol';
import { getMessages } from '../../../../i18n/messages';
import { disconnectedBackend } from '../backend';
import type { WorkbenchEvent } from '../../state/workbench';
import { fixture } from '../fixtures';
import { repositorySnapshot } from '../repository-fixture';
import { assert, click, clickElement, type, type BrowserCheckHarness } from './harness';

export async function runMessageDockTransitionChecks(harness: BrowserCheckHarness) {
  const { checks, setInstantMotion } = harness;
  setInstantMotion(false);
  try {
    await checkCPushCompletion(harness, 'zh');
    await checkCPushCompletion(harness, 'en');
    checks.push('Animated C-Push progress and completion keep one summary row, a stable clean-state title, and a stable footer in English and Chinese');
    await checkNoticesKeepDockStill(harness);
    checks.push('Transient receipts and persistent errors keep the open message sheet, footer actions, and reply focus in place');
  } finally {
    setInstantMotion(true);
  }
}

async function checkNoticesKeepDockStill({ mount, waitUntil }: BrowserCheckHarness) {
  const state = { ...fixture('question'), liquidGlass: true, theme: 'dark' as const };
  state.models[0].name = 'A model with a name too long for the footer';
  state.worktrees[0].messages[0].files = [{ id: 'release', label: 'RELEASE_NOTES.md' }];
  let failOpen = false;
  await mount(state, {
    ...disconnectedBackend,
    async execute(command) {
      if (command.kind !== 'openFile') return disconnectedBackend.execute(command);
      if (failOpen) throw new Error('The editor could not open this file.');
      return {
        protocolVersion: 1, kind: 'openFile', requestId: command.requestId, target: command.target,
        editor: 'idea', action: 'open', filePath: '/test-only/a-very-long-release-notes-file-name.md',
      };
    },
  });
  const replyInput = document.querySelector<HTMLInputElement>('.d2-composer input')!;
  const fileLink = document.querySelector<HTMLButtonElement>('.d2-sheet .d2-pill')!;
  type(replyInput, 'Keep this draft');
  replyInput.focus();
  replyInput.setSelectionRange(0, 4);
  const readLayout = () => {
    const sheet = document.querySelector('.d2-sheet')!.getBoundingClientRect();
    const footer = document.querySelector('.action-footer')!.getBoundingClientRect();
    return [sheet.top, sheet.bottom, footer.height, document.querySelector('.footer-right')!.getBoundingClientRect().left];
  };
  const initial = readLayout();
  const unchanged = () => readLayout().every((value, i) => Math.abs(value - initial[i]) <= 0.5)
    && document.activeElement === replyInput && replyInput.value === 'Keep this draft'
    && replyInput.selectionStart === 0 && replyInput.selectionEnd === 4;
  await clickElement(fileLink);
  assert(document.querySelector('.action-footer .footer-receipt[data-notice-tone="success"]') && unchanged(),
    'A receipt must arrive without shifting the open sheet or interrupting a reply');
  await waitUntil(() => !document.querySelector('.footer-receipt'), 'footer receipt automatically fades out', 5500);
  assert(unchanged(), 'Removing the receipt must not change the layout or reply selection');

  failOpen = true;
  await clickElement(fileLink);
  assert(document.querySelector('.action-footer .footer-notice-summary[data-notice-tone="error"]')
    && !document.querySelector('.footer-notice-details') && unchanged(),
  'A new persistent error must also leave the open sheet and its input in place');
}

async function checkCPushCompletion(harness: BrowserCheckHarness, locale: AppLocale) {
  const { mount, nextReadSequence, waitUntil } = harness;
  const t = getMessages(locale);
  const state = fixture('typing');
  state.locale = locale;
  const tree = state.worktrees[0];
  tree.prompt = { text: '', revision: 0 };
  let receiveEvent: ((event: WorkbenchEvent) => void) | undefined;
  let finishCommand: ((reply: ActionCommandReply) => void) | undefined;
  let runId = '';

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
  await click(t.primaryActions.cPush);
  const progressBar = () => document.querySelector('.message-expanded [role="progressbar"]');
  assert(
    !!document.querySelector('.message-expanded .d2-header [data-slot="spinner"]') && !progressBar(),
    'C-Push must show that it is starting without filling a bar before it has measured progress',
  );
  const running: ActionSessionSnapshot = {
    runId, repositoryId: tree.repositoryId, worktreeId: tree.worktreeId, sessionId: tree.sessionId,
    profile: 'cpush', actionId: 'builtin:cpush', actionLabel: 'C-Push',
    frozenScopeVersion: tree.scopeVersion, modelId: 'test-claude',
    frozenFileIds: tree.selectedIds, committedFileIds: [], skippedFileIds: [],
    status: 'running', summary: '', canRetryRemaining: false,
    timeline: [], qaLog: [], links: [], commits: [], message: null,
  };
  const publishStep = (phase: 'planning' | 'committing' | 'pushing', label: string, total: number) => act(async () => {
    receiveEvent!({
      type: 'actionProgress',
      progress: {
        protocolVersion: 2,
        session: {
          ...running,
          activity: { kind: 'running', phase, canCancel: phase === 'planning' },
          timeline: [{ state: 'done', label: 'Read scope' }, { state: 'active', label }],
          message: {
            id: `progress-${runId}`, kind: 'progress', title: 'C-Push', description: label,
            progress: { label, completed: 0, total },
          },
        },
      },
    });
  });
  await publishStep('planning', 'Planning split commits', 0);
  assert(
    document.querySelector('.d2-progress-label')?.textContent === 'Planning split commits'
      && !progressBar() && !document.querySelector('.d2-progress-step'),
    'An unmeasured stage must keep its pinned label without a bar or a timeline-based fraction',
  );
  assert(document.querySelector('.message-expanded .d2-cancel-btn'), 'Planning may be cancelled');
  await publishStep('committing', 'Writing commit 1/1', 1);
  assert(!document.querySelector('.message-expanded .d2-cancel-btn'), 'The host blocked cancellation during a commit with an opaque message ID');
  assert(
    progressBar()?.getAttribute('aria-valuenow') === '0'
      && progressBar()?.getAttribute('aria-valuemax') === '1',
    'The bar must start at zero verified commits once the plan has an exact number of commits',
  );
  await publishStep('pushing', 'Pushing to remote', 0);
  assert(!document.querySelector('.message-expanded .d2-cancel-btn'), 'Push cannot be cancelled even with an opaque message ID');
  assert(!progressBar(), 'Pushing must show the current stage instead of resetting the commit count');
  await click(t.dock.collapseMessage);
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
  pushingSnapshot.worktrees[0].remote = { kind: 'tracked', branch: 'mirror/feat/pay', ahead: 1, behind: 0, localOnly: true };
  const pushedSnapshot = repositorySnapshot(nextReadSequence());
  pushedSnapshot.worktrees[0].files = [];
  pushedSnapshot.worktrees[0].remote = { kind: 'tracked', branch: 'mirror/feat/pay', ahead: 0, behind: 0, localOnly: false };
  const pushing: ActionSessionSnapshot = {
    ...running, committedFileIds: tree.selectedIds, activity: { kind: 'running', phase: 'pushing', canCancel: false },
    commits: [{ oid: 'a19e7c2000', shortOid: 'a19e7c2', title: 'fix: update orders', branch: tree.branch, fileIds: tree.selectedIds }],
    message: { id: `progress-push-${runId}`, kind: 'progress', title: 'Pushing to remote', description: 'Uploading local commits.' },
  };
  const done: ActionSessionSnapshot = {
    ...pushing, status: 'done', activity: { kind: 'done', outcome: 'pushed', clearPrompt: true },
    message: { id: `done-${runId}`, kind: 'done', title: '1 commit pushed to mirror/feat/pay', description: 'Local and remote branches are synchronized.' },
  };

  const changesPanel = document.querySelector('.changes-panel')!;
  const changesHeight = changesPanel.getBoundingClientRect().height;
  await act(async () => {
    receiveEvent!({ type: 'actionProgress', progress: { protocolVersion: 2, session: pushing, repositorySnapshot: pushingSnapshot } });
  });
  assert(document.querySelector('[data-changes-empty="clean"]'), 'C-Push fixture must show a clean worktree while pushing');
  assert(
    document.querySelector('.changes-pending-push')?.textContent === t.header.basedOnLocalRecords(t.header.commitsToPush(1))
      && !footer.querySelector('.action-split-toggle'),
    'While pushing, show the pending commit count and keep the action menu closed',
  );
  const heights = [changesPanel.getBoundingClientRect().height];
  const readLayout = () => ({
    badgeTop: document.querySelector('.empty-badge.success')!.getBoundingClientRect().top,
    titleTop: document.querySelector('.empty-title')!.getBoundingClientRect().top,
    promptLeft: document.querySelector('.prompt-footer-toggle')!.getBoundingClientRect().left,
    actionLeft: document.querySelector('.primary-button-group')!.getBoundingClientRect().left,
    actionIconLeft: document.querySelector('.action-split-main .icon')!.getBoundingClientRect().left,
  });
  const pushingLayout = readLayout();
  await act(async () => {
    receiveEvent!({ type: 'actionProgress', progress: { protocolVersion: 2, session: done, repositorySnapshot: pushedSnapshot } });
  });
  heights.push(changesPanel.getBoundingClientRect().height);
  const doneLayout = readLayout();
  const summaryCount = document.querySelectorAll('.message-collapsed-wrap').length;
  await act(async () => {
    finishCommand!({ protocolVersion: 2, kind: 'action', requestId: runId, session: done, repositorySnapshot: pushedSnapshot });
  });
  heights.push(changesPanel.getBoundingClientRect().height);

  assert(
    !document.querySelector('.changes-pending-push')
      && footer.querySelector<HTMLButtonElement>('.action-split-toggle')?.disabled === false,
    'After pushing, clear the pending commit count and restore the action menu',
  );
  assert(
    summaryCount === 1
      && document.querySelector('.message-collapsed-wrap.message-done') === summary
      && heights.every((height) => Math.abs(height - changesHeight) < 0.5),
    `C-Push must update a single summary in place (summary rows on completion: ${summaryCount}, changes height: ${changesHeight}px → ${heights.join('px → ')}px)`,
  );
  const settledLayout = readLayout();
  assert(
    [doneLayout, settledLayout].every((layout) => Object.keys(pushingLayout).every((key) => {
      const position = key as keyof typeof pushingLayout;
      return Math.abs(layout[position] - pushingLayout[position]) < 0.5;
    })),
    `C-Push must keep the clean state and footer anchored (${locale}): ${JSON.stringify({ pushingLayout, doneLayout, settledLayout })}`,
  );
  await click(t.dock.dismissDone);
  await waitUntil(() => !document.querySelector('.message-collapsed'), 'C-Push summary dismissal');
}
