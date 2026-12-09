import { act } from 'react';
import { disconnectedBackend } from '../../commands';
import { fixture } from '../fixtures';
import { assert, clickElement, type BrowserCheckHarness } from './harness';

export async function checkCancelExecution({ mount, waitUntil, checks }: BrowserCheckHarness) {
  const state = { ...fixture('typing'), liquidGlass: true };
  const action = { id: 'inspect', label: 'Inspect', prompt: 'Inspect the branch' };
  state.repositorySettings[state.worktrees[0].repositoryId] = {
    editor: 'idea', commitLanguage: 'en', activeActionId: action.id, customActions: [action],
  };
  const cancellations: string[] = [];
  let activeId: string | undefined;
  let finish!: () => void;
  const running = new Promise<void>((resolve) => { finish = resolve; });
  await mount(state, {
    ...disconnectedBackend,
    async execute(command) {
      if (command.kind !== 'startAction') return;
      activeId = command.requestId;
      await running;
      return {
        protocolVersion: 2, kind: 'action', requestId: activeId,
        session: {
          ...command.target, runId: activeId, profile: 'customAction', actionId: action.id, actionLabel: action.label,
          frozenScopeVersion: command.target.scopeVersion, modelId: command.modelId, status: 'cancelled',
          summary: 'Cancelled', message: null, frozenFileIds: [], committedFileIds: [], skippedFileIds: [],
          timeline: [], qaLog: [], commits: [], links: [], canRetryRemaining: false,
        },
      };
    },
    async cancelAction(runId) {
      cancellations.push(runId);
      if (cancellations.length === 1) throw new Error('Cancellation unavailable');
    },
  });
  await clickElement(document.querySelector<HTMLButtonElement>('.action-split-main')!);
  const actions = document.querySelector('.message-expanded [data-slot="message-dock-actions"]');
  const cancel = actions?.querySelector<HTMLButtonElement>('.d2-cancel-btn');
  assert(actions && activeId && cancel && !cancel.disabled, 'A running action must offer Cancel in the action slot');
  const buttonBounds = cancel.getBoundingClientRect();
  const trayBounds = actions.getBoundingClientRect();
  assert(buttonBounds.height >= 28 && buttonBounds.width < trayBounds.width / 2
    && buttonBounds.right < trayBounds.right && trayBounds.right - buttonBounds.right <= 16,
  'The glass sheet must give Cancel a compact trailing spot without shrinking its hit area');
  assert(
    document.querySelector('.d2-fallback-desc')?.textContent === 'Preparing action…'
      && !document.querySelector('.message-expanded [role="progressbar"]'),
    'Preparing a Custom Action must show a status instead of guessed progress',
  );
  await clickElement(cancel);
  assert(cancellations[0] === activeId && !cancel.disabled, 'Cancel must reach the running request despite workbench busy state and allow retry after rejection');
  await act(async () => { cancel.click(); cancel.click(); });
  assert(cancellations.length === 2 && cancellations[1] === activeId && cancel.disabled && cancel.getAttribute('aria-busy') === 'true', 'Accepted cancellation must remain pending and ignore duplicate clicks until settlement');
  await act(async () => { finish(); });
  await waitUntil(() => !document.querySelector('.message-expanded .d2-cancel-btn'), 'cancelled-action-settled');
  checks.push('MessageDock Cancel reaches the active run while busy, permits retry on rejection, and ignores duplicate clicks until settlement');
}
