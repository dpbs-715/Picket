import { act } from 'react';
import { decodeActionSessionSnapshot, type ActionCommandReply } from '../../../../../shared/custom-action-protocol';
import upstreamFixture from '../../../../../shared/fixtures/upstream-choice.json';
import { getMessages } from '../../../../i18n';
import { disconnectedBackend, type WorkbenchBackend, type WorkbenchCommand } from '../backend';
import { DOCK_SIZE_STORAGE_KEY } from '../../components/dockResize';
import { fixture } from '../fixtures';
import { repositorySnapshot } from '../repository-fixture';
import { assert, button, click, clickElement, createControlledWindow, isPointerTarget, pressKey, type, type BrowserCheckHarness } from './harness';

export async function runRemoteBindingChecks({ mount, checks, waitUntil, nextReadSequence }: BrowserCheckHarness) {
  const t = getMessages('en');
  const requests: WorkbenchCommand[] = [];
  const address = 'git@example.test:team/project.git';
  const invalidAddress = `Enter an HTTPS or SSH address. ${'Check the address and try again. '.repeat(24)}`;
  const noRemote = (mode: 'typing' | 'compact' = 'typing') => {
    const state = fixture(mode);
    state.repositories[0].hasRemotes = false;
    state.repositories[0].remoteBranches = [];
    state.worktrees[0].remote = { kind: 'missing', reason: 'No remote is configured' };
    return state;
  };
  const snapshot = (hasRemote: boolean) => {
    const value = repositorySnapshot(nextReadSequence());
    value.repository.hasRemotes = hasRemote;
    value.repository.remoteBranches = [];
    value.worktrees[0].remote = { kind: 'missing', reason: 'No remote branch is tracked' };
    return value;
  };
  let finishStart: (() => void) | undefined;
  let waitingSession: ActionCommandReply['session'] | undefined;
  let otherWorktreeBoundRemote = false;
  let delayRemoteSave = false;
  let readback: 'none' | 'failed' | 'available' = 'none';
  let finishSave: (() => void) | undefined;
  const backend: WorkbenchBackend = {
    ...disconnectedBackend,
    repositoryReadsAvailable: true,
    async execute(command) {
      requests.push(command);
      if (command.kind === 'refresh') {
        if (readback === 'failed') throw new Error('Git status is unavailable.');
        return { protocolVersion: 1, requestId: command.requestId, target: command.target, snapshot: readback === 'available' ? snapshot(true) : null };
      }
      if (command.kind === 'bindRepositoryRemote') {
        if (command.url !== address) throw new Error(invalidAddress);
        const reply = { protocolVersion: 1 as const, requestId: command.requestId, target: command.target };
        if (delayRemoteSave) return new Promise((resolve) => { finishSave = () => resolve({ ...reply, snapshot: null }); });
        return { ...reply, snapshot: snapshot(true) };
      }
      if (command.kind === 'startAction') {
        waitingSession = {
          runId: command.requestId, profile: 'cpush', actionId: 'builtin:cpush', actionLabel: 'C-Push',
          repositoryId: command.target.repositoryId, worktreeId: command.target.worktreeId,
          sessionId: command.target.sessionId, frozenScopeVersion: command.target.scopeVersion,
          modelId: command.modelId, frozenFileIds: command.fileIds, committedFileIds: command.fileIds,
          skippedFileIds: [], status: 'needsDecision', summary: 'Committed locally, no remote configured',
          timeline: [], qaLog: [], links: [], canRetryRemaining: false, firstPushBranch: 'feat/pay',
          commits: [{ oid: 'test-commit', shortOid: 'test', title: 'feat: local commit', branch: 'feat/pay', fileIds: command.fileIds }],
          message: {
            id: `test-decision-${command.requestId}`, kind: 'question', title: 'Confirm where to push',
            description: 'Local commits were saved.', options: [{ id: 'keep-choice', label: 'Keep Local Commits', recoveryAction: { kind: 'dismissSession' } }],
          },
        };
        const reply: ActionCommandReply = {
          protocolVersion: 2, kind: 'action', requestId: command.requestId,
          session: waitingSession, repositorySnapshot: snapshot(false),
        };
        return new Promise<ActionCommandReply>((resolve) => { finishStart = () => resolve(reply); });
      }
      if (command.kind === 'runRecovery' && command.action.kind === 'bindRemoteAndPush' && waitingSession) {
        if (otherWorktreeBoundRemote) {
          otherWorktreeBoundRemote = false;
          waitingSession = { ...waitingSession, message: {
            ...waitingSession.message!, id: 'test-confirm-configured-remote', description: 'The remote address changed. Confirm it before pushing.',
          } };
          return { protocolVersion: 2, kind: 'action', requestId: command.requestId, repositorySnapshot: snapshot(true), session: waitingSession };
        }
        if (command.action.url !== address) throw new Error('Enter the existing remote address.');
        return {
          protocolVersion: 2, kind: 'action', requestId: command.requestId, repositorySnapshot: snapshot(true),
          session: { ...waitingSession, firstPushBranch: undefined, status: 'done', message: { id: 'test-done', kind: 'done', title: 'Pushed', description: 'Complete' } },
        };
      }
      return disconnectedBackend.execute(command);
    },
  };
  const sheet = () => document.querySelector<HTMLElement>('.lower-workspace .d2-sheet');
  const form = () => sheet()?.querySelector<HTMLFormElement>('.remote-binding-form');
  const actionSlot = () => sheet()?.querySelector<HTMLElement>('[data-slot="message-dock-actions"]');
  const field = () => form()?.querySelector<HTMLInputElement>('input');
  const settleStart = async () => {
    const finish = finishStart;
    assert(finish, 'Expected one active C-Push start');
    finishStart = undefined;
    await act(async () => { finish(); });
  };

  const root = document.getElementById('root')!;
  const previousHeight = root.style.height;
  const savedDockSize = localStorage.getItem(DOCK_SIZE_STORAGE_KEY);
  try {
    localStorage.setItem(DOCK_SIZE_STORAGE_KEY, 'full');
    for (const [height, locale, theme] of [[480, 'zh', 'dark'], [700, 'en', 'light']] as const) {
      root.style.height = `${height}px`;
      const state = { ...noRemote(), locale, theme, liquidGlass: theme === 'dark' };
      const { remoteBinding: copy } = getMessages(locale);
      await mount(state, backend, createControlledWindow().controller);
      const trigger = button(copy.open);
      assert(isPointerTarget(trigger) && trigger.title === copy.open && trigger.querySelector('.icon') && trigger.getAttribute('aria-expanded') === 'false',
        'Bind Remote is a labeled header control before opening the sheet');
      await clickElement(trigger);
      await waitUntil(() => !!sheet() && document.activeElement === field(), 'short binding sheet lays out and focuses the address');
      const bounds = sheet()!.getBoundingClientRect();
      const actions = actionSlot()!.getBoundingClientRect();
      const submit = button(copy.bind);
      assert(actionSlot()?.contains(submit) && submit.form === form() && !form()?.contains(submit),
        'Binding actions belong to the separate sheet slot but still submit the native form');
      const action = submit.getBoundingClientRect();
      const changes = document.querySelector('.changes-panel')!.getBoundingClientRect();
      const footer = document.querySelector('.action-footer')!.getBoundingClientRect();
      assert(trigger.getAttribute('aria-expanded') === 'true' && changes.height > 100 && bounds.height <= 225
        && changes.bottom <= bounds.top + 1 && bounds.bottom <= footer.top + 1,
      `Manual binding stays in a short bottom sheet at ${height}px, even with a full-height workflow preference`);
      assert(bounds.bottom - action.bottom <= 16 && bounds.right - action.right <= 16
        && action.top >= field()!.getBoundingClientRect().bottom && actions.width > action.width
        && submit.disabled && field()!.placeholder === copy.addressExample && form()!.querySelector('[data-help-tip]'),
      'The form has a visible address hint, and confirmation stays in the lower-right corner');
      const row = sheet()!.querySelector<HTMLElement>('.d2-grab-zone')!;
      await pressKey(row, 'ArrowUp');
      assert(sheet()!.getBoundingClientRect().height > bounds.height
        && localStorage.getItem(DOCK_SIZE_STORAGE_KEY) === 'full', 'Resizing this form must not alter the workflow sheet preference');
      await clickElement(trigger);
      await waitUntil(() => !form() && trigger.getAttribute('aria-expanded') === 'false', 'the same trigger can close its sheet');
    }
    assert(!requests.length, 'Opening, resizing and closing the short form must have no Git side effects');
  } finally {
    root.style.height = previousHeight;
    if (savedDockSize === null) localStorage.removeItem(DOCK_SIZE_STORAGE_KEY);
    else localStorage.setItem(DOCK_SIZE_STORAGE_KEY, savedDockSize);
  }
  checks.push('Remote binding header and compact bottom sheet: 400×480 and 400×700, light and dark glass, bottom-right actions, and separate sizing');

  const noModel = noRemote();
  noModel.models = [];
  noModel.activeModelId = null;
  await mount(noModel, backend, createControlledWindow().controller);
  await click(t.remoteBinding.open);
  await waitUntil(() => !!field() && document.activeElement === field(), 'header binding opens MessageDock and focuses its address field');
  assert(!document.querySelector('[role="dialog"]') && sheet()?.textContent?.includes(t.remoteBinding.title),
    'Manual binding must use the existing lower sheet, not a separate dialog');
  type(field()!, 'not a remote');
  await click(t.remoteBinding.bind);
  assert(form()?.textContent?.includes('Enter an HTTPS or SSH address.') && field()?.value === 'not a remote'
    && form()?.querySelector('.form-result.danger[role="alert"] .icon'),
  'Address rejection must stay in the lower sheet without clearing the input');
  await pressKey(field()!, 'Escape');
  await waitUntil(() => !form(), 'Escape collapses manual binding');
  await click(t.remoteBinding.open);
  assert(field()?.value === 'not a remote' && form()?.textContent?.includes(invalidAddress), 'Escape keeps both the rejected input and its error');
  const formBody = form()!;
  const pinnedBottom = actionSlot()!.getBoundingClientRect().bottom;
  formBody.scrollTop = formBody.scrollHeight;
  assert(formBody.scrollTop > 0 && actionSlot()!.getBoundingClientRect().bottom === pinnedBottom
    && isPointerTarget(button(t.remoteBinding.bind)), 'Long errors scroll without moving the bottom-right actions');
  formBody.scrollTop = 0;
  type(field()!, address);
  const bind = button(t.remoteBinding.bind);
  await act(async () => { bind.click(); bind.click(); });
  await waitUntil(() => !form(), 'a successful manual binding closes its sheet');
  assert(requests.filter((request) => request.kind === 'bindRepositoryRemote').length === 2
    && !requests.some((request) => request.kind === 'runRecovery'), 'Top binding must save once on confirmation and never start a push');
  assert(!document.querySelector('[data-bind-remote]'), 'A configured remote must use the existing remote details entry');

  await mount(noRemote(), backend, createControlledWindow().controller);
  const switchRepo = async (choice: 'other' | 'original') => {
    await clickElement(document.querySelector<HTMLButtonElement>('.repository-button')!);
    const item = [...document.querySelectorAll<HTMLButtonElement>('.repository-menu-item')]
      .find((button) => Boolean(button.textContent?.includes('picket-cli')) === (choice === 'other'));
    assert(item, `Expected a repository menu item for ${choice}`);
    await clickElement(item);
  };
  await click(t.remoteBinding.open);
  type(field()!, 'not a remote');
  await click(t.remoteBinding.bind);
  await switchRepo('other');
  assert(!form(), 'Switching repositories does not move a binding form to the new repository');
  await switchRepo('original');
  await click(t.remoteBinding.open);
  assert(field()?.value === 'not a remote' && form()?.textContent?.includes('Enter an HTTPS or SSH address.'),
    'Returning to the original form keeps its rejected address and error');
  type(field()!, address);
  delayRemoteSave = true;
  const bindsBefore = requests.filter((request) => request.kind === 'bindRepositoryRemote').length;
  await click(t.remoteBinding.bind);
  await switchRepo('other');
  await switchRepo('original');
  await click(t.remoteBinding.open);
  assert(field()?.value === address && field()?.readOnly && form()?.getAttribute('aria-busy') === 'true',
    'Reopening an in-flight form shows the original request, locked against duplicate writes');
  await pressKey(field()!, 'Escape');
  assert(field()?.readOnly && finishSave, 'Escape must not dismiss a pending binding');
  await act(async () => { finishSave!(); });
  delayRemoteSave = false;
  assert(form()?.textContent?.includes(t.remoteBinding.savedRefresh) && !field(), 'A saved address without a snapshot must offer only a refresh');
  const fullRefresh = document.querySelector<HTMLButtonElement>('[data-bind-remote]')!;
  assert(fullRefresh.title === t.remoteBinding.refreshStatus, 'The full trigger must retain the complete refresh title');
  await clickElement(fullRefresh);
  await click(t.remoteBinding.refreshStatus);
  assert(form()?.textContent?.includes(t.remoteBinding.savedRefresh) && !field(), 'Full refresh must reopen only the saved-status form');
  await clickElement(fullRefresh);
  await click(t.header.collapseWindow);
  const compactRefresh = button(t.remoteBinding.refreshStatus);
  assert(compactRefresh.matches('.compact-remote-button') && compactRefresh.title === t.remoteBinding.refreshStatus
    && compactRefresh.textContent === t.remoteBinding.refreshShort && isPointerTarget(compactRefresh),
  'A saved remote has a short Compact refresh label and retains its full action name');
  await click(t.remoteBinding.refreshStatus);
  await waitUntil(() => !!form() && !field(), 'Compact refresh reopens only the saved-status form');
  readback = 'failed';
  const refreshButton = () => actionSlot()!.querySelector<HTMLButtonElement>('[type="submit"]')!;
  await clickElement(refreshButton());
  assert(form()?.textContent?.includes('Git status is unavailable.') && !field(), 'A failed status refresh cannot undo the saved receipt');
  readback = 'available';
  await clickElement(refreshButton());
  await waitUntil(() => !form() && !document.querySelector('[data-bind-remote]'), 'the later Git read confirms the saved remote');
  assert(requests.filter((request) => request.kind === 'bindRepositoryRemote').length === bindsBefore + 1,
    'Status retries never send another binding command');
  readback = 'none';
  checks.push('Remote binding keeps its address, error, and pending write across views; saved config retries only the read');

  await mount(noRemote(), backend, createControlledWindow().controller);
  await click(t.primaryActions.cPush);
  const originalSheet = sheet();
  assert(originalSheet && !form(), 'A C-Push in progress first uses the regular message sheet');
  await settleStart();
  await waitUntil(() => !!form(), 'foreground C-Push without a remote renders its form inside MessageDock');
  assert(sheet() === originalSheet && !document.querySelector('[role="dialog"]'),
    'C-Push must not open another layer or require another action to reveal the address');
  assert(form()?.textContent?.includes(t.remoteBinding.pushBranch('feat/pay')), 'First push must show the exact branch');
  type(field()!, address);
  await click(t.dock.collapseMessage);
  await waitUntil(() => !form(), 'collapse the existing message sheet');
  assert(!requests.some((request) => request.kind === 'runRecovery'), 'Collapsing the sheet must not resume or abandon the pending push');
  await clickElement(document.querySelector<HTMLButtonElement>('.message-collapsed')!);
  assert(field()?.value === address, 'Reopening the same task must preserve the address draft');
  await pressKey(field()!, 'Escape');
  await waitUntil(() => !form(), 'Escape collapses the pending push without deciding it');
  await clickElement(document.querySelector<HTMLButtonElement>('.message-collapsed')!);
  assert(field()?.value === address && !requests.some((request) => request.kind === 'runRecovery'), 'Escape keeps the push draft and does not submit');
  await click(t.remoteBinding.bindAndPush);
  const resume = requests.find((request) => request.kind === 'runRecovery');
  assert(resume?.kind === 'runRecovery' && resume.action.kind === 'bindRemoteAndPush'
    && resume.runId === waitingSession?.runId && resume.messageId === waitingSession?.message?.id
    && resume.target.scopeVersion === waitingSession?.frozenScopeVersion && resume.action.url === address,
    'Connect & Push must resume the original frozen run rather than start another C-Push');

  await mount(noRemote(), backend, createControlledWindow().controller);
  await click(t.primaryActions.cPush);
  await settleStart();
  const raceRun = waitingSession?.runId;
  otherWorktreeBoundRemote = true;
  type(field()!, address);
  await click(t.remoteBinding.bindAndPush);
  assert(button(t.remoteBinding.confirmAndPush).disabled && field()?.value === '',
    'A changed destination asks for explicit confirmation in the same form');
  type(field()!, 'git@other.test:team/project.git');
  await click(t.remoteBinding.confirmAndPush);
  assert(form()?.textContent?.includes('Enter the existing remote address.') && field()?.value.startsWith('git@other.test'),
    'A mismatched address gives inline feedback without losing the draft');
  type(field()!, address);
  await click(t.remoteBinding.confirmAndPush);
  const confirmation = requests.at(-1);
  assert(confirmation?.kind === 'runRecovery' && confirmation.action.kind === 'bindRemoteAndPush'
    && confirmation.runId === raceRun && confirmation.messageId === 'test-confirm-configured-remote',
    'Confirming an existing remote resumes only the current decision of the original run');

  await mount(noRemote(), backend, createControlledWindow().controller);
  await click(t.primaryActions.cPush);
  await click(t.dock.collapseMessage);
  const collapsed = document.querySelector<HTMLButtonElement>('.message-collapsed')!;
  await act(async () => { collapsed.focus(); });
  await settleStart();
  assert(!form() && document.activeElement === collapsed && !document.querySelector('.prompt-textarea, .prompt-footer-toggle'),
    'Binding must not reopen the collapsed sheet, steal focus, or expose the submitted draft');

  await mount(noRemote(), backend, createControlledWindow().controller);
  await click(t.primaryActions.cPush);
  await clickElement(document.querySelector<HTMLButtonElement>('.repository-button')!);
  const otherRepo = [...document.querySelectorAll<HTMLButtonElement>('.repository-menu-item')]
    .find((item) => item.textContent?.includes('picket-cli'));
  assert(otherRepo, 'The fixture needs another repository to switch to');
  await clickElement(otherRepo);
  const prompt = document.querySelector<HTMLTextAreaElement>('.prompt-textarea')!;
  await act(async () => { prompt.focus(); });
  type(prompt, 'new draft in another repository');
  prompt.setSelectionRange(3, 5);
  await settleStart();
  assert(!form() && document.querySelector('.repository-button')?.textContent?.includes('picket-cli')
    && document.activeElement === prompt && prompt.value === 'new draft in another repository'
    && prompt.selectionStart === 3 && prompt.selectionEnd === 5,
    'A late binding decision must not open over another repository or disturb its active editor');

  const compact = createControlledWindow();
  await mount(noRemote('compact'), backend, compact.controller);
  await click(t.remoteBinding.open);
  await waitUntil(() => isPointerTarget(field()) && !!document.querySelector('.workbench[data-window-size="full"]'),
    'explicit binding from Compact Mode opens the existing lower workspace');
  await click(t.common.cancel);
  await waitUntil(() => !form(), 'cancel manual binding without leaving a task');
  assert(compact.getPos().x === 180 && compact.getPos().y === 120, 'Opening MessageDock from Compact Mode must preserve its window anchor');

  const compactPush = createControlledWindow();
  await mount(noRemote('compact'), backend, compactPush.controller);
  const height = compactPush.getSize().height;
  await click(t.primaryActions.cPush);
  await settleStart();
  assert(!form() && compactPush.getSize().height === height && !!document.querySelector('.compact-surface'),
    'A background remote decision must not grow the Compact Mode window');
  await click(t.primaryActions.needsDecision);
  await waitUntil(() => isPointerTarget(field()), 'explicitly resume Compact C-Push in its existing MessageDock');
  assert(compactPush.getPos().x === 180 && compactPush.getPos().y === 120, 'Resuming a Compact C-Push must preserve its window anchor');
  checks.push('Remote binding in the shared MessageDock: local-only binding, explicit C-Push reconfirmation, draft and focus preservation, and anchored Compact Mode');

  const upstream = decodeActionSessionSnapshot(upstreamFixture);
  for (const input of ['button', 'text', 'keep']) {
    const state = fixture('rich-card');
    const tree = state.worktrees[0];
    const run = tree.activeRun!;
    tree.sessionStatus = 'needsDecision';
    tree.messages = [upstream.message!];
    run.profile = 'cpush';
    run.activity = upstream.activity;
    const choices: WorkbenchCommand[] = [];
    await mount(state, {
      ...disconnectedBackend,
      async execute(command) {
        if (command.kind !== 'runRecovery') return disconnectedBackend.execute(command);
        choices.push(command);
        return { protocolVersion: 2, kind: 'action', requestId: command.requestId, session: {
          ...upstream, ...command.target, gitMetadataId: tree.gitMetadataId,
          runId: run.runId, frozenScopeVersion: command.target.scopeVersion,
          status: 'done', activity: undefined, message: null,
        } };
      },
    });
    const composer = document.querySelector<HTMLInputElement>('.d2-composer input');
    assert(composer && !form(), 'Upstream selection accepts a remote name, not a binding URL');
    if (input === 'text') {
      type(composer, ' corp-other ');
      await click(t.dock.sendReply);
    } else {
      await click(input === 'button' ? 'Push and track corp-other/topic' : 'Keep local commits only (do not push)');
    }
    const command = choices[0];
    assert(choices.length === 1 && command.kind === 'runRecovery' && command.runId === run.runId
      && command.messageId === upstream.message?.id && command.target.scopeVersion === run.frozenTarget.scopeVersion,
      'Each upstream choice must use the original run and current card exactly once');
    const selected = command.action;
    assert(input === 'text' ? selected.kind === 'setUpstreamFreeText' && selected.text === 'corp-other'
      : input === 'button' ? selected.kind === 'retryPush' && selected.setUpstreamRemote === 'corp-other'
        : selected.kind === 'dismissSession', 'The selected action must not depend on button IDs');
  }
  checks.push('Upstream choice uses typed buttons and exact text with opaque card IDs');
}
