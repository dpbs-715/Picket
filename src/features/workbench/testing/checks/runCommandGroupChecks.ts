import { act } from 'react';
import { RUN_COMMAND_LIMITS } from '../../../../../shared/run-protocol';
import { fixture } from '../fixtures';
import { assert, button, click, clickElement, tick, type, type BrowserCheckHarness } from './harness';

function currentDialog() {
  const dialog = document.querySelector<HTMLElement>('.overlay:not([inert])');
  assert(dialog, 'Missing run command dialog');
  return dialog;
}

function groupInput() {
  const input = currentDialog().querySelector<HTMLInputElement>('input[role="combobox"]');
  assert(input, 'Missing editable group combobox');
  return input;
}

async function press(input: HTMLElement, key: string) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  await act(async () => { input.dispatchEvent(event); });
  return event.defaultPrevented;
}

export async function runRunCommandGroupChecks({ mount, checks, zh, waitUntil }: BrowserCheckHarness) {
  const state = fixture('typing');
  state.theme = 'dark';
  const settings = state.repositorySettings[state.worktrees[0].repositoryId];
  settings.runCommands = [
    { id: 'run-build', label: 'Build', command: 'mvn package', group: 'Maven' },
    { id: 'run-verify', label: 'Verify', command: 'mvn verify', group: 'Maven' },
    { id: 'run-api', label: 'API', command: 'mvn spring-boot:run', group: 'Spring Boot' },
  ];
  await mount(state);
  await clickElement(document.querySelector<HTMLButtonElement>('[data-main-view="run"]')!);
  await click('Add Command');
  const input = groupInput();
  assert(input.labels?.[0]?.textContent === 'Group (optional)' && input.maxLength === RUN_COMMAND_LIMITS.maxGroupChars,
    'The group combobox must keep the form label and group length limit');
  type(currentDialog().querySelector<HTMLInputElement>('[data-autofocus]')!, 'Local API');
  type(currentDialog().querySelector<HTMLTextAreaElement>('textarea')!, 'echo local-api');
  await act(async () => { input.focus(); });
  await press(input, 'ArrowDown');

  const options = () => [...currentDialog().querySelectorAll<HTMLElement>('[role="option"]')];
  await waitUntil(() => options().length === 2, 'deduplicated group suggestions');
  const list = currentDialog().querySelector('[role="listbox"]');
  assert(input.getAttribute('aria-controls') === list?.id && !currentDialog().querySelector('datalist'),
    'The portaled listbox must be linked to the input and stay inside the dialog');
  const popup = currentDialog().querySelector<HTMLElement>('[data-slot="combobox-content"]')!;
  await waitUntil(() => {
    const anchor = input.getBoundingClientRect();
    const panel = popup.getBoundingClientRect();
    const row = options()[0].getBoundingClientRect();
    return Math.abs(panel.width - anchor.width) <= 1 && Math.abs(panel.left - anchor.left) <= 1
      && document.elementFromPoint(row.left + 12, row.top + row.height / 2)?.closest('[role="option"]') === options()[0];
  }, 'group popup aligned with its input and visible above the form');
  const darkBackground = getComputedStyle(popup).backgroundColor;

  type(input, 'spring');
  await waitUntil(() => options().length === 1 && options()[0].textContent === 'Spring Boot', 'group filtering');
  await press(input, 'ArrowDown');
  assert(await press(input, 'Enter') && input.value === 'Spring Boot', 'Enter must select a group without submitting the form');
  assert(input.getAttribute('aria-expanded') === 'false' && document.activeElement === input,
    'Choosing a suggestion must close the list and leave focus in the field');
  await click('Save Command');
  assert(document.querySelector('[data-run-group="Spring Boot"]')?.textContent?.includes('Local API'),
    'Save must keep the selected existing group');

  // The same field is used for edits. A custom group must survive popup dismissal and form save.
  await mount({ ...state, theme: 'light', locale: 'zh' });
  await clickElement(document.querySelector<HTMLButtonElement>('[data-main-view="run"]')!);
  const mavenGroup = document.querySelector('[data-run-group="Maven"]')!;
  await clickElement(mavenGroup.querySelector<HTMLButtonElement>(`[aria-label="${zh.run.editAction}"]`)!);
  const editInput = groupInput();
  assert(editInput.value === 'Maven', 'Edit must start with the saved group');
  const toggle = button(zh.run.groupSuggestions);
  await act(async () => {
    toggle.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
  });
  await waitUntil(() => options().length === 2, 'toggle opens the full group list');
  const lightPopup = currentDialog().querySelector<HTMLElement>('[data-slot="combobox-content"]')!;
  assert(getComputedStyle(lightPopup).backgroundColor !== darkBackground, 'The popup must follow the Picket theme');
  await clickElement(options().find((option) => option.textContent === 'Spring Boot')!);
  assert(groupInput().value === 'Spring Boot', 'Clicking an existing group must fill the input');
  await act(async () => { editInput.focus(); });
  await press(editInput, 'ArrowDown');
  type(editInput, '本地开发');
  await waitUntil(() => lightPopup.isConnected
    ? lightPopup.textContent?.includes(zh.run.groupNoMatches) === true
    : currentDialog().textContent?.includes(zh.run.groupNoMatches) === true, 'localized empty suggestion list');
  await press(editInput, 'Escape');
  assert(editInput.getAttribute('aria-expanded') === 'false' && groupInput().value === '本地开发',
    'Escape must close only the list and preserve a custom group draft');
  await click(zh.run.saveButton);
  assert(document.querySelector('[data-run-group="本地开发"]')?.textContent?.includes('Build'),
    'Saving an edit must accept a custom group without an extra selection step');

  await mount(fixture('typing'));
  await clickElement(document.querySelector<HTMLButtonElement>('[data-main-view="run"]')!);
  await click('Add Command');
  assert(!groupInput().disabled && !currentDialog().querySelector('[data-slot="combobox-trigger"]'),
    'An empty repository must have an editable optional group but no empty group picker');
  const footerError = () => currentDialog().querySelector('.overlay-footer .form-result.danger[role="alert"]');
  await click('Save Command');
  assert(footerError()?.textContent === 'Enter a name for this run command.', 'Missing name must be reported in the pinned Run footer');
  type(currentDialog().querySelector<HTMLInputElement>('[data-autofocus]')!, 'Ungrouped command');
  assert(!footerError(), 'Editing the name must clear the error');
  await click('Save Command');
  assert(footerError()?.textContent === 'Enter the command to execute.', 'Missing command must be reported in the footer');
  type(currentDialog().querySelector<HTMLTextAreaElement>('textarea')!, 'echo ungrouped');
  assert(!footerError(), 'Editing the command must clear the error');
  await click('Save Command');
  await tick();
  assert(document.querySelector('.run-service-card')?.textContent?.includes('Ungrouped command'),
    'The group must still be optional when adding the first command');
  checks.push('Run command group combobox: dark/light, mouse and keyboard selection, free text, and optional group');
}
