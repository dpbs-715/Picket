import assert from 'node:assert/strict';

// Trusted input is needed here: element.click() does not set the browser's focus modality.
export async function verifyBranchMenuFocus({ send, evaluate, navigate }) {
  const waitFor = (condition, message) => evaluate(`new Promise((resolve, reject) => {
    const deadline = performance.now() + 4000;
    function inspect() {
      if (${condition}) resolve(true);
      else if (performance.now() >= deadline) {
        const active = document.activeElement;
        reject(new Error(${JSON.stringify(message)} + '; active: ' + active.tagName + '.' + active.className
          + '; focus-visible: ' + active.matches(':focus-visible')));
      }
      else requestAnimationFrame(inspect);
    }
    inspect();
  })`, message);
  const click = async (selector) => {
    const { x, y } = await evaluate(`(() => {
      const button = document.querySelector(${JSON.stringify(selector)});
      const { left, top, width, height } = button.getBoundingClientRect();
      return { x: left + width / 2, y: top + height / 2 };
    })()`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x, y });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x, y });
  };
  const press = async (key, windowsVirtualKeyCode, modifiers = 0) => {
    const text = key === 'Enter' ? '\r' : undefined;
    await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code: key, windowsVirtualKeyCode, text, modifiers });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode, modifiers });
  };
  const afterFocus = () => evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
  const active = (selector) => `document.activeElement.matches(${JSON.stringify(selector)})`;

  for (const [mode, height, trigger, surface] of [
    ['full', 480, '.branch-anchor > button', '.branch-menu'],
    ['compact', 270, '.compact-branch-button', '.compact-branches-drawer'],
  ]) {
    const localGroup = `${surface} .branch-group-toggle`;
    const selected = `${surface} .branch-item[aria-pressed="true"]`;
    const outlined = `${trigger}:focus-visible, ${surface} button:focus-visible`;
    const waitForOpen = (open) => waitFor(
      `document.querySelector('${trigger}')?.getAttribute('aria-expanded') === '${open}'`,
      `${mode}: branch picker should be ${open ? 'open' : 'closed'}`,
    );
    const assertPointerFocus = async (message) => {
      await afterFocus();
      assert(await evaluate(`[...document.querySelectorAll('${outlined}')].every(button => getComputedStyle(button).outlineStyle === 'none')`),
        `${mode}: ${message}`);
    };
    const expectKeyboardOutline = async (selector) => {
      await waitFor(active(`${selector}:focus-visible`), `${mode}: expected visible keyboard focus on ${selector}`);
      assert(await evaluate(`(() => {
        const style = getComputedStyle(document.activeElement);
        return style.outlineStyle === 'solid' && parseFloat(style.outlineWidth) >= 2 && parseFloat(style.outlineOffset) <= 0;
      })()`), `${mode}: the keyboard outline on ${selector} must stay inside the control`);
    };

    await send('Emulation.setDeviceMetricsOverride', { width: 400, height, deviceScaleFactor: 1, mobile: false });
    await navigate(`scenario=${mode === 'compact' ? 'compact' : 'typing'}&liquid-glass`);
    await waitForOpen(false);
    await click(trigger);
    await waitForOpen(true);
    await assertPointerFocus('mouse opening must not show a keyboard focus ring');
    assert(await evaluate(`!(${active(`${surface} button`)})`), `${mode}: mouse opening must not focus a branch group or row`);
    await click(localGroup);
    await waitFor(`document.querySelector('${localGroup}')?.getAttribute('aria-expanded') === 'false'`, `${mode}: mouse should collapse the local group`);
    await assertPointerFocus('clicking the local group must not show a keyboard focus ring');
    await click(localGroup);
    await waitFor(`document.querySelector('${localGroup}')?.getAttribute('aria-expanded') === 'true'`, `${mode}: mouse should expand the local group again`);
    await waitFor(`document.querySelector(${JSON.stringify(selected)})?.checkVisibility()`, `${mode}: the current branch remains selected`);
    await afterFocus();
    await click(selected);
    await waitForOpen(false);
    await assertPointerFocus('mouse selection must not flash the branch button focus ring');

    await evaluate(`document.querySelector('${trigger}').focus()`);
    await press('Tab', 9, 8); // Shift+Tab out, then Tab back with real keyboard input.
    await press('Tab', 9);
    await expectKeyboardOutline(trigger);
    await press('Enter', 13);
    await waitForOpen(true);
    await expectKeyboardOutline(localGroup);
    await press('Tab', 9);
    await expectKeyboardOutline(selected);
    await press('Escape', 27);
    await waitForOpen(false);
    await expectKeyboardOutline(trigger);

    await click(trigger);
    await waitForOpen(true);
    await assertPointerFocus('mouse opening must clear a previous keyboard outline on the same trigger');
    await click(trigger);
    await waitForOpen(false);
    await assertPointerFocus('mouse closing must leave the branch button without a keyboard outline');
    await press('Enter', 13);
    await waitForOpen(true);
    await expectKeyboardOutline(localGroup);
    await click(localGroup);
    await waitFor(`document.querySelector('${localGroup}')?.getAttribute('aria-expanded') === 'false'`, `${mode}: click should collapse the keyboard-focused group`);
    await assertPointerFocus('mouse clicks must clear a keyboard outline on the same group');
    await press('Enter', 13);
    await expectKeyboardOutline(localGroup);
    await press('Tab', 9);
    await expectKeyboardOutline(selected);
    await click(selected);
    await waitForOpen(false);
    await waitFor(`!document.querySelector('${surface}')`, `${mode}: the closing picker should leave the page`);
    await assertPointerFocus('selecting a keyboard-focused branch with the mouse must not transfer its outline');
    assert(await evaluate(`!(${active(trigger)})`), `${mode}: mouse selection must not automatically refocus the branch button`);

    await evaluate(`document.querySelector('${trigger}').focus()`);
    await press('Enter', 13);
    await waitForOpen(true);
    await expectKeyboardOutline(localGroup);
    await press('Tab', 9);
    await expectKeyboardOutline(selected);
    await press('Enter', 13);
    await waitForOpen(false);
    await expectKeyboardOutline(trigger);
  }
}
