import { act } from 'react';
import type { OpenRepositoryInFinderRequest } from '../../../../../shared/generated';
import { getMessages } from '../../../../i18n';
import { disconnectedBackend, type WorkbenchBackend } from '../../commands';
import { fixture } from '../fixtures';
import { assert, button, click, clickElement, createControlledWindow, isPointerTarget, pressKey, type BrowserCheckHarness } from './harness';

export async function runRepositoryMenuChecks({ mount, checks, waitUntil }: BrowserCheckHarness) {
  const { repositoryMenu: menu, header } = getMessages('en');
  const opened: OpenRepositoryInFinderRequest[] = [];
  const copied: string[] = [];
  const removeAttempts: string[] = [];
  const running = 'Stop this repository’s running services before removing it.';
  let removeBlocked = true;
  let finishRemoval: (() => void) | undefined;
  const backend: WorkbenchBackend = {
    ...disconnectedBackend,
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
  const completeRemoval = async (name: string, compact = false) => {
    await openSwitcher(compact);
    assert(button(menu.actions(name)).getAttribute('aria-busy') === 'true', 'The target row must show progress while removal is pending');
    assert(button(header.openLocalRepository).disabled, 'Do not open a repository while removal is pending');
    const finish = finishRemoval;
    assert(finish, 'Expected a pending removal');
    finishRemoval = undefined;
    await act(async () => { finish(); });
    await waitUntil(() => !Array.from(document.querySelectorAll('.repository-menu-name')).some((element) => element.getAttribute('title') === name), 'removed repository leaves the list');
  };

  const clipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { async writeText(path: string) { copied.push(path); } },
  });
  try {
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
    await waitUntil(() => Boolean(document.querySelector('.operation-notice [role="alert"]')?.textContent?.includes(running)), 'visible rejection for picket-cli');
    await openSwitcher();
    assert(document.querySelector('.repository-menu-error[data-slot="alert"][role="alert"]')?.textContent?.includes(running)
      && document.querySelector('.repository-menu-name[title="picket-cli"]'), 'A rejected removal must leave the repository in the list with the reason');

    removeBlocked = false;
    await chooseRemoval('picket-cli', 'cli');
    await completeRemoval('picket-cli');
    assert(!document.querySelector('.repository-menu-error'), 'Retry should clear the previous error');
    assert(document.querySelector('.repository-button')?.textContent?.includes('my-order-service'), 'Removing another repository must not switch the current worktree');
    await openSwitcher();
    assert(!document.querySelector('.repository-menu-name[title="picket-cli"]'), 'Removed repository should no longer be in the switcher');

    const compact = fixture('compact');
    compact.activeWorktreeId = 'fix-tree';
    const controlled = createControlledWindow();
    await mount(compact, backend, controlled.controller);
    await openSwitcher(true);
    await openActions('my-order-service');
    const compactCopy = button(menu.copyPath);
    assert(isPointerTarget(compactCopy) && compactCopy.getBoundingClientRect().bottom < controlled.getSize().height, 'Compact menu must fit and be clickable in the native frame');
    await act(async () => { compactCopy.click(); });
    assert(copied[1] === '/test-only/order-fix', 'Compact actions must use the same worktree as Full Mode');
    await openSwitcher(true);
    await chooseRemoval('my-order-service', 'orders');
    await completeRemoval('my-order-service', true);
    assert(document.querySelector('.compact-repo-button')?.textContent?.includes('picket-cli'), 'Removing the active repository in Compact Mode must select the remaining one');
    await openSwitcher(true);
    await chooseRemoval('picket-cli', 'cli');
    await completeRemoval('picket-cli', true);
    assert(document.querySelector('.compact-repo-button')?.textContent?.includes('Open Repository'), 'Removing the last repository must return to the open-repository state');
    assert(controlled.getPos().x === 180 && controlled.getPos().y === 120, 'Repository menu must preserve the Compact window position');

    const busyCompact = fixture('question');
    busyCompact.windowPrefs = compact.windowPrefs;
    removeBlocked = true;
    await mount(busyCompact, backend, createControlledWindow().controller);
    await openSwitcher(true);
    await chooseRemoval('my-order-service', 'orders');
    assert(document.querySelector('.compact-notice-status [role="alert"]')?.textContent?.includes(running), 'Compact Mode must explain a rejection even when a Git task is pending');
    checks.push('Repository menu: lower-right row actions with edge avoidance, displayed worktree path, and direct removal with a pending guard and visible rejection in Full and Compact Mode');
  } finally {
    if (clipboardDescriptor) Object.defineProperty(navigator, 'clipboard', clipboardDescriptor);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
}
