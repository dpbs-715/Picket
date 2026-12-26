import { act, createElement } from 'react';
import { CUSTOM_ACTION_LIMITS } from '../../../../../shared/custom-action-protocol';
import type { WorkbenchRestoreReply } from '../../../../../shared/workbench-persistence-protocol';
import { Workbench, disconnectedBackend, type WorkbenchBackend, type WorkbenchCommand } from '../backend';
import type { WorkbenchEvent } from '../../state/workbench';
import { fixture } from '../fixtures';
import { checkCancelExecution } from './cancelExecutionCheck';
import { repositorySnapshot } from '../repository-fixture';
import { assert, button, checkboxState, click, clickElement, isPointerTarget, openSettingsTab, pressKey, text, tick, type, type BrowserCheckHarness } from './harness';

async function checkActionManagement({ mount, waitUntil, checks }: BrowserCheckHarness) {
  const state = fixture('typing');
  const review = { id: 'review', label: 'Review', prompt: 'Check the changes' };
  const notes = { id: 'notes', label: 'Notes', prompt: 'Summarize this release' };
  state.repositorySettings.orders = {
    ...state.repositorySettings.orders, customActions: [review, notes], activeActionId: review.id,
  };
  state.repositorySettings.cli = {
    ...state.repositorySettings.cli,
    customActions: Array.from({ length: CUSTOM_ACTION_LIMITS.maxPerRepo }, (_, index) => ({
      id: `cli-${index}`, label: index ? `Action ${index}` : review.label, prompt: `Original ${index}`,
    })),
  };
  await mount({ ...state, liquidGlass: true });
  await click('Switch primary action');
  await click('Manage Actions…');
  const manager = document.querySelector<HTMLElement>('.custom-action-shell')!;
  const receipt = () => manager.querySelector<HTMLElement>('.action-sync-card[role="status"]');
  const active = manager.querySelector<HTMLElement>('.custom-action-item.is-active')!;
  const repo = manager.querySelector<HTMLElement>('.custom-action-repo-meta')!;
  assert(repo.querySelector('[title="my-order-service"]')
    && active.querySelector('.custom-action-item-head .model-active-badge')
    && getComputedStyle(active).backgroundColor === getComputedStyle(repo).backgroundColor
    && getComputedStyle(active.querySelector('[aria-pressed="true"]')!).backgroundColor === 'rgba(0, 0, 0, 0)',
  'The active action must have one solid surface and an inline badge on glass');
  await click('Sync to All Repos');
  assert(receipt()?.textContent?.includes('skipped 1'), 'Sync must announce the skipped same-name copy');
  await click('Overwrite 1');
  assert(receipt()?.textContent?.includes('updated 1'), 'Overwrite must update the sync receipt');
  await clickElement(receipt()!.querySelector<HTMLButtonElement>('[aria-label="Dismiss notice"]')!);
  assert(!receipt(), 'Sync receipts must be dismissible');

  const exerciseConfirmation = async (trigger: HTMLButtonElement, label: string) => {
    await clickElement(trigger);
    const dialog = document.querySelector<HTMLElement>('.custom-action-delete-confirm[role="alertdialog"]');
    assert(dialog && dialog.textContent?.includes(label) && !getComputedStyle(dialog).backgroundColor.includes(' / ')
      && !getComputedStyle(dialog).backgroundColor.startsWith('rgba('),
      'Deleting an action needs a named, solid inline confirmation on glass');
    const cancel = dialog.querySelector<HTMLButtonElement>('button')!;
    await waitUntil(() => document.activeElement === cancel && isPointerTarget(cancel), 'action delete Cancel above backdrop');
    await pressKey(cancel, 'Escape');
    await waitUntil(() => !dialog.isConnected && document.activeElement === trigger, 'action delete restores trigger focus');
    assert(trigger.isConnected && !manager.textContent?.includes('Deleted custom action'), 'Escape must leave the action intact');
    await clickElement(trigger);
    const confirm = button('Delete Action');
    await waitUntil(() => isPointerTarget(confirm), 'action delete confirmation above backdrop');
    await act(async () => { confirm.click(); confirm.click(); });
    assert(receipt()?.textContent?.includes(`Deleted custom action "${label}".`)
      && !manager.querySelector(`[aria-label="Delete action ${label}"]`),
    'Confirmed deletion must remove only the chosen action and announce it in Manager');
    await clickElement(receipt()!.querySelector<HTMLButtonElement>('[aria-label="Dismiss notice"]')!);
  };
  await exerciseConfirmation(button('Delete action Review'), review.label);
  assert(manager.querySelectorAll('.custom-action-item').length === 1, 'Confirming twice must not delete another action');
  await click('Edit action Notes');
  const labelInput = document.querySelector<HTMLInputElement>('.custom-action-form input[maxlength]')!;
  const syncRow = () => document.querySelector<HTMLElement>('[data-sync-repo-id="cli"]')!;
  const namedSyncCheckbox = (badge: string) => {
    const row = syncRow();
    const checkbox = row.querySelector<HTMLElement>('[role="checkbox"]')!;
    assert(row.id && !checkbox.hasAttribute('aria-label') && checkbox.getAttribute('aria-labelledby') === row.id
      && row.textContent?.includes('picket-cli') && row.textContent.includes(badge),
    `Sync checkbox must be labelled by the entire repository row, including ${badge}`);
    return checkbox;
  };
  assert(namedSyncCheckbox('Full').getAttribute('aria-disabled') === 'true', 'Full repositories cannot receive more actions');
  await act(async () => { syncRow().focus(); });
  await waitUntil(() => Boolean(document.querySelector('[data-slot="tooltip-content"][data-open]')?.textContent
    ?.includes(`${CUSTOM_ACTION_LIMITS.maxPerRepo} custom actions`)), 'Full repository keyboard tooltip explains the action limit');
  await pressKey(syncRow(), 'Escape');
  type(labelInput, '');
  await click('Save Action');
  assert(document.querySelector('.custom-action-form .form-result.danger'), 'Empty action label must fail validation');
  type(labelInput, 'Action 1');
  assert(!document.querySelector('.custom-action-form .form-result.danger'), 'Editing the label must clear the stale error');
  await clickElement(namedSyncCheckbox('Same name'));
  assert(checkboxState(namedSyncCheckbox('Will overwrite')) === 'true', 'Overwrite warning must stay in the checked row label');
  await exerciseConfirmation(button('Delete'), notes.label);
  assert(!document.querySelector('.custom-action-form') && manager.isConnected
    && !manager.querySelector('.custom-action-shell-head button') && manager.querySelectorAll('.model-empty button').length === 2,
  'Deleting the last action in the editor must return to the same manager with one set of creation buttons');
  await click('Close Manage Actions');
  assert(document.querySelector('.action-split-main')?.textContent?.includes('C-Push'), 'Deleting the active action resets the primary action');
  await click('my-order-service');
  const targetRepo = [...document.querySelectorAll<HTMLButtonElement>('.repository-menu button')]
    .find((item) => item.textContent?.includes('picket-cli'))!;
  await clickElement(targetRepo);
  await click('Switch primary action');
  await click('Manage Actions…');
  assert(document.querySelector('.custom-action-list')?.textContent?.includes(review.prompt)
    && document.querySelector('.custom-action-list')?.textContent?.includes('Original 1'),
  'Deleting the source must keep synced copies and never apply unsaved overwrite selections');
  await click('Close Manage Actions');
  checks.push('Custom Actions: sync limits and row labels, solid manager/editor confirmations, Escape focus, scoped deletion and dismissible receipts');
}

