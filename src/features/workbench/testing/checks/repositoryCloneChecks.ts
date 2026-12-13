import { act } from 'react';
import type { CloneDestination, CloneOutcome, CloneProgress, CloneRepositoryRequest, PickRepositoryRequest } from '../../../../../shared/generated';
import { getMessages } from '../../../../i18n';
import { disconnectedBackend, type WorkbenchBackend } from '../backend';
import { fixture } from '../fixtures';
import { repositorySnapshot } from '../repository-fixture';
import { assert, button, click, clickElement, createControlledWindow, isPointerTarget, pressKey, type, type BrowserCheckHarness } from './harness';

export async function runRepositoryCloneChecks({ mount, waitUntil, nextReadSequence, checks, setInstantMotion }: BrowserCheckHarness) {
  const t = getMessages('en');
  const copy = t.repositoryClone;
  const picked = { token: 'native-folder-token', path: '/test-only/projects/an-organization/with-a-long-folder-name' };
  const address = 'git@example.test:team/demo.git';
  const folder = 'custom demo';
  const path = `${picked.path}/${folder}`;
  const pickRequests: string[] = [];
  const requests: CloneRepositoryRequest[] = [];
  const cancels: PickRepositoryRequest[] = [];
  const retries: PickRepositoryRequest[] = [];
  const snapshot = () => {
    const source = repositorySnapshot(nextReadSequence());
    const tree = { ...source.worktrees[0], repositoryId: 'cloned', worktreeId: 'clone-tree', path, branch: 'main', files: [] };
    return { ...source, repository: { id: 'cloned', name: folder, hasRemotes: true, branches: [{ name: 'main', worktreeId: tree.worktreeId }] },
      worktrees: [tree], activeWorktreeId: tree.worktreeId };
  };
  let finishPick: ((destination: CloneDestination | null) => void) | undefined;
  let finishClone: ((outcome: CloneOutcome) => void) | undefined;
  let emit: ((progress: CloneProgress) => void) | undefined;
  const backend: WorkbenchBackend = {
    ...disconnectedBackend,
    repositoryReadsAvailable: true,
    async execute(command) {
      if (command.kind === 'refresh') return { protocolVersion: 1, requestId: command.requestId, target: command.target, snapshot: null };
      return disconnectedBackend.execute(command);
    },
    repositoryClone: {
      async pickDestination({ requestId }) {
        pickRequests.push(requestId);
        return new Promise((resolve) => { finishPick = resolve; });
      },
      async start(request, receive) {
        requests.push(request);
        emit = receive;
        receive({ phase: 'connecting', percent: null });
        return new Promise((resolve) => { finishClone = resolve; });
      },
      async cancel(request) { cancels.push(request); return true; },
      async reopen(request) { retries.push(request); return { kind: 'cloned', path, snapshot: snapshot() }; },
    },
  };
  const form = () => document.querySelector<HTMLFormElement>('.clone-dock-form');
  const summary = () => document.querySelector<HTMLButtonElement>('.message-collapsed-wrap[data-clone-stage] .message-collapsed');
  const url = () => form()?.querySelector<HTMLInputElement>('input') ?? null;
  const name = () => form()?.querySelectorAll('input')[1] ?? null;
  const chooseLocation = () => form()!.querySelector<HTMLButtonElement>('.clone-dock-location')!;
  const openMenu = async (compact = false) => {
    await waitUntil(() => !document.querySelector('.repository-menu, .compact-projects-drawer'), 'previous project list closed');
    await clickElement(document.querySelector<HTMLButtonElement>(compact ? '.compact-repo-button' : '.repository-button')!);
    await waitUntil(() => isPointerTarget(document.querySelector('.repository-menu-clone')), 'Clone menu entry is visible');
  };
  const settlePick = async (destination: CloneDestination | null) => {
    const finish = finishPick;
    assert(finish, 'Expected one native destination selection');
    finishPick = undefined;
    await act(async () => { finish(destination); });
  };
  const settleClone = async (outcome: CloneOutcome) => {
    const finish = finishClone;
    assert(finish, 'Expected one running clone');
    finishClone = undefined;
    await act(async () => { finish(outcome); });
  };

  const root = document.getElementById('root')!;
  const previousHeight = root.style.height;
  try {
    root.style.height = '480px';
    await mount({ ...fixture('empty'), theme: 'dark', liquidGlass: true }, backend, createControlledWindow().controller);
    const emptyClone = document.querySelector<HTMLButtonElement>('.repository-empty-actions .repository-clone-button');
    assert(emptyClone?.textContent === copy.menu && emptyClone.classList.contains('secondary') && isPointerTarget(emptyClone),
      'The empty state should offer Clone beside the local repository actions when available');
    await clickElement(emptyClone);
    await waitUntil(() => !!url() && document.activeElement === url(), 'empty-state Clone opens the sheet and focuses the URL');
    await click(t.dock.collapseMessage);
    assert(!form() && !requests.length, 'Opening then collapsing the clone form must not start a download');
    await openMenu();
    const menuClone = document.querySelector<HTMLButtonElement>('.repository-menu-clone');
    assert(menuClone?.textContent === copy.menu, 'The same Clone label must remain available in the repository menu');
    await clickElement(menuClone);
    await waitUntil(() => !!url() && document.activeElement === url() && !document.querySelector('.repository-menu'),
      'empty workbench closes the menu, opens the clone sheet, and focuses the URL');
    const submit = button(copy.submit);
    const sheet = form()!.closest('.d2-sheet')!;
    assert(!document.querySelector('[role="dialog"]') && submit.form === form()
      && submit.closest('[data-slot="message-dock-actions"]') && submit.disabled && !requests.length,
    'Cloning must use the shared sheet and require an explicit submit and destination');
    type(url()!, address);
    assert(name()?.value === 'demo' && submit.disabled, 'Suggest a folder name without starting a clone');
    type(name()!, folder);
    const choose = chooseLocation();
    const addressFrame = url()!.closest('[data-slot="input-group"]')!;
    const addressFocus = getComputedStyle(addressFrame).boxShadow;
    const locationBounds = choose.getBoundingClientRect();
    const nameBounds = name()!.getBoundingClientRect();
    assert(Math.abs(locationBounds.top - nameBounds.top) < 1 && locationBounds.height === nameBounds.height
      && locationBounds.right <= nameBounds.left, 'Even at the minimum workbench width the clone fields should form a compact, aligned destination row');
    await act(async () => { choose.focus(); });
    assert(addressFocus !== 'none' && getComputedStyle(addressFrame).boxShadow === 'none'
      && getComputedStyle(choose).boxShadow === addressFocus, 'Moving from the URL to the folder picker transfers the same focus treatment');
    await act(async () => { choose.click(); choose.click(); });
    assert(pickRequests.length === 1 && choose.disabled && choose.textContent?.includes(copy.choosing), 'Only one native picker can run');
    await settlePick(null);
    assert(name()?.value === folder && url()?.value === address && submit.disabled, 'Cancelling the picker preserves the draft');
    await clickElement(chooseLocation());
    await settlePick(picked);
    const action = submit.getBoundingClientRect();
    const frame = sheet.getBoundingClientRect();
    const destination = form()!.querySelector<HTMLElement>('.clone-dock-path')!;
    const pathLabel = chooseLocation().querySelector<HTMLElement>('.clone-dock-location-value')!;
    assert(pathLabel.scrollWidth > pathLabel.clientWidth && chooseLocation().title === picked.path
      && destination.textContent === copy.destination(path), 'The shortened folder row must keep its full path and preview the exact destination');
    const body = form()!.getBoundingClientRect();
    const preview = destination.getBoundingClientRect();
    assert(preview.top >= body.top - 1 && preview.bottom <= body.bottom + 1,
      `The full destination must fit in the form at minimum height (body=${JSON.stringify(body)}, preview=${JSON.stringify(preview)})`);
    assert(isPointerTarget(submit) && frame.right - action.right <= 16 && frame.bottom - action.bottom <= 16,
      'Submit stays at the lower right at minimum height');
    await act(async () => { submit.click(); submit.click(); });
    assert(requests.length === 1 && requests[0].folderName === folder && requests[0].url === address
      && requests[0].destinationToken === picked.token && !document.querySelector('.clone-dock-result [role="progressbar"]'),
    'Clone must start once with the approved address and token, without inventing a percentage');
    assert(emptyClone.textContent === copy.viewProgress && !emptyClone.disabled && button(t.changes.openLocalRepository).disabled
      && button(t.header.createLocalRepository).disabled, 'An active clone should remain reachable without allowing competing folder picks');
    await act(async () => { emit?.({ phase: 'receiving', percent: 42 }); });
    assert(document.querySelector('.clone-dock-result [role="progressbar"]')?.getAttribute('aria-valuenow') === '42',
      'Show the percentage reported by Git for the current phase');
    const cancel = button(copy.cancelClone);
    await act(async () => { cancel.click(); cancel.click(); });
    assert(cancels.length === 1 && cancels[0].requestId === requests[0].requestId && button(copy.cancelling).disabled,
      'Cancellation stays pending until the same clone settles');
    await settleClone({ kind: 'cancelled' });
    assert(form()?.textContent?.includes(copy.cancelled) && name()?.value === folder, 'A cancelled clone returns to the intact draft');
    await click(copy.submit);
    assert(requests.at(-1)?.requestId !== requests[0].requestId, 'Retry must use a new request identity');
    await settleClone({ kind: 'cloned', path, snapshot: null });
    assert(!form() && document.querySelector('.clone-dock-result .form-result.warning')?.textContent?.includes(copy.openFailed)
      && document.querySelector('.clone-dock-result .form-result .icon'),
    'A completed download with a read error shows the saved location and a warning, not another clone form');
    const downloads = requests.length;
    await pressKey(button(copy.retryOpen), 'Escape');
    assert(isPointerTarget(summary()) && summary()?.querySelector('[data-slot="spinner"]') && summary()?.textContent?.includes(copy.viewSaved) && !retries.length,
      'Escape on a saved result exposes a shortcut without reopening the checkout');
    await clickElement(summary()!);
    await click(copy.retryOpen);
    assert(retries[0]?.requestId === requests.at(-1)?.requestId && requests.length === downloads
      && document.querySelector('.repository-button')?.textContent?.includes(folder),
    'Retry Open reads the existing checkout and does not download again');
    assert(document.querySelector('.footer-notice-announcement')?.textContent === copy.opened(folder),
      'A foreground clone reports the opened repository in the footer');
  } finally { root.style.height = previousHeight; }

  const window = createControlledWindow();
  await mount(fixture('compact'), backend, window.controller);
  await openMenu(true);
  const footer = document.querySelector<HTMLElement>('.compact-projects-drawer .repository-menu-footer')!;
  const actions = [button(t.header.openLocalRepository), button(copy.menu), button(t.header.createLocalRepository)];
  assert(actions.map((item) => item.textContent).join() === 'Open,Clone,New'
    && actions.every((item) => footer.contains(item) && isPointerTarget(item) && item.offsetTop === actions[0].offsetTop)
    && footer.getBoundingClientRect().height <= 34,
  'Open, Clone, and New must share a single compact row while retaining their full accessible names');
  await click(copy.menu);
  await waitUntil(() => !!url() && document.querySelector('.workbench')?.getAttribute('data-window-size') === 'full',
    'clone expands from Compact Mode through the normal sheet');
  assert(window.getPos().x === 180 && window.getPos().y === 120, 'Compact clone must preserve the window anchor');
  type(url()!, address);
  type(name()!, folder);
  await clickElement(chooseLocation());
  await settlePick(picked);
  await click(copy.submit);
  await click(t.dock.collapseMessage);
  assert(!document.querySelector('.clone-dock-result') && cancels.length === 1, 'Collapsing the sheet does not cancel the clone');
  assert(isPointerTarget(summary()) && summary()?.querySelector('[data-slot="spinner"]')
    && summary()?.textContent?.includes(copy.phases.connecting), 'The collapsed clone shows the current phase and an expand control');
  const downloads = requests.length;
  await clickElement(summary()!);
  assert(document.querySelector('.clone-dock-result') && requests.length === downloads, 'Expanding the status bar does not restart the job');
  await click(t.dock.collapseMessage);
  await openMenu();
  await click(copy.viewProgress);
  assert(document.querySelector('.clone-dock-result')?.textContent?.includes(copy.phases.connecting), 'Reopening shows the same running job');
  await openMenu();
  const otherRepo = [...document.querySelectorAll<HTMLButtonElement>('.repository-menu-item')].find((item) => item.textContent?.includes('picket-cli'));
  assert(otherRepo, 'The fixture must offer another repository');
  await clickElement(otherRepo);
  await settleClone({ kind: 'cloned', path, snapshot: snapshot() });
  assert(!document.querySelector('.clone-dock-result') && !summary() && document.querySelector('.repository-button')?.textContent?.includes('picket-cli')
    && document.querySelector('.footer-notice-announcement')?.textContent === copy.completed(folder),
  'A late clone adds the repository but does not restore the sheet or switch away from the new selection');
  await openMenu();
  assert([...document.querySelectorAll('.repository-menu-name')].some((item) => item.textContent === folder),
    'The background result must be available from the project list');
  setInstantMotion(false);
  try {
    await mount(fixture('question'), backend, createControlledWindow().controller);
    const reply = document.querySelector<HTMLInputElement>('.d2-composer input')!;
    type(reply, 'Keep this decision draft');
    await openMenu();
    await click(copy.menu);
    await waitUntil(() => !document.querySelector('.repository-menu') && document.activeElement === url(),
      'the closing project menu keeps focus on the explicitly opened clone address');
    assert(!isPointerTarget(reply), 'The workbench must not show both action surfaces at once');
    type(url()!, address);
    await pressKey(url()!, 'Escape');
    await waitUntil(() => !form() && isPointerTarget(reply), 'Escape collapses the clone without changing the existing MessageDock');
    await openMenu();
    await click(copy.menu);
    await waitUntil(() => url()?.value === address, 'Escape keeps the clone address draft');
    await clickElement(form()!.closest('.d2-sheet')!.querySelector<HTMLButtonElement>('.d2-header-tools button')!);
    await waitUntil(() => !form() && isPointerTarget(reply), 'the existing MessageDock returns when clone is collapsed');
    assert(reply.value === 'Keep this decision draft', 'Opening a clone sheet must not replace the original Git decision or its draft');
  } finally { setInstantMotion(true); }
  checks.push('Remote clone: shared sheet and keyboard focus, native destination, progress and cancellation, read-only reopen retry, and no lost decision or navigation on background completion');
}
