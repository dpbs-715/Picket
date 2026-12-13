import { act } from 'react';
import { fixture } from '../fixtures';
import { assert, click, clickElement, openSettingsTab, pressKey, type BrowserCheckHarness } from './harness';

function fieldTreatment(surface: Element) {
  const { borderTopColor: border, boxShadow: halo, outlineStyle: outline } = getComputedStyle(surface);
  return JSON.stringify({ border, halo, outline });
}

export async function runFormFocusChecks({ mount, waitUntil, checks }: BrowserCheckHarness) {
  for (const theme of ['dark', 'light'] as const) {
    await mount({ ...fixture('typing'), theme, liquidGlass: theme === 'dark' });
    const prompt = document.querySelector<HTMLTextAreaElement>('.prompt-textarea')!;
    await act(async () => { prompt.focus(); });
    await waitUntil(() => getComputedStyle(prompt.parentElement!).boxShadow !== 'none', `${theme} prompt focus halo`);
    // Let the reference field's border and halo finish transitioning before comparing them.
    await Promise.all(prompt.parentElement!.getAnimations().map((animation) => animation.finished));
    const expected = fieldTreatment(prompt.parentElement!);
    const expectFocus = async (target: HTMLElement, surface: Element = target) => {
      await act(async () => { target.focus(); });
      await waitUntil(() => fieldTreatment(surface) === expected, `${theme} ${target.getAttribute('data-slot') || target.className} matches prompt focus`);
      assert(document.activeElement === target, 'A styled field must keep its actual focus');
      if (surface !== target) {
        const style = getComputedStyle(target);
        assert(style.boxShadow === 'none' && style.outlineStyle === 'none', 'A grouped field must not add another ring inside the frame');
      }
    };

    await click('Settings');
    await openSettingsTab('models');
    await click('Provider');
    const input = document.querySelector<HTMLInputElement>('[data-field="connection-name"]')!;
    await waitUntil(() => document.activeElement === input && fieldTreatment(input) === expected,
      `${theme} Add Provider focuses the connection name with a prompt-style halo`);
    await act(async () => { document.querySelector<HTMLButtonElement>('.provider-grid [data-checked]')!.focus(); });
    const rest = fieldTreatment(input);
    const before = input.getBoundingClientRect();
    await expectFocus(input);
    assert(input.getBoundingClientRect().height === before.height && rest !== fieldTreatment(input), 'A focus ring must not resize the field');
    await clickElement(document.querySelector<HTMLButtonElement>('.advanced-toggle')!);
    const select = document.querySelector<HTMLButtonElement>('[data-field="api-format"]')!;
    await expectFocus(select);
    assert(fieldTreatment(input) === rest, 'The previous field must clear its ring after focus moves');
    await pressKey(select, 'ArrowDown');
    await waitUntil(() => !!document.activeElement?.closest('[data-slot="select-content"]'), `${theme} focused Select popup`);
    const popup = document.querySelector<HTMLElement>('[data-slot="select-content"]')!;
    assert(getComputedStyle(popup).boxShadow !== 'none' && Number(getComputedStyle(popup.closest('[data-slot="select-positioner"]')!).zIndex) > 30,
      `${theme} Select has a visible elevated surface`);
    assert(fieldTreatment(select) === expected, 'The Select trigger must stay highlighted while focus is in its popup');
    await pressKey(document.activeElement as HTMLElement, 'Escape');
    await waitUntil(() => document.activeElement === select && fieldTreatment(select) === expected, 'Escape returns focus to the Select trigger');

    await mount({ ...fixture('typing'), theme });
    await clickElement(document.querySelector<HTMLButtonElement>('[data-main-view="run"]')!);
    await click('Add Command');
    await expectFocus(document.querySelector<HTMLTextAreaElement>('.overlay textarea')!);
    await expectFocus(document.querySelector<HTMLInputElement>('[data-slot="combobox-input"]')!);

    await mount({ ...fixture('question'), theme });
    const reply = document.querySelector<HTMLInputElement>('.d2-composer input')!;
    await expectFocus(reply, reply.form!);
  }
  checks.push('Shared form focus: prompt-style border and halo for inputs, textareas, Select, comboboxes and grouped replies, in dark and light');
}
