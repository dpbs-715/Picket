import { act } from 'react';
import { DesktopCommandError } from '../../../../desktop/errors';
import { getMessages } from '../../../../i18n';
import type { WorkbenchCommand } from '../../commands';
import { fixture } from '../fixtures';
import { assert, button, click, createControlledWindow, text, type BrowserCheckHarness } from './harness';

export async function runWorktreeReadFeedbackChecks(harness: BrowserCheckHarness) {
  const { checks, createReadsBackend, mount, waitUntil } = harness;
  const calls: WorkbenchCommand['kind'][] = [];
  const diagnostic = 'Git rev-parse read failed; check that the repository is accessible';
  const reads = createReadsBackend();
  const backend = {
    ...reads,
    async execute(command: WorkbenchCommand) {
      calls.push(command.kind);
      if (command.kind === 'refresh') {
        throw new DesktopCommandError({ code: 'repoNotInitialized', category: 'repository', message: diagnostic });
      }
      return reads.execute(command);
    },
  };
  const t = getMessages('zh');
  const win = createControlledWindow();
  const state = { ...fixture(), locale: 'zh' as const, theme: 'dark' as const, liquidGlass: true };
  await mount(state, backend, win.controller);
  const prompt = document.querySelector<HTMLTextAreaElement>('.prompt-textarea')!;
  prompt.focus();
  const draft = prompt.value;
  prompt.setSelectionRange(2, 8);
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  const panel = document.querySelector('.worktree-read-state');
  assert(panel?.getAttribute('data-read-issue') === 'notInitialized'
    && panel.textContent?.includes(t.changes.gitNotInitializedTitle) && panel.textContent.includes(t.changes.chooseFolder),
  'A typed missing Git error must show the localized cause and a way to pick the folder again');
  assert(!text().includes(diagnostic) && !document.querySelector('.footer-notice-trigger, .changes-heading, .branch-anchor, .remote-anchor')
    && button(t.primaryActions.cPush).disabled && document.activeElement === prompt
    && prompt.selectionStart === 2 && prompt.selectionEnd === 8,
  'A refresh must not duplicate the error, show stale Git controls, or steal the prompt cursor');
  await click(t.changes.chooseFolder);
  assert(calls.join() === 'refresh,openRepository' && !document.querySelector('.worktree-read-state')
    && document.querySelector<HTMLTextAreaElement>('.prompt-textarea')?.value === draft,
  'The recovery uses the same native picker without bypassing confirmation or losing the existing draft');

  const compact = createControlledWindow({ x: 180, y: 120 }, { width: 400, height: 86 });
  await mount(fixture('compact'), {
    ...backend,
    async execute(command) {
      if (command.kind === 'startAction') throw new Error('Unrelated model connection failure');
      return backend.execute(command);
    },
  }, compact.controller);
  await click(getMessages('en').primaryActions.cPush);
  await waitUntil(() => !!document.querySelector('.compact-notice-trigger'), 'an unrelated compact notice');
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  await waitUntil(() => !!document.querySelector('.compact-status[data-expand-target="changes"]'), 'compact Git recovery status');
  const initialSize = compact.getSize();
  const before = calls.length;
  assert(!document.querySelector('.compact-branch-button, .compact-remote-button, .compact-notice-trigger'),
    'Compact Mode must not show stale branch or sync data or a duplicate failure badge');
  await click(getMessages('en').compact.status.gitNotInitialized);
  await waitUntil(() => !!document.querySelector('[data-read-issue="notInitialized"]'), 'expanded Git recovery state');
  assert(calls.length === before && compact.getSize().height > initialSize.height
    && compact.getPos().x === 180 && compact.getPos().y === 120,
  'Opening Compact Mode Git recovery is navigation only and keeps the window anchor');
  let gitAvailable = false;
  await mount(fixture(), {
    ...reads,
    async execute(command) {
      if (command.kind === 'startAction') throw new Error('The model connection timed out.');
      if (command.kind === 'refresh' && !gitAvailable) return backend.execute(command);
      return reads.execute(command);
    },
  });
  await click(getMessages('en').primaryActions.cPush);
  const operationNotice = () => document.querySelector('.footer-notice-announcement')?.textContent;
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  assert(operationNotice() === 'The model connection timed out.' && document.querySelector('[data-read-issue="notInitialized"]'),
    'A Git read issue must not eat or replace an unrelated operation notice');
  gitAvailable = true;
  await act(async () => { window.dispatchEvent(new Event('focus')); });
  assert(operationNotice() === 'The model connection timed out.' && !document.querySelector('.worktree-read-state'),
    'Background recovery should clear only the Git issue');
  checks.push('Uninitialized Git: localized recovery in Full and Compact, independent footer notices, preserved focus, and one native picker');
}
