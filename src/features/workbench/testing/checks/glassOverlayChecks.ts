import { act } from 'react';
import desktopCanvas from '../../../../../shared/desktop-canvas.json';
import { getMessages } from '../../../../i18n/messages';
import { disconnectedBackend } from '../backend';
import { fixture } from '../fixtures';
import { assert, click, clickElement, createControlledWindow, openSettingsTab, pressKey, type BrowserCheckHarness } from './harness';

export async function runGlassOverlayChecks({ checks, mount, setInstantMotion, waitUntil }: BrowserCheckHarness) {
  const t = getMessages('en');
  const transparent = 'rgba(0, 0, 0, 0)';
  const solidRequested = matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more)').matches;
  const activePage = () => document.querySelector<HTMLElement>('.overlay:not([inert])');
  const expectPage = async (title: string, solidBackground: string) => {
    await waitUntil(() => activePage()?.querySelector('h1')?.textContent === title, `glass page: ${title}`);
    const page = activePage()!;
    assert(getComputedStyle(page).backgroundColor === (solidRequested ? solidBackground : 'rgba(0, 0, 0, 0)'),
      `${title} must share the workbench material`);
    const backLayer = document.querySelector('.workbench-content');
    const layers = [...document.querySelectorAll('.overlay[inert]'), ...(backLayer ? [backLayer] : [])];
    assert(layers.every((layer) => getComputedStyle(layer).visibility === (solidRequested ? 'visible' : 'hidden')),
      `Content behind ${title} must not show through glass`);
    return page;
  };
  const expectSolidField = (page: HTMLElement, selector: string) => {
    const field = page.querySelector(selector);
    assert(field && getComputedStyle(field).backgroundColor.startsWith('rgb('),
      `The form control ${selector} must have its own solid background`);
    assert(getComputedStyle(page.querySelector('.overlay-footer')!).backgroundColor.includes(' / 0.5)'),
      'The form footer must have a translucent tint behind its controls');
  };
  const expectFrosted = async (selector: string) => {
    await waitUntil(() => !!document.querySelector(selector), `floating glass: ${selector}`);
    const surface = document.querySelector<HTMLElement>(selector)!;
    const style = getComputedStyle(surface);
    const radius = style.getPropertyValue('--picket-picker-radius').trim();
    const filter = style.getPropertyValue('--picket-picker-filter').trim();
    const tintMatches = style.borderRadius === radius
      && (solidRequested
        ? style.backgroundImage === 'none' && style.borderBlockStartColor === style.borderInlineStartColor
        : style.backgroundImage.startsWith('linear-gradient(') && / \/ 0\.\d+\)\)$/.test(style.backgroundImage)
          && style.borderBlockStartColor !== style.borderInlineStartColor);
    assert(style.backdropFilter === filter && tintMatches,
      `${selector} must use its shared frosted surface unless the user requests a solid surface`);
    return surface;
  };
  const expectCurrentAction = (picker: HTMLElement, selector: string) => {
    const option = picker.querySelector(selector);
    assert(option?.querySelector('.action-picker-check')
      && getComputedStyle(option).backgroundColor !== 'rgba(0, 0, 0, 0)',
    'The current action needs a check and its own selection tint');
  };
  const expectSeparatedRows = (picker: HTMLElement, selector: string) => {
    const rows = [...picker.querySelectorAll<HTMLButtonElement>(selector)];
    assert(rows.length >= 2 && rows.slice(1).every((row, index) =>
      row.getBoundingClientRect().top - rows[index].getBoundingClientRect().bottom >= 1.5),
    `${picker.className} must leave space between adjacent row highlights`);
    return rows;
  };
  const review = { id: 'review', label: 'Review', prompt: 'Check the changes' };
  const pickerFixture = (scenario: 'typing' | 'compact', theme: 'dark' | 'light') => {
    const state = fixture(scenario);
    state.repositorySettings.orders = { ...state.repositorySettings.orders, customActions: [review] };
    return { ...state, liquidGlass: true, theme };
  };
  const dark = `rgb(${desktopCanvas.dark.join(', ')})`;
  const light = `rgb(${desktopCanvas.light.join(', ')})`;

  setInstantMotion(false);
  try {
    await mount(pickerFixture('typing', 'dark'));
    await clickElement(document.querySelector<HTMLElement>('.repository-button')!);
    const projectMenu = await expectFrosted('.repository-menu');
    assert(projectMenu.querySelector('.repository-menu-item[aria-current="true"]'), 'The current repository must be announced');
    const projectSelection = getComputedStyle(projectMenu.querySelector('[data-current]')!).backgroundColor;
    const projectMark = getComputedStyle(projectMenu.querySelector('.repository-menu-current')!).color;
    await pressKey(projectMenu, 'Escape');
    await waitUntil(() => !document.querySelector('.repository-menu'), 'glass repository menu closed');

    await clickElement(document.querySelector<HTMLElement>('.model-button')!);
    const modelMenu = await expectFrosted('.model-menu');
    const currentModel = modelMenu.querySelector('button[aria-pressed="true"]')!;
    assert(currentModel.getAttribute('aria-current') === 'true'
      && getComputedStyle(currentModel).backgroundColor === projectSelection
      && getComputedStyle(currentModel.querySelector('.icon')!).color === projectMark,
    'The current project and model must share the same selection styling');
    expectSeparatedRows(modelMenu, ':scope > button[aria-pressed]');
    await pressKey(modelMenu, 'Escape');
    await waitUntil(() => !document.querySelector('.model-menu'), 'glass model menu closed');

    await click(t.header.settings);
    const settings = await expectPage(t.settings.title, dark);
    await openSettingsTab('models');
    await click('Delete connection Anthropic');
    const confirmation = document.querySelector<HTMLElement>('.provider-delete-confirm')!;
    assert(confirmation && !/rgba\(| \/ /.test(getComputedStyle(confirmation).backgroundColor),
      'Delete confirmation should keep a solid warning surface when the window is glass');
    await pressKey(confirmation, 'Escape');
    await waitUntil(() => !document.querySelector('.provider-delete-confirm'), 'glass confirmation closed');
    await click('Provider');
    const provider = await expectPage('Add Provider', dark);
    expectSolidField(provider, 'input[type="password"]');
    assert(settings.isConnected && settings.inert, 'Settings must stay mounted while configuring a model');
    await clickElement(provider.querySelector<HTMLElement>('[data-overlay-back]')!);
    assert(await expectPage(t.settings.title, dark) === settings
      && settings.querySelector('[data-settings-tab="models"]')?.getAttribute('aria-selected') === 'true',
      'Back must reveal the same Settings instance and selected tab');
    await click(t.common.closeOverlay(t.settings.title));
    await waitUntil(() => !document.querySelector('.overlay'), 'glass Settings closed');
    assert(getComputedStyle(document.querySelector('.workbench-content')!).visibility === 'visible',
      'The workbench must be visible again after closing Settings');

    await click(t.footer.switchActionAriaLabel);
    const actionMenu = await expectFrosted('.action-switcher-menu');
    const [currentAction, nextAction] = expectSeparatedRows(actionMenu, '.action-picker-choice');
    await act(async () => { currentAction.focus(); });
    await pressKey(currentAction, 'ArrowDown');
    await waitUntil(() => nextAction.hasAttribute('data-highlighted') && getComputedStyle(nextAction).backgroundColor !== transparent,
      'highlight the neighboring action without changing the current selection');
    expectCurrentAction(actionMenu, '[aria-current="true"]');
    await click(t.footer.manageActionsMenuItem);
    const manager = await expectPage(t.actions.manageModalTitle, dark);
    await click(t.actions.modeManual);
    const action = await expectPage(t.actions.newModalTitle, dark);
    expectSolidField(action, 'textarea');
    assert(manager.isConnected && manager.inert, 'The action manager must stay mounted behind its editor');
    await click(t.common.closeOverlay(t.actions.newModalTitle));
    await waitUntil(() => !document.querySelector('.overlay'), 'glass action stack closed');

    await clickElement(document.querySelector<HTMLElement>('[data-main-view="run"]')!);
    await click(t.run.addManualButton);
    expectSolidField(await expectPage(t.run.modalNewTitle, dark), 'textarea');

    const withAction = pickerFixture('typing', 'dark');
    const [tree] = withAction.worktrees;
    tree.files = tree.files.map((file, index) => index === 0 ? { ...file, localKeep: true } : file);
    withAction.repositorySettings[tree.repositoryId] = {
      ...withAction.repositorySettings[tree.repositoryId], activeActionId: review.id,
    };
    await mount(withAction);
    const keep = document.querySelector<HTMLElement>('.local-keep-section')!;
    const context = document.querySelector<HTMLElement>('.action-context-strip')!;
    const instruction = context.querySelector<HTMLButtonElement>('.action-context-pill')!;
    const rowColor = solidRequested ? dark : transparent;
    assert(
      getComputedStyle(keep).backgroundColor === rowColor
        && getComputedStyle(context).backgroundColor === rowColor
        && getComputedStyle(instruction).backgroundColor !== transparent
        && instruction.getBoundingClientRect().width < context.getBoundingClientRect().width - 20,
      'Local Keep and the action row must share the workbench glass, with tint only behind the action control',
    );
    await clickElement(keep.querySelector<HTMLButtonElement>('.local-keep-header')!);
    await waitUntil(() => !!keep.querySelector('.local-keep-row'), 'glass Local Keep expands');
    await clickElement(instruction);
    await waitUntil(() => context.querySelector('.custom-action-prompt-preview')?.textContent === review.prompt, 'glass action instructions expand');
    assert(getComputedStyle(context.querySelector('.action-context-drawer')!).backgroundColor === transparent,
      'Expanding the action instructions must not add another full-width band');

    const expectMessageSheet = (railSelector: string) => {
      const sheet = document.querySelector('.d2-sheet')!;
      const style = getComputedStyle(sheet);
      const rail = getComputedStyle(sheet.querySelector(railSelector)!).backgroundColor;
      const bounds = sheet.getBoundingClientRect();
      const wrap = sheet.parentElement!.getBoundingClientRect();
      assert(style.backdropFilter === style.getPropertyValue('--picket-floating-filter').trim()
        && (solidRequested
          ? style.backgroundImage === 'none' && style.borderBlockStartColor === style.borderInlineStartColor
          : style.backgroundImage.startsWith('linear-gradient(') && style.borderBlockStartColor !== style.borderInlineStartColor
            && rail === transparent)
        && style.borderRadius === style.getPropertyValue('--picket-picker-radius').trim()
        && bounds.left > wrap.left && bounds.right < wrap.right && bounds.bottom < wrap.bottom,
      'The message dock must draw one inset, fully rounded sheet without separate glass bars');
      const strip = document.querySelector<HTMLElement>('.action-context-strip')!;
      assert(strip.inert && getComputedStyle(strip).visibility === (solidRequested ? 'visible' : 'hidden'),
        'The expanded sheet must not show the inactive prompt through the glass');
      return style.backgroundImage;
    };
    await mount({ ...fixture('running'), liquidGlass: true, theme: 'dark' });
    const darkSheet = expectMessageSheet('.d2-progress-pinned');
    const prompt = document.querySelector<HTMLTextAreaElement>('.prompt-textarea')!;
    const draft = prompt.value;
    await click(t.dock.collapseMessage);
    await waitUntil(() => !document.querySelector('.d2-sheet'), 'glass message sheet closed');
    assert(prompt === document.querySelector('.prompt-textarea') && prompt.value === draft
      && getComputedStyle(prompt).visibility === 'visible',
    'Collapsing the sheet must return the same prompt without losing the draft');

    await mount({ ...fixture('question'), liquidGlass: true, theme: 'light' });
    const lightSheet = expectMessageSheet('.d2-bottom');
    assert((solidRequested || lightSheet !== darkSheet)
      && getComputedStyle(document.querySelector('.d2-composer')!).backgroundColor.startsWith('rgb('),
    'The question sheet must follow the theme and keep a solid input surface');

    await mount(pickerFixture('compact', 'light'), disconnectedBackend, createControlledWindow().controller);
    const projectTrigger = document.querySelector<HTMLElement>('.compact-repo-button')!;
    await clickElement(projectTrigger);
    const projectDrawer = await expectFrosted('.compact-projects-drawer');
    assert(projectDrawer.querySelector('.repository-menu-item[aria-pressed="true"] .repository-menu-current')
      && getComputedStyle(projectDrawer).marginInlineStart === '6px',
    'The Compact project picker keeps its selected project and inset edge');
    await clickElement(projectTrigger);
    await waitUntil(() => !document.querySelector('.compact-projects-drawer'), 'Compact project picker closed');
    await click(t.footer.switchActionAriaLabel);
    const actionDrawer = await expectFrosted('.compact-actions-drawer');
    expectCurrentAction(actionDrawer, '.compact-action-item[aria-current="true"]');
    expectSeparatedRows(actionDrawer, '.compact-action-item');
    await click(t.footer.switchActionAriaLabel);
    await waitUntil(() => !document.querySelector('.compact-actions-drawer'), 'Compact action picker closed');
    await click(t.header.settings);
    const standalone = await expectPage(t.settings.title, light);
    assert(standalone.dataset.overlayVariant === 'standalone'
      && !document.querySelector('.workbench-content, .compact-bar')
      && (solidRequested || getComputedStyle(document.querySelector('.workbench')!).backgroundImage.startsWith('linear-gradient(')),
      'Settings opened from Compact Mode must reveal the same glass without mounting the workbench');
    checks.push('Glass pages and overlays: integrated Local Keep and action rows, one rounded message sheet in both themes, matching pickers, solid inputs, and no content show-through');
  } finally {
    setInstantMotion(true);
  }
}
