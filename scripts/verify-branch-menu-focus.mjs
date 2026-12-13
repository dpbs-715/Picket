import assert from 'node:assert/strict';

// Trusted input is needed here: element.click() does not set the browser's focus modality.
export async function verifyBranchMenuFocus({ send, evaluate, navigate, capture }) {
  const waitFor = (condition, message) => evaluate(`new Promise((resolve, reject) => {
    const deadline = performance.now() + 4000;
    function inspect() {
      const ready = (${condition});
      if (ready) resolve(ready);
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
    const { x, y } = await waitFor(`(() => {
      const button = document.querySelector(${JSON.stringify(selector)});
      if (!button) return null;
      const { left, top, width, height } = button.getBoundingClientRect();
      if (!width || !height) return null;
      const x = left + width / 2;
      const y = top + height / 2;
      return button.contains(document.elementFromPoint(x, y)) ? { x, y } : null;
    })()`, `Expected pointer input to reach ${selector}`);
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

  for (const [mode, width, height, trigger, surface] of [
    ['full', 400, 480, '.branch-anchor > button', '.branch-menu'],
    ['wide', 720, 540, '.branch-anchor > button', '.branch-menu'],
    ['compact', 400, 270, '.compact-branch-button', '.compact-branches-drawer'],
  ]) {
    const localGroup = `${surface} .branch-group-toggle`;
    const search = `${surface} .branch-picker-search input`;
    const selected = `${surface} [data-branch-group="local"] .branch-item[aria-pressed="true"]`;
    const actions = mode === 'wide' ? '.branch-action-menu[data-open]' : '.branch-inline-actions';
    const geometry = () => evaluate(`(() => {
      const picker = document.querySelector('${surface}');
      const list = picker.querySelector('.branch-picker-list');
      return { width: picker.offsetWidth, height: picker.offsetHeight, scroll: list.scrollTop, page: document.scrollingElement.scrollTop };
    })()`);
    const waitForActions = (open) => waitFor(`!!document.querySelector('${actions}') === ${open}`, `${mode}: branch actions should be ${open ? 'open' : 'closed'}`);
    const outlined = `${trigger}:focus-visible, ${surface} button:focus-visible`;
    const waitForOpen = (open) => waitFor(
      `document.querySelector('${trigger}')?.getAttribute('aria-expanded') === '${open}'`,
      `${mode}: branch picker should be ${open ? 'open' : 'closed'}`,
    );
    const waitForGroup = (group) => waitFor(`(() => {
      const panel = document.querySelector('${surface} .motion-collapse:has([data-branch-group="${group}"])');
      return panel && !panel.hasAttribute('data-starting-style') && !panel.hasAttribute('data-ending-style')
        && panel.getAnimations().every(animation => animation.playState === 'finished');
    })()`, `${mode}: the ${group} group finishes expanding`);
    const assertPointerFocus = async (message) => {
      await afterFocus();
      assert(await evaluate(`[...document.querySelectorAll('${outlined}')].every(button => getComputedStyle(button).outlineStyle === 'none')`),
        `${mode}: ${message}`);
    };
    const expectSearchFocus = async () => {
      await waitFor(active(search), `${mode}: keyboard opening focuses the branch search`);
      assert(await evaluate(`getComputedStyle(document.activeElement.closest('.branch-picker-search')).boxShadow !== 'none'`),
        `${mode}: branch search gets the shared field focus ring`);
    };
    const expectKeyboardOutline = async (selector) => {
      await waitFor(active(`${selector}:focus-visible`), `${mode}: expected visible keyboard focus on ${selector}`);
      assert(await evaluate(`(() => {
        const style = getComputedStyle(document.activeElement);
        return style.outlineStyle === 'solid' && parseFloat(style.outlineWidth) >= 2 && parseFloat(style.outlineOffset) <= 0;
      })()`), `${mode}: the keyboard outline on ${selector} must stay inside the control`);
    };

    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await navigate(`scenario=${mode === 'compact' ? 'compact' : 'typing'}&liquid-glass`);
    await waitForOpen(false);
    if (mode !== 'wide') {
      await evaluate(`document.querySelector('.action-split-toggle').focus()`);
      for (const [selector, modifiers] of [['.action-split-main', 8], ['.action-split-toggle', 0]]) {
        await press('Tab', 9, modifiers);
        await waitFor(active(`${selector}:focus-visible`), `${mode}: keyboard access to ${selector}`);
        assert(await evaluate(`(() => {
          const button = document.activeElement;
          const style = getComputedStyle(button);
          return style.outlineStyle === 'solid' && parseFloat(style.outlineWidth) >= 2
            && getComputedStyle(button.closest('.primary-button-group')).overflow === 'visible';
        })()`), `${mode}: the split button must not clip the keyboard focus ring`);
      }
    }
    await click(trigger);
    await waitForOpen(true);
    await assertPointerFocus('mouse opening must not show a keyboard focus ring');
    assert(await evaluate(`!(${active(`${surface} button, ${search}`)})`), `${mode}: mouse opening must not redirect keyboard focus to the picker`);
    await click(localGroup);
    await waitFor(`document.querySelector('${localGroup}')?.getAttribute('aria-expanded') === 'false'`, `${mode}: mouse should collapse the local group`);
    await assertPointerFocus('clicking the local group must not show a keyboard focus ring');
    await click(localGroup);
    await waitFor(`document.querySelector('${localGroup}')?.getAttribute('aria-expanded') === 'true'`, `${mode}: mouse should expand the local group again`);
    await waitFor(`document.querySelector(${JSON.stringify(selected)})?.checkVisibility()`, `${mode}: the current branch remains selected`);
    await waitForGroup('local');
    await evaluate(`document.querySelector('${surface} .branch-picker-list').scrollTop = 12`);
    const listGeometry = await geometry();
    await click(selected);
    await waitForActions(true);
    await waitForOpen(true);
    await assertPointerFocus('mouse selection must not flash the branch button focus ring');
    assert.deepEqual(await geometry(), listGeometry, `${mode}: opening branch actions must preserve the frame and list scroll position`);
    if (mode === 'wide') {
      await waitFor(`document.querySelector('${actions}').getBoundingClientRect().left >= document.querySelector('${surface}').getBoundingClientRect().right + 4`,
        'A side menu does not overlap the picker or sit over its scrollbar');
    }
    await capture?.(`branch-actions-${mode}.png`);
    await click(trigger);
    await waitForOpen(false);

    await evaluate(`document.querySelector('${trigger}').focus()`);
    await press('Tab', 9, 8); // Shift+Tab out, then Tab back with real keyboard input.
    await press('Tab', 9);
    await expectKeyboardOutline(trigger);
    await press('Enter', 13);
    await waitForOpen(true);
    await expectSearchFocus();
    const searchHeight = (await geometry()).height;
    await send('Input.insertText', { text: 'RECONCILE' });
    await waitFor(`!!document.querySelector('${surface} .remote-branch-leaf[title="upstream/feat/reconcile"]') && !document.querySelector('${surface} [data-branch-group="local"]')`,
      `${mode}: typing filters branches without requiring group expansion`);
    assert.equal((await geometry()).height, searchHeight, `${mode}: searching must not change picker height`);
    await press('Escape', 27);
    await waitFor(`document.querySelector('${search}')?.value === ''`, `${mode}: Escape clears an active search`);
    await waitForOpen(true);
    await expectSearchFocus();
    await press('Tab', 9);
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
    await expectSearchFocus();
    await press('Tab', 9);
    await expectKeyboardOutline(localGroup);
    await click(localGroup);
    await waitFor(`document.querySelector('${localGroup}')?.getAttribute('aria-expanded') === 'false'`, `${mode}: click should collapse the keyboard-focused group`);
    await assertPointerFocus('mouse clicks must clear a keyboard outline on the same group');
    await press('Enter', 13);
    await expectKeyboardOutline(localGroup);
    await press('Tab', 9);
    await expectKeyboardOutline(selected);
    // Keyboard focus can reach a row before the expanding panel reveals it to the pointer.
    await waitForGroup('local');
    await click(selected);
    await waitForActions(true);
    await waitForOpen(true);
    await assertPointerFocus('selecting a keyboard-focused branch with the mouse must not transfer its outline');
    assert(await evaluate(`!(${active(trigger)})`), `${mode}: mouse selection must not automatically refocus the branch button`);
    await click(trigger);
    await waitForOpen(false);
    await waitFor(`!document.querySelector('${surface}')`, `${mode}: the closing picker should leave the page`);

    await evaluate(`document.querySelector('${trigger}').focus()`);
    await press('Enter', 13);
    await waitForOpen(true);
    await expectSearchFocus();
    await press('Tab', 9);
    await expectKeyboardOutline(localGroup);
    await press('Tab', 9);
    await expectKeyboardOutline(selected);
    await press('Enter', 13);
    await waitForActions(true);
    await press('Escape', 27);
    await waitForActions(false);
    await waitForOpen(true);
    await expectKeyboardOutline(selected);
    await press('Escape', 27);
    await waitForOpen(false);
    await expectKeyboardOutline(trigger);

    await click(trigger);
    await waitForOpen(true);
    await evaluate(`Array.from(document.querySelectorAll('${surface} .branch-group-toggle'))[1].click()`);
    await waitForGroup('remote');
    const remoteFolder = `${surface} .remote-branch-folder[title="feat"]`;
    await evaluate(`(() => { const folder = document.querySelector(${JSON.stringify(remoteFolder)}); if (folder.getAttribute('aria-expanded') === 'false') folder.click(); })()`);
    const remote = `${surface} .remote-branch-leaf[title="upstream/feat/reconcile"]`;
    await waitFor(`!!document.querySelector(${JSON.stringify(remote)})`, `${mode}: remote branch is visible`);
    await evaluate(`document.querySelector(${JSON.stringify(remote)}).scrollIntoView({ block: 'nearest' })`);
    const remoteGeometry = await geometry();
    await click(remote);
    await waitForActions(true);
    const remoteActions = `${actions} [data-branch-action]`;
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll(${JSON.stringify(remoteActions)}), item => item.textContent.trim())`), ['Checkout'],
      `${mode}: the remote menu presents only the applicable local checkout`);
    assert.deepEqual(await geometry(), remoteGeometry, `${mode}: remote actions must also keep the picker steady`);
    await capture?.(`branch-remote-actions-${mode}.png`);
    await press('Escape', 27);
    await waitForActions(false);
    await waitForOpen(true);

    if (capture) {
      await evaluate(`(() => { const groups = document.querySelectorAll('${surface} .branch-group-toggle'); groups[1].click(); groups[2].click(); })()`);
      await waitForGroup('worktree');
      await evaluate(`(() => { const list = document.querySelector('${surface} .branch-picker-list'); list.scrollTop = list.scrollHeight; })()`);
      await afterFocus();
      await capture(`branch-worktrees-${mode}.png`);
    }
  }
}
