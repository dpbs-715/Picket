import { act } from 'react';
import { disconnectedBackend } from '../backend';
import { fixture } from '../fixtures';
import { assert, click, clickElement, type BrowserCheckHarness } from './harness';

export async function checkCancelExecution({ mount, waitUntil, checks }: BrowserCheckHarness) {
  const state = { ...fixture('typing'), liquidGlass: true };
  const action = { id: 'inspect', label: 'Inspect', prompt: 'Inspect the branch' };
  state.repositorySettings[state.worktrees[0].repositoryId] = {
    editor: 'idea', commitLanguage: 'en', activeActionId: action.id, customActions: [action],
  };
  const original = 'Check only the selected files.\nFocus on the retry logic.\nDo not change any files.';
  state.worktrees[0].prompt.text = original;
  const starts: string[] = [];
  const cancellations: string[] = [];
  let activeId: string | undefined;
  let finish!: () => void;
  const running = new Promise<void>((resolve) => { finish = resolve; });
  await mount(state, {
    ...disconnectedBackend,
    async execute(command) {
      if (command.kind !== 'startAction') return;
      starts.push(command.extraPrompt);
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
  assert(starts[0] === original && !document.querySelector('.prompt-footer-toggle, .run-instructions')
    && document.querySelector<HTMLTextAreaElement>('.prompt-textarea')?.readOnly,
    'An unconfirmed start locks the editor without claiming the instructions were received');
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
  assert(!!document.querySelector('.prompt-footer-toggle:not(.has-text)') && !document.querySelector('.prompt-textarea'),
    'Cancellation must not automatically refill the next draft');
  await clickElement(document.querySelector<HTMLButtonElement>('.message-collapsed')!);
  const body = document.querySelector<HTMLElement>('.run-instructions-text')!;
  assert(body.textContent === original && body.scrollHeight > body.clientHeight && !body.isContentEditable,
    'The stopped task must display read-only instructions clamped to two lines');
  await click('Show full instructions');
  assert(body.scrollHeight === body.clientHeight, 'Expanding must reveal every line');
  await click('Collapse instructions');
  await click('Reuse');
  const editor = document.querySelector<HTMLTextAreaElement>('.prompt-textarea');
  assert(editor?.value === original && document.activeElement === editor && starts.length === 1,
    'Reuse must focus and fill the draft without resubmitting the action');
  await clickElement(document.querySelector<HTMLButtonElement>('.message-collapsed')!);
  assert(!document.querySelector('.run-instructions .d2-skipped-toggle'), 'Reuse must never overwrite an existing draft');
  checks.push('MessageDock Cancel deduplicates requests, preserves read-only instructions and supports explicit reuse without resubmission');
}
