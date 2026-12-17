import { act } from 'react';
import type { Branch } from '../../../../../shared/generated';
import type { LocalGitReply, LocalGitRequest } from '../../../../../shared/local-git-protocol';
import { getMessages } from '../../../../i18n';
import { disconnectedBackend, type WorkbenchBackend } from '../backend';
import { fixture } from '../fixtures';
import { repositorySnapshot } from '../repository-fixture';
import { assert, button, clickElement, createControlledWindow, pressKey, type, type BrowserCheckHarness } from './harness';

export async function runLocalGitManagementChecks({ mount, waitUntil, checks, nextReadSequence }: BrowserCheckHarness) {
  const { localGit: copy, common, dock } = getMessages('en');
  const root = document.getElementById('root')!;
  const calls: LocalGitRequest[] = [];
  const pickOwners: string[] = [];
  const stateFor = (mode: 'typing' | 'compact') => {
    const state = fixture(mode);
    state.activeWorktreeId = 'pay-tree';
    const repo = state.repositories.find((repo) => repo.id === 'orders')!;
    for (const [index, branch] of repo.branches.entries()) branch.head = `${(index + 1).toString(16)}`.repeat(40);
    repo.gitMetadataId = 'checkout-main-tree';
    repo.remotes = ['upstream', 'empty-remote'];
    repo.remoteBranches = repo.remoteBranches?.map((branch) => ({ ...branch, head: 'a'.repeat(40) }));
    repo.branches.find((branch) => branch.name === 'feat/pay')!.upstream = 'upstream/feat/pay';
    for (const tree of state.worktrees.filter((tree) => tree.repositoryId === repo.id)) {
      tree.gitMetadataId = `checkout-${tree.worktreeId}`;
      tree.branchToken = `token-${tree.worktreeId}`;
      tree.head = repo.branches.find((branch) => branch.name === tree.branch)?.head;
      tree.canRemove = tree.worktreeId !== 'main-tree';
      tree.files = [];
    }
    return state;
  };
  let rejectNext = false;
  let fetchGate: Promise<void> | undefined;
  async function checkFetchProgress(trigger: HTMLButtonElement, start: () => Promise<void>) {
    const cloud = trigger.querySelector('path')?.getAttribute('d');
    let release!: () => void;
    fetchGate = new Promise<void>((resolve) => { release = resolve; });
    await start();
    const spinner = trigger.querySelector('[data-slot="spinner"]');
    assert(trigger.isConnected && trigger.disabled && trigger.getAttribute('aria-busy') === 'true'
      && spinner && spinner.querySelector('path')?.getAttribute('d') !== cloud && getComputedStyle(spinner).animationName !== 'none',
      'Fetch keeps the picker open and replaces the cloud with a disabled, animated loading icon');
    await act(async () => { release(); });
    fetchGate = undefined;
    assert(trigger.isConnected && !trigger.disabled && trigger.getAttribute('aria-busy') !== 'true'
      && !trigger.querySelector('[data-slot="spinner"]') && cloud && trigger.querySelector('path')?.getAttribute('d') === cloud,
      'Finishing Fetch restores the cloud in the same picker');
  }
  let pauseNextMerge = false;
  let state = stateFor('typing');
  let gitState = currentSnapshot();
  function currentSnapshot() {
    const repo = state.repositories.find((repo) => repo.id === 'orders')!;
    const snapshot = repositorySnapshot(nextReadSequence());
    snapshot.repository = { ...snapshot.repository, ...repo, branches: repo.branches.map((branch) => ({ ...branch })), remoteBranches: repo.remoteBranches ?? [] };
    snapshot.worktrees = state.worktrees.filter((tree) => tree.repositoryId === repo.id).map((tree) => ({
      ...snapshot.worktrees[0], ...tree, head: tree.head ?? null, detached: !!tree.detached, readError: null,
      statusVersion: 'clean', branchToken: tree.branchToken ?? null, files: [], submoduleChanges: [],
      remote: tree.remote.kind === 'tracked' ? { ...tree.remote, localOnly: true } : tree.remote,
    }));
    return snapshot;
  }
  const backend: WorkbenchBackend = {
    ...disconnectedBackend,
    async pickWorktreeParent(request) {
      pickOwners.push(request.target.worktreeId);
      return { id: 'native-selection', path: '/test-only' };
    },
    async openRepositoryInFinder() {},
    async execute(command) {
      if (command.kind === 'refresh') return { protocolVersion: 1, requestId: command.requestId, target: command.target,
        snapshot: { ...gitState, readSequence: nextReadSequence(), activeWorktreeId: command.target.worktreeId } };
      if (command.kind !== 'localGit') return disconnectedBackend.execute(command);
      const { kind: _kind, ...request } = command;
      calls.push(request);
      if (command.operation.kind === 'fetchRemote' && fetchGate) await fetchGate;
      if (rejectNext) {
        rejectNext = false;
        throw new Error(command.operation.kind === 'fetchRemote' ? 'Cannot connect to remote.' : 'The worktree contains ignored files.\n\nBlocking paths:\n.env.local');
      }
      const snapshot = structuredClone(gitState);
      snapshot.readSequence = nextReadSequence();
      snapshot.activeWorktreeId = request.target.worktreeId;
      const operation = request.operation;
      const removed = operation.kind === 'removeWorktree' ? operation.worktreeId : undefined;
      if (removed) {
        snapshot.worktrees = snapshot.worktrees.filter((tree) => tree.worktreeId !== removed);
        snapshot.repository.branches = snapshot.repository.branches.map(({ worktreeId, ...branch }): Branch => worktreeId === removed ? branch : { ...branch, worktreeId });
        if (snapshot.activeWorktreeId === removed) snapshot.activeWorktreeId = 'pay-tree';
      }
      let outcome: LocalGitReply['outcome'] = 'completed';
      if (operation.kind === 'createWorktree') {
        const name = operation.branch.kind === 'new' ? operation.branch.name : operation.branch.tip.name;
        snapshot.repository.branches = [...snapshot.repository.branches.filter((branch) => branch.name !== name), { name, head: 'a'.repeat(40), worktreeId: 'new-tree' }];
        snapshot.worktrees.push({ ...snapshot.worktrees[0], worktreeId: 'new-tree', label: operation.folder,
          path: `/test-only/${operation.folder}`, branch: name, head: 'a'.repeat(40), gitMetadataId: 'checkout-new-tree', branchToken: 'token-new-tree', canRemove: true });
        snapshot.activeWorktreeId = 'new-tree';
      }
      const landed = snapshot.worktrees.find((tree) => tree.worktreeId === snapshot.activeWorktreeId)!;
      if (operation.kind === 'createBranch') {
        snapshot.repository.branches.push({ name: operation.name, head: 'a'.repeat(40) });
        if (operation.checkout) { landed.branch = operation.name; landed.branchToken = 'new-branch-token'; }
      }
      if (operation.kind === 'mergeBranch' || operation.kind === 'mergeRemoteBranch') {
        outcome = pauseNextMerge ? 'mergePending' : 'merged';
        if (pauseNextMerge) {
          pauseNextMerge = false;
          landed.mergeInProgress = true;
          landed.files = [{ ...repositorySnapshot().worktrees[0].files[0], path: 'conflict.ts', status: 'U', gitStatus: 'UU' }];
          landed.pendingMerge = { id: request.requestId, source: operation.source.name, canContinue: false, canAbort: true };
          landed.branchToken = 'conflict-token';
        }
      }
      if (operation.kind === 'abortMerge') { landed.files = []; landed.mergeInProgress = undefined; landed.pendingMerge = undefined; }
      gitState = snapshot;
      return { protocolVersion: 1, kind: 'localGit', requestId: request.requestId, target: request.target,
        snapshot, outcome, removedWorktreeId: removed } satisfies LocalGitReply;
    },
  };
  const openBranches = async (compact = false) => {
    const trigger = document.querySelector<HTMLButtonElement>(compact ? '.compact-branch-button' : '.branch-anchor > button')!;
    await clickElement(trigger);
    await waitUntil(() => trigger.getAttribute('aria-expanded') === 'true', 'branch picker opens');
    return trigger;
  };
  const localRow = (name: string) => document.querySelector<HTMLButtonElement>(`[data-branch-group="local"] .branch-item[title="${name}"]`)!;
  const operation = (name: string) => document.querySelector<HTMLButtonElement>(`.branch-action-menu[data-open] [data-branch-action="${name}"], .branch-inline-actions [data-branch-action="${name}"]`)!;
  const form = () => document.querySelector<HTMLFormElement>('[data-local-git-form]');
  const confirm = () => document.querySelector<HTMLButtonElement>('[data-slot="message-dock-actions"] [data-local-git-confirm]')!;
  const expectDock = async (kind: string) => {
    await waitUntil(() => form()?.dataset.localGitForm === kind && !!form()?.closest('.lower-workspace .d2-sheet'), `local Git ${kind} opens in the lower Message Dock`)
      .catch(() => { throw new Error(`Missing ${kind} sheet; form=${form()?.dataset.localGitForm}, text=${document.querySelector('.lower-workspace')?.textContent?.slice(0, 500)}, calls=${calls.map((call) => call.operation.kind).join(',')}`); });
    assert(!document.querySelector('.branch-picker-viewport [data-local-git-form]'), 'The branch picker does not host user interaction forms');
  };
  const worktreeMenu = async (name: string, rightClick: boolean) => {
    const group = [...document.querySelectorAll<HTMLButtonElement>('.branch-menu .branch-group-toggle')].find((item) => item.textContent?.includes('Worktrees'))!;
    if (group.getAttribute('aria-expanded') !== 'true') await clickElement(group);
    const row = [...document.querySelectorAll<HTMLButtonElement>('.branch-worktree-button')].find((item) => item.textContent?.includes(name))!;
    if (rightClick) {
      const rect = row.getBoundingClientRect();
      await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 12, clientY: rect.top + 6 })); });
    } else await clickElement(row.parentElement!.querySelector<HTMLButtonElement>('.repository-row-more')!);
    const menu = document.querySelector('.repository-row-actions[data-open]')!;
    const remove = [...menu.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.includes('Remove Worktree'))!;
    assert(!remove.disabled && menu.textContent?.includes('Copy Path'), 'Removal explains eligibility in the Dock instead of greying out the entry');
    await clickElement(remove);
    await expectDock('removeWorktree');
  };

  await mount({ ...state, liquidGlass: true }, backend);
  const trigger = await openBranches();
  const invoice = localRow('feat/invoice');
  await act(async () => { invoice.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })); });
  assert(!operation('merge'), 'Local branches do not use a right-click action menu');
  await clickElement(invoice);
  assert(calls.length === 0 && trigger.textContent?.includes('feat/pay') && operation('checkout')?.textContent === 'Checkout',
    'Clicking a local branch should show Checkout without changing the branch');
  await clickElement(operation('merge'));
  await expectDock('mergeBranch');
  assert(form()?.textContent?.includes('feat/invoice → feat/pay') && form()?.textContent?.includes(state.worktrees[0].path)
    && calls.length === 0 && confirm().form === form(), 'Confirm the exact local merge direction and directory before writing');
  pauseNextMerge = true;
  const mergeConfirm = confirm();
  await act(async () => { mergeConfirm.click(); mergeConfirm.click(); });
  const merge = calls[0];
  assert((calls.length as number) === 1 && merge.operation.kind === 'mergeBranch' && merge.operation.source.name === 'feat/invoice'
    && merge.target.worktreeId === 'pay-tree' && merge.branchToken === 'token-pay-tree' && merge.gitMetadataId === 'checkout-pay-tree',
    'Merge must submit one pinned source and destination, even after two confirmation clicks');
  await expectDock('mergeStatus');
  assert(form()?.textContent?.includes(copy.mergeResolution), 'A paused merge stays in the same Message Dock');
  assert(form()?.querySelector('.local-git-conflicts button[title="conflict.ts"]'), 'Unmerged files must be actionable in Merge Status');
  assert(button(`${copy.abortMerge}…`).classList.contains('danger-action'), 'Mark Abort Merge as destructive before confirmation');
  await clickElement(button(`${copy.abortMerge}…`));
  await expectDock('abortMerge');
  const confirmationStyle = getComputedStyle(confirm().closest('.d2-sheet')!);
  assert(confirm().classList.contains('danger-action') && confirmationStyle.backgroundImage === 'none'
    && confirmationStyle.backgroundColor.startsWith('rgb('), 'Abort confirmation remains solid and destructive on Liquid Glass');
  await clickElement(confirm());
  assert(calls.at(-1)?.operation.kind === 'abortMerge' && !form(), 'Recovery confirmation uses the active merge and clears the Dock only after Git returns');

  state = stateFor('compact');
  state.repositories.find((repo) => repo.id === 'orders')!.remotes = ['upstream'];
  gitState = currentSnapshot();
  const window = createControlledWindow({ x: 180, y: 120 }, { width: 400, height: 86 });
  const previousHeight = root.style.height;
  root.style.height = '480px';
  try {
    await mount(state, backend, window.controller);
    const compact = await openBranches(true);
    const compactFetch = button(copy.fetchUpdates);
    const beforeFetch = calls.length;
    await checkFetchProgress(compactFetch, async () => {
      await act(async () => { compactFetch.click(); compactFetch.click(); });
    });
    const fetched = calls.at(-1)!;
    assert(calls.length === beforeFetch + 1 && fetched.operation.kind === 'fetchRemote' && fetched.operation.remote === 'upstream'
      && fetched.branchToken === 'token-pay-tree' && fetched.gitMetadataId === 'checkout-pay-tree' && !form()
      && document.querySelector('.workbench')?.getAttribute('data-window-size') === 'compact'
      && compact.getAttribute('aria-expanded') === 'true' && document.querySelector('.compact-branches-drawer'),
      'Compact Fetch runs once and keeps the branch drawer open without expanding the window');
    await clickElement(localRow('feat/invoice'));
    const detail = document.querySelector<HTMLElement>('.compact-branches-drawer .branch-inline-actions');
    assert(detail && compact.textContent?.includes('feat/pay') && !document.querySelector('.branch-action-menu'),
      'Compact branch actions occupy a second level in the same drawer');
    await pressKey(detail, 'Escape');
    await clickElement(button(copy.newWorktree));
    await expectDock('newWorktree');
    await waitUntil(() => document.querySelector('.workbench')?.getAttribute('data-window-size') === 'full', 'Compact opens the normal Message Dock');
    assert(form()?.querySelector('[data-slot="select-trigger"]')?.textContent?.trim() === 'feat/pay'
      && form()?.querySelector('[role="checkbox"]')?.getAttribute('aria-checked') === 'true', 'From branch defaults to the current branch; an occupied branch needs a new one');
    assert(form()?.querySelector('.local-git-new-branch > label + [data-help-tip]') && !form()?.querySelector('label [data-help-tip]'),
      'The required-branch HelpTip is separate from the checkbox label');
    type(form()!.querySelector<HTMLInputElement>(`input[aria-label="${copy.branchName}"]`)!, 'feat/parallel');
    await clickElement(form()!.querySelector<HTMLButtonElement>('.local-git-location')!);
    assert(pickOwners[0] === 'pay-tree' && form()?.textContent?.includes('/test-only/feat-parallel'), 'Use the native parent selection and show the final path');
    await clickElement(button(dock.collapseMessage));
    assert(!form(), 'Collapsing the Dock hides the form');
    await clickElement(button(dock.expandMessage(copy.newWorktree.replace(/…$/, ''))));
    await expectDock('newWorktree');
    const newWorktreeForm = form()!;
    assert(newWorktreeForm.textContent?.includes('/test-only/feat-parallel'), 'Reopening the Dock preserves the branch, folder and location');
    const pathPreview = newWorktreeForm.querySelector('.local-git-path')!.getBoundingClientRect();
    const formBounds = newWorktreeForm.getBoundingClientRect();
    assert(pathPreview.top >= formBounds.top - 1 && pathPreview.bottom <= formBounds.bottom + 1,
      `The default worktree form shows the entire destination at the minimum full window height (preview ${pathPreview.bottom}, form ${formBounds.bottom})`);
    assert(confirm().form === newWorktreeForm && confirm().closest('[data-slot="message-dock-actions"]'), 'Create & Open sits in the shared footer');
    await clickElement(confirm());
    const create = calls.at(-1)!;
    assert(create.operation.kind === 'createWorktree' && create.operation.branch.kind === 'new'
      && create.operation.branch.name === 'feat/parallel' && create.operation.parentId === 'native-selection'
      && !('path' in create.operation), 'Worktree form sends a scoped native selection, not an arbitrary path');
    await waitUntil(() => !!document.querySelector('.branch-anchor > button')?.textContent?.includes('feat/parallel'), 'the new worktree opens');
    assert(window.getPos().x === 180 && window.getPos().y === 120, 'Compact management keeps the position of the window');

    await openBranches();
    await worktreeMenu('feat/parallel', false);
    assert(!confirm().disabled && form()?.textContent?.includes('/test-only/feat-parallel'), 'A newly opened worktree can be removed from its own row');
    await clickElement(confirm());
    const removed = calls.at(-1)!;
    assert(removed.operation.kind === 'removeWorktree' && removed.operation.worktreeId === 'new-tree' && removed.target.worktreeId === 'new-tree',
      'Removal binds the new checkout; it does not need to be switched away first');
    await waitUntil(() => !!document.querySelector('.branch-anchor > button')?.textContent?.includes('feat/pay'), 'removing the current worktree returns to a surviving checkout');
    await openBranches();
    assert(localRow('feat/parallel'), 'Removing the directory leaves the local branch in the list');
  } finally { root.style.height = previousHeight; }

  state = stateFor('typing');
  gitState = currentSnapshot();
  await mount(state, backend);
  const full = await openBranches();
  await worktreeMenu('main (primary)', false);
  assert(confirm().disabled && confirm().classList.contains('danger-action') && form()?.querySelector('.form-result.warning')?.textContent?.includes(copy.removalPrimary),
    'A primary worktree explains why it cannot be removed');
  await clickElement(button(common.cancel));
  await openBranches();
  await worktreeMenu('fix/npe', true);
  assert(form()?.textContent?.includes('fix/npe') && form()?.textContent?.includes('/test-only/order-fix')
    && full.textContent?.includes('feat/pay'), 'Right-click does not switch worktree; the Dock shows the directory and the branch that stays');
  rejectNext = true;
  await clickElement(confirm());
  assert(form()?.querySelector('.form-result.danger[role="alert"]')?.textContent?.includes('.env.local') && form()?.querySelector('.form-result .icon'),
    'Show the live removal rejection and the blocked path in the Dock');
  const remove = calls.at(-1)!;
  assert(remove.operation.kind === 'removeWorktree' && remove.operation.worktreeId === 'fix-tree'
    && remove.operation.worktreeToken === 'token-fix-tree' && remove.operation.worktreeMetadataId === 'checkout-fix-tree'
    && remove.target.worktreeId === 'pay-tree', 'Worktree removal binds both the active directory and the clicked directory');
  checks.push('Branch Message Dock: explicit confirmations, native worktree form, conflict recovery, immediate removal of a new worktree and explained blockers');

  state = stateFor('typing');
  state.repositories.find((repo) => repo.id === 'orders')!.remotes = [];
  await mount(state, backend);
  await openBranches();
  assert(button(copy.fetchUpdates).disabled, 'Fetch is disabled without a configured remote');

  state = stateFor('typing');
  state.repositories.find((repo) => repo.id === 'orders')!.remotes = ['upstream'];
  gitState = currentSnapshot();
  await mount(state, backend);
  const beforeRetry = calls.length;
  const singlePicker = await openBranches();
  const singleFetch = button(copy.fetchUpdates);
  const filter = document.querySelector<HTMLInputElement>('.branch-picker-search input')!;
  type(filter, 'invoice');
  rejectNext = true;
  await checkFetchProgress(singleFetch, () => clickElement(singleFetch));
  assert(calls.length === beforeRetry + 1 && !form() && document.querySelector('.action-footer [data-notice-tone="warning"]')
    && singlePicker.getAttribute('aria-expanded') === 'true' && filter.value === 'invoice',
    'A failed Fetch reports the error in the footer and preserves the open picker and its filter');
  await checkFetchProgress(singleFetch, () => clickElement(singleFetch));
  assert(calls.length === beforeRetry + 2 && !form() && singlePicker.getAttribute('aria-expanded') === 'true'
    && filter.value === 'invoice' && localRow('feat/invoice') && !localRow('feat/pay')
    && document.querySelector('.footer-notice-announcement')?.textContent === copy.fetchedRemote('upstream'),
    'Retrying from the same picker reports success without clearing the search');

  state = stateFor('typing');
  gitState = currentSnapshot();
  await mount(state, backend);
  const openRemotes = async () => {
    if (document.querySelector('.branch-anchor > button')?.getAttribute('aria-expanded') !== 'true') await openBranches();
    const group = [...document.querySelectorAll<HTMLButtonElement>('.branch-menu .branch-group-toggle')].find((item) => item.textContent?.includes('Remote Branches'))!;
    if (group.getAttribute('aria-expanded') !== 'true') await clickElement(group);
  };
  const remoteRow = async (name: string) => {
    await openRemotes();
    const folder = document.querySelector<HTMLButtonElement>('.remote-branch-folder[title="feat"]')!;
    if (name.includes('/feat/') && folder.getAttribute('aria-expanded') !== 'true') await clickElement(folder);
    await clickElement(document.querySelector<HTMLButtonElement>(`.remote-branch-leaf[title="${name}"]`)!);
  };
  const beforeRemote = calls.length;
  await openBranches();
  const toolbar = document.querySelector('.branch-picker-toolbar')!;
  const search = toolbar.querySelector<HTMLInputElement>('input[type="search"]')!;
  const fetchButton = button(copy.fetchUpdates);
  const branchShortcut = toolbar.querySelector('[data-branch-shortcut="newBranch"]')!;
  const worktreeShortcut = toolbar.querySelector('[data-branch-shortcut="newWorktree"]')!;
  assert(search && toolbar.contains(fetchButton)
    && search.getBoundingClientRect().right <= fetchButton.getBoundingClientRect().left
    && branchShortcut.getBoundingClientRect().top >= fetchButton.getBoundingClientRect().bottom
    && worktreeShortcut.getBoundingClientRect().top >= branchShortcut.getBoundingClientRect().bottom,
    'Search has one Fetch button to its right and the creation shortcuts each take a row below');
  type(search, 'RECONCILE');
  assert(document.querySelector('.remote-branch-leaf[title="upstream/feat/reconcile"]') && !localRow('feat/invoice')
    && toolbar.contains(fetchButton), 'Search exposes matching branches in closed groups and leaves Fetch reachable');
  type(search, '/test-only/order-fix');
  assert(document.querySelectorAll('.branch-worktree-button').length === 1 && !document.querySelector('.remote-branch-leaf'), 'Search also matches worktree paths');
  type(search, 'something-not-present');
  assert(document.querySelector('.branch-picker-list [role="status"]')?.textContent === copy.noBranchMatches, 'Empty searches show a result message');
  await clickElement(button(copy.clearBranchSearch));
  assert(search.value === '' && document.activeElement === search && localRow('feat/invoice'), 'Clearing restores the normal list and keeps the search ready');
  const remoteChoice = () => [...document.querySelectorAll<HTMLElement>('[data-branch-picker-child][data-open] [role="menuitem"]')]
    .find((item) => item.textContent?.trim() === 'empty-remote');
  await clickElement(fetchButton);
  await waitUntil(() => !!remoteChoice(), 'Fetch offers configured remotes in the branch picker');
  assert(calls.length === beforeRemote && !form(), 'Multiple remotes require a choice, not a confirmation sheet');
  await pressKey(remoteChoice()!, 'Escape');
  await waitUntil(() => !remoteChoice(), 'Escape closes only the remote choices');
  assert(fetchButton.isConnected && calls.length === beforeRemote && !form(), 'Cancelling the choice leaves the branch picker open without fetching');
  await clickElement(fetchButton);
  await waitUntil(() => !!remoteChoice(), 'Fetch options reopen after Escape');
  await checkFetchProgress(fetchButton, () => clickElement(remoteChoice()!));
  const fetch = calls.at(-1)!;
  assert(calls.length === beforeRemote + 1 && fetch.operation.kind === 'fetchRemote' && fetch.operation.remote === 'empty-remote'
    && fetch.target.worktreeId === 'pay-tree' && !form() && !remoteChoice()
    && document.querySelector('.branch-anchor > button')?.getAttribute('aria-expanded') === 'true',
    'Choosing a remote closes only the remote choices and runs Fetch without confirmation');

  await remoteRow('upstream/feat/reconcile');
  assert(operation('checkout')?.textContent === copy.checkout && operation('create-branch')?.textContent === copy.newLocalBranch
    && operation('create-worktree') && operation('merge') && !operation('delete-branch') && !operation('compare'),
    'Remote rows offer branch creation, a worktree and merge but not comparison or remote deletion');
  await clickElement(operation('create-branch'));
  await expectDock('newBranch');
  const originLabel = () => form()?.querySelector('[data-slot="select-trigger"]')?.textContent?.trim();
  assert(originLabel() === 'upstream/feat/reconcile' && form()?.textContent?.includes(copy.remoteStartLocalCopy), 'New branch defaults to the exact remote source and explains it is local');
  type(form()!.querySelector<HTMLInputElement>('input[placeholder="feat/example"]')!, 'feat/remote-copy');
  await clickElement(button(copy.create));
  const newBranch = calls.at(-1)!;
  assert(newBranch.operation.kind === 'createBranch' && newBranch.operation.start.kind === 'remoteBranch'
    && newBranch.operation.start.tip.name === 'upstream/feat/reconcile' && newBranch.operation.start.tip.head === 'a'.repeat(40),
    'The branch is based on the pinned remote commit, not a local namesake');

  await remoteRow('upstream/feat/reconcile');
  await clickElement(operation('create-worktree'));
  await expectDock('newWorktree');
  assert(originLabel() === 'upstream/feat/reconcile' && form()?.querySelector('[role="checkbox"]')?.getAttribute('aria-checked') === 'true', 'A worktree uses the remote starting point and needs its own local branch');
  await clickElement(button(common.cancel));

  await remoteRow('upstream/main');
  assert(operation('checkout')?.textContent === `${copy.checkout}…` && !operation('open-worktree'), 'A same-name local branch with no matching upstream must not silently win');
  await clickElement(operation('merge'));
  await expectDock('mergeRemoteBranch');
  assert(form()?.textContent?.includes('upstream/main → feat/pay') && form()?.textContent?.includes(copy.confirmRemoteMerge)
    && calls.length === beforeRemote + 2, 'The remote merge states its direction and that it will not fetch before confirmation');
  await clickElement(confirm());
  const remoteMerge = calls.at(-1)!;
  assert(remoteMerge.operation.kind === 'mergeRemoteBranch' && remoteMerge.operation.source.name === 'upstream/main'
    && remoteMerge.target.worktreeId === 'pay-tree', 'Confirm merges the selected remote ref into the checkout counted in the Dock');
  checks.push('Branch picker toolbar: branch and directory search, in-place Fetch spinner, error retry, remote selection and preserved Full and Compact pickers');
  checks.push('Remote branch actions: exact origin for creation and merge, same-name checkout protection, explicit fetch for a configured remote with no branches');
}
