import { act } from 'react';
import { DesktopCommandError } from '../../../../desktop/errors';
import { getMessages } from '../../../../i18n';
import { disconnectedBackend } from '../backend';
import type { WorkbenchCommand } from '../../commands';
import { targetOf } from '../../state/workbench';
import type { WorkbenchEvent } from '../../state/workbench';
import { fixture, releaseQuestion } from '../fixtures';
import { assert, button, checkboxState, click, clickElement, createControlledWindow, pressKey, text, tick, type BrowserCheckHarness } from './harness';

async function checkBottomDrawers({ mount, checks }: BrowserCheckHarness) {
  const state = fixture('compact');
  const action = { id: 'release', label: 'Package and release the entire application', prompt: 'Create a release.' };
  state.repositorySettings.orders.customActions = [action];
  state.repositorySettings.orders.runCommands = [{ id: 'dev', label: 'Development', command: 'pnpm dev' }];
  await mount(state, disconnectedBackend, createControlledWindow().controller);
  for (const [triggerSelector, firstItem] of [
    ['.compact-files-trigger', '.compact-file-row [role="checkbox"]'],
    ['[data-compact-run-trigger]', '.compact-run-select'],
    ['.action-split-toggle', '.compact-action-item[aria-current="true"]'],
  ]) {
    const trigger = document.querySelector<HTMLButtonElement>(triggerSelector)!;
    await act(async () => { trigger.focus(); trigger.click(); });
    const id = trigger.getAttribute('aria-controls');
    const drawer = id && document.getElementById(id);
    assert(drawer && trigger.getAttribute('aria-expanded') === 'true' && drawer.querySelector(firstItem) === document.activeElement,
      `Keyboard opening ${triggerSelector} must enter the controlled drawer`);
    await pressKey(document.activeElement as HTMLElement, 'Escape');
    assert(!drawer.isConnected && document.activeElement === trigger && !trigger.hasAttribute('aria-controls')
      && trigger.getAttribute('aria-expanded') === 'false', `Escape must close ${triggerSelector} and return keyboard focus`);
  }
  const toggle = document.querySelector<HTMLButtonElement>('.action-split-toggle')!;
  await act(async () => { toggle.click(); });
  const custom = document.querySelectorAll<HTMLButtonElement>('.compact-action-item')[1];
  await act(async () => { custom.focus(); custom.click(); });
  assert(document.activeElement === toggle && !document.querySelector('.compact-actions-drawer')
    && document.querySelector('.action-split-main')?.getBoundingClientRect().width === 112,
  'Selecting a long custom action must restore trigger focus and preserve the 112px action cap');
  await act(async () => { toggle.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 })); });
  assert(document.activeElement === toggle && document.querySelector('.compact-action-item[aria-current="true"] .model-menu-name')?.textContent === action.label,
    'Pointer opening preserves focus and marks the newly selected action as current');
  checks.push('Compact bottom drawers: keyboard entry and focus return, pointer opening, and current custom action');
}

