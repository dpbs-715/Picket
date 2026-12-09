import { act } from 'react';
import type { GitReadReply, GitRepositorySnapshot } from '../../../../../shared/git-read-protocol';
import { getMessages } from '../../../../i18n';
import { disconnectedBackend, type WorkbenchBackend } from '../../commands';
import { emptyWorkbench } from '../../state/workbench';
import { fixture } from '../fixtures';
import { assert, button, clickElement, createControlledWindow, isPointerTarget, text, type BrowserCheckHarness } from './harness';

export async function runRepositoryCreationChecks({ mount, checks, waitUntil, nextReadSequence }: BrowserCheckHarness) {
  const { header, changes } = getMessages('en');
  const name = 'new local project';
  const snapshot = (): GitRepositorySnapshot => ({
    repository: { id: 'new-local', name, branches: [] },
    activeWorktreeId: 'new-local-tree',
    readSequence: nextReadSequence(),
    worktrees: [{
      repositoryId: 'new-local', worktreeId: 'new-local-tree', label: name, path: '/test-only/new-local',
      branch: 'main', head: null, detached: false, statusVersion: 'new-status', branchToken: null,
      readError: null, remote: { kind: 'missing', reason: 'No Git remotes configured' }, files: [],
    }],
  });
  const error = 'This folder is inside an existing Git repository.';
  type Outcome = 'cancelled' | 'open' | 'failed';
  const requests: string[] = [];
  let finish: ((outcome: Outcome) => void) | undefined;
  let openingPlainFolder = false;
  const backend: WorkbenchBackend = {
    ...disconnectedBackend,
    repositoryReadsAvailable: true,
    async execute(command) {
      if (command.kind !== 'openRepository' && command.kind !== 'createLocalRepository') return disconnectedBackend.execute(command);
      requests.push(command.kind);
      if (command.kind === 'openRepository' && !openingPlainFolder) {
        return { protocolVersion: 1, requestId: command.requestId, snapshot: null };
      }
      return new Promise<GitReadReply>((resolve, reject) => {
        finish = (outcome) => {
          finish = undefined;
          if (outcome === 'failed') reject(new Error(error));
          else resolve({ protocolVersion: 1, requestId: command.requestId, snapshot: outcome === 'open' ? snapshot() : null });
        };
      });
    },
  };
  const settle = async (outcome: Outcome) => {
    assert(finish, 'Expected one pending repository creation');
    await act(async () => { finish!(outcome); });
  };

  await mount(emptyWorkbench(), backend, createControlledWindow().controller);
  const create = button(header.createLocalRepository);
  const open = button(changes.openLocalRepository);
  await act(async () => { create.click(); create.click(); open.click(); });
  assert(requests.join() === 'createLocalRepository', 'Opening and creating must share a synchronous duplicate-click guard');
  assert(create.disabled && create.textContent === header.creatingRepository && open.disabled,
    'Both folder picker actions must be disabled until creation settles');
  await settle('cancelled');
  assert(!create.disabled && !open.disabled && document.querySelector('.repository-empty'),
    'Cancelling must leave the empty workbench ready to open or create again');

  await clickElement(create);
  await settle('failed');
  assert(text().includes(error) && document.querySelector('.repository-empty') && !create.disabled,
    'A rejected folder must leave the workbench unchanged and explain why it was not initialized');
  await clickElement(create);
  await settle('open');
  assert(document.querySelector('.repository-button')?.textContent?.includes(name)
    && text().includes(changes.workingTreeClean), 'Creating without a model must open the empty Git worktree');

  // The confirmation is native: the original Open call remains pending, then supplies a normal read reply.
  openingPlainFolder = true;
  const openRequestsStart = requests.length;
  await mount(emptyWorkbench(), backend, createControlledWindow().controller);
  const openPlain = button(changes.openLocalRepository);
  const competingCreate = button(header.createLocalRepository);
  await act(async () => { openPlain.click(); competingCreate.click(); });
  assert(requests.slice(openRequestsStart).join() === 'openRepository' && openPlain.disabled && competingCreate.disabled,
    'Open must keep the picker locked through confirmation');
  await settle('cancelled');
  assert(!openPlain.disabled && !!document.querySelector('.repository-empty'), 'Declining initialization keeps the existing view');
  await clickElement(openPlain);
  await settle('open');
  assert(requests.slice(openRequestsStart).join() === 'openRepository,openRepository'
    && document.querySelector('.repository-button')?.textContent?.includes(name),
    'Confirming initialization opens the returned snapshot without a second picker request');

  const compact = createControlledWindow();
  await mount(fixture('compact'), backend, compact.controller);
  await clickElement(document.querySelector<HTMLButtonElement>('.compact-repo-button')!);
  const compactCreate = button(header.createLocalRepository);
  await waitUntil(() => isPointerTarget(compactCreate) && compactCreate.getBoundingClientRect().bottom <= compact.getSize().height,
    'New Local Repository is visible inside the Compact Mode drawer');
  await clickElement(compactCreate);
  await settle('open');
  assert(document.querySelector('.compact-repo-button')?.textContent?.includes(name)
    && !document.querySelector('.compact-projects-drawer'), 'Compact Mode must open the new worktree and close the drawer');
  assert(compact.getPos().x === 180 && compact.getPos().y === 120, 'Creating a repository must preserve the Compact Mode window position');
  checks.push('Local repository creation: shared picker guard, Open confirmation replies, cancellation, failure, and Full/Compact Mode');
}
