import { act } from 'react';
import { getMessages } from '../../../../i18n';
import { targetOf, workbenchReducer } from '../../state/workbench';
import { disconnectedBackend, type WorkbenchBackend, type WorkbenchCommand } from '../backend';
import { fixture } from '../fixtures';
import { repositorySnapshot } from '../repository-fixture';
import { assert, button, checkboxState, clickElement, createControlledWindow, type, type BrowserCheckHarness } from './harness';

// Exercise the actual components: the two surfaces have different menus and
// drawer lifetimes, but must submit the same operations for the same checkout.
async function exerciseMode({ mount, waitUntil }: BrowserCheckHarness, compact: boolean) {
  const element = (selector: string) => {
    const found = document.querySelector<HTMLElement>(selector);
    assert(found, `Missing ${compact ? 'Compact' : 'Full'} control: ${selector}`);
    return found;
  };
  const clickTwice = (control: HTMLElement) => act(async () => { control.click(); control.click(); });
  const { controller } = createControlledWindow();
  const commands: WorkbenchCommand[] = [];
  const snapshot = repositorySnapshot();
  snapshot.repository.localKeepPaths = ['RELEASE_NOTES.md'];
  const files = snapshot.worktrees[0].files;
  files[2] = { ...files[2], id: 'pointer', path: 'vendor/lib', submodule: true, gitStatus: 'M.',
    status: 'M', range: { kind: 'staged', added: 1, removed: 1 } };
  const initial = fixture(compact ? 'compact' : 'typing');
  initial.models[0].thinkingLevel = 'low';
  initial.repositorySettings.orders.customActions = [{ id: 'review', label: 'Review', prompt: 'Review the selected changes.', thinkingLevel: 'high' }];
  const state = workbenchReducer(initial, { type: 'repositorySnapshotsSynced', snapshots: [snapshot] });
  const backend: WorkbenchBackend = {
    ...disconnectedBackend,
    async execute(command) {
      commands.push(command);
      if (command.kind === 'runRecovery') {
        if (!command.modelId) throw new Error('Uncommitted changes overlap remote updates.');
        return;
      }
      if (command.kind !== 'switchBranch' && command.kind !== 'checkoutRemoteBranch') return disconnectedBackend.execute(command);
      const next = structuredClone(snapshot);
      next.readSequence = commands.length + 1;
      next.worktrees[0].branch = command.branch.replace(/^mirror\//, '');
      next.worktrees[0].branchToken = `after-${command.kind}`;
      return { kind: 'branch', protocolVersion: 1, requestId: command.requestId, target: command.target,
        action: command.kind, outcome: 'completed', snapshot: next };
    },
  };
  await mount(state, backend, controller);
  const all = () => element(compact ? '.compact-selection-group > .file-checkbox' : '.changes-summary .file-checkbox');
  const file = (path: string) => element(`[role="checkbox"][aria-label="Select ${path}"]`);
  if (compact) await clickElement(element('.compact-files-trigger'));
  await clickElement(element(compact ? '.compact-keep-toggle' : '.local-keep-header'));
  const selection = () => [all(), file('src/api/pay.ts'), file('vendor/lib'), file('RELEASE_NOTES.md')].map(checkboxState).join();
  assert(selection() === 'mixed,true,false,false', 'Neither a new submodule pointer nor Local Keep starts selected');
  await clickElement(file('src/api/pay.ts'));
  assert(selection() === 'mixed,false,false,false', 'Toggling one file must not affect other groups');
  await clickElement(all());
  assert(selection() === 'true,true,true,false', 'Explicit Select All includes the pointer but not Local Keep');
  await clickElement(file('RELEASE_NOTES.md'));
  assert(selection() === 'true,true,true,true', 'A kept file may be checked explicitly');
  await clickElement(all());
  assert(selection() === 'false,false,false,false', 'Deselect All must clear explicitly checked kept files too');
  if (compact) await clickElement(element('.compact-files-trigger'));

  const chooseAction = async (label: string) => {
    await clickElement(element('.action-split-toggle'));
    const name = [...document.querySelectorAll('.compact-action-item .model-menu-name, .action-picker-choice .model-menu-name')]
      .find((item) => item.textContent === label);
    const option = name?.closest('button');
    assert(option, `Missing action: ${label}`);
    if (label === 'Review') assert(option.textContent?.includes('Thinking: High'), 'Both action pickers must show the override');
    await clickElement(option);
    assert(element('.action-split-main').textContent?.trim() === label, `Selected action should be ${label}`);
    if (!compact) {
      const level = label === 'Review' ? 'High' : 'Low';
      assert(element('.model-button').textContent?.includes(`· ${level}`), `${label} should use ${level} thinking`);
    }
  };
  await chooseAction('Review');
  await chooseAction('C-Push');
  assert(!commands.length, 'Selecting files or actions must not execute a command');

  const remoteTrigger = compact ? '.compact-remote-button' : '.remote-anchor > button';
  const openPull = async (locale: 'en' | 'zh') => {
    await clickElement(element(remoteTrigger));
    return button(getMessages(locale).header.pullAndRebase);
  };
  const branchTrigger = compact ? '.compact-branch-button' : '.branch-anchor > button';
  const openCheckout = async (branch: string) => {
    await clickElement(element(branchTrigger));
    type(element('.branch-picker-toolbar input[type="search"]') as HTMLInputElement, branch);
    await clickElement(element(`.branch-item[title="${branch}"], .remote-branch-leaf[title="${branch}"]`));
    return element('.branch-inline-actions [data-branch-action="checkout"], .branch-action-menu[data-open] [data-branch-action="checkout"]');
  };
  await clickTwice(await openPull('en'));
  for (const branch of ['feat/invoice', 'mirror/feat/reconcile']) {
    await clickTwice(await openCheckout(branch));
    await waitUntil(() => element(branchTrigger).textContent?.includes(branch.replace(/^mirror\//, '')) === true
      && !document.querySelector('.branch-picker-viewport'), `checkout ${branch} closes the picker after success`);
  }
  const [withModel, local, remote] = commands;
  assert(withModel?.kind === 'runRecovery' && withModel.action.kind === 'pullRebase' && withModel.locale === 'en'
    && withModel.modelId === state.activeModelId && !withModel.runId && !withModel.messageId, 'Pull must use the active model, not resume a task');
  assert(local?.kind === 'switchBranch' && local.branch === 'feat/invoice' && local.branchToken === 'branch-1'
    && remote?.kind === 'checkoutRemoteBranch' && remote.branch === 'mirror/feat/reconcile' && remote.branchToken === 'after-switchBranch',
    'Local and remote checkout must use the latest branch token exactly once');
  assert(local.target.scopeVersion === withModel.target.scopeVersion && local.target.scopeVersion !== remote.target.scopeVersion,
    'Branch checkout must use the current selection and refresh the scope after switching');

  const noModel = fixture('no-model');
  noModel.windowPrefs = initial.windowPrefs;
  noModel.locale = 'zh';
  noModel.worktrees.find((tree) => tree.worktreeId === 'fix-tree')!.sessionStatus = 'running';
  const cli = noModel.worktrees.find((tree) => tree.repositoryId === 'cli')!;
  cli.remote = { kind: 'tracked', branch: 'origin/main', ahead: 0, behind: 1 };
  await mount(noModel, backend, controller);
  const checkout = await openCheckout('feat/invoice');
  assert(checkout.matches(':disabled, [aria-disabled="true"]'), 'An active sibling worktree must block checkout');
  await mount(noModel, backend, controller);
  assert((await openPull('zh')).disabled, 'An active sibling worktree must block Pull in this repository only');
  await clickElement(element(remoteTrigger));
  await clickElement(element(compact ? '.compact-repo-button' : '.repository-button'));
  const row = [...document.querySelectorAll<HTMLButtonElement>('.repository-menu-item')].find((item) => item.textContent?.includes('picket-cli'));
  assert(row, 'Missing second repository');
  await clickElement(row);
  await clickTwice(await openPull('zh'));
  const withoutModel = commands[3];
  assert(withoutModel?.kind === 'runRecovery' && withoutModel.action.kind === 'pullRebase' && withoutModel.locale === 'zh'
    && !('modelId' in withoutModel) && JSON.stringify(withoutModel.target) === JSON.stringify(targetOf(cli)),
    'Pull after a repository switch must use the new checkout without inventing a model');
  const issued = [withModel, local, remote, withoutModel];
  assert(commands.length === issued.length && new Set(issued.map((command) => command.requestId)).size === issued.length,
    'Double clicks must issue one command each, with distinct request IDs');
  if (compact) {
    assert(!document.querySelector('.message-expanded') && element('.compact-status[data-expand-target="dock"]').textContent?.includes(getMessages('zh').workbench.pullRebaseFailed),
      'Failed pulls in Compact Mode should offer an explicit dock jump even when files are selected');
    await clickElement(element('.compact-status[data-expand-target="dock"]'));
    await waitUntil(() => !!document.querySelector('.message-expanded'), 'Opening the failed pull from Compact Mode');
  }
  assert(element('.message-expanded').textContent?.includes('Uncommitted changes overlap remote updates.')
    && button(getMessages('zh').primaryActions.configureModel) && !document.querySelector('.message-expanded .d2-composer'),
    'Without a model the failure should explain the problem and offer setup, not an inert reply');
  await clickElement(button(getMessages('zh').dock.handleManually));
  await waitUntil(() => !document.querySelector('.message-expanded'), 'Closing the issue without launching an action');
  assert(commands.length === issued.length, 'Manual handling must not start a model task or retry Git');
  return issued.map(({ requestId: _id, ...command }) => command);
}

export async function runModeCommandChecks(harness: BrowserCheckHarness) {
  const full = await exerciseMode(harness, false);
  const compact = await exerciseMode(harness, true);
  assert(JSON.stringify(full) === JSON.stringify(compact), 'Full and Compact must send identical branch and pull commands except request IDs');
  harness.checks.push('Full and Compact parity: branch checkout, Pull & Rebase, selection, Select All and active action');
}
