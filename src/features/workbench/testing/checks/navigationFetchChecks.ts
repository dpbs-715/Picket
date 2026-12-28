import { act } from 'react';
import { clickBranchAction } from '../../../foundation/smokeControls';
import { mergeSnapshot } from '../../state/snapshotMerge';
import { disconnectedBackend, type WorkbenchBackend } from '../backend';
import { fixture } from '../fixtures';
import { repositorySnapshot } from '../repository-fixture';
import { assert, click, clickElement, type, type BrowserCheckHarness } from './harness';

export async function runNavigationFetchChecks({ mount, checks, nextReadSequence, waitUntil }: BrowserCheckHarness) {
  const orders = repositorySnapshot(nextReadSequence());
  orders.repository.remotes = ['other', 'mirror'];
  orders.repository.gitMetadataId = 'common-orders';
  orders.worktrees[0].gitMetadataId = 'pay-checkout';
  orders.worktrees[1].gitMetadataId = 'fix-checkout';
  const cli = repositorySnapshot(nextReadSequence());
  cli.repository = { id: 'cli', name: 'CLI', branches: [{ name: 'main', worktreeId: 'cli-tree' }], remotes: ['origin'] };
  cli.activeWorktreeId = 'cli-tree';
  cli.worktrees = [{ ...cli.worktrees[0], repositoryId: 'cli', worktreeId: 'cli-tree', gitMetadataId: 'cli-checkout',
    path: '/test-only/cli', branch: 'main', remote: { kind: 'tracked', branch: 'origin/main', ahead: 0, behind: 0, localOnly: true } }];
  const initial = mergeSnapshot(mergeSnapshot(fixture('empty'), cli, false), orders, true);
  const calls: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let upstreamGate: Promise<void> | undefined;
  let offline = false;
  const backend: WorkbenchBackend = {
    ...disconnectedBackend, repositoryReadsAvailable: true,
    async pickWorktreeParent() { return null; },
    async execute(command) {
      if (command.kind === 'openRepository') {
        return { protocolVersion: 1, requestId: command.requestId, snapshot: { ...orders, readSequence: nextReadSequence() } };
      }
      if (command.kind !== 'refresh' && command.kind !== 'switchBranch' && command.kind !== 'localGit') return disconnectedBackend.execute(command);
      const { target, requestId } = command;
      const source = target.repositoryId === 'orders' ? orders : cli;
      const owner = source.worktrees.find((tree) => tree.worktreeId === target.worktreeId)!;
      const reply = () => ({ protocolVersion: 1 as const, target, requestId,
        snapshot: structuredClone({ ...source, readSequence: nextReadSequence(), activeWorktreeId: target.worktreeId }) });
      if (command.kind === 'refresh') {
        calls.push(`read:${target.worktreeId}`);
        owner.branchToken = `fresh-${target.worktreeId}`;
        return reply();
      }
      if (command.kind !== 'localGit') {
        owner.branch = command.branch;
        owner.branchToken = 'after-checkout';
        owner.remote = { kind: 'tracked', branch: 'other/invoice', ahead: 0, behind: 0, localOnly: true };
        return { ...reply(), kind: 'branch', action: command.kind, outcome: 'completed' };
      }
      const op = command.operation;
      if (op.kind === 'fetchUpstream') {
        calls.push(`${op.upstream}:${command.branchToken}`);
        await upstreamGate;
        if (owner.remote.kind === 'tracked') owner.remote.localOnly = false;
      } else if (op.kind === 'fetchBranchList' || op.kind === 'fetchRemote') {
        calls.push(`${op.kind}:${op.remote}`);
        if (op.kind === 'fetchBranchList') {
          await gate;
          if (offline) throw new Error('Offline');
        }
        source.repository.remoteBranches = [{ remote: op.remote, localName: 'new-feature', name: `${op.remote}/new-feature` }];
      }
      return { ...reply(), kind: 'localGit', outcome: 'completed' };
    },
  };
  await mount(initial, backend);
  assert(calls.join() === `mirror/feat/pay:${orders.worktrees[0].branchToken}`, 'Startup uses only the restored active branch');
  const switchTo = async (name: string) => {
    await waitUntil(() => !document.querySelector('.repository-menu'), 'Previous repository picker closes');
    await clickElement(document.querySelector<HTMLButtonElement>('.repository-button')!);
    const item = [...document.querySelectorAll<HTMLButtonElement>('.repository-menu-item')].find((row) => row.textContent?.includes(name))!;
    await clickElement(item);
  };
  await switchTo('CLI');
  await switchTo(orders.repository.name);
  assert(calls.slice(1).join() === 'read:cli-tree,origin/main:fresh-cli-tree,read:pay-tree',
    'Project switches read first, fetch the destination, and reuse a recent result when returning to A');
  const toggle = () => clickElement(document.querySelector<HTMLButtonElement>('.branch-anchor > button')!);
  await toggle();
  assert(calls.at(-1) === 'fetchBranchList:mirror', 'Opening the picker checks the tracked remote, not the first remote');
  const search = document.querySelector<HTMLInputElement>('.branch-picker-search input')!;
  search.focus();
  type(search, 'new-feature');
  await act(async () => { release(); });
  assert(document.activeElement === search && search.value === 'new-feature' && document.querySelector('.remote-branch-leaf[title="mirror/new-feature"]')
    && !document.querySelector('.footer-notice-trigger'), 'New branches appear quietly without resetting search or focus');
  await toggle();
  await waitUntil(() => !document.querySelector('.branch-menu'), 'Branch menu closes');
  await toggle();
  assert(calls.filter((item) => item.startsWith('fetchBranchList')).length === 1, 'Reopening the picker reuses the list');
  await clickElement(document.querySelector<HTMLButtonElement>('[data-branch-group="local"] .branch-item[title="feat/invoice"]')!);
  const checkout = () => document.querySelector<HTMLElement>('[data-branch-action="checkout"]');
  await waitUntil(() => !!checkout(), 'Open checkout action');
  await clickElement(checkout()!);
  await waitUntil(() => calls.at(-1) === 'other/invoice:after-checkout', 'Checkout checks the new upstream with the new token');
  assert(document.querySelector('.footer-notice-announcement')?.textContent === 'Switched to feat/invoice.', 'Automatic fetch preserves the checkout receipt');

  // A new workbench starts cold. Open an untracked checkout with just one
  // remote to exercise list-only refresh and manual recovery in Compact Mode.
  calls.length = 0;
  offline = true;
  const compact = mergeSnapshot(fixture('compact'), cli, true);
  const active = compact.worktrees.find((tree) => tree.worktreeId === 'cli-tree')!;
  active.remote = cli.worktrees[0].remote = { kind: 'missing', reason: 'Untracked' };
  await mount(compact, backend);
  await clickElement(document.querySelector<HTMLButtonElement>('.compact-branch-button')!);
  assert(calls.join() === 'fetchBranchList:origin,read:cli-tree' && document.querySelector('.compact-branches-drawer')?.textContent?.includes('Based on local records')
    && !document.querySelector('.compact-notice-trigger'), 'Compact offline menu falls back to local records without a popup');
  await clickElement(document.querySelector<HTMLButtonElement>('.branch-picker-fetch')!);
  assert(calls.at(-1) === 'fetchRemote:origin' && !document.querySelector('.compact-branches-drawer')?.textContent?.includes('Based on local records'),
    'Manual Fetch immediately retries a failed background list request');
  calls.length = 0;
  offline = false;
  orders.worktrees[1].remote = { kind: 'tracked', branch: 'mirror/fix', ahead: 1, behind: 0, localOnly: true };
  upstreamGate = new Promise<void>((resolve) => { release = resolve; });
  await mount(fixture('empty'), backend);
  await click('Open Local Repository…');
  assert(calls.join() === 'other/invoice:after-checkout', 'Opening a repository fetches its active upstream');
  await toggle();
  const worktrees = [...document.querySelectorAll<HTMLButtonElement>('.branch-menu .branch-group-toggle')]
    .find((group) => group.textContent?.includes('Worktrees'))!;
  if (worktrees.getAttribute('aria-expanded') !== 'true') await clickElement(worktrees);
  const fix = [...document.querySelectorAll<HTMLButtonElement>('.branch-worktree-button')].find((item) => item.textContent?.includes('fix/npe'))!;
  await clickElement(fix);
  assert(calls.length === 1 && document.querySelector('.branch-anchor')?.textContent?.includes('fix/npe'),
    'A linked worktree opens immediately during the previous fetch');
  await act(async () => { release(); });
  assert(calls.slice(1).join() === 'read:fix-tree,mirror/fix:fresh-fix-tree' && document.querySelector('.branch-anchor')?.textContent?.includes('fix/npe'),
    'The closed picker drops its check; the selected worktree gets a fresh read and its own upstream');
  calls.length = 0;
  upstreamGate = new Promise<void>((resolve) => { release = resolve; });
  await mount(mergeSnapshot(fixture('empty'), orders, true), backend);
  await toggle();
  assert(calls.join() === 'other/invoice:after-checkout', 'An open menu waits for the current upstream check');
  await act(async () => { release(); });
  assert(calls.join() === 'other/invoice:after-checkout,fetchBranchList:other', 'The open picker refreshes the list once the write slot is free');
  // Reproduce a fast smoke driver and a slow remote refresh deterministically.
  const delayed = repositorySnapshot(nextReadSequence());
  delayed.repository.remotes = ['mirror'];
  delayed.repository.gitMetadataId = 'common-orders';
  delayed.worktrees[0].gitMetadataId = 'pay-checkout';
  const slowList = new Promise<void>((resolve) => { release = resolve; });
  const checkouts: string[] = [];
  await mount(mergeSnapshot(fixture('empty'), delayed, true), {
    ...backend,
    async execute(command) {
      if (command.kind !== 'localGit' && command.kind !== 'checkoutRemoteBranch') return disconnectedBackend.execute(command);
      if (command.kind === 'localGit' && command.operation.kind === 'fetchBranchList') {
        await slowList;
        delayed.worktrees[0].branchToken = 'after-list';
      }
      if (command.kind === 'checkoutRemoteBranch') {
        checkouts.push(`${command.branch}:${command.branchToken}`);
        delayed.worktrees[0].branch = 'feat/reconcile';
      }
      const snapshot = structuredClone({ ...delayed, readSequence: nextReadSequence() });
      return { protocolVersion: 1, requestId: command.requestId, target: command.target, snapshot, outcome: 'completed',
        ...(command.kind === 'localGit' ? { kind: 'localGit' as const } : { kind: 'branch' as const, action: command.kind }) };
    },
  });
  await toggle();
  type(document.querySelector<HTMLInputElement>('.branch-picker-search input')!, 'reconcile');
  await clickElement(document.querySelector<HTMLElement>('.remote-branch-leaf[title="mirror/feat/reconcile"]')!);
  assert(checkout()?.matches(':disabled, [aria-disabled="true"], [data-disabled]'), 'Checkout must be visible but disabled while fetching');
  const pendingCheckout = clickBranchAction('checkout');
  await act(async () => { await Promise.resolve(); });
  assert(!checkouts.length, 'A pending fetch must not submit a stale checkout');
  await act(async () => { release(); });
  await act(async () => { await pendingCheckout; });
  assert(checkouts.join() === 'mirror/feat/reconcile:after-list', 'Smoke checkout must wait for the refreshed branch token and submit exactly once');
  checks.push('Remote refresh: restore, open, A/B/A, linked worktrees, picker freshness and focus, checkout after a delayed fetch, Compact offline/manual recovery');
}
