import { act } from 'react';
import type { OpenGitHistoryRequest } from '../../../../../shared/git-history-protocol';
import { disconnectedBackend } from '../../commands';
import { effectiveEditorFor, targetOf } from '../../state/workbench';
import { fixture } from '../fixtures';
import { assert, button, createControlledWindow, type BrowserCheckHarness } from './harness';

export async function runGitHistoryEntryChecks({ mount, checks }: BrowserCheckHarness) {
  const state = fixture('clean');
  state.models = [];
  state.connections = [];
  state.activeModelId = null;
  const tree = state.worktrees.find((item) => item.worktreeId === state.activeWorktreeId)!;
  const requests: OpenGitHistoryRequest[] = [];
  let finishOpen = () => {};
  const backend = {
    ...disconnectedBackend,
    openGitHistoryWindow(request: OpenGitHistoryRequest) {
      requests.push(request);
      return new Promise<void>((resolve) => { finishOpen = resolve; });
    },
  };
  await mount(state, backend);
  const entry = button('Open Git Log');
  assert(entry.closest('.changes-heading') && entry.nextElementSibling?.matches('button[title="Refresh Changes"]'), 'Git Log should be beside Refresh in the changes header even on a clean worktree');
  assert(entry.querySelector('svg.icon') && !entry.textContent?.trim() && entry.title === 'Open Git Log', 'The Git Log entry should remain icon-only with a descriptive tooltip');
  await act(async () => { entry.click(); entry.click(); });
  assert(entry.disabled && requests.length === 1, 'Git Log should lock duplicate opens before dispatch');
  assert(JSON.stringify(requests[0].target) === JSON.stringify(targetOf(tree)) && requests[0].editor === effectiveEditorFor(state, tree.repositoryId), 'Git Log should pass the exact originating worktree and its IDE preference');
  await act(async () => { finishOpen(); });
  assert(!entry.disabled, 'Git Log should be available when the window has opened');

  await mount(fixture('compact'), backend, createControlledWindow({ x: 100, y: 120 }, { width: 400, height: 86 }).controller);
  assert(document.querySelector('.compact-bar') && !document.querySelector('button[aria-label="Open Git Log"]'), 'Compact Mode must not gain a Git Log entry');
  checks.push('Git Log icon: full Git view beside Refresh, exact worktree and IDE scope, double-click protection, and no compact entry');
}