async function checkDraftCancellation({ mount, waitUntil, checks }: BrowserCheckHarness) {
  const runs: string[] = [];
  const cancelled: string[] = [];
  let finish!: () => void;
  await mount(fixture('typing'), {
    ...disconnectedBackend,
    async generateCustomAction(request) {
      runs.push(request.requestId);
      if (runs.length === 1) throw new Error('Generation failed');
      await new Promise<void>((resolve) => { finish = resolve; });
      return { protocolVersion: 1, kind: 'generateCustomAction', requestId: request.requestId, status: 'cancelled' };
    },
    async cancelAction(id) {
      cancelled.push(id);
      if (cancelled.length === 1) throw new Error('Stop rejected');
    },
  });
  await click('Switch primary action');
  await click('Manage Actions…');
  await click('Create with Picket');
  type(document.querySelector<HTMLTextAreaElement>('.create-pi-pane textarea')!, 'Draft a review action');
  const modes = document.querySelector<HTMLElement>('.action-mode-tabs')!;
  const indicator = modes.querySelector<HTMLElement>('[data-slot="tabs-indicator"]')!;
  for (const tab of modes.querySelectorAll<HTMLButtonElement>('[role="tab"]')) {
    await clickElement(tab);
    await waitUntil(() => tab.ariaSelected === 'true' && !indicator.hidden
      && Math.abs(indicator.getBoundingClientRect().left - tab.getBoundingClientRect().left) < 1,
    `Action mode highlight follows ${tab.textContent}`);
  }
  const input = document.querySelector<HTMLTextAreaElement>('.create-pi-pane textarea')!;
  const restoredDraft = input.value;
  assert(restoredDraft === 'Draft a review action', 'Switching action modes must preserve the draft');
  await click('Generate Draft');
  assert(document.querySelector('.create-pi-pane .form-result')?.textContent === 'Generation failed', 'Generation failures must be visible');
  type(input, 'Review the latest changes');
  assert(!document.querySelector('.create-pi-pane .form-result'), 'Updating the request must clear draft errors');
  const generate = button('Generate Draft');
  await act(async () => { generate.click(); generate.click(); });
  const stop = button('Stop Generating');
  assert(runs.length === 2 && document.querySelectorAll('.create-pi-pane .overlay-footer button').length === 1,
    'During generation, one Stop button must replace Cancel and Generate Draft');
  await clickElement(stop);
  assert(!stop.disabled && document.querySelector('.create-pi-pane .form-result')?.textContent === 'Stop rejected',
    'A failed stop must allow retry without losing the running draft');
  await pressKey(stop, 'Escape');
  await pressKey(stop, 'Escape');
  assert(cancelled.join(',') === `${runs[1]},${runs[1]}` && stop.disabled && stop.getAttribute('aria-busy') === 'true'
    && input.isConnected && input.disabled, 'Escape must stop once and wait in the editor for generation to settle');
  await act(async () => { finish(); });
  await waitUntil(() => input.isConnected && !input.disabled, 'stop generation preserves the input');
  assert(input.value === 'Review the latest changes', 'Stopping must preserve the original draft request');
  await pressKey(input, 'Escape');
  assert(!input.isConnected && document.querySelector('.custom-action-shell'), 'The next Escape must return to Manager');
  await click('Close Manage Actions');
  checks.push('Draft generation: validation recovery, single stop control, Escape cancellation, retry and pending guard');
}