export async function runCompactModeChecks(harness: BrowserCheckHarness) {
  const { checks, setInstantMotion, mount } = harness;
  // 28. Pinned Compact Mode: browser-preview honesty, 2-row ~86px layout, project & file drawers with top-left anchored height adjustment, ▸ jump targets, non-auto-expand, and background notifications:
  await mount(fixture('typing'));
  await click('Pin Window');
  assert(
    !document.querySelector('.compact-bar')
      && text().includes('unavailable in browser preview'),
    'Browser preview without native window must report explicit unsupported error instead of faking Pin/resize',
  );
  await mount(fixture('compact'));
  assert(!!document.querySelector('.compact-bar') && !document.querySelector('.prompt-textarea'), 'Compact scenario must render 2-row bar without prompt textarea');
  await click('Expand Workbench');
  assert(
    !!document.querySelector('.compact-bar')
      && text().includes('unavailable in browser preview'),
    'Clicking Expand in browser preview without native window must report unsupported resize instead of pretending OS window resized',
  );

  await checkBottomDrawers(harness);

  // The virtual drawer must keep keyboard focus when a pointer scrolls far away.
  {
    const large = fixture('compact');
    const tree = large.worktrees[0];
    tree.files = Array.from({ length: 1_000 }, (_, i) => ({
      ...tree.files[1], id: `row-${i}`, path: `src/row-${i}.ts`, localKeep: i >= 500,
    }));
    tree.selectedIds = tree.files.slice(0, 500).map((file) => file.id);
    await mount(large, disconnectedBackend, createControlledWindow().controller);
    await clickElement(document.querySelector<HTMLButtonElement>('.compact-files-trigger')!);
    const drawer = document.querySelector<HTMLElement>('.compact-files-drawer')!;
    const row = (n: number) => drawer.querySelector<HTMLElement>(`[data-file-path="src/row-${n}.ts"] [role="checkbox"]`);
    const move = async (position: number) => act(async () => {
      drawer.scrollTop = position;
      drawer.dispatchEvent(new Event('scroll'));
      await new Promise(requestAnimationFrame);
    });
    const focused = row(2)!;
    await act(async () => { focused.focus(); });
    await move(drawer.scrollHeight / 2);
    assert(document.activeElement === focused && row(250) && drawer.querySelectorAll('.compact-file-row').length < 70,
      'Compact virtual scrolling must keep the focused checkbox and mount the visible range only');
    await move(drawer.scrollHeight);
    await clickElement(drawer.querySelector<HTMLElement>('.compact-keep-toggle')!);
    await move(drawer.scrollHeight);
    assert(checkboxState(row(997)) === 'false', 'The end of the Local Keep list must be reachable and initially unchecked');
    await clickElement(row(997)!);
    assert(checkboxState(row(997)) === 'true' && drawer.querySelectorAll('.compact-file-row').length < 100,
      'Explicit Local Keep selection must survive virtual scrolling');
  }
  checks.push('Compact virtual file and Local Keep lists preserve keyboard focus and checkbox scope');

  // Native titlebar clearance & long repo/branch truncation in 400x86 2-row CompactBar:
  document.documentElement.classList.add('native-titlebar');
  try {
    const longCompact = fixture('compact');
    longCompact.repositories[0].name = 'extremely-long-enterprise-monorepo-service-name-that-must-truncate';
    longCompact.worktrees[0].branch = 'main';
    const winMock1 = createControlledWindow();
    await mount(longCompact, disconnectedBackend, winMock1.controller);
    const compactTop = document.querySelector<HTMLElement>('.compact-top')!;
    const compactRepoBtn = document.querySelector<HTMLButtonElement>('.compact-repo-button')!;
    const compactBranchBtn = document.querySelector<HTMLButtonElement>('.compact-branch-button')!;
    const compactRemoteBtn = document.querySelector<HTMLButtonElement>('.compact-remote-button')!;
    const compactDragSpacer = document.querySelector<HTMLElement>('.compact-drag-spacer')!;
    const expandBtn = button('Expand Workbench');
    const unpinBtn = button('Unpin Window');
    const compactSettingsBtn = button('Settings');
    const compactToolLabels = [...document.querySelectorAll<HTMLButtonElement>('.compact-tools .icon-button')].map(
      (item) => item.getAttribute('aria-label'),
    );
    assert(
      compactTop.getBoundingClientRect().height === 38
        && compactTop.hasAttribute('data-tauri-drag-region')
        && !compactRepoBtn.hasAttribute('data-tauri-drag-region')
        && !compactBranchBtn.hasAttribute('data-tauri-drag-region')
        && !compactRemoteBtn.hasAttribute('data-tauri-drag-region')
        && compactDragSpacer.hasAttribute('data-tauri-drag-region')
        && compactDragSpacer.getBoundingClientRect().width >= 18
        && !expandBtn.hasAttribute('data-tauri-drag-region')
        && !unpinBtn.hasAttribute('data-tauri-drag-region')
        && !compactSettingsBtn.hasAttribute('data-tauri-drag-region')
        && compactRepoBtn.getBoundingClientRect().left >= 78
        && document.querySelector<HTMLElement>('.compact-repo')!.getBoundingClientRect().left >= 84
        && compactSettingsBtn.getBoundingClientRect().right <= 400
        && expandBtn.getBoundingClientRect().width === 26
        && unpinBtn.getBoundingClientRect().width === 26
        && unpinBtn.matches('[data-slot="toggle"][aria-pressed="true"]')
        && compactSettingsBtn.getBoundingClientRect().width === 26
        && JSON.stringify(compactToolLabels) === JSON.stringify(['Expand Workbench', 'Unpin Window', 'Settings'])
        && !document.querySelector('[aria-label="C-Push Session History"]')
        && !document.querySelector('.prompt-textarea')
        && !document.querySelector('.compact-top .branch-tag')
        && compactRemoteBtn.textContent?.replace(/\s+/g, ' ').trim() === '\u21912 \u21931',
      'Compact Row 1 must clear native traffic lights (84px), show permanent Expand/Pin/Settings in order without overflow, hide History, and omit outer Protected badge',
    );
    const barHeight = document.querySelector<HTMLElement>('.compact-bar')!.getBoundingClientRect().height;
    assert(barHeight >= 82 && barHeight <= 94, `Expected collapsed 2-row compact bar height ~86px, got ${barHeight}`);
  } finally {
    document.documentElement.classList.remove('native-titlebar');
  }

  // Mode transitions, project/branch/remote drawers, inline file checklist drawer + tri-state Select All, non-auto-expand, and background notifications:
  const compactSub: { receive?: (event: WorkbenchEvent) => void } = {};
  const compactCommands: WorkbenchCommand[] = [];
  const winMock2 = createControlledWindow({ x: 210, y: 145 }, { width: 400, height: 700 });
  const modeState = fixture('typing');
  modeState.worktrees[0].branchToken = 'branch-token-compact';
  const cliTree = modeState.worktrees.find((tree) => tree.worktreeId === 'cli-tree')!;
  const keptCliFile = { ...cliTree.files[0], localKeep: true };
  cliTree.files = [keptCliFile, ...cliTree.files.slice(1)];
  await mount(
    modeState,
    {
      ...disconnectedBackend,
      async execute(command) {
        compactCommands.push(command);
        if (command.kind === 'runRecovery' && command.action.kind === 'pullRebase') {
          return undefined;
        }
        return disconnectedBackend.execute(command);
      },
      subscribe(receive) {
        compactSub.receive = receive;
        return () => { compactSub.receive = undefined; };
      },
    },
    winMock2.controller,
  );
  await tick();
  const fullToolLabels = [...document.querySelectorAll<HTMLButtonElement>('.header-tools .icon-button')].map(
    (item) => item.getAttribute('aria-label'),
  );
  assert(
    JSON.stringify(fullToolLabels) === JSON.stringify(['C-Push Session History', 'Collapse to Compact Mode', 'Pin Window', 'Settings']),
    `Full mode header must always show History, Collapse, Pin, and Settings in order (got ${JSON.stringify(fullToolLabels)})`,
  );

  // Clicking Pin only toggles always-on-top while staying in Full Mode (height & position unchanged):
  assert(button('Pin Window').matches('[data-slot="toggle"][aria-pressed="false"]'), 'An unpinned window must have an unpressed toggle');
  await click('Pin Window');
  await tick();
  assert(
    !document.querySelector('.compact-bar')
      && winMock2.getPinned() === true
      && button('Unpin Window').matches('[data-slot="toggle"][aria-pressed="true"]')
      && winMock2.getPos().x === 210
      && winMock2.getPos().y === 145
      && winMock2.getSize().height === 700,
    'Clicking Pin in Full Mode must only pin the window without auto-collapsing into Compact Mode',
  );

  // Double-clicking the main titlebar blank drag region toggles Compact Mode instead of maximizing,
  // while double-clicking header buttons never triggers a compact mode toggle:
  await act(async () => {
    document.querySelector<HTMLButtonElement>('.repository-button')!.dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 2 }),
    );
  });
  await tick();
  assert(
    !document.querySelector('.compact-bar'),
    'Double-clicking repository button must not collapse the workbench into Compact Mode',
  );
  let documentSawDoubleClick = false;
  const documentSpy = () => { documentSawDoubleClick = true; };
  document.addEventListener('mousedown', documentSpy);
  try {
    await act(async () => {
      document.querySelector<HTMLElement>('.context-top')!.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 2 }),
      );
    });
  } finally {
    document.removeEventListener('mousedown', documentSpy);
  }
  await tick();
  assert(
    !!document.querySelector('.compact-bar') && !documentSawDoubleClick,
    'Double-clicking Full Mode header drag area must stop propagation before document maximize and collapse into Compact Mode',
  );
  await act(async () => {
    document.querySelector<HTMLButtonElement>('.compact-repo-button')!.dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 2 }),
    );
  });
  await tick();
  assert(
    !!document.querySelector('.compact-bar'),
    'Double-clicking Compact Mode repository button must not expand back to Full Mode',
  );
  documentSawDoubleClick = false;
  document.addEventListener('mousedown', documentSpy);
  try {
    await act(async () => {
      document.querySelector<HTMLElement>('.compact-drag-spacer')!.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, detail: 2 }),
      );
    });
  } finally {
    document.removeEventListener('mousedown', documentSpy);
  }
  await tick();
  assert(
    !document.querySelector('.compact-bar') && !documentSawDoubleClick,
    'Double-clicking Compact Mode titlebar drag spacer must stop propagation before document maximize and expand back to Full Mode',
  );

  // Clicking Collapse enters 2-row ~86px Compact Mode while keeping pinned=true and top-left (210, 145) unchanged:
  await click('Collapse to Compact Mode');
  await tick();
  assert(
    !!document.querySelector('.compact-bar')
      && !document.querySelector('.prompt-textarea')
      && winMock2.getPinned() === true
      && winMock2.getPos().x === 210
      && winMock2.getPos().y === 145
      && winMock2.getSize().height >= 82
      && winMock2.getSize().height <= 94,
    `Clicking Collapse must enter ~86px 2-row Compact Mode with top-left coordinates unchanged (got size=${JSON.stringify(winMock2.getSize())})`,
  );
  // Short repo & branch buttons must hug tightly on the left instead of stretching across Row 1:
  const repoRect = document.querySelector<HTMLElement>('.compact-repo-button')!.getBoundingClientRect();
  const branchRect = document.querySelector<HTMLElement>('.compact-branch-button')!.getBoundingClientRect();
  assert(
    branchRect.left - repoRect.right <= 18,
    `Expected compact branch button to sit adjacent to repo button, got gap=${branchRect.left - repoRect.right}`,
  );
  assert(text().includes('Selected 4/5'), `Expected Selected 4/5 trigger in Row 2, got: ${text()}`);

  // 1. Project Switcher Drawer in Row 1: expands height temporarily, switches repository, and auto-collapses back to ~86px:
  await clickElement(document.querySelector<HTMLButtonElement>('.compact-repo-button')!);
  await tick();
  assert(
    !!document.querySelector('[aria-label="Opened repositories"]')
      && text().includes('picket-cli')
      && button('Open Local Repository\u2026').textContent === 'Open'
      && winMock2.getSize().height > 120
      && winMock2.getSize().height <= 280
      && winMock2.getPos().x === 210
      && winMock2.getPos().y === 145,
    `Opening Project Drawer in Compact Mode must grow window downward without shifting top-left (size=${JSON.stringify(winMock2.getSize())})`,
  );
  const projectItems = [...document.querySelectorAll<HTMLButtonElement>('.compact-projects-drawer .repository-menu-item')];
  const [currentProject, nextProject] = projectItems.map((item) => item.getBoundingClientRect());
  assert(currentProject.height === 44 && Math.abs(nextProject.top - currentProject.bottom - 4) <= 0.5
    && projectItems[0].querySelector('.repository-menu-current')!.getBoundingClientRect().right
      < projectItems[0].querySelector('.repository-menu-name')!.getBoundingClientRect().left,
    'Compact project drawer should share row spacing and the leading current marker with Full Mode');
  const cliProjectBtn = projectItems.find((item) => item.textContent?.includes('picket-cli'))!;
  const cliNameRect = cliProjectBtn.querySelector('.repository-menu-name')!.getBoundingClientRect();
  const cliBranch = cliProjectBtn.querySelector('.repository-menu-branch')!;
  const cliBranchRect = cliBranch.getBoundingClientRect();
  assert(cliBranch.textContent === 'main' && cliBranchRect.top >= cliNameRect.bottom
    && cliBranchRect.left === cliNameRect.left && cliBranchRect.width === cliNameRect.width,
    'Compact project drawer should show the destination branch below the repository name');
  assert(document.querySelector('.compact-projects-drawer .repository-menu-open span')!.getBoundingClientRect().left === cliNameRect.left,
    'Compact project drawer should align its open repository action with the repository names');
  assert(cliProjectBtn.querySelector('[aria-label="Uncommitted changes (excluding Local Keep)"]'),
    'Compact project drawer should show the marker when there are normal changes');
  await act(async () => {
    compactSub.receive?.({
      type: 'files',
      target: targetOf(cliTree),
      files: [keptCliFile],
      changedPaths: cliTree.files.slice(1).map((file) => file.path),
      nextScopeVersion: 'scope-cli-kept-only',
    });
  });
  assert(!cliProjectBtn.querySelector('.repository-menu-dirty'),
    'Compact project drawer should clear the marker when only Local Keep changes remain');
  await clickElement(cliProjectBtn);
  await tick();
  assert(
    !document.querySelector('.compact-drawer')
      && (document.querySelector('.compact-repo')?.textContent ?? '').includes('picket-cli')
      && winMock2.getSize().height <= 94,
    'Selecting a project in Compact Project Drawer must switch repository and auto-collapse back to ~86px',
  );
  // Switch back to my-order-service:
  await clickElement(document.querySelector<HTMLButtonElement>('.compact-repo-button')!);
  await tick();
  assert(document.querySelector('.compact-projects-drawer .repository-menu-name')?.textContent === 'picket-cli',
    'Compact project picker must move a visited repository ahead of unused repositories');
  const ordersProjectBtn = [...document.querySelectorAll<HTMLButtonElement>('.compact-projects-drawer .repository-menu-item')]
    .find((item) => item.textContent?.includes('my-order-service'))!;
  await clickElement(ordersProjectBtn);
  await tick();
  assert((document.querySelector('.compact-repo')?.textContent ?? '').includes('my-order-service'), 'Did not switch back to my-order-service');

  // 1b. Branches & Worktrees Drawer in Row 1: shows Protected inside drawer, switches branch/worktree, and auto-collapses back to ~86px:
  await clickElement(document.querySelector<HTMLButtonElement>('.compact-branch-button')!);
  await tick();
  assert(
    !!document.querySelector('.compact-branches-drawer')
      && document.querySelector('.compact-branches-drawer .branch-tag')?.textContent === 'Protected'
      && winMock2.getSize().height > 140
      && winMock2.getSize().height <= 280
      && winMock2.getPos().x === 210
      && winMock2.getPos().y === 145,
    `Opening Branches Drawer in Compact Mode must show Protected badge inside Local Branches and anchor top-left (size=${JSON.stringify(winMock2.getSize())})`,
  );
  const compactRemoteGroupToggle = [...document.querySelectorAll<HTMLButtonElement>('.compact-branches-drawer .branch-group-toggle')]
    .find((item) => item.textContent?.includes('Remote Branches'))!;
  await clickElement(compactRemoteGroupToggle);
  await tick();
  assert(
    document.querySelector('.compact-branches-drawer .remote-branch-folder[title="feat"][aria-expanded="true"]')
      && document.querySelector('.compact-branches-drawer .remote-branch-leaf[title="upstream/feat/reconcile"] .mono')?.textContent === 'reconcile',
    'Compact Branches Drawer must share the remote tree and reveal the current branch prefix',
  );
  const remoteLeaf = document.querySelector<HTMLButtonElement>('.compact-branches-drawer .remote-branch-leaf[title="upstream/feat/reconcile"]')!;
  const beforeRemoteClick = compactCommands.length;
  await clickElement(remoteLeaf);
  assert(compactCommands.length === beforeRemoteClick
    && document.querySelector('.branch-inline-actions [data-branch-action="checkout"]')?.textContent === 'Checkout',
    'Compact remote branches should also open an action menu without checking out');
  await clickElement(document.querySelector<HTMLButtonElement>('.branch-inline-actions .branch-back-button')!);
  const localBranchItems = [...document.querySelectorAll<HTMLButtonElement>('.compact-branches-drawer [data-branch-group="local"] .branch-item')];
  assert(localBranchItems.length > 1 && localBranchItems.slice(1).every((item, index) =>
    item.getBoundingClientRect().top - localBranchItems[index].getBoundingClientRect().bottom >= 1.5),
  'Compact branch rows must leave the same space between adjacent highlights');
  const fixBranchItem = localBranchItems.find((item) => item.textContent?.includes('fix/npe'))!;
  const upstreamFolder = document.querySelector('.compact-branches-drawer .remote-branch-folder[title="upstream"]')!;
  assert(
    ['.branch-menu-kind-icon', '.branch-menu-name'].every((selector) => {
      const local = fixBranchItem.querySelector(selector);
      const remote = upstreamFolder.querySelector(selector);
      return local && remote && Math.abs(local.getBoundingClientRect().left - remote.getBoundingClientRect().left) < 1;
    }),
    'Compact local branches should also align with the remote root icon and label columns',
  );
  const branchDrawer = document.querySelector<HTMLElement>('.compact-branches-drawer')!;
  const branchListHeight = branchDrawer.getBoundingClientRect().height;
  const branchWindowHeight = winMock2.getSize().height;
  await clickElement(fixBranchItem);
  await tick();
  const branchActionsHeight = branchDrawer.getBoundingClientRect().height;
  assert(Math.abs(branchActionsHeight - branchListHeight) < 1 && winMock2.getSize().height === branchWindowHeight,
    `Opening a branch action list must keep the Compact frame and drawer height (${branchListHeight} → ${branchActionsHeight})`);
  assert(document.querySelector('.compact-branch')?.textContent !== 'fix/npe', 'Opening a branch action list must not switch worktrees');
  await clickElement(document.querySelector<HTMLButtonElement>('.branch-inline-actions [data-branch-action="open-worktree"]')!);
  await tick();
  assert(
    !document.querySelector('.compact-drawer')
      && (document.querySelector('.compact-branch')?.textContent ?? '') === 'fix/npe'
      && winMock2.getSize().height <= 94,
    'Selecting a branch/worktree in Compact Branches Drawer must switch context and auto-collapse back to ~86px',
  );
  // Switch back to feat/pay via Compact Branches Drawer:
  await clickElement(document.querySelector<HTMLButtonElement>('.compact-branch-button')!);
  await tick();
  assert(document.querySelector('.compact-branches-drawer [data-branch-group="local"] .branch-menu-name')?.textContent === 'fix/npe',
    'Compact branch drawer must move a recently visited branch ahead of unused branches');
  const payBranchItem = [...document.querySelectorAll<HTMLButtonElement>('.compact-branches-drawer [data-branch-group="local"] .branch-item')]
    .find((item) => item.textContent?.includes('feat/pay'))!;
  await clickElement(payBranchItem);
  await clickElement(document.querySelector<HTMLButtonElement>('.branch-inline-actions [data-branch-action="open-worktree"]')!);
  await tick();
  assert((document.querySelector('.compact-branch')?.textContent ?? '') === 'feat/pay', 'Did not switch back to feat/pay');

  // 1c. Sync Status Drawer in Row 1: explains both counts and auto-collapses on Pull:
  await clickElement(document.querySelector<HTMLButtonElement>('.compact-remote-button')!);
  await tick();
  assert(
    !!document.querySelector('.compact-remote-drawer')
      && text().includes('Remote Branch')
      && text().includes('upstream/feat/pay')
      && text().includes('2 commits to push · 1 remote commit to pull')
      && winMock2.getSize().height > 120
      && winMock2.getSize().height <= 280
      && winMock2.getPos().x === 210
      && winMock2.getPos().y === 145,
    `Opening Remote Drawer in Compact Mode must show tracked remote details and Pull & Rebase (size=${JSON.stringify(winMock2.getSize())})`,
  );
  await click('Pull & Rebase');
  await tick();
  assert(
    !document.querySelector('.compact-drawer')
      && compactCommands.some((command) => command.kind === 'runRecovery' && command.action.kind === 'pullRebase' && command.target.worktreeId === 'pay-tree')
      && winMock2.getSize().height <= 94,
    'Clicking Pull & Rebase in Compact Remote Drawer must trigger pull command and auto-collapse back to ~86px',
  );

  // 2. Tri-state Select All + Files Checklist Drawer in Row 2:
  const compactSelectAll = () => document.querySelector<HTMLElement>('.compact-selection-group > .file-checkbox')!;
  assert(checkboxState(compactSelectAll()) === 'mixed', 'Compact Row 2 Select All must reflect indeterminate 4/5 state');
  await clickElement(document.querySelector<HTMLButtonElement>('.compact-files-trigger')!);
  await tick();
  assert(
    !!document.querySelector('.compact-files-drawer')
      && winMock2.getSize().height > 160
      && winMock2.getSize().height <= 280
      && winMock2.getPos().x === 210
      && winMock2.getPos().y === 145,
    `Opening Files Drawer in Compact Mode must grow height up to ~240px while keeping top-left anchored (size=${JSON.stringify(winMock2.getSize())})`,
  );
  const compactLockBox = document.querySelector<HTMLElement>('.compact-files-drawer [role="checkbox"][aria-label="Select pnpm-lock.yaml"]')!;
  assert(checkboxState(compactLockBox) === 'false', 'Unchecked lockfile in fixture should appear unchecked in Compact Files Drawer');
  await act(async () => { compactLockBox.click(); });
  await tick();
  assert(
    checkboxState(compactSelectAll()) === 'true' && text().includes('Selected 5/5'),
    'Checking pnpm-lock.yaml inside Compact Files Drawer must update selection to 5/5',
  );
  // Toggle Row 2 Select All to clear -> disables C-Push, then click again to select all 5/5:
  await act(async () => { compactSelectAll().click(); });
  await tick();
  assert(
    checkboxState(compactSelectAll()) === 'false'
      && text().includes('Selected 0/5')
      && document.querySelector<HTMLButtonElement>('.compact-bottom button.primary')?.disabled === true,
    'Deselecting all in Compact Mode must show Selected 0/5 and disable C-Push',
  );
  await act(async () => { compactSelectAll().click(); });
  await tick();
  assert(checkboxState(compactSelectAll()) === 'true' && text().includes('Selected 5/5'), 'Re-checking Select All in Compact Mode must select all normal files');
  // Press Escape to close Files Drawer -> shrinks back to ~86px:
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await tick();
  assert(!document.querySelector('.compact-files-drawer') && winMock2.getSize().height <= 94, 'Escape must close Compact Files Drawer and shrink back to ~86px');

  // Incoming question / pushFailed / conflict in Compact Mode NEVER auto-expands window, updates Row 2 status, and triggers background notification:
  const activeTarget = targetOf({
    ...modeState.worktrees[0],
    selectedIds: ['order', 'pay', 'retry', 'release', 'lock'],
    scopeVersion: 'scope-1#order,pay,retry,release,lock',
  });
  await act(async () => {
    compactSub.receive?.({
      type: 'message',
      target: activeTarget,
      sessionStatus: 'needsDecision',
      message: releaseQuestion(),
    });
  });
  await tick();
  assert(
    !!document.querySelector('.compact-bar')
      && text().includes('Needs decision \u25b8')
      && winMock2.notifications.length === 1
      && winMock2.notifications[0].title.includes('Decision Needed'),
    'Incoming question in Compact Mode must update Row 2 status & notify without auto-expanding',
  );

  // Plain Expand button preserves pinned=true, top-left (210, 145), and prompt text:
  await click('Expand Workbench');
  await tick();
  const fullPromptAfterExpand = document.querySelector<HTMLTextAreaElement>('.prompt-textarea')!;
  assert(
    !document.querySelector('.compact-bar')
      && winMock2.getPinned() === true
      && winMock2.getPos().x === 210
      && winMock2.getPos().y === 145
      && winMock2.getSize().height === 700
      && !!document.querySelector('[aria-label="Collapse to Compact Mode"]')
      && fullPromptAfterExpand.value.includes('split release notes'),
    'Expanding from Compact Mode must preserve pinned state, top-left position, and worktree prompt text',
  );

  // Unpin in Full Mode only unpins and stays in Full Mode; Collapse while unpinned enters unpinned Compact Mode:
  await click('Unpin Window');
  await tick();
  assert(!winMock2.getPinned() && !document.querySelector('.compact-bar'), 'Unpin in full mode should stay in full mode');
  await click('Collapse to Compact Mode');
  await tick();
  assert(
    !!document.querySelector('.compact-bar')
      && !winMock2.getPinned()
      && winMock2.getSize().height <= 94,
    'Collapse while unpinned must enter unpinned Compact Mode without forcing pin',
  );

  // Pin & Unpin while in Compact Mode only toggle pin without exiting Compact Mode:
  await click('Pin Window');
  await tick();
  assert(!!document.querySelector('.compact-bar') && winMock2.getPinned(), 'Pin in Compact Mode must stay in Compact Mode');
  await click('Unpin Window');
  await tick();
  assert(
    !!document.querySelector('.compact-bar') && !winMock2.getPinned()
      && button('Pin Window').matches('[data-slot="toggle"][aria-pressed="false"]'),
    'Unpin in Compact Mode must update the toggle while keeping the compact window',
  );

  // Path 1 (Compact -> Settings -> Compact): standalone Settings expands without EVER mounting .workbench-content / .changes-panel / .lower-workspace / .action-footer, and restores exact pre-settings compact size & position even if Settings was dragged:
  await act(async () => {
    winMock2.dragTo(260, 640);
    winMock2.resizeTo(460, 88);
  });
  await tick();
  const observedWorkbenchFlashes: string[] = [];
  const recordFlashIfPresent = (stage: string) => {
    if (document.querySelector('.workbench-content, .changes-panel, .lower-workspace, .action-footer')) {
      observedWorkbenchFlashes.push(stage);
    }
  };
  const flashObserver = new MutationObserver(() => recordFlashIfPresent('mutation'));
  flashObserver.observe(document.body, { childList: true, subtree: true });
  try {
    const releaseOpenSettings = winMock2.pauseNextApply();
    await click('Settings');
    await tick();
    // Mid-open (native resize still in flight): Settings is already mounted standalone, Close Settings is disabled until resize finishes, NO full workbench in DOM!
    recordFlashIfPresent('mid-open');
    assert(
      document.querySelector('main')?.getAttribute('data-surface') === 'standaloneSettings'
        && document.querySelector('main')?.getAttribute('data-window-transition') === 'resizing'
        && !document.querySelector('.compact-bar')
        && !document.querySelector('.workbench-content')
        && !!document.querySelector('button[aria-label="Close Settings"]:disabled'),
      'Opening Settings from Compact Mode must render standalone Settings immediately (with close guarded during resize) without mounting full workbench',
    );
    await act(async () => { releaseOpenSettings(); });
    await tick();
    recordFlashIfPresent('opened');
    assert(
      !document.querySelector('.compact-bar')
        && !document.querySelector('.workbench-content')
        && document.querySelector('main')?.getAttribute('data-window-transition') === 'idle'
        && !winMock2.getPinned()
        && winMock2.getSize().height === 700
        && !!document.querySelector('button[aria-label="Close Settings"]:not(:disabled)'),
      'Clicking Settings in Compact Mode must expand to Full Size and show standalone Settings while preserving pin state',
    );

    // Drag the Settings window elsewhere; closing must still restore the exact pre-settings compact position (260, 640) and size (460x88):
    await act(async () => {
      winMock2.dragTo(620, 90);
    });
    await tick();

    const releaseCloseSettings = winMock2.pauseNextApply();
    await click('Close Settings');
    await tick();
    // Mid-close (native shrink still in flight): standalone Settings stays mounted, NO full workbench flash!
    recordFlashIfPresent('mid-close');
    assert(
      document.querySelector('main')?.getAttribute('data-surface') === 'standaloneSettings'
        && !!document.querySelector('[aria-label="Close Settings"]')
        && !document.querySelector('.workbench-content')
        && !document.querySelector('.compact-bar'),
      'Closing Settings opened from Compact Mode must keep Settings visible during resize and never flash full workbench',
    );
    await act(async () => { releaseCloseSettings(); });
    await tick();
    recordFlashIfPresent('closed');
    assert(
      observedWorkbenchFlashes.length === 0
        && document.querySelector('main')?.getAttribute('data-surface') === 'compact'
        && !document.querySelector('.overlay')
        && !!document.querySelector('.compact-bar')
        && !winMock2.getPinned()
        && winMock2.getPos().x === 260
        && winMock2.getPos().y === 640
        && winMock2.getSize().width === 460
        && winMock2.getSize().height <= 94,
      `Closing Settings opened from Compact Mode must restore pre-settings compact size/position with zero workbench flashes (flashes=${JSON.stringify(observedWorkbenchFlashes)}, pos=${JSON.stringify(winMock2.getPos())}, size=${JSON.stringify(winMock2.getSize())})`,
    );
  } finally {
    flashObserver.disconnect();
  }

  // Path 3 + Path 2 (Compact -> Full Workbench -> Settings -> Full Workbench -> Compact):
  // Expanding to Full Workbench preserves repo, branch, selected files, and typed prompt;
  // Opening/Closing Settings from Full Workbench keeps current window size & position completely untouched:
  await click('Expand Workbench');
  await tick();
  await act(async () => {
    winMock2.dragTo(310, 120);
    winMock2.resizeTo(480, 620);
  });
  await tick();
  const applyCountBeforeFullSettings = winMock2.history.length;
  assert(
    document.querySelector('main')?.getAttribute('data-surface') === 'workbench'
      && (document.querySelector('.repository-button')?.textContent ?? '').includes('my-order-service')
      && (document.querySelector('.branch-anchor > button')?.textContent ?? '').includes('feat/pay')
      && document.querySelector<HTMLTextAreaElement>('.prompt-textarea')?.value.includes('split release notes'),
    'Compact -> Full Workbench must preserve active repository, branch, and typed prompt',
  );
  await click('Settings');
  await tick();
  assert(
    winMock2.history.length === applyCountBeforeFullSettings
      && document.querySelector('main')?.getAttribute('data-surface') === 'workbench'
      && !!document.querySelector('.workbench-content')
      && !!document.querySelector('[aria-label="Close Settings"]')
      && winMock2.getPos().x === 310
      && winMock2.getPos().y === 120
      && winMock2.getSize().width === 480
      && winMock2.getSize().height === 620,
    'Opening Settings from Full Workbench must keep window size/position unchanged and overlay on workbench',
  );
  await click('Close Settings');
  await tick();
  assert(
    winMock2.history.length === applyCountBeforeFullSettings
      && !document.querySelector('.overlay')
      && !!document.querySelector('.workbench-content')
      && winMock2.getPos().x === 310
      && winMock2.getPos().y === 120
      && winMock2.getSize().width === 480
      && winMock2.getSize().height === 620
      && document.querySelector<HTMLTextAreaElement>('.prompt-textarea')?.value.includes('split release notes'),
    'Closing Settings opened from Full Workbench must return directly to workbench with unchanged size, position, and prompt',
  );
  await click('Collapse to Compact Mode');
  await tick();
  assert(
    !!document.querySelector('.compact-bar')
      && (document.querySelector('.compact-repo')?.textContent ?? '').includes('my-order-service')
      && (document.querySelector('.compact-branch')?.textContent ?? '') === 'feat/pay',
    'Collapsing back to Compact Mode must preserve active repository and branch',
  );

  // Row 2 click-to-expand jump targets:
  // (a) Both push-failure entry points open the Message Sheet without retrying the push.
  const jumpWin = createControlledWindow();
  const pushFailedCompact = fixture('push-failed');
  pushFailedCompact.worktrees[0].dockExpanded = false;
  pushFailedCompact.windowPrefs = { ...pushFailedCompact.windowPrefs, pinned: true, compactMode: true };
  const compactPushCommands: WorkbenchCommand[] = [];
  const compactPushBackend = {
    ...disconnectedBackend,
    async execute(command: WorkbenchCommand) {
      compactPushCommands.push(command);
      return disconnectedBackend.execute(command);
    },
  };
  for (const selector of ['[data-expand-target="dock"]', '.compact-bottom .action-split-main']) {
    await mount(pushFailedCompact, compactPushBackend, jumpWin.controller);
    assert(
      document.querySelector('[data-expand-target="dock"]')?.textContent?.trim() === 'Push failed \u25b8'
        && button('View Push Failure').closest('.compact-bottom'),
      'Compact mode must label its push-failure links as viewing status, not retrying',
    );
    await clickElement(document.querySelector<HTMLButtonElement>(selector)!);
    await tick();
    assert(
      !document.querySelector('.compact-bar') && !!document.querySelector('.message-expanded')
        && button('Retry Push').closest('.message-expanded') && compactPushCommands.length === 0,
      'Viewing push failure should open the recovery options without dispatching a command',
    );
  }

  // (b) Zero-model Compact Mode -> primary button shows "Configure Model", clicking expands & opens AddModelForm:
  const zeroModelCompact = fixture('no-model');
  zeroModelCompact.windowPrefs = { ...zeroModelCompact.windowPrefs, pinned: true, compactMode: true };
  await mount(zeroModelCompact, disconnectedBackend, jumpWin.controller);
  const compactPrimaryBtn = document.querySelector<HTMLButtonElement>('.compact-bottom button.primary')!;
  const compactPrimaryLabel = compactPrimaryBtn.querySelector<HTMLElement>('.truncate')!;
  assert(compactPrimaryLabel.textContent === 'Configure Model' && compactPrimaryLabel.scrollWidth <= compactPrimaryLabel.clientWidth
    && document.querySelector('.compact-files-trigger')?.textContent === 'Selected 4/5' && !text().includes('No model'),
  'Zero-model Compact Mode must show the full Configure Model label without a redundant selection suffix');
  await clickElement(compactPrimaryBtn);
  await tick();
  assert(!document.querySelector('.compact-bar') && !!document.querySelector('.model-form'), 'Clicking Configure Model in Compact Mode must expand and open AddModelForm');

  // (c) Blocking states in Compact Mode (Detached HEAD & Read Error) disable C-Push and explain reason in Row 2:
  const detachedCompact = fixture('compact');
  detachedCompact.worktrees[0].detached = true;
  await mount(detachedCompact, disconnectedBackend, jumpWin.controller);
  assert(
    text().includes('Detached HEAD \u25b8')
      && document.querySelector<HTMLButtonElement>('.compact-bottom button.primary')?.disabled === true,
    'Detached HEAD in Compact Mode must explain reason in Row 2 and disable C-Push',
  );

  const merging = fixture('compact');
  merging.worktrees[0].mergeInProgress = true;
  merging.worktrees[0].files[1].status = 'U';
  const mergeCalls: WorkbenchCommand[] = [];
  await mount(merging, {
    ...disconnectedBackend,
    async pickWorktreeParent() { return null; },
    async execute(command) { mergeCalls.push(command); },
  }, jumpWin.controller);
  const mergeLink = document.querySelector<HTMLButtonElement>('.compact-status-danger[data-expand-target="mergeStatus"]');
  assert(mergeLink?.textContent === `${getMessages('en').localGit.mergePaused} ▸` && !document.querySelector('.compact-files-trigger')
    && button('C-Push').disabled && jumpWin.getSize().height <= 94, 'A paused merge must replace file selection without expanding the window');
  await clickElement(mergeLink);
  assert(!document.querySelector('.compact-bar') && !mergeCalls.length
    && document.querySelector('[data-local-git-form="mergeStatus"] .local-git-conflicts button[title="src/api/pay.ts"]'),
  'The paused merge link must open Merge Status for this worktree without issuing a command');

  const quota = fixture('compact');
  quota.repositorySettings.orders.runCommands = [{ id: 'dev', label: 'Development', command: 'pnpm dev' }];
  await mount(quota, {
    ...disconnectedBackend,
    async execute(command) {
      if (command.kind === 'startAction') throw new DesktopCommandError({ code: 'modelRateLimited', category: 'model', message: 'Model quota exceeded.' });
      return disconnectedBackend.execute(command);
    },
  }, jumpWin.controller);
  await click('C-Push');
  const settings = button(getMessages('en').workbench.openModelSettingsAction);
  assert(settings.closest('.compact-notice-status') && settings.querySelector('.icon')?.getBoundingClientRect().width
    && settings.getBoundingClientRect().width === 28 && settings.getBoundingClientRect().right < document.querySelector('.compact-bottom-right')!.getBoundingClientRect().left,
  'In a narrow status column Model Settings must shrink to an accessible, separate icon button');
  await clickElement(settings);
  await harness.waitUntil(() => !!document.activeElement?.closest('.overlay')
    && document.querySelector('main')?.getAttribute('data-window-transition') === 'idle', 'standalone settings receives focus');
  assert(document.querySelector('#settings-tab-models[aria-selected="true"]') && document.querySelector('#settings-models-section'),
    'The compact notice shortcut must still open Model Settings after initial focus');

  // (d) Compact Mode status notices and explicit details with real animations enabled:
  setInstantMotion(false);
  try {
    const compactBranchError = 'Cannot switch branch while uncommitted changes conflict with target branch.';
    const noticeWin = createControlledWindow({ x: 180, y: 120 }, { width: 400, height: 86 });
    const noticeCompact = { ...fixture('compact'), theme: 'light' as const, liquidGlass: true };
    noticeCompact.worktrees[0].branchToken = 'branch-token-notice';
    noticeCompact.repositories[0].branches = [
      ...noticeCompact.repositories[0].branches,
      ...Array.from({ length: 12 }, (_, idx) => ({ name: `feat/branch-${idx + 1}` })),
    ];
    await mount(
      noticeCompact,
      {
        ...disconnectedBackend,
        async execute(command) {
          if (command.kind === 'runRecovery' && command.action.kind === 'pullRebase') {
            return {
              protocolVersion: 2,
              kind: 'action',
              requestId: command.requestId,
              session: {
                runId: 'pull-compact-1',
                repositoryId: command.target.repositoryId,
                worktreeId: command.target.worktreeId,
                sessionId: command.target.sessionId,
                actionId: 'builtin:pull-rebase',
                actionLabel: 'Pull & Rebase',
                profile: 'pullRebase',
                frozenScopeVersion: command.target.scopeVersion,
                modelId: command.modelId ?? '',
                frozenFileIds: [],
                committedFileIds: [],
                skippedFileIds: [],
                status: 'idle',
                summary: '',
                message: null,
                timeline: [],
                qaLog: [],
                commits: [],
                links: [],
                canRetryRemaining: false,
                autoCollapse: true,
              },
            };
          }
          if (command.kind === 'switchBranch') {
            throw new Error(compactBranchError);
          }
          return disconnectedBackend.execute(command);
        },
      },
      noticeWin.controller,
    );
    await tick();

    // 1. A successful pull uses the existing status row without growing the window:
    await clickElement(document.querySelector<HTMLButtonElement>('.compact-remote-button')!);
    await tick();
    await click('Pull & Rebase');
    await tick();
    const compactBarEl = () => document.querySelector<HTMLElement>('.compact-bar')!;
    const compactBottomEl = () => document.querySelector<HTMLElement>('.compact-bottom')!;
    assert(
      compactBottomEl().querySelector('.compact-notice-status')?.textContent?.includes('Pull & rebase complete')
        && noticeWin.getSize().height <= 94
        && compactBottomEl().getBoundingClientRect().bottom <= noticeWin.getSize().height + 1,
      'A pull receipt should appear in the compact status row without resizing the window',
    );

    // 2. Opening and closing Settings while a receipt is visible preserves the collapsed height:
    await click('Settings');
    await tick();
    await click('Close Settings');
    await tick();
    assert(noticeWin.getSize().height <= 94, 'Returning from Settings should restore the collapsed height');

    // 3. A branch-switch failure keeps the branch drawer open; only an explicit click opens notice details:
    await clickElement(document.querySelector<HTMLButtonElement>('.compact-branch-button')!);
    await tick();
    const failingBranchBtn = [...document.querySelectorAll<HTMLButtonElement>('.compact-branches-drawer [data-branch-group="local"] .branch-item')]
      .find((item) => item.textContent?.includes('feat/branch-1'))!;
    await clickElement(failingBranchBtn);
    await clickElement(document.querySelector<HTMLButtonElement>('.branch-inline-actions [data-branch-action="checkout"]')!);
    await tick();
    const warning = compactBottomEl().querySelector<HTMLElement>('.compact-notice-status.operation-notice-warning');
    const detailsTrigger = warning?.querySelector<HTMLButtonElement>('.compact-notice-trigger');
    assert(
      Boolean(document.querySelector('.compact-branches-drawer'))
        && detailsTrigger?.textContent?.includes('Branch switch did not complete')
        && !document.querySelector('.compact-notice-details')
        && compactBarEl().scrollHeight <= 280
        && noticeWin.getSize().height >= Math.ceil(compactBarEl().scrollHeight)
        && compactBottomEl().getBoundingClientRect().bottom <= noticeWin.getSize().height + 1,
      'A blocked branch switch should retain the branch drawer and show a short warning in the existing status row',
    );
    assert(warning && detailsTrigger
      && getComputedStyle(warning).backgroundColor === 'rgba(0, 0, 0, 0)'
      && getComputedStyle(detailsTrigger).backgroundColor !== 'rgba(0, 0, 0, 0)'
      && getComputedStyle(detailsTrigger).borderRadius !== '0px',
    'The compact warning tint should belong to the rounded details button, not its whole column');
    await clickElement(detailsTrigger);
    const details = document.querySelector('.compact-notice-details');
    assert(
      details?.textContent?.includes(compactBranchError)
        && !document.querySelector('.compact-branches-drawer')
        && details.getBoundingClientRect().bottom <= noticeWin.getSize().height + 1,
      'Opening notice details must show the full reason in a single drawer within the compact window',
    );
    await click('Dismiss notice');
    assert(!document.querySelector('.compact-notice-status') && noticeWin.getSize().height <= 94, 'Dismissing compact error details must restore the normal status row and height');

    // 4. Long error message inside CompactRemoteDrawer must scroll inside max-height without overflowing into Row 2:
    const longRemoteErr = fixture('compact');
    longRemoteErr.worktrees[0].remote = {
      kind: 'error',
      reason: 'fatal: unable to access remote repository: '.repeat(24),
    };
    const remoteErrWin = createControlledWindow({ x: 180, y: 120 }, { width: 400, height: 86 });
    await mount(longRemoteErr, disconnectedBackend, remoteErrWin.controller);
    await tick();
    await clickElement(document.querySelector<HTMLButtonElement>('.compact-remote-button')!);
    await tick();
    const remoteDrawerEl = document.querySelector<HTMLElement>('.compact-remote-drawer')!;
    const remoteBarEl = document.querySelector<HTMLElement>('.compact-bar')!;
    const remoteBottomEl = document.querySelector<HTMLElement>('.compact-bottom')!;
    assert(
      getComputedStyle(remoteDrawerEl).overflowY === 'auto'
        && remoteDrawerEl.textContent?.includes('Cannot confirm sync status')
        && remoteBarEl.scrollHeight <= 280
        && remoteErrWin.getSize().height >= Math.ceil(remoteBarEl.scrollHeight)
        && remoteBottomEl.getBoundingClientRect().bottom <= remoteErrWin.getSize().height + 1,
      `CompactRemoteDrawer with long error must scroll cleanly without pushing Row 2 off-screen (overflowY=${getComputedStyle(remoteDrawerEl).overflowY}, scrollH=${remoteBarEl.scrollHeight}, winH=${remoteErrWin.getSize().height})`,
    );
  } finally {
    setInstantMotion(true);
  }
  checks.push('Pinned Compact Mode: browser-preview boundary, 2-row ~86px layout, project & file drawers, ▸ jump targets, non-auto-expand, inline notices with explicit details, drawer height cap, and background notifications');
}
