import { act } from 'react';
import type { OpenRepositoryInFinderRequest } from '../../../../../shared/generated';
import { getMessages } from '../../../../i18n';
import { disconnectedBackend, type WorkbenchBackend } from '../backend';
import { fixture } from '../fixtures';
import { repositoryReply } from '../repository-fixture';
import { assert, button, click, clickElement, createControlledWindow, isPointerTarget, pressKey, type BrowserCheckHarness } from './harness';

export async function runRepositoryMenuChecks({ mount, checks, waitUntil, nextReadSequence }: BrowserCheckHarness) {
  const { repositoryMenu: menu, header, changes, common } = getMessages('en');
  const orders = 'my-order-service';
  const cli = 'picket-cli';
  const opened: OpenRepositoryInFinderRequest[] = [];
  const copied: string[] = [];
  const removeAttempts: string[] = [];
  const running = 'Stop this repository’s running services before removing it.';
  let removeBlocked = true;
  let cancelNextOpen = false;
  let finishRemoval: (() => void) | undefined;
  const backend: WorkbenchBackend = {
    ...disconnectedBackend,
    repositoryReadsAvailable: true,
    async execute(command) {
      if (command.kind === 'refresh') return { protocolVersion: 1, requestId: command.requestId, snapshot: null };
      if (command.kind !== 'openRepository') return disconnectedBackend.execute(command);
      if (cancelNextOpen) {
        cancelNextOpen = false;
        return { protocolVersion: 1, requestId: command.requestId, snapshot: null };
      }
      const reply = repositoryReply(command.requestId, nextReadSequence());
      reply.snapshot!.repository.name = orders;
      reply.snapshot!.activeWorktreeId = 'fix-tree';
      return reply;
    },
    async openRepositoryInFinder(request) { opened.push(request); },
    async removeRepository({ repositoryId }) {
      removeAttempts.push(repositoryId);
      if (removeBlocked) throw new Error(running);
      await new Promise<void>((resolve) => { finishRemoval = resolve; });
    },
  };
  const openSwitcher = async (compact = false) => {
    const trigger = document.querySelector<HTMLButtonElement>(compact ? '.compact-repo-button' : '.repository-button');
    assert(trigger, 'Missing repository switcher');
    if (trigger.getAttribute('aria-expanded') === 'true') return;
    const selector = compact ? '.compact-projects-drawer' : '.repository-menu';
    // Popovers can still be mounted and return focus while their close transition finishes.
    await waitUntil(() => !document.querySelector(`${selector}, .repository-row-actions`), 'previous repository menu unmounts');
    await clickElement(trigger);
    await waitUntil(() => {
      const switcher = document.querySelector<HTMLElement>(compact ? selector : `${selector}[data-open]`);
      return isPointerTarget(switcher) && (compact || Boolean(switcher?.contains(document.activeElement)));
    }, `${compact ? 'Compact' : 'Full'} repository switcher opens and settles`);
  };
  const openActions = async (name: string) => {
    const label = menu.actions(name);
    const trigger = button(label);
    await waitUntil(() => isPointerTarget(trigger) && !document.querySelector('.repository-row-actions'), `actions trigger ready for ${name}`);
    await act(async () => { trigger.focus(); });
    assert(document.activeElement === trigger, `Keyboard focus must reach the actions trigger for ${name}`);
    await pressKey(trigger, 'ArrowDown');
    const findMenu = () => Array.from(document.querySelectorAll<HTMLElement>('.repository-row-actions[data-open]'))
      .find((popup) => popup.getAttribute('aria-label') === label);
    await waitUntil(() => trigger.getAttribute('aria-expanded') === 'true'
      && Boolean(findMenu()?.contains(document.activeElement)), `actions menu opens with keyboard focus for ${name}`);
    return findMenu()!;
  };
  const chooseRemoval = async (name: string, id: string) => {
    const popup = await openActions(name);
    const findRemove = () => Array.from(popup.querySelectorAll<HTMLButtonElement>('button'))
      .find((item) => item.textContent?.trim() === menu.remove);
    await waitUntil(() => isPointerTarget(findRemove()), `visible Remove menu item for ${name}`);
    const remove = findRemove()!;
    const before = removeAttempts.length;
    await act(async () => { remove.click(); remove.click(); });
    assert(removeAttempts.length === before + 1 && removeAttempts[before] === id, 'Remove must immediately submit the selected repository ID exactly once');
    assert(!document.querySelector('[role="alertdialog"]'), 'Remove must not open a second confirmation');
  };
  const hasRepository = (name: string) => [...document.querySelectorAll('.repository-menu-name')]
    .some((label) => label.textContent === name);
  const footerText = (compact = false) => document.querySelector(compact
    ? '.compact-notice-status [role="status"]'
    : '.footer-notice-announcement')?.textContent;
  const assertRemovalReceipt = (name: string, compact = false) => {
    const receipt = document.querySelector<HTMLElement>(compact
      ? '.compact-notice-status.operation-notice-success .compact-notice-summary'
      : '.footer-receipt[data-notice-tone="success"]');
    assert(isPointerTarget(receipt) && receipt?.title === menu.removed(name) && footerText(compact) === menu.removed(name),
      `${compact ? 'Compact' : 'Full'} Mode must show and announce the removal receipt immediately for ${name}`);
  };
  const openFromSwitcher = async (compact = false) => {
    await openSwitcher(compact);
    await clickElement(document.querySelector<HTMLButtonElement>('.repository-menu-open')!);
  };
  const reopenOrders = async (compact = false) => {
    await openFromSwitcher(compact);
    assert(document.querySelector(compact ? '.compact-repo-button' : '.repository-button')?.textContent?.includes(orders),
      'The picker must reopen the same repository');
    assert(!footerText(compact), `Reopening must not replay old footer feedback: ${footerText(compact)}`);
  };
  const completeRemoval = async (name: string, compact = false) => {
    await openSwitcher(compact);
    assert(button(menu.actions(name)).getAttribute('aria-busy') === 'true', 'The target row must show progress while removal is pending');
    assert(button(header.openLocalRepository).disabled && button(header.createLocalRepository).disabled,
      'Do not open or create a repository while removal is pending');
    const finish = finishRemoval;
    assert(finish, 'Expected a pending removal');
    finishRemoval = undefined;
    await act(async () => { finish(); });
    await waitUntil(() => !hasRepository(name), 'removed repository leaves the list');
  };

  const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { async writeText(path: string) { copied.push(path); } },
  });
  try {
    for (const mode of ['typing', 'compact'] as const) {
      const state = fixture(mode);
      for (let index = 0; index < 8; index += 1) {
        state.repositories.push({ id: `scroll-${index}`, name: `Repository ${index}`, branches: [], remoteBranches: [] });
      }
      await mount(state, backend, createControlledWindow().controller);
      await openSwitcher(mode === 'compact');
      const list = document.querySelector<HTMLElement>('.repository-menu-list');
      assert(list && list.scrollHeight > list.clientHeight, 'The fixture must overflow the repository list');
      assert(getComputedStyle(list).scrollbarWidth === 'thin', 'The repository list must use the shared thin scrollbar style');
      const switcher = list.parentElement!;
      const switcherEdge = switcher.getBoundingClientRect().right - parseFloat(getComputedStyle(switcher).borderRightWidth);
      const listBounds = list.getBoundingClientRect();
      assert(Math.abs(listBounds.right - switcherEdge) <= 1, 'The scrollbar must reach the inside right edge of the switcher');
      const rowActionInset = 18;
      const actionEdge = listBounds.left + list.clientWidth - rowActionInset;
      const triggers = list.querySelectorAll<HTMLButtonElement>('.repository-row-more');
      for (const [trigger, scrollTop] of [[triggers[0], 0], [triggers[triggers.length - 1], list.scrollHeight]] as const) {
        list.scrollTop = scrollTop;
        const { right, top, bottom } = trigger.getBoundingClientRect();
        const hit = document.elementFromPoint(right - 1, (top + bottom) / 2);
        assert(Math.abs(right - actionEdge) <= 1 && trigger.contains(hit),
          'Row actions must sit near the right edge and remain clickable beside the expanded scrollbar');
      }
    }
    checks.push('Repository scrollbars reach the right edge and leave row actions clear in Full and Compact Mode');

    const state = fixture();
    state.activeWorktreeId = 'fix-tree';
    await mount(state, backend, createControlledWindow().controller);
    await openSwitcher();
    const selectedRow = document.querySelector<HTMLElement>('.repository-menu-row[data-current]');
    assert(selectedRow && getComputedStyle(selectedRow).backgroundColor !== 'rgba(0, 0, 0, 0)', 'The selected background belongs to the whole row');
    const trailingIcons = Array.from(document.querySelectorAll('.repository-menu-row .repository-row-more'), (icon) => icon.getBoundingClientRect());
    assert(trailingIcons.length === state.repositories.length && trailingIcons.every((icon) => icon.left === trailingIcons[0].left),
      'Row actions must stay aligned in a fixed trailing column');
    const rowActions = button(menu.actions('my-order-service'));
    const popup = await openActions('my-order-service');
    await waitUntil(() => {
      const trigger = rowActions.getBoundingClientRect();
      const bounds = popup.getBoundingClientRect();
      return bounds.top >= trigger.bottom && bounds.right > trigger.right && bounds.right <= innerWidth;
    }, () => `repository actions open to the lower right when there is room (trigger=${JSON.stringify(rowActions.getBoundingClientRect())}, popup=${JSON.stringify(popup.getBoundingClientRect())}, viewport=${innerWidth})`);
    const selectedButton = selectedRow.querySelector<HTMLElement>('.repository-menu-item');
    assert(selectedButton && getComputedStyle(selectedButton).backgroundColor === 'rgba(0, 0, 0, 0)'
      && getComputedStyle(button(menu.actions('my-order-service'))).backgroundColor === 'rgba(0, 0, 0, 0)',
    'The split hit targets must stay transparent across the selected and open-action row');
    assert(isPointerTarget(button(menu.openInFinder)), 'Repository actions must be keyboard reachable and visible above the switcher');
    assert(document.querySelector('.repository-row-actions > [data-slot="dropdown-menu-separator"][role="separator"]'),
      'Repository actions must separate removal from the other actions');
    await click(menu.openInFinder);
    assert(opened[0]?.target.worktreeId === 'fix-tree', 'Finder must use the currently displayed linked worktree');
    await openSwitcher();
    const otherRow = [...document.querySelectorAll<HTMLButtonElement>('.repository-menu-item')].find((item) => item.textContent?.includes(cli))!;
    const bounds = otherRow.getBoundingClientRect();
    await act(async () => { otherRow.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: bounds.left + 12, clientY: bounds.top + 10 })); });
    const byRightClick = Array.from(document.querySelectorAll<HTMLElement>('.repository-row-actions[data-open]'))
      .find((element) => element.getAttribute('aria-label') === menu.actions(cli));
    assert(byRightClick && byRightClick.textContent?.includes(menu.copyPath) && byRightClick.textContent.includes(menu.remove)
      && document.querySelector('.repository-button')?.textContent?.includes(orders), 'Right-click must show the same actions for the clicked repository without switching');
    await pressKey(byRightClick, 'Escape');
    await waitUntil(() => !document.querySelector('.repository-row-actions[data-open]'), 'right-click menu closes on Escape');
    assert(document.querySelector('.repository-button')?.getAttribute('aria-expanded') === 'true', 'Escape closes only the row action menu');
    await clickElement(document.querySelector<HTMLButtonElement>('.repository-button')!);
    document.documentElement.classList.add('native-titlebar');
    try {
      await openSwitcher();
      const menuAtEdge = await openActions('my-order-service');
      await waitUntil(() => {
        const trigger = button(menu.actions('my-order-service')).getBoundingClientRect();
        const bounds = menuAtEdge.getBoundingClientRect();
        return bounds.top >= trigger.bottom && bounds.left < trigger.left
          && bounds.right > trigger.right && bounds.right <= innerWidth;
      }, 'repository actions stay below the trigger and fit near the right window edge');
      await click(menu.copyPath);
      assert(copied[0] === '/test-only/order-fix', 'Copy must use the displayed worktree, not the repository root');
    } finally {
      document.documentElement.classList.remove('native-titlebar');
    }
    await openSwitcher();
    await chooseRemoval('picket-cli', 'cli');
    await waitUntil(() => Boolean(document.querySelector('.footer-notice-announcement [role="status"]')?.textContent?.includes(running)), 'rejection announced for picket-cli');
    await openSwitcher();
    assert(document.querySelector('.repository-menu-error[data-slot="alert"][role="alert"]')?.textContent?.includes(running)
      && hasRepository('picket-cli'), 'A rejected removal must leave the repository in the list with the reason');

    removeBlocked = false;
    await chooseRemoval('picket-cli', 'cli');
    await completeRemoval(cli);
    assertRemovalReceipt(cli);
    assert(!document.querySelector('.repository-menu-error'), 'Retry should clear the previous error');
    assert(document.querySelector('.repository-button')?.textContent?.includes(orders), 'Removing another repository must not switch the current worktree');
    await openSwitcher();
    assert(!hasRepository(cli), 'Removed repository should no longer be in the switcher');

    await openActions(orders);
    await click(menu.copyPath);
    assert(footerText() === menu.copiedPath, 'The worktree must have its own prior receipt before removal');
    await openSwitcher();
    await chooseRemoval(orders, 'orders');
    await completeRemoval(orders);
    assert(document.querySelector('.repository-empty'), 'Removing the last repository in Full Mode must show the empty workbench');
    assertRemovalReceipt(orders);
    await reopenOrders();

    const compact = fixture('compact');
    compact.activeWorktreeId = 'fix-tree';
    compact.worktrees.find((tree) => tree.worktreeId === 'cli-tree')!.readError = { kind: 'notInitialized' };
    const controlled = createControlledWindow();
    await mount(compact, backend, controlled.controller);
    await openSwitcher(true);
    await openActions('my-order-service');
    const compactCopy = button(menu.copyPath);
    assert(isPointerTarget(compactCopy) && compactCopy.getBoundingClientRect().bottom < controlled.getSize().height, 'Compact menu must fit and be clickable in the native frame');
    await act(async () => { compactCopy.click(); });
    assert(copied.at(-1) === '/test-only/order-fix', 'Compact actions must use the same worktree as Full Mode');
    await openSwitcher(true);
    await chooseRemoval(orders, 'orders');
    await completeRemoval(orders, true);
    assert(document.querySelector('.compact-repo-button')?.textContent?.includes(cli), 'Removing the active repository in Compact Mode must select the remaining one');
    assertRemovalReceipt(orders, true);
    cancelNextOpen = true;
    await openFromSwitcher(true);
    assertRemovalReceipt(orders, true);
    await reopenOrders(true);

    await openSwitcher(true);
    await chooseRemoval(cli, 'cli');
    await completeRemoval(cli, true);
    await openSwitcher(true);
    await chooseRemoval(orders, 'orders');
    await completeRemoval(orders, true);
    assert(document.querySelector('.compact-repo-button')?.textContent?.includes('Open Repository'), 'Removing the last repository must return to the open-repository state');
    assertRemovalReceipt(orders, true);
    await clickElement(document.querySelector<HTMLButtonElement>('.compact-repo-button')!);
    await waitUntil(() => !footerText(true), 'the removal receipt expires without reopening a repository', 5500);
    assert(isPointerTarget(button(changes.openLocalRepository)), 'The empty-state Open control must return when the receipt expires');
    assert(controlled.getPos().x === 180 && controlled.getPos().y === 120, 'Repository menu must preserve the Compact window position');

    const busyCompact = fixture('question');
    busyCompact.windowPrefs = compact.windowPrefs;
    busyCompact.repositories.push({ id: 'extra', name: 'Another repository', branches: [] });
    removeBlocked = true;
    await mount(busyCompact, backend, createControlledWindow().controller);
    await openSwitcher(true);
    await chooseRemoval('my-order-service', 'orders');
    assert(document.querySelector('.compact-notice-status [role="alert"]')?.textContent?.includes(running), 'Compact Mode must explain a rejection even when a Git task is pending');
    await clickElement(document.querySelector<HTMLButtonElement>('.compact-notice-trigger')!);
    await click(common.dismissNotice);
    assert(!document.querySelector('.compact-notice-status'), 'Dismissing a repository warning must clear the workbench notice');
    await openSwitcher(true);
    const compactList = document.querySelector<HTMLElement>('.compact-projects-drawer .repository-menu-list')!;
    assert(document.querySelector('.compact-projects-drawer .repository-menu-error')?.textContent?.includes(running)
      && compactList.clientHeight >= 2 * 44 + 4 && compactList.scrollHeight > compactList.clientHeight
      && isPointerTarget(button(header.openLocalRepository)) && isPointerTarget(button(header.createLocalRepository)),
    'A removal error must leave room for two complete repository rows, scrolling, and the Compact footer');
    checks.push('Repository menu: lower-right row actions, guarded removal, immediate and expiring footer receipts, no replay after reopening, and dismissible rejections in Full and Compact Mode');
  } finally {
    if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
}