async function checkThinkingOverride({ mount, checks }: BrowserCheckHarness) {
  const state = fixture('typing');
  state.models[0].thinkingLevel = 'low';
  state.models[1].thinkingLevel = 'medium';
  const review = { id: 'review', label: 'Review', prompt: 'Check the changes' };
  state.repositorySettings.orders.customActions = [review];
  state.repositorySettings.orders.activeActionId = review.id;
  await mount(state, {
    ...disconnectedBackend,
    async execute(command) {
      if (command.kind !== 'selectModel') return disconnectedBackend.execute(command);
      return { protocolVersion: 2, connections: state.connections, models: state.models, activeModelId: command.modelId };
    },
  });
  const model = () => document.querySelector<HTMLButtonElement>('.model-button')!;
  const edit = async (current: string, next: string) => {
    const pill = document.querySelector<HTMLButtonElement>('.action-context-pill')!;
    if (pill.getAttribute('aria-expanded') !== 'true') await clickElement(pill);
    await clickElement(document.querySelector<HTMLButtonElement>('.custom-action-preview-actions button')!);
    const group = document.querySelector<HTMLElement>('.custom-action-form [data-field="thinking-level"]')!;
    assert(group.querySelectorAll('[data-thinking-option]').length === 5 && group.scrollWidth <= group.clientWidth + 1
      && group.querySelector(`[data-thinking-option="${current}"][aria-pressed="true"]`),
    `Action editor must fit five choices and restore ${current}`);
    await clickElement(group.querySelector<HTMLElement>(`[data-thinking-option="${next}"]`)!);
    await click('Save Action');
  };
  assert(model().textContent?.includes('· Low'), 'Existing actions must inherit the selected model');
  await edit('inherit', 'off');
  assert(model().textContent?.includes('· Off'), 'Off must override Low');
  await clickElement(model());
  await clickElement(document.querySelector<HTMLButtonElement>('.model-menu button[aria-pressed="false"]')!);
  assert(model().textContent?.includes('GPT-4.1') && model().textContent?.includes('· Off'), 'A model switch must keep an explicit Off');
  await edit('off', 'inherit');
  assert(model().textContent?.includes('· Medium'), 'Restoring inheritance must use the new model default');
  checks.push('Custom Actions: inherited thinking, explicit Off, model switch and restoration of the new default');
}

export async function runCustomActionsChecks(harness: BrowserCheckHarness) {
  const { root, checks, nextKey, createReadsBackend, setInstantMotion, waitUntil, mount } = harness;
  const reads = createReadsBackend();
  await checkCancelExecution(harness);
  await checkActionManagement(harness);
  await checkThinkingOverride(harness);
  // Repository-bound Custom Actions: Full/Compact switching, draft creation, repository sync, and host approval.
  {
    const phase2Sub: { receive?: (event: WorkbenchEvent) => void } = {};
    const phase2Cmds: WorkbenchCommand[] = [];
    const phase2QuestionResponses: Array<{ runId: string; callId: string; options: string[] }> = [];
    let resolvePendingGen: (() => void) | null = null;
    const rejectedReplies: string[] = [];
    let resolvePendingOutputDecision: (() => void) | null = null;
    let holdOutputDecisionCompletion = false;
    const phase2State = fixture('typing');
    phase2State.worktrees[0].selectedIds = [];
    phase2State.worktrees[0].files = [];

    const phase2Backend: WorkbenchBackend = {
      ...disconnectedBackend,
      subscribe(receive) {
        phase2Sub.receive = receive;
        return () => { phase2Sub.receive = undefined; };
      },
      async generateCustomAction(request, onProgress) {
        onProgress?.({
          protocolVersion: 1,
          runId: request.requestId,
          status: 'needsDecision',
          statusLabel: 'Confirm tag format',
          pendingCallId: 'gen-tc-1',
          questionnaire: {
            questions: [{
              id: 'q-tag',
              header: 'Tag Format',
              question: 'Which tag prefix should this button use?',
              options: [
                { id: 'v-prefix', label: 'v0.x.y', description: 'Standard semver v-prefix', recommended: true },
                { id: 'plain', label: '0.x.y', description: 'Plain numeric version' },
              ],
            }],
          },
        });
        await new Promise<void>((resolve) => {
          if (phase2QuestionResponses.some((r) => r.callId === 'gen-tc-1')) {
            resolve();
          } else {
            resolvePendingGen = resolve;
          }
        });
        return {
          protocolVersion: 1,
          kind: 'generateCustomAction',
          requestId: request.requestId,
          status: 'done',
          draft: {
            label: 'Release Tag',
            prompt: 'git tag -a v0.2.0 -m "Release v0.2.0" && git push origin v0.2.0',
            summary: 'Creates and pushes annotated semver tag v0.2.0.',
          },
        };
      },
      async respondActionQuestion(request) {
        const typedReply = request.response.answers[0]?.customText;
        if (request.callId === 'gen-tc-1' && typedReply) {
          rejectedReplies.push(typedReply);
          return false;
        }
        phase2QuestionResponses.push({
          runId: request.runId,
          callId: request.callId,
          options: request.response.answers.flatMap((answer) => answer.selectedOptionIds),
        });
        if (request.callId === 'gen-tc-1') {
          resolvePendingGen?.();
          resolvePendingGen = null;
        }
        if (request.callId === 'confirm-tc-1') {
          // Intentionally let the test assert the post-IPC loading state before releasing backend completion.
          if (!holdOutputDecisionCompletion) {
            resolvePendingOutputDecision?.();
            resolvePendingOutputDecision = null;
          }
        }
        return true;
      },
      async execute(command) {
        phase2Cmds.push(command);
        if (command.kind === 'startAction' && command.profile === 'customAction' && command.action) {
          assert(!('approvalMode' in command), 'Actions must not send a write preference');
          const question = 'Working directory: /test-only/order-pay\nFile: reports/release.txt';
          phase2Sub.receive?.({
            type: 'actionProgress',
            progress: {
              protocolVersion: 2,
              session: {
                runId: command.requestId,
                repositoryId: command.target.repositoryId,
                worktreeId: command.target.worktreeId,
                sessionId: command.target.sessionId,
                actionId: command.action.id,
                actionLabel: command.action.label,
                profile: 'customAction',
                frozenScopeVersion: command.target.scopeVersion,
                modelId: command.modelId,
                frozenFileIds: command.fileIds,
                committedFileIds: [],
                skippedFileIds: [],
                status: 'needsDecision',
                pendingCallId: 'confirm-tc-1',
                summary: '',
                message: {
                  id: 'ask-output-1',
                  kind: 'question',
                  title: 'Replace ignored output?',
                  description: question,
                  questionnaire: {
                    questions: [{
                      id: 'confirm-write',
                      header: 'Replace ignored output?',
                      question,
                      options: [
                        { id: 'approve-write', label: 'Replace ignored output', description: '' },
                        { id: 'cancel-write', label: 'Skip this step', description: '' },
                      ],
                    }],
                  },
                },
                timeline: [{ state: 'active', label: 'Running git tag' }],
                qaLog: [],
                commits: [],
                links: [],
                canRetryRemaining: false,
              },
            },
          });
          await new Promise<void>((resolve) => {
            if (phase2QuestionResponses.some((r) => r.callId === 'confirm-tc-1')) {
              resolve();
            } else {
              resolvePendingOutputDecision = resolve;
            }
          });
          return {
            protocolVersion: 2,
            kind: 'action',
            requestId: command.requestId,
            session: {
              runId: command.requestId,
              repositoryId: command.target.repositoryId,
              worktreeId: command.target.worktreeId,
              sessionId: command.target.sessionId,
              actionId: command.action.id,
              actionLabel: command.action.label,
              profile: 'customAction',
              frozenScopeVersion: command.target.scopeVersion,
              modelId: command.modelId,
              frozenFileIds: command.fileIds,
              committedFileIds: [],
              skippedFileIds: [],
              status: 'done',
              summary: 'Tagged v0.2.0 and pushed to origin.',
              message: {
                id: 'done-action-1',
                kind: 'done',
                title: 'Release Tag completed',
                description: 'Tagged v0.2.0 and pushed to origin.',
                links: [{ label: 'Release v0.2.0', url: 'https://github.com/acme/demo/releases/tag/v0.2.0' }],
              },
              timeline: [{ state: 'done', label: 'Pushed v0.2.0' }],
              qaLog: [],
              commits: [],
              links: [{ label: 'Release v0.2.0', url: 'https://github.com/acme/demo/releases/tag/v0.2.0' }],
              canRetryRemaining: false,
            },
          };
        }
        return disconnectedBackend.execute(command);
      },
    };

    await mount(phase2State, phase2Backend);
    // C-Push must stay disabled on clean tree, while Split Button toggle is available:
    assert(!document.querySelector('.action-dropdown'), 'Split Button must never reuse legacy .action-dropdown selector');
    const splitToggle = document.querySelector<HTMLButtonElement>('.action-split-toggle')!;
    assert(
      splitToggle?.closest('.primary-button-group[role="group"][data-slot="button-group"]'),
      'Full mode footer must group the primary action and its switcher',
    );
    await clickElement(splitToggle);
    const switcherMenu = document.querySelector<HTMLElement>('.action-switcher-menu');
    assert(Boolean(switcherMenu), 'Clicking Split Button toggle must open action switcher menu');
    const toggleRect = splitToggle.getBoundingClientRect();
    const menuRect = switcherMenu!.getBoundingClientRect();
    assert(
      menuRect.bottom <= toggleRect.top + 1
        && menuRect.top >= 0
        && menuRect.left >= 0
        && menuRect.right <= innerWidth + 1,
      `Action switcher menu must open upward within viewport bounds (menu=${JSON.stringify({ top: menuRect.top, bottom: menuRect.bottom, left: menuRect.left, right: menuRect.right })}, toggleTop=${toggleRect.top}, viewport=${innerWidth}x${innerHeight})`,
    );
    const divider = switcherMenu!.querySelector('[data-slot="dropdown-menu-separator"][role="separator"]');
    const beforeDivider = divider?.previousElementSibling;
    const afterDivider = divider?.nextElementSibling;
    assert(beforeDivider instanceof HTMLButtonElement && afterDivider?.textContent === 'Create with Picket…',
      'The action menu must separate action choices from the create and manage items');
    await act(async () => { beforeDivider.focus(); });
    await pressKey(beforeDivider, 'ArrowDown');
    assert(document.activeElement === afterDivider, 'ArrowDown must skip the action menu separator');
    await click('Create with Picket…');
    assert(Boolean(document.querySelector('.create-pi-pane')), 'Create with Pi menu entry must open Create modal in Pi mode');
    const createDesc = document.querySelector<HTMLTextAreaElement>('.create-pi-pane textarea')!;
    type(createDesc, 'Create a semver release tag and push it'); await tick();
    await click('Generate Draft');
    await waitUntil(
      () => Boolean(document.querySelector('.create-pi-pane .option-card')),
      'create-pi-inline-question',
    );
    const quickReply = document.querySelector<HTMLInputElement>('.create-pi-pane .message-reply input')!;
    type(quickReply, 'Custom answer');
    assert(quickReply.getAttribute('aria-label') && document.querySelector('.create-pi-pane .questionnaire-footer .primary:not(:disabled)'),
      'Quick questions must provide a named input and a visible submission button for typed answers');
    const quickSubmit = button('Submit');
    await act(async () => { quickSubmit.click(); quickSubmit.click(); });
    assert(rejectedReplies.join(',') === 'Custom answer' && !quickReply.disabled && quickReply.value === 'Custom answer'
      && quickReply.isConnected && document.querySelector('.create-pi-question [role="alert"]'),
    'Quick Submit must ignore repeated clicks and preserve a rejected custom answer for retry');
    type(quickReply, '');
    assert(!document.querySelector('.create-pi-question [role="alert"]'), 'Editing a failed answer must clear the error');
    await clickElement(document.querySelector<HTMLButtonElement>('.create-pi-pane .option-card')!);
    await waitUntil(
      () => document.querySelector<HTMLInputElement>('.custom-action-form input')?.value === 'Release Tag',
      'create-pi-draft-populated',
    );
    assert(
      document.querySelector<HTMLInputElement>('.custom-action-form input')?.value === 'Release Tag'
        && document.querySelector<HTMLTextAreaElement>('.custom-action-form textarea')?.value.includes('git tag -a v0.2.0'),
      'Create with Pi draft did not populate the editable button form',
    );
    assert(document.querySelector('.custom-action-form [data-thinking-option="inherit"][aria-pressed="true"]'),
      'Generated actions should default to following the model');
    await clickElement(document.querySelector<HTMLElement>('.custom-action-form [data-thinking-option="high"]')!);
    await clickElement(document.querySelector<HTMLInputElement>('[data-sync-select-all]')!);
    assert(
      document.querySelector<HTMLButtonElement>('.custom-action-form button[type="submit"]')?.textContent?.trim() === 'Save & Sync (1)',
      'Selecting all sync targets after Create with Pi draft must update Save button to Save & Sync (1)',
    );
    await click('Save & Sync (1)');
    assert(text().includes('added to 1'), 'Save & Sync (1) did not copy custom action to the second registered repo');

    // Active button is now "Release Tag", ActionContextStrip shows compact 1-line pill that expands into full preview drawer, and main button is clickable on clean tree!
    const mainBtn = document.querySelector<HTMLButtonElement>('.action-split-main')!;
    const contextPill = document.querySelector<HTMLButtonElement>('.action-context-pill')!;
    assert(
      mainBtn.textContent?.includes('Release Tag')
        && !mainBtn.disabled
        && Boolean(contextPill)
        && contextPill.getAttribute('aria-expanded') === 'false'
        && contextPill.getAttribute('aria-label')?.includes('Release Tag')
        && contextPill.textContent?.includes('Release Tag'),
      'Saved custom action must become clickable on clean tree and display compact action pill in ActionContextStrip',
    );
    await clickElement(contextPill);
    assert(
      contextPill.getAttribute('aria-expanded') === 'true'
        && contextPill.getAttribute('aria-label')?.includes('Release Tag')
        && Boolean(document.querySelector('.action-context-drawer .custom-action-prompt-preview')?.textContent?.includes('git tag -a v0.2.0')),
      'Clicking ActionContextStrip pill must expand custom action prompt drawer',
    );
    await clickElement(contextPill);
    await clickElement(mainBtn);
    await tick();
    assert(phase2Cmds.some((command) => command.kind === 'startAction' && command.action?.thinkingLevel === 'high'),
      'The selected thinking override must reach the custom action request');
    assert(Boolean(document.querySelector('.message-expanded')), 'Ignored output replacement should open in MessageDock');
    const approveBtn = document.querySelector<HTMLButtonElement>('.d2-opt-btn[data-option-id="approve-write"]')!;
    const cancelOptBtn = document.querySelector<HTMLButtonElement>('.d2-opt-btn[data-option-id="cancel-write"]')!;
    const approvalShell = approveBtn.closest<HTMLElement>('.d2-opt-shell')!;
    const approvalPrompt = document.querySelector('.d2-question-prompt')!;
    assert(
      mainBtn.textContent?.trim() === 'View Request'
        && approvalPrompt.textContent?.includes('Working directory: /test-only/order-pay\nFile: reports/release.txt')
        && !document.querySelector('.message-expanded .d2-preview-btn, .message-expanded .option-recommended-badge')
        && cancelOptBtn.textContent?.trim() === 'Skip this step',
      'Ignored output replacement must show its target before the choices, no preview or recommendation, and no C-Push label for a custom action',
    );
    holdOutputDecisionCompletion = true;
    await clickElement(approveBtn);
    await tick();
    assert(
      approveBtn.disabled
        && cancelOptBtn.disabled
        && approveBtn.getAttribute('aria-busy') === 'true'
        && approvalShell.classList.contains('is-loading')
        && Boolean(approveBtn.querySelector('.d2-opt-spinner [data-slot="spinner"]')),
      'Clicking a decision option must immediately lock all choices and keep a spinning loader until backend transitions',
    );
    // Repeated clicks while awaiting backend transition must be completely ignored:
    await clickElement(approveBtn);
    await clickElement(cancelOptBtn);
    assert(
      phase2QuestionResponses.filter((r) => r.callId === 'confirm-tc-1').length === 1,
      `Duplicate clicks during loading window must not send multiple responses: ${JSON.stringify(phase2QuestionResponses)}`,
    );
    holdOutputDecisionCompletion = false;
    await act(async () => {
      resolvePendingOutputDecision?.();
      resolvePendingOutputDecision = null;
    });
    await waitUntil(
      () => text().includes('Release Tag completed') && Boolean(document.querySelector('.d2-link-pill')),
      () => `phase2-custom-action-done (responses=${JSON.stringify(phase2QuestionResponses)}, dockText=${document.querySelector('.message-expanded, .message-collapsed')?.textContent ?? '<none>'})`,
    );
    assert(
      phase2QuestionResponses.some((r) => r.callId === 'confirm-tc-1' && r.options.join(',') === 'approve-write'),
      `Expected output replacement response, got ${JSON.stringify(phase2QuestionResponses)}`,
    );
    await click('Dismiss completed notice');

    // Custom action context pill stays clean without legacy per-button Auto-approve badge and keeps drawer actions single-line:
    {
      const actionPill = document.querySelector<HTMLButtonElement>('.action-context-pill')!;
      assert(!actionPill.querySelector('.action-meta-badge.is-amber'), 'Action pill must not show legacy per-button Auto-approve badge');
      await clickElement(actionPill);
      const drawerRect = document.querySelector('.action-context-drawer')!.getBoundingClientRect();
      const actionBtns = [...document.querySelectorAll<HTMLButtonElement>('.action-context-drawer .custom-action-preview-actions button')];
      assert(
        actionBtns.length === 2
          && actionBtns.every((btn) => {
            const r = btn.getBoundingClientRect();
            return r.height <= 28 && r.right <= drawerRect.right + 1;
          }),
        'Custom action drawer header must keep Edit / C-Push buttons single-line within drawer bounds',
      );
      await clickElement(actionPill);
    }

    // Compact Mode (400 x 86) Split Button & top-left-anchored actions drawer:
    const compactActionsState = fixture('typing');
    compactActionsState.windowPrefs.compactMode = true;
    compactActionsState.repositorySettings.orders = {
      editor: 'idea',
      commitLanguage: 'en',
      customActions: [{ id: 'act-1', label: 'Release Tag', prompt: 'git tag v0.2.0' }],
      activeActionId: 'act-1',
    };
    await mount(compactActionsState, phase2Backend);
    const compactToggle = document.querySelector<HTMLButtonElement>('.compact-bar .action-split-toggle')!;
    assert(Boolean(compactToggle) && document.querySelector('.compact-bar .action-split-main')?.textContent?.includes('Release Tag'), 'Compact bar must render Split Button with active custom action');
    await clickElement(compactToggle);
    assert(Boolean(document.querySelector('.compact-actions-drawer')), 'Compact Split Button toggle must expand actions drawer');
    await clickElement(document.querySelector<HTMLButtonElement>('.compact-action-item')!);
    assert(!document.querySelector('.compact-actions-drawer') && document.querySelector('.compact-bar .action-split-main')?.textContent?.includes('C-Push'), 'Selecting C-Push in compact actions drawer must switch main button and collapse drawer');
    // Phase 2 + Pinned Space-switch resilience: verify Create with Pi, ProviderConnectionForm, MessageDock questionnaire, and + Prompt Collapse never unmount or lose state across visibilitychange (visible -> hidden -> visible) with real animations enabled:
    {
      const cancelledGenRuns: string[] = [];
      const submittedSpaceChoices: string[] = [];
      let resolveSpaceGen: (() => void) | null = null;
      let holdSpaceDraft = false;
      const spaceSwitchState = fixture('typing');
      spaceSwitchState.windowPrefs.pinned = true;
      spaceSwitchState.worktrees[0].dockExpanded = true;
      spaceSwitchState.worktrees[0].sessionStatus = 'needsDecision';
      spaceSwitchState.worktrees[0].messages = [{
        id: 'msg-space-q',
        kind: 'question',
        title: 'Multi-step Space-switch check',
        description: 'Confirm state survives macOS Space switches.',
        questionnaire: {
          questions: [{
            id: 'q-multi',
            header: 'Options',
            question: 'Pick options to keep across Space switch',
            multiSelect: true,
            options: [
              { id: 'opt-a', label: 'Option A', description: 'First option', recommended: true },
              { id: 'opt-b', label: 'Option B', description: 'Second option' },
            ],
          }],
          context: { allowDontAskAgain: true },
        },
      }];
      const spaceSwitchBackend: WorkbenchBackend = {
        ...disconnectedBackend,
        async generateCustomAction(request, onProgress) {
          onProgress?.({
            protocolVersion: 1,
            runId: request.requestId,
            status: 'needsDecision',
            statusLabel: 'Confirm branch target',
            pendingCallId: 'space-gen-tc-1',
            questionnaire: {
              questions: [
                {
                  id: 'q-target',
                  header: 'Target',
                  question: 'Which branch should this action target?',
                  options: [
                    { id: 'test-branch', label: 'test', description: 'Push to test branch', recommended: true },
                    { id: 'staging-branch', label: 'staging', description: 'Push to staging branch' },
                  ],
                },
                {
                  id: 'q-checks',
                  header: 'Checks',
                  question: 'Which checks should this action run?',
                  multiSelect: true,
                  options: [{ id: 'dry-run', label: 'Dry run', description: 'Check before pushing' }],
                },
              ],
            },
          });
          await new Promise<void>((resolve) => { resolveSpaceGen = resolve; });
          return {
            protocolVersion: 1,
            kind: 'generateCustomAction',
            requestId: request.requestId,
            status: 'done',
            draft: {
              label: 'Deploy Test',
              prompt: 'submit -ch to test',
              summary: 'Submits changes to test branch.',
            },
          };
        },
        async respondActionQuestion(request) {
          if (request.callId === 'space-gen-tc-1') {
            submittedSpaceChoices.push(...request.response.answers.flatMap((answer) => [
              ...answer.selectedOptionIds, ...(answer.customText ? [answer.customText] : []),
            ]));
            if (!holdSpaceDraft) {
              resolveSpaceGen?.();
              resolveSpaceGen = null;
            }
          }
          return true;
        },
        async cancelAction(requestId) {
          cancelledGenRuns.push(requestId);
        },
      };

      const simulateSpaceSwitch = async () => {
        const prevDesc = Object.getOwnPropertyDescriptor(document, 'visibilityState');
        try {
          Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
          await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
          await tick();
          Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
          await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
          await tick();
        } finally {
          if (prevDesc) Object.defineProperty(document, 'visibilityState', prevDesc);
          else delete (document as { visibilityState?: unknown }).visibilityState;
        }
      };

      setInstantMotion(false);
      try {
        await mount(spaceSwitchState, spaceSwitchBackend);

        // 1) + Prompt textarea inside <Collapse> and MessageDock questionnaire selections survive Space switch:
        const promptBefore = document.querySelector<HTMLTextAreaElement>('.prompt-textarea')!;
        assert(Boolean(promptBefore), 'Expected + Prompt textarea inside Collapse');
        await clickElement(document.querySelector<HTMLLabelElement>('.message-expanded .d2-opt-btn[data-option-id="opt-a"]')!);
        const dockCustomInput = document.querySelector<HTMLInputElement>('.message-expanded .d2-composer input')!;
        type(dockCustomInput, 'keep this note');
        const dockDontAsk = document.querySelector<HTMLElement>('.message-expanded .dont-ask-toggle [role="checkbox"]')!;
        await act(async () => { dockDontAsk.click(); });
        await simulateSpaceSwitch();
        assert(
          document.querySelector<HTMLTextAreaElement>('.prompt-textarea') === promptBefore
            && checkboxState(document.querySelector('.message-expanded .d2-opt-btn[data-option-id="opt-a"] [role="checkbox"]')) === 'true'
            && document.querySelector<HTMLInputElement>('.message-expanded .d2-composer input')?.value === 'keep this note'
            && checkboxState(document.querySelector('.message-expanded .dont-ask-toggle [role="checkbox"]')) === 'true',
          'Space switch (visibilitychange) must not unmount Collapse prompt or wipe MessageDock questionnaire state',
        );

        // 2) Create with Pi session (running + inline ask_user_question) survives Space switch in Pinned mode:
        const spaceSplitState = fixture('typing');
        spaceSplitState.windowPrefs.pinned = true;
        await mount(spaceSplitState, spaceSwitchBackend);
        await clickElement(document.querySelector<HTMLButtonElement>('.action-split-toggle')!);
        await click('Create with Picket…');
        const createInput = document.querySelector<HTMLTextAreaElement>('.create-pi-pane textarea')!;
        type(createInput, 'Submit my changes to test branch');
        await tick();
        await click('Generate Draft');
        await waitUntil(() => Boolean(document.querySelector('.create-pi-pane .create-pi-question')), 'space-switch-create-pi-question');
        const questionNodeBefore = document.querySelector('.create-pi-pane .create-pi-question');
        const tabs = questionNodeBefore?.querySelector('[role="tablist"]');
        assert(tabs && tabs.getAttribute('aria-label') && tabs.querySelectorAll('.questionnaire-tab-dot').length === 2
          && !tabs.querySelector('.is-answered'), 'Pi questions need labelled tabs and initially unanswered dots');
        const staging = document.querySelector<HTMLButtonElement>('.option-card[role="radio"][data-option-id="staging-branch"]')!;
        const test = document.querySelector<HTMLButtonElement>('.option-card[role="radio"][data-option-id="test-branch"]')!;
        await clickElement(staging);
        await act(async () => { staging.focus(); });
        await pressKey(staging, 'ArrowLeft');
        assert(
          document.activeElement === test && test.getAttribute('aria-checked') === 'true',
          'ArrowLeft must focus and select the previous Create with Pi option',
        );
        const customReply = () => document.querySelector<HTMLInputElement>('.create-pi-pane .message-reply input')!;
        type(customReply(), 'Only on demand');
        await pressKey(customReply(), 'Enter');
        assert(!submittedSpaceChoices.length && document.querySelector('.create-pi-pane .questionnaire-tab.is-active')?.textContent === 'Checks',
          'Enter should advance to an unanswered question without submitting');
        const dryRun = document.querySelector<HTMLLabelElement>('.option-card[data-option-id="dry-run"]')!;
        await clickElement(dryRun);
        assert(tabs.querySelectorAll('.is-answered[aria-label*="answered"]').length === 2,
          'Pi question tabs must expose both answered states');
        await simulateSpaceSwitch();
        assert(
          cancelledGenRuns.length === 0
            && submittedSpaceChoices.length === 0
            && document.querySelector('.create-pi-pane .create-pi-question') === questionNodeBefore
            && checkboxState(dryRun.querySelector('[role="checkbox"]')) === 'true'
            && document.querySelector<HTMLTextAreaElement>('.create-pi-pane textarea')?.value === 'Submit my changes to test branch',
          `Create with Pi session vanished or remounted across Space switch (cancelled=${JSON.stringify(cancelledGenRuns)})`,
        );
        type(customReply(), '  Report results  ');
        await pressKey(customReply(), 'Enter');
        await waitUntil(
          () => document.querySelector<HTMLInputElement>('.custom-action-form input')?.value === 'Deploy Test',
          'space-switch-create-pi-draft-completed',
        );
        assert(
          submittedSpaceChoices.join(',') === 'test-branch,Only on demand,dry-run,Report results',
          'Enter must submit both selections and both trimmed replies together',
        );
        await click('Cancel');
        await waitUntil(() => !document.querySelector('.overlay'), 'space-switch-create-modal-close');

        submittedSpaceChoices.length = 0;
        await click('Switch primary action');
        await click('Create with Picket…');
        type(document.querySelector<HTMLTextAreaElement>('.create-pi-pane textarea')!, 'Submit changes to the test branch');
        await click('Generate Draft');
        await waitUntil(() => !!document.querySelector('.create-pi-question .option-card'), 'second multi-question draft');
        await clickElement(document.querySelector<HTMLButtonElement>('.option-card[data-option-id="test-branch"]')!);
        await click('Checks');
        await clickElement(document.querySelector<HTMLLabelElement>('.option-card[data-option-id="dry-run"]')!);
        holdSpaceDraft = true;
        await click('Submit');
        const pendingSubmit = button('Submit');
        assert(pendingSubmit.disabled && pendingSubmit.getAttribute('aria-busy') === 'true' && customReply().disabled
          && pendingSubmit.querySelector('[data-slot="spinner"]'), 'Accepted answers must wait for the next progress event or draft');
        await clickElement(pendingSubmit);
        await act(async () => { resolveSpaceGen?.(); });
        await waitUntil(() => document.querySelector<HTMLInputElement>('.custom-action-form input')?.value === 'Deploy Test',
          'multi-question Submit creates a draft');
        assert(submittedSpaceChoices.join(',') === 'test-branch,dry-run',
          'Clicking Submit must send the radio and checkbox selections together');
        await click('Cancel');
        await waitUntil(() => !document.querySelector('.overlay'), 'multi-question draft closed');

        // 3) ProviderConnectionForm unsaved fields & Advanced Collapse survive Space switch, and occluded close works instantly:
        await click('Settings');
        await openSettingsTab('models');
        await click('Provider');
        await click('Custom Compatible');
        const urlField = document.querySelector<HTMLInputElement>('[data-field="base-url"]')!;
        const keyField = document.querySelector<HTMLInputElement>('[data-field="api-key"]')!;
        assert(Boolean(urlField) && Boolean(keyField), 'Expected Custom Compatible provider form fields');
        type(urlField, 'https://api.example.com/v1');
        type(keyField, 'sk-space-persist-test');
        await clickElement(document.querySelector<HTMLButtonElement>('.advanced-toggle')!);
        const advancedNodeBefore = document.querySelector('.model-form .motion-collapse');
        await simulateSpaceSwitch();
        assert(
          document.querySelector<HTMLInputElement>('[data-field="base-url"]')?.value === 'https://api.example.com/v1'
            && document.querySelector<HTMLInputElement>('[data-field="api-key"]')?.value === 'sk-space-persist-test'
            && document.querySelector('.model-form .motion-collapse') === advancedNodeBefore,
          'Provider form fields or Advanced Collapse reset across Space switch',
        );
        // Occluded WebView (visibilityState === 'hidden') must still close Overlay cleanly without stalling on rAF:
        const prevDesc = Object.getOwnPropertyDescriptor(document, 'visibilityState');
        try {
          Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
          await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
          await click('Cancel');
          assert(document.querySelectorAll('.overlay').length === 1, 'Overlay must unmount immediately when closed while document is hidden');
        } finally {
          if (prevDesc) Object.defineProperty(document, 'visibilityState', prevDesc);
          else delete (document as { visibilityState?: unknown }).visibilityState;
          await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
        }
        await click('Close Settings');
        await waitUntil(() => !document.querySelector('.overlay'), 'space-switch-settings-close');
      } finally {
        setInstantMotion(true);
      }
      checks.push('Pinned Space-switch resilience: visibilitychange preserves Create with Pi session, Provider form & Collapse state, MessageDock questionnaire selections, + Prompt textarea, and instant occluded close');
    }

    checks.push('Custom Actions: Full/Compact switching, draft creation, repository sync, prompt disclosure, and ignored output decision with duplicate-click protection');

    // Phase 3: Cold-restart restoration of interrupted submit session with preserved links + dismissal persistence:
    {
      const dismissedActions: Array<{ runId?: string; messageId: string }> = [];
      const restoredSnap = repositorySnapshot(1);
      await act(async () => {
        root.render(createElement(Workbench, {
          key: nextKey(),
          backend: {
            ...reads,
            async loadWorkbenchState(): Promise<WorkbenchRestoreReply> {
              return {
                protocolVersion: 2,
                locale: 'en',
                editor: 'idea',
                defaultCommitLanguage: 'en',
                activeWorktreeId: 'pay-tree',
                emptyPrompt: '',
                snapshots: [restoredSnap],
                worktrees: [],
                actionSessions: [{
                  runId: 'run-submit-restore-1',
                  repositoryId: 'orders',
                  worktreeId: 'pay-tree',
                  sessionId: 'sess-submit-1',
                  actionId: 'act-submit',
                  actionLabel: 'Submit -> v1.9.0 -> test',
                  profile: 'customAction',
                  frozenScopeVersion: 'sv-1',
                  modelId: 'test-claude',
                  frozenFileIds: [],
                  committedFileIds: [],
                  skippedFileIds: [],
                  status: 'interrupted',
                  summary: 'Interrupted before final promotion; created PRs and isolated worktrees were preserved.',
                  message: {
                    id: 'interrupted-action-run-submit-restore-1',
                    kind: 'error',
                    title: 'Interrupted: Submit -> v1.9.0 -> test',
                    description: 'Interrupted before final promotion; created PRs and isolated worktrees were preserved.',
                    links: [
                      { label: 'Issue #42', url: 'https://github.com/acme/demo/issues/42' },
                      { label: 'PR #101', url: 'https://github.com/acme/demo/pull/101' },
                    ],
                  },
                  timeline: [
                    { state: 'done', label: 'Created isolated submit worktree' },
                    { state: 'failed', label: 'Running gh pr merge' },
                  ],
                  qaLog: [],
                  commits: [{
                    oid: '1111111111111111111111111111111111111111',
                    shortOid: '1111111',
                    title: 'fix(auth): validate expired tokens',
                    branch: 'fix/issue-42-auth',
                    fileIds: [],
                  }],
                  links: [
                    { label: 'Issue #42', url: 'https://github.com/acme/demo/issues/42' },
                    { label: 'PR #101', url: 'https://github.com/acme/demo/pull/101' },
                  ],
                  canRetryRemaining: false,
                }],
                warning: null,
              };
            },
            async dismissSessionDone(_target, runId, messageId) {
              dismissedActions.push({ runId, messageId });
            },
          },
        }));
      });
      await tick();
      const restoredPill = document.querySelector<HTMLButtonElement>('.message-collapsed');
      assert(
        Boolean(restoredPill) && (restoredPill?.textContent ?? '').includes('Interrupted: Submit -> v1.9.0 -> test'),
        `Cold-restored interrupted submit session did not surface collapsed dock chip (pill=${restoredPill?.textContent})`,
      );
      await clickElement(restoredPill!);
      const expandedText = document.querySelector('.message-expanded')?.textContent ?? '';
      assert(
        expandedText.includes('Issue #42') && expandedText.includes('PR #101'),
        `Expanded restored submit session did not preserve Issue/PR links (text=${expandedText})`,
      );
      const okBtn = [...document.querySelectorAll<HTMLButtonElement>('.message-expanded button')].find((b) =>
        /dismiss|got it|close|acknowledge/i.test(b.getAttribute('aria-label') ?? b.textContent ?? ''),
      );
      assert(Boolean(okBtn), 'Expected dismiss button on restored interrupted custom action card');
      await clickElement(okBtn!);
      assert(
        !document.querySelector('.message-collapsed')
          && dismissedActions.length === 1
          && dismissedActions[0].runId === 'run-submit-restore-1'
          && dismissedActions[0].messageId === 'interrupted-action-run-submit-restore-1',
        `Dismissing restored submit session did not persist dismissal (${JSON.stringify(dismissedActions)})`,
      );
      checks.push('Phase 3 Cold Restart: restored interrupted submit session chip, preserved Issue/PR links, and persisted dismissal');
    }
  }
  await checkDraftCancellation(harness);
}
