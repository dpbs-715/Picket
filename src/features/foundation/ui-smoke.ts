import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { version as PACKAGE_VERSION } from '../../../package.json';
import { runGitProbe, runPiProbe } from '../../desktop/foundation';
import { readTrayState } from '../../desktop/tray';
import { desktopWindowController, setWindowPinned } from '../../desktop/window';

const LIQUID_GLASS_SWITCH = '[data-setting-liquid-glass][role="switch"]';
const SOLID_SURFACES_QUERY = '(prefers-reduced-transparency: reduce), (prefers-contrast: more)';

function waitForUi(check: () => boolean, label = 'state', timeoutMs = 8000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (check()) { resolve(); return; }
    const checkUi = () => {
      if (!check()) return;
      cleanup();
      resolve();
    };
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(`Workbench UI did not reach the expected state (${label}): ${document.querySelector('.footer-notice-announcement')?.textContent ?? ''}`));
    }, timeoutMs);
    const observer = new MutationObserver(checkUi);
    const cleanup = () => {
      clearTimeout(timeout);
      observer.disconnect();
      document.removeEventListener('focusin', checkUi);
    };
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });
    document.addEventListener('focusin', checkUi);
  });
}

function setTextarea(el: HTMLTextAreaElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function fileCheckbox(path: string): HTMLElement | null {
  return document.querySelector(`[role="checkbox"][aria-label="Select ${CSS.escape(path)}"]`);
}

const checkboxState = (element: Element | null | undefined) => element?.getAttribute('aria-checked');

function findExtraUntrackedCheckbox(): HTMLElement | undefined {
  return fileCheckbox('\u65b0 \u6587\u4ef6.ts')
    ?? [...document.querySelectorAll<HTMLElement>('.file-row .file-checkbox')].find((el) => {
      const label = el.getAttribute('aria-label') ?? '';
      return !label.includes('part.txt') && !label.includes('pnpm-lock.yaml') && !label.includes('RELEASE_NOTES.md');
    });
}

async function assertNativeHeaderAlignment(compact: boolean, options?: { checkHorizontalResize: boolean }) {
  const nativeCenters = await invoke<number[]>('read_smoke_titlebar_button_centers', options);
  const repository = document.querySelector(compact ? '.compact-repo-button' : '.repository-button');
  const tools = document.querySelectorAll(compact ? '.compact-tools .icon-button' : '.header-tools .icon-button');
  if (!repository || nativeCenters.length !== 3 || tools.length !== (compact ? 3 : 4)) {
    throw new Error('Native window buttons, repository selector, or header tools are missing');
  }
  const center = (element: Element) => {
    const { top, height } = element.getBoundingClientRect();
    return top + height / 2;
  };
  const repositoryParts = [repository, ...repository.querySelectorAll(':scope > span, :scope > svg')];
  const controls = [...repositoryParts.map(center), ...Array.from(tools, (button) => center(button.querySelector('svg') ?? button))];
  if ([...nativeCenters, ...controls].some((y) => Math.abs(y - nativeCenters[0]) > 0.25)) {
    throw new Error(`${compact ? 'Compact' : 'Full'} titlebar centers differ: native=${nativeCenters}, repository/tools=${controls}`);
  }
}

function assertWorkbenchGlassCanvas(enabled: boolean) {
  const workbench = document.querySelector<HTMLElement>('.workbench')!;
  const surface = workbench.dataset.surface;
  const overlay = workbench.querySelector('.overlay:not([inert])');
  const chrome = surface === 'standaloneSettings' ? [overlay!]
    : surface === 'compact' ? [workbench.querySelector('.compact-bar')!, workbench.querySelector('.compact-bottom')!]
      : [workbench.querySelector('.context-header')!, workbench.querySelector('.action-footer')!, ...(overlay ? [overlay] : [])];
  const solidRequested = matchMedia(SOLID_SURFACES_QUERY).matches;
  const shouldShowGlass = enabled && !solidRequested;
  const transparent = 'rgba(0, 0, 0, 0)';
  const gradient = getComputedStyle(workbench).backgroundImage;
  const backgrounds = [document.documentElement, workbench, ...chrome]
    .map((element) => getComputedStyle(element).backgroundColor);
  const matches = shouldShowGlass
    ? gradient.startsWith('linear-gradient(') && backgrounds.every((color) => color === transparent)
    : gradient === 'none' && backgrounds.every((color) => color !== transparent);
  if (!matches || workbench.hasAttribute('data-liquid-glass') !== enabled) {
    const theme = document.documentElement.dataset.theme;
    throw new Error(`WKWebView ${surface} ${theme} canvas did not match Liquid Glass (enabled=${enabled}, solidRequested=${solidRequested}, gradient=${gradient}, backgrounds=${backgrounds.join(' / ')})`);
  }
  if (shouldShowGlass && overlay
    && [...workbench.querySelectorAll('.workbench-content, .overlay[inert]')].some((layer) => getComputedStyle(layer).visibility !== 'hidden')) {
    throw new Error(`A covered page is still visible behind ${overlay.querySelector('h1')?.textContent} in WKWebView`);
  }
}

async function setGlassFromSettings(enabled: boolean) {
  document.querySelector<HTMLElement>(LIQUID_GLASS_SWITCH)!.click();
  await waitForUi(() => {
    const toggle = document.querySelector(LIQUID_GLASS_SWITCH);
    return toggle?.getAttribute('aria-checked') === String(enabled)
      && toggle.getAttribute('aria-busy') === 'false'
      && document.querySelector('.workbench')?.hasAttribute('data-liquid-glass') === enabled;
  }, `main-liquid-glass-saved-${enabled}`);
  await assertNativeHeaderAlignment(false);
  assertWorkbenchGlassCanvas(enabled);
}

async function checkDefaultWorkbench() {
  await waitForUi(() => !!document.querySelector('.workbench'), 'default-workbench-mounted');
  const text = document.querySelector('.workbench')!.textContent ?? '';
  if (!text.includes('Open Your Git Repository')
    || !text.includes('Open Local Repository')
    || !text.includes('Configure Model')
    || !document.querySelector('.action-footer .prompt-footer-toggle[aria-label="+ Prompt"]')
    || text.includes('Write Manually')
    || !!document.querySelector('.prompt-textarea')
    || !!document.querySelector('.action-dropdown')
    || !!document.querySelector('.file-row')) {
    throw new Error('Packaged workbench is not the streamlined zero-model empty state');
  }
  const window = getCurrentWindow();
  const [outerSize, scaleFactor, decorated] = await Promise.all([window.outerSize(), window.scaleFactor(), window.isDecorated()]);
  const firstRow = document.querySelector<HTMLElement>('.context-top')!;
  const repositoryButton = document.querySelector<HTMLElement>('.repository-button')!;
  if (!decorated || Math.abs(outerSize.height / scaleFactor - innerHeight) > 1
    || firstRow.getBoundingClientRect().top !== 0 || firstRow.getBoundingClientRect().height !== 38
    || repositoryButton.getBoundingClientRect().left < 78 || !firstRow.hasAttribute('data-tauri-drag-region')) {
    throw new Error('Native titlebar is not overlaid or the repository overlaps window controls');
  }
  const initialGlass = (await readTrayState()).liquidGlass;
  const supportsGlass = initialGlass !== undefined;
  if (initialGlass === false) throw new Error('Liquid Glass should be on by default for a fresh profile on supported macOS');
  assertWorkbenchGlassCanvas(supportsGlass);
  await assertNativeHeaderAlignment(false, { checkHorizontalResize: true });
  document.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')!.click();
  await waitForUi(() => !!document.querySelector('.overlay-heading h1'), 'default-settings-open');
  if (document.querySelector('.overlay-heading h1')!.getBoundingClientRect().left < 84) throw new Error('Settings overlaps native window controls');
  await waitForUi(
    () => (document.querySelector('#settings-updates-section')?.textContent ?? '').includes(`v${PACKAGE_VERSION}`),
    'settings-updates-section-ready',
  );
  if (supportsGlass) {
    const chooseTheme = async (theme: 'dark' | 'light' | 'system') => {
      const option = document.querySelector<HTMLButtonElement>(`[data-theme-option="${theme}"]`)!;
      option.click();
      await waitForUi(
        () => option.getAttribute('aria-pressed') === 'true'
          && (theme === 'system' || document.documentElement.dataset.theme === theme),
        `native-appearance-${theme}`,
      );
    };
    await waitForUi(
      () => document.querySelector(LIQUID_GLASS_SWITCH)?.getAttribute('aria-checked') === 'true',
      'liquid-glass-on-by-default',
    );
    await chooseTheme('dark');
    assertWorkbenchGlassCanvas(true);
    for (const enabled of [false, true]) await setGlassFromSettings(enabled);
    await chooseTheme('light');
    assertWorkbenchGlassCanvas(true);
    await chooseTheme('system');
    if (!(await readTrayState()).liquidGlass) throw new Error('Tray did not receive the saved Liquid Glass setting');
  } else if (document.querySelector(LIQUID_GLASS_SWITCH)) {
    throw new Error('Liquid Glass switch must be hidden when the native material is unavailable');
  }
  document.querySelector<HTMLButtonElement>('[data-settings-tab="models"]')!.click();
  await waitForUi(
    () => [...document.querySelectorAll<HTMLButtonElement>('button')].some((button) => button.textContent === 'Add First Provider'),
    'settings-models-tab-ready',
  );
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Add First Provider')!.click();
  await waitForUi(() => document.querySelectorAll('.overlay-heading h1').length === 2, 'default-provider-form-open');
  if (document.querySelectorAll('.overlay-heading h1')[1].getBoundingClientRect().left < 84) throw new Error('Provider form overlaps native window controls');
  assertWorkbenchGlassCanvas(supportsGlass);
  document.querySelector<HTMLButtonElement>('button[data-overlay-back]')!.click();
  await waitForUi(() => document.querySelectorAll('.overlay-heading h1').length === 1, 'default-provider-form-closed');
  document.querySelector<HTMLButtonElement>('button[aria-label="Close Settings"]')!.click();
  await waitForUi(() => !document.querySelector('.overlay'), 'default-settings-closed');
  if (supportsGlass) {
    repositoryButton.click();
    await waitForUi(() => !!document.querySelector('.repository-menu[data-open]'), 'native-project-picker-open');
    const picker = document.querySelector('.repository-menu')!;
    const style = getComputedStyle(picker);
    const solid = matchMedia(SOLID_SURFACES_QUERY).matches;
    const hasHighlight = style.borderBlockStartColor !== style.borderInlineStartColor;
    if (style.borderRadius !== style.getPropertyValue('--picket-picker-radius').trim()
      || (solid ? style.backgroundImage !== 'none' || hasHighlight || style.backdropFilter !== 'none'
        : !style.backgroundImage.startsWith('linear-gradient(') || !hasHighlight || style.backdropFilter === 'none')) {
      throw new Error(`Project picker did not render its glass surface in WKWebView (solid=${solid}, background=${style.backgroundImage}, blur=${style.backdropFilter})`);
    }
    picker.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await waitForUi(() => !document.querySelector('.repository-menu[data-open]'), 'native-project-picker-closed');
  }
  const wasPinned = await window.isAlwaysOnTop();
  const [initialOuterPos, initialOuterSize, pinScale] = await Promise.all([
    window.outerPosition(),
    window.outerSize(),
    window.scaleFactor(),
  ]);
  const initialLogicalHeight = initialOuterSize.height / pinScale;
  try {
    if (wasPinned) {
      await setWindowPinned(false);
    }
    await waitForUi(
      () => !!document.querySelector('button[aria-label="Collapse to Compact Mode"]:not(:disabled)')
        && !!document.querySelector('button[aria-label="Pin Window"]:not(:disabled)')
        && !!document.querySelector('button[aria-label="Settings"]:not(:disabled)'),
      'header-permanent-buttons-ready',
    );
    // 1. Pin in Full Mode toggles always-on-top + macOS all-spaces visibility only (never auto-collapses):
    document.querySelector<HTMLButtonElement>('button[aria-label="Pin Window"]')!.click();
    await waitForUi(
      () => !document.querySelector('.compact-bar') && !!document.querySelector('button[aria-label="Unpin Window"]:not(:disabled)'),
      'pin-stayed-full',
    );
    const [pinnedInFull, pinnedInFullAllSpaces, pinnedFullSize, fullResizable] = await Promise.all([
      window.isAlwaysOnTop(),
      invoke<boolean>('read_smoke_window_spaces_state'),
      window.outerSize(),
      window.isResizable(),
    ]);
    if (!pinnedInFull || !pinnedInFullAllSpaces || !fullResizable || Math.abs(pinnedFullSize.height / pinScale - initialLogicalHeight) > 2) {
      throw new Error(`Pin in Full Mode did not keep full window height, allow resizing, and join all spaces (pinned=${pinnedInFull}, allSpaces=${pinnedInFullAllSpaces}, h=${pinnedFullSize.height / pinScale}, resizable=${fullResizable})`);
    }

    // 2. Collapse button enters ~86px Compact Mode while keeping pinned=true, all-spaces visibility, and top-left anchored:
    document.querySelector<HTMLButtonElement>('button[aria-label="Collapse to Compact Mode"]')!.click();
    await waitForUi(
      () => !!document.querySelector('.compact-bar')
        && !!document.querySelector('button[aria-label="Expand Workbench"]:not(:disabled)')
        && !!document.querySelector('button[aria-label="Unpin Window"]:not(:disabled)')
        && !!document.querySelector('button[aria-label="Settings"]:not(:disabled)'),
      'collapse-entered-compact',
    );
    const [compactPinned, compactAllSpaces, compactOuterPos, compactOuterSize, compactResizable] = await Promise.all([
      window.isAlwaysOnTop(),
      invoke<boolean>('read_smoke_window_spaces_state'),
      window.outerPosition(),
      window.outerSize(),
      window.isResizable(),
    ]);
    const compactLogicalHeight = compactOuterSize.height / pinScale;
    if (
      !compactPinned
      || !compactAllSpaces
      || compactResizable
      || compactLogicalHeight < 80
      || compactLogicalHeight > 112
      || Math.abs(compactOuterPos.x - initialOuterPos.x) > 2
      || Math.abs(compactOuterPos.y - initialOuterPos.y) > 2
    ) {
      throw new Error(
        `Collapse -> Compact must lock resizing and preserve top-left and all-spaces (pinned=${compactPinned}, allSpaces=${compactAllSpaces}, h=${compactLogicalHeight}, resizable=${compactResizable}, pos=${JSON.stringify(compactOuterPos)}, initialPos=${JSON.stringify(initialOuterPos)})`,
      );
    }

    await assertNativeHeaderAlignment(true);
    assertWorkbenchGlassCanvas(supportsGlass);

    // Drawers can still grow the native frame without unlocking manual resizing.
    const drawerHeight = 200;
    await desktopWindowController.adjustCompactHeight(drawerHeight);
    const [drawerSize, drawerResizable] = await Promise.all([window.outerSize(), window.isResizable()]);
    if (drawerResizable || Math.abs(drawerSize.height / pinScale - drawerHeight) > 2) {
      throw new Error(`Compact drawer resize failed or unlocked the window (h=${drawerSize.height / pinScale}, resizable=${drawerResizable})`);
    }
    await desktopWindowController.adjustCompactHeight(compactLogicalHeight);
    await assertNativeHeaderAlignment(true);

    // 3. Unpin in Compact Mode toggles always-on-top and all-spaces off while staying in Compact Mode:
    document.querySelector<HTMLButtonElement>('button[aria-label="Unpin Window"]')!.click();
    await waitForUi(
      () => !!document.querySelector('.compact-bar') && !!document.querySelector('button[aria-label="Pin Window"]:not(:disabled)'),
      'unpin-stayed-compact',
    );
    const [unpinnedInCompact, unpinnedAllSpaces, unpinnedCompactSize, unpinnedResizable] = await Promise.all([
      window.isAlwaysOnTop(),
      invoke<boolean>('read_smoke_window_spaces_state'),
      window.outerSize(),
      window.isResizable(),
    ]);
    if (unpinnedInCompact || unpinnedAllSpaces || unpinnedResizable || unpinnedCompactSize.height / pinScale > 112) {
      throw new Error(`Unpin must clear all-spaces but keep the window compact and resize-locked (pinned=${unpinnedInCompact}, allSpaces=${unpinnedAllSpaces}, h=${unpinnedCompactSize.height / pinScale}, resizable=${unpinnedResizable})`);
    }

    // 4. Permanent Settings button in Compact Mode enlarges directly to standalone Settings (preserving unpinned, never flashing workbench); closing Settings restores compact geometry:
    let sawWorkbenchInEmptyCompactSettings = false;
    const emptyCompactSettingsObserver = new MutationObserver(() => {
      if (document.querySelector('.workbench-content, .changes-panel, .lower-workspace, .action-footer')) {
        sawWorkbenchInEmptyCompactSettings = true;
      }
    });
    emptyCompactSettingsObserver.observe(document.body, { childList: true, subtree: true });
    try {
      document.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')!.click();
      await waitForUi(
        () => !document.querySelector('.compact-bar')
          && !document.querySelector('.workbench-content')
          && document.querySelector('main')?.getAttribute('data-surface') === 'standaloneSettings'
          && !!document.querySelector('button[aria-label="Close Settings"]:not(:disabled)'),
        'compact-settings-expanded',
      );
      assertWorkbenchGlassCanvas(supportsGlass);
      const [settingsPinned, expandedOuterPos, expandedOuterSize, settingsResizable] = await Promise.all([
        window.isAlwaysOnTop(),
        window.outerPosition(),
        window.outerSize(),
        window.isResizable(),
      ]);
      const expandedLogicalHeight = expandedOuterSize.height / pinScale;
      if (
        settingsPinned
        || !settingsResizable
        || Math.abs(expandedLogicalHeight - initialLogicalHeight) > 2
        || Math.abs(expandedOuterPos.x - initialOuterPos.x) > 2
        || Math.abs(expandedOuterPos.y - initialOuterPos.y) > 2
      ) {
        throw new Error(
          `Settings from Compact must restore full height and resizing with fixed top-left (pinned=${settingsPinned}, h=${expandedLogicalHeight}, resizable=${settingsResizable}, pos=${JSON.stringify(expandedOuterPos)})`,
        );
      }
      document.querySelector<HTMLButtonElement>('button[aria-label="Close Settings"]')!.click();
      await waitForUi(
        () => !document.querySelector('.overlay')
          && !!document.querySelector('.compact-bar')
          && !!document.querySelector('button[aria-label="Expand Workbench"]:not(:disabled)'),
        'compact-settings-closed-back-to-compact',
      );
      const [returnedCompactSize, returnedResizable] = await Promise.all([window.outerSize(), window.isResizable()]);
      if (sawWorkbenchInEmptyCompactSettings) {
        throw new Error('Compact -> Settings -> Compact flashed full workbench content');
      }
      if (returnedResizable || returnedCompactSize.height / pinScale > 112) {
        throw new Error(`Closing Settings must restore Compact Mode and lock resizing (h=${returnedCompactSize.height / pinScale}, resizable=${returnedResizable})`);
      }
    } finally {
      emptyCompactSettingsObserver.disconnect();
    }
    // Expand back to Full Mode for the remaining smoke checks:
    document.querySelector<HTMLButtonElement>('button[aria-label="Expand Workbench"]')!.click();
    await waitForUi(
      () => !document.querySelector('.compact-bar') && !!document.querySelector('button[aria-label="Collapse to Compact Mode"]:not(:disabled)'),
      'expand-back-to-full-for-smoke',
    );
    if (!(await window.isResizable())) throw new Error('Full Mode must restore manual resizing');
    await assertNativeHeaderAlignment(false);
  } finally {
    await setWindowPinned(wasPinned);
  }
}

async function checkReadOnlyRepository() {
  // The native --foundation-ui-smoke mode selects a real disposable repository;
  // ordinary launches always use the actual macOS directory picker.
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent === 'Open Local Repository…')!.click();
  await waitForUi(() => !!fileCheckbox('part.txt'));
  await assertNativeHeaderAlignment(false);
  if (typeof navigator.clipboard?.writeText !== 'function') {
    throw new Error('Native WebView does not expose clipboard write for the repository path menu');
  }
  const partial = fileCheckbox('part.txt')!.closest('.file-row')!;
  if (!partial.textContent?.includes('Partial staged') || !partial.textContent.includes('+1') || !partial.textContent.includes('-1')) {
    throw new Error('Real Git partial stats did not reach the workbench');
  }
  const extra = findExtraUntrackedCheckbox()!;
  if (!extra) throw new Error('Missing untracked .ts file checkbox in smoke repository');
  if (checkboxState(fileCheckbox('pnpm-lock.yaml')) !== 'true' || checkboxState(extra) !== 'true') {
    throw new Error('All normal changes including lockfiles and untracked files must start selected by default');
  }
  const selectAllBox = document.querySelector<HTMLElement>('.changes-heading [role="checkbox"]');
  if (!selectAllBox || selectAllBox.getAttribute('aria-label') !== 'Deselect all changes' || checkboxState(selectAllBox) !== 'true') {
    throw new Error('Expected checked tri-state select-all checkbox in ChangesPanel when all normal changes start selected');
  }
  selectAllBox.click();
  await waitForUi(() => checkboxState(selectAllBox) === 'false' && checkboxState(extra) === 'false' && selectAllBox.getAttribute('aria-label') === 'Select all changes', 'select-all-cleared');
  fileCheckbox('part.txt')!.click();
  await waitForUi(() => checkboxState(fileCheckbox('part.txt')) === 'true' && checkboxState(selectAllBox) === 'mixed', 'reselect-part-txt');
  const promptToggle = document.querySelector<HTMLButtonElement>('.action-footer .prompt-footer-toggle[aria-label="+ Prompt"]');
  if (!promptToggle) throw new Error('Missing + Prompt toggle button');
  promptToggle.click();
  await waitForUi(() => !!document.querySelector('.prompt-textarea'), 'expand-prompt-box');
  const promptInput = document.querySelector<HTMLTextAreaElement>('.prompt-textarea')!;
  setTextarea(promptInput, 'read-proof: keep extra instruction');
  promptInput.blur();
  document.querySelector<HTMLButtonElement>('button[aria-label="Refresh Changes"]')!.click();
  await waitForUi(() => document.querySelector<HTMLButtonElement>('button[aria-label="Refresh Changes"]')!.disabled);
  await waitForUi(() => !document.querySelector<HTMLButtonElement>('button[aria-label="Refresh Changes"]')!.disabled);
  if (document.querySelector<HTMLTextAreaElement>('.prompt-textarea')?.value !== 'read-proof: keep extra instruction' || checkboxState(extra) !== 'false') {
    throw new Error('Refresh replaced prompt or selection');
  }
  document.querySelector<HTMLButtonElement>('.branch-anchor > button')!.click();
  await waitForUi(() => !!document.querySelector('.branch-menu'));
  await chooseLocalBranchAction('feat/linked', 'open-worktree');
  await waitForUi(() => document.querySelector('.branch-anchor > button')?.textContent?.includes('feat/linked') === true);
  if (document.querySelector<HTMLTextAreaElement>('.prompt-textarea')?.value === 'read-proof: keep extra instruction') {
    throw new Error('Prompt crossed worktrees');
  }
  document.querySelector<HTMLButtonElement>('.branch-anchor > button')!.click();
  await waitForUi(() => !!document.querySelector('.branch-menu'));
  await chooseLocalBranchAction('feat/read-proof', 'open-worktree');
  await waitForUi(() => document.querySelector<HTMLTextAreaElement>('.prompt-textarea')?.value === 'read-proof: keep extra instruction');
  await waitForUi(() => !document.querySelector<HTMLButtonElement>('button[aria-label="Refresh Changes"]')!.disabled, 'read-switch-refresh-settled');
  const partRow = fileCheckbox('part.txt')!.closest<HTMLElement>('.file-row')!;
  partRow.querySelector<HTMLButtonElement>('.file-open')!.click();
  await waitForUi(() => partRow.classList.contains('is-selected'), 'part-row-selected-on-single-click');
  if ((document.querySelector('.footer-notice-announcement')?.textContent ?? '').includes('Opened staged diff in IDEA: part.txt')) {
    throw new Error('Single-clicking file row must select row without opening external IDE');
  }
  partRow.querySelector<HTMLButtonElement>('.file-diff-link')!.click();
  await waitForUi(() => (document.querySelector('.footer-notice-announcement')?.textContent ?? '').includes('Opened staged diff in IDEA: part.txt'), 'ide-staged-diff-notice');

  // Verify fixed-bottom Local Keep and end-to-end pointer drag into/out of Local Keep in real WKWebView:
  const lockRowBefore = document.querySelector<HTMLElement>('.normal-changes-zone .file-row[data-file-path="pnpm-lock.yaml"]')!;
  const keepHeader = document.querySelector<HTMLButtonElement>('.local-keep-header')!;
  const lockRect = lockRowBefore.getBoundingClientRect();
  const keepRect = keepHeader.getBoundingClientRect();
  lockRowBefore.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 71, clientX: lockRect.left + 24, clientY: lockRect.top + 10 }));
  window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 71, clientX: keepRect.left + 40, clientY: keepRect.top + 12 }));
  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 71, clientX: keepRect.left + 40, clientY: keepRect.top + 12 }));
  await waitForUi(
    () => document.querySelector('.local-keep-count')?.textContent?.trim() === '1'
      && !document.querySelector('.normal-changes-zone .file-row[data-file-path="pnpm-lock.yaml"]'),
    'wkwebview-drag-into-local-keep',
  );
  await new Promise((resolve) => setTimeout(resolve, 60));
  if (document.querySelector('.local-keep-count')?.textContent?.trim() !== '1') {
    throw new Error('Local Keep count reverted after Rust set_repository_local_keep settled');
  }
  keepHeader.click();
  await waitForUi(() => !!document.querySelector('.local-keep-list .file-row[data-file-path="pnpm-lock.yaml"]'), 'wkwebview-local-keep-expanded');

  // Verify macOS menu bar tray icon exists, synced the live repository snapshot, and hides/restores main cleanly:
  await new Promise((resolve) => setTimeout(resolve, 80));
  const trayState = await invoke<Awaited<ReturnType<typeof readTrayState>>>('verify_tray_smoke');
  if (!trayState.repositories.some((repo) => repo.branch === 'feat/read-proof')) {
    throw new Error(`Tray state did not sync opened smoke repository: ${JSON.stringify(trayState)}`);
  }
  const keptLockRow = document.querySelector<HTMLElement>('.local-keep-list .file-row[data-file-path="pnpm-lock.yaml"]')!;
  const normalZoneRect = document.querySelector<HTMLElement>('.changes-list')!.getBoundingClientRect();
  const keptLockRect = keptLockRow.getBoundingClientRect();
  keptLockRow.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerId: 72, clientX: keptLockRect.left + 24, clientY: keptLockRect.top + 10 }));
  window.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 72, clientX: normalZoneRect.left + 40, clientY: normalZoneRect.top + 20 }));
  window.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 72, clientX: normalZoneRect.left + 40, clientY: normalZoneRect.top + 20 }));
  await waitForUi(
    () => document.querySelector('.local-keep-count')?.textContent?.trim() === '0'
      && !!document.querySelector('.normal-changes-zone .file-row[data-file-path="pnpm-lock.yaml"]'),
    'wkwebview-drag-out-of-local-keep',
  );
  await new Promise((resolve) => setTimeout(resolve, 60));
  keepHeader.click();
  await waitForUi(() => keepHeader.getAttribute('aria-expanded') === 'false', 'wkwebview-local-keep-collapsed');
  const restoredLockCheckbox = fileCheckbox('pnpm-lock.yaml')!;
  if (checkboxState(restoredLockCheckbox) === 'true') {
    restoredLockCheckbox.click();
    await waitForUi(() => checkboxState(restoredLockCheckbox) === 'false', 'wkwebview-restore-lock-unchecked');
  }

  await invoke('verify_repository_read_smoke');
  await invoke('verify_repository_ide_smoke');
}

async function chooseLocalBranchAction(name: string, action: 'checkout' | 'open-worktree') {
  const row = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-branch-group="local"] .branch-item')).find((button) => button.title === name);
  if (!row) throw new Error(`Missing local branch ${name}`);
  row.click();
  const selector = `.branch-inline-actions [data-branch-action="${action}"], .branch-action-menu[data-open] [data-branch-action="${action}"]`;
  await waitForUi(() => !!document.querySelector(selector), `branch-action-${action}`);
  document.querySelector<HTMLButtonElement>(selector)!.click();
}

async function checkBranchOperations() {
  document.querySelector<HTMLButtonElement>('.branch-anchor > button')!.click();
  await waitForUi(() => !!document.querySelector('.branch-menu'), 'branch-menu-open');
  if (!document.querySelector('.branch-picker-toolbar [data-branch-shortcut="newBranch"]')
    || !document.querySelector('.branch-picker-toolbar [data-branch-shortcut="newWorktree"]')) {
    throw new Error('Branch menu does not expose both local creation actions');
  }
  const remoteToggle = [...document.querySelectorAll<HTMLButtonElement>('.branch-menu .branch-group-toggle')]
    .find((button) => button.textContent?.includes('Remote Branches'));
  if (!remoteToggle) throw new Error('Missing Remote Branches collapsible header');
  remoteToggle.click();
  await waitForUi(() => !!document.querySelector('[data-branch-group="remote"]'), 'remote-group-expanded');
  const remoteTree = document.querySelector('[data-branch-group="remote"]')!;
  const feat = remoteTree.querySelector<HTMLButtonElement>('.remote-branch-folder[title="feat"]');
  if (!feat) throw new Error('Remote branch tree did not group the feat prefix');
  if (feat.getAttribute('aria-expanded') === 'false') feat.click();
  const target = '.remote-branch-leaf[aria-label="origin/feat/remote-checkout"]';
  await waitForUi(() => !!remoteTree.querySelector(target), 'remote-branch-leaf');
  if (remoteTree.querySelector('.remote-branch-leaf[title$="/HEAD"]')) {
    throw new Error('Remote branch tree leaked symbolic HEAD');
  }
  const remoteCheckoutBtn = remoteTree.querySelector<HTMLButtonElement>(target)!;
  if (remoteCheckoutBtn.querySelector('.mono')?.textContent !== 'remote-checkout') {
    throw new Error('Remote branch tree did not render its leaf name');
  }
  remoteCheckoutBtn.click();
  const checkoutAction = '.branch-inline-actions [data-branch-action="checkout"], .branch-action-menu[data-open] [data-branch-action="checkout"]';
  await waitForUi(() => !!document.querySelector(checkoutAction), 'remote-branch-actions');
  if (document.querySelector('.branch-anchor > button')?.textContent?.includes('feat/remote-checkout')) {
    throw new Error('Opening remote branch actions switched the branch');
  }
  document.querySelector<HTMLButtonElement>(checkoutAction)!.click();
  await waitForUi(() => document.querySelector('.branch-anchor > button')?.textContent?.includes('feat/remote-checkout') === true, 'remote-branch-checked-out');
  if (document.querySelector<HTMLTextAreaElement>('.prompt-textarea')?.value !== 'read-proof: keep extra instruction'
    || checkboxState(findExtraUntrackedCheckbox()) === 'true') {
    throw new Error('Checking out remote branch lost prompt or selection');
  }

  document.querySelector<HTMLButtonElement>('.branch-anchor > button')!.click();
  await waitForUi(() => !!document.querySelector('.branch-menu'), 'branch-menu-open-local');
  await chooseLocalBranchAction('feat/branch-proof', 'checkout');
  await waitForUi(() => document.querySelector('.branch-anchor > button')?.textContent?.includes('feat/branch-proof') === true, 'branch-switched');
  if (document.querySelector<HTMLTextAreaElement>('.prompt-textarea')?.value !== 'read-proof: keep extra instruction'
    || checkboxState(findExtraUntrackedCheckbox()) === 'true') {
    throw new Error('Switching branch lost prompt or selection');
  }

  // Go to the directory already using feat/linked, without checking it out again:
  document.querySelector<HTMLButtonElement>('.branch-anchor > button')!.click();
  await waitForUi(() => !!document.querySelector('.branch-menu'), 'branch-menu-reopen');
  await chooseLocalBranchAction('feat/linked', 'open-worktree');
  await waitForUi(() => document.querySelector('.branch-anchor > button')?.textContent?.includes('feat/linked') === true, 'occupied-worktree-jumped');
  if (document.querySelector<HTMLTextAreaElement>('.prompt-textarea')?.value === 'read-proof: keep extra instruction'
    || fileCheckbox('part.txt')) {
    throw new Error('Jumping to linked worktree leaked source changes or prompt');
  }
  document.querySelector<HTMLButtonElement>('.branch-anchor > button')!.click();
  await waitForUi(() => !!document.querySelector('.branch-menu'), 'worktree-menu-open');
  await chooseLocalBranchAction('feat/branch-proof', 'open-worktree');
  await waitForUi(() => document.querySelector<HTMLTextAreaElement>('.prompt-textarea')?.value === 'read-proof: keep extra instruction', 'worktree-switched-back');
  await waitForUi(() => !document.querySelector<HTMLButtonElement>('button[aria-label="Refresh Changes"]')!.disabled, 'worktree-switch-refresh-settled');
  await checkWorktreeMessageDockLifecycle();
  await invoke('verify_repository_branch_smoke');
}

async function checkWorktreeMessageDockLifecycle() {
  const name = 'picket-worktree-smoke';
  const trigger = '.branch-anchor > button';
  document.querySelector<HTMLButtonElement>(trigger)!.click();
  const newWorktree = '.branch-menu[data-open] [data-branch-shortcut="newWorktree"]';
  await waitForUi(() => !!document.querySelector(newWorktree), 'worktree-dock-create-entry');
  document.querySelector<HTMLButtonElement>(newWorktree)!.click();
  const formSelector = '.lower-workspace .d2-sheet [data-local-git-form="newWorktree"]';
  await waitForUi(() => !!document.querySelector(formSelector), 'worktree-dock-form');
  const form = document.querySelector<HTMLFormElement>(formSelector)!;
  if (form.querySelector('[data-slot="select-trigger"]')?.textContent?.trim() !== 'feat/branch-proof') {
    throw new Error('New Worktree does not default to the active branch');
  }
  const branchName = form.querySelector<HTMLInputElement>('input[aria-label="Branch name"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(branchName, name);
  branchName.dispatchEvent(new Event('input', { bubbles: true }));
  form.querySelector<HTMLButtonElement>('.local-git-location')!.click();
  const confirm = () => document.querySelector<HTMLButtonElement>('.lower-workspace [data-local-git-confirm]');
  await waitForUi(() => Boolean(confirm() && !confirm()!.disabled && form.querySelector('.local-git-path')?.textContent?.endsWith(`/${name}`)), 'worktree-dock-ready');
  confirm()!.click();
  await waitForUi(() => document.querySelector(trigger)?.textContent?.includes(name) === true, 'worktree-dock-created');
  document.querySelector<HTMLButtonElement>(trigger)!.click();
  const group = () => [...document.querySelectorAll<HTMLButtonElement>('.branch-menu[data-open] .branch-group-toggle')]
    .find((button) => button.textContent?.includes('Worktrees'));
  await waitForUi(() => !!group(), 'worktree-dock-list');
  if (group()?.getAttribute('aria-expanded') !== 'true') group()?.click();
  const row = () => document.querySelector<HTMLButtonElement>(`.branch-worktree-row button[aria-label="Actions for worktree ${name}"]`);
  await waitForUi(() => !!row(), 'worktree-dock-remove-entry');
  row()!.click();
  const remove = () => [...document.querySelectorAll<HTMLButtonElement>('.repository-row-actions[data-open] button')]
    .find((button) => button.textContent?.trim() === 'Remove Worktree…');
  await waitForUi(() => !!remove(), 'worktree-dock-remove-menu');
  remove()!.click();
  const removal = () => document.querySelector('.lower-workspace [data-local-git-form="removeWorktree"]');
  await waitForUi(() => !!removal()?.textContent?.includes(`/${name}`) && Boolean(confirm() && !confirm()!.disabled), 'worktree-dock-remove-ready');
  confirm()!.click();
  await waitForUi(() => !removal() && document.querySelector(trigger)?.textContent?.includes('feat/branch-proof') === true, 'worktree-dock-removed');
}

async function checkPersistenceOperations() {
  const findButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === label || item.getAttribute('aria-label') === label);
  findButton('Settings')!.click();
  await waitForUi(() => !!document.querySelector('[data-setting-group="editor"]'), 'persistence-settings-open');
  [...document.querySelectorAll<HTMLButtonElement>('[data-setting-group="editor"] button')].find((item) => item.textContent?.includes('VS Code'))!.click();
  findButton('Close Settings')!.click();
  await waitForUi(() => !document.querySelector('.overlay'), 'persistence-settings-closed');
  const promptInput = document.querySelector<HTMLTextAreaElement>('.prompt-textarea')!;
  setTextarea(promptInput, 'persisted-across-restart: extra instruction');
  const partCheckbox = fileCheckbox('part.txt')!;
  const lockCheckbox = fileCheckbox('pnpm-lock.yaml')!;
  const extraCheckbox = findExtraUntrackedCheckbox()!;
  if (checkboxState(partCheckbox) === 'false') partCheckbox.click();
  if (checkboxState(lockCheckbox) === 'true') lockCheckbox.click();
  if (checkboxState(extraCheckbox) === 'true') extraCheckbox.click();
  await waitForUi(() => checkboxState(partCheckbox) === 'true' && checkboxState(lockCheckbox) === 'false' && checkboxState(extraCheckbox) === 'false', 'persistence-single-selected');
  await new Promise((resolve) => setTimeout(resolve, 150));
  await invoke('verify_repository_persistence_smoke');
}

async function checkModelAndPreviewPlanOperations() {
  const secret = `smoke-token-${crypto.randomUUID()}`;
  const baseUrl = await invoke<string>('start_model_smoke_server');
  const setInput = (el: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const findButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === label || item.getAttribute('aria-label') === label);

  // Zero-model primary footer button opens ProviderConnectionForm (mode=create) directly:
  const footerPrimary = document.querySelector<HTMLButtonElement>('.action-footer button.primary');
  if (!footerPrimary || !footerPrimary.textContent?.includes('Configure Model')) {
    throw new Error('Zero-model footer primary button did not display Configure Model');
  }
  footerPrimary.click();
  await waitForUi(() => !!document.querySelector('.model-form[data-form-mode="create-provider"]'), 'm3-provider-form-open');
  findButton('Custom Compatible')!.click();
  await waitForUi(() => !!document.querySelector('.model-form [data-field="api-key"]'), 'm3-custom-provider');
  setInput(document.querySelector<HTMLInputElement>('.model-form [data-field="connection-name"]')!, 'Smoke Gateway');
  setInput(document.querySelector<HTMLInputElement>('.model-form [data-field="base-url"]')!, baseUrl);
  setInput(document.querySelector<HTMLInputElement>('.model-form [data-field="api-key"]')!, secret);
  setInput(document.querySelector<HTMLInputElement>('.model-form [data-field="model-id"]')!, 'smoke-coder-v1');
  setInput(document.querySelector<HTMLInputElement>('.model-form [data-field="model-name"]')!, 'Smoke Coder');
  await new Promise((resolve) => setTimeout(resolve, 0));

  const advancedToggle = document.querySelector<HTMLButtonElement>('.model-form .advanced-toggle')!;
  advancedToggle.click();
  await waitForUi(() => !!document.querySelector('[data-field="api-format"]'), 'm3-advanced-open');
  const formatTrigger = document.querySelector<HTMLButtonElement>('[data-field="api-format"]')!;
  formatTrigger.focus();
  formatTrigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  await waitForUi(() => {
    const option = document.querySelector('.overlay [role="option"][data-format="openai-completions"]');
    const rect = option?.getBoundingClientRect();
    return !!rect && rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight;
  }, 'm3-api-format-popup-in-webview');
  (document.activeElement ?? formatTrigger).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await waitForUi(() => formatTrigger.getAttribute('aria-expanded') === 'false' && formatTrigger.isConnected, 'm3-api-format-escape');
  advancedToggle.click();

  findButton('Test Connection')!.click();
  await waitForUi(
    () => {
      const okEl = document.querySelector('.model-form .form-result.success');
      return !!okEl && (okEl.textContent ?? '').includes('smoke-coder-v1');
    },
    'm3-test-conn-ok',
    15_000,
  );
  findButton('Save & Use')!.click();
  await waitForUi(() => !document.querySelector('.overlay') && !!document.querySelector('.model-button'), 'm3-model-saved');

  // Verify provider card key hint, LocalAuthentication-gated reveal on Edit Connection, and adding a second child model in real WKWebView:
  const expectedHint = `smok…${secret.slice(-4)}`;
  findButton('Settings')!.click();
  await waitForUi(() => !!document.querySelector('[data-settings-tab="models"]'), 'm3-settings-open');
  document.querySelector<HTMLButtonElement>('[data-settings-tab="models"]')!.click();
  await waitForUi(
    () => (document.querySelector('.provider-card .model-key-hint')?.textContent ?? '') === expectedHint,
    'm3-settings-key-hint',
  );
  const deleteProvider = findButton('Delete connection Smoke Gateway')!;
  deleteProvider.click();
  await waitForUi(() => {
    const confirm = document.querySelector('.provider-delete-confirm[role="alertdialog"] .danger-action');
    const rect = confirm?.getBoundingClientRect();
    return !!rect && rect.width > 0 && rect.height > 0
      && confirm!.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
  }, 'm3-provider-delete-confirm-not-occluded');
  document.querySelector<HTMLButtonElement>('.provider-delete-actions button:first-child')!.click();
  await waitForUi(() => !document.querySelector('.provider-delete-confirm')
    && document.activeElement === deleteProvider && !!document.querySelector('.provider-card'), 'm3-provider-delete-cancel');
  findButton('Edit connection Smoke Gateway')!.click();
  await waitForUi(() => !!findButton('Reveal saved API key'), 'm3-edit-reveal-button');
  await invoke('set_smoke_local_auth', { outcome: 'cancelled' });
  findButton('Reveal saved API key')!.click();
  await waitForUi(
    () => !document.querySelector('.revealed-api-key')
      && (document.querySelector('.model-form')?.textContent ?? '').includes('Authentication cancelled'),
    'm3-reveal-cancelled',
  );
  await invoke('set_smoke_local_auth', { outcome: 'authenticated' });
  findButton('Reveal saved API key')!.click();
  await waitForUi(
    () => document.querySelector('.revealed-api-key')?.textContent === secret
      && document.querySelector<HTMLInputElement>('.model-form input[type="password"]')?.value === '',
    'm3-reveal-authenticated',
  );
  findButton('Hide API key')!.click();
  await waitForUi(() => !document.querySelector('.revealed-api-key'), 'm3-reveal-hidden');
  findButton('Cancel')!.click();
  await waitForUi(() => !document.querySelector('.model-form'), 'm3-edit-closed');

  document.querySelector<HTMLButtonElement>('.provider-card .provider-add-model')!.click();
  await waitForUi(() => !!document.querySelector('.model-form[data-form-mode="add-model"]'), 'm3-add-child-model-open');
  const childModelIdInput = document.querySelector<HTMLInputElement>('.model-form [data-field="model-id"]')!;
  const childModelNameInput = document.querySelector<HTMLInputElement>('.model-form [data-field="model-name"]')!;
  await waitForUi(() => document.activeElement === childModelIdInput, 'm3-add-model-autofocus');
  setInput(childModelIdInput, 'smoke-coder-v2');
  setInput(childModelNameInput, 'Smoke Reviewer');
  await new Promise((resolve) => setTimeout(resolve, 0));
  findButton('Save')!.click();
  await waitForUi(
    () => !document.querySelector('.model-form')
      && document.querySelectorAll('.provider-card').length === 1
      && document.querySelectorAll('.model-row').length === 2,
    'm3-child-model-saved',
  );
  if (document.querySelector('.model-row.is-active strong')?.textContent !== 'Smoke Coder') {
    throw new Error('Adding child model unexpectedly changed activeModelId in WKWebView');
  }
  findButton('Close Settings')!.click();
  await waitForUi(() => !document.querySelector('.overlay'), 'm3-settings-closed');

  // One-click C-Push on `part.txt` with extra instructions attached (verifies partial-scope staging and prompt clearing):
  const partCheckbox = fileCheckbox('part.txt')!;
  const lockCheckbox = fileCheckbox('pnpm-lock.yaml')!;
  if (checkboxState(partCheckbox) === 'false') partCheckbox.click();
  if (checkboxState(lockCheckbox) === 'true') lockCheckbox.click();
  await waitForUi(() => checkboxState(lockCheckbox) === 'false' && checkboxState(partCheckbox) === 'true', 'm3-cpush-only-part');
  if (document.querySelector<HTMLTextAreaElement>('.prompt-textarea')?.value !== 'persisted-across-restart: extra instruction') {
    throw new Error('Extra instruction prompt did not stay intact before one-click C-Push');
  }

  const cPushBtn = document.querySelector<HTMLButtonElement>('.action-footer button.primary')!;
  if (!cPushBtn.textContent?.includes('C-Push') || cPushBtn.disabled) {
    throw new Error('C-Push primary button should be enabled when a model and selection exist');
  }
  cPushBtn.click();
  await waitForUi(
    () => !!document.querySelector('.message-done')
      && (document.querySelector('.workbench')?.textContent ?? '').includes('origin/feat/branch-proof')
      && !document.querySelector('.prompt-textarea'),
    'one-click-cpush-done',
    15_000,
  );

  const remainingPart = fileCheckbox('part.txt');
  const remainingExtra = findExtraUntrackedCheckbox();
  const remainingLock = fileCheckbox('pnpm-lock.yaml');
  if (checkboxState(remainingPart) !== 'false' || remainingPart?.closest('.file-row')?.textContent?.includes('Partial staged')
    || checkboxState(remainingExtra) !== 'false' || checkboxState(remainingLock) !== 'false') {
    throw new Error('Remaining unstaged draft or unselected files did not match post-C-Push expectations');
  }

  await invoke('verify_repository_commit_smoke');
  await invoke('verify_model_m3_smoke', { secret });
  await checkCPushM4Operations(secret);
}

async function checkCPushM4Operations(secret: string) {
  const findButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === label || item.getAttribute('aria-label') === label);
  await invoke('prepare_cpush_m4_smoke');
  document.querySelector<HTMLButtonElement>('button[aria-label="Refresh Changes"]')!.click();
  await waitForUi(() => !!fileCheckbox('RELEASE_NOTES.md') && !document.querySelector<HTMLButtonElement>('button[aria-label="Refresh Changes"]')!.disabled, 'm4-release-notes-loaded');

  const partBox = fileCheckbox('part.txt')!;
  const docBox = fileCheckbox('RELEASE_NOTES.md')!;
  const lockBox = fileCheckbox('pnpm-lock.yaml')!;
  if (checkboxState(partBox) === 'false') partBox.click();
  if (checkboxState(docBox) === 'false') docBox.click();
  if (checkboxState(lockBox) === 'true') lockBox.click();
  await waitForUi(() => checkboxState(partBox) === 'true' && checkboxState(docBox) === 'true' && checkboxState(lockBox) === 'false', 'm4-selection-ready');

  findButton('C-Push')!.click();
  await waitForUi(() => !!document.querySelector('.message-question [data-option-id="split"]:not(:disabled)'), 'm4-question-arrived', 15_000);
  const questionSheet = document.querySelector('.d2-sheet.message-question')!;
  const shouldShowGlass = !!questionSheet.closest('.workbench[data-liquid-glass]') && !matchMedia(SOLID_SURFACES_QUERY).matches;
  const sheetAppearance = getComputedStyle(questionSheet);
  if (shouldShowGlass ? !sheetAppearance.backgroundImage.startsWith('linear-gradient(') || sheetAppearance.backdropFilter === 'none'
    : sheetAppearance.backgroundImage !== 'none' || sheetAppearance.backdropFilter !== 'none') {
    throw new Error('The shared message sheet did not render its expected material in WKWebView');
  }
  document.querySelector<HTMLButtonElement>('.message-question [data-option-id="split"]')!.click();
  await waitForUi(
    () => !!document.querySelector('.message-done')
      && (document.querySelector('.workbench')?.textContent ?? '').includes('origin/feat/branch-proof')
      && document.querySelectorAll('.d2-commits > div').length === 2,
    'm4-split-and-pushed',
    15_000,
  );
  await invoke('verify_cpush_m4_smoke', { secret });

  // M5 conflict + Agent merge + dirty-worktree preservation (`R03`, `R06`):
  await invoke('prepare_m5_conflict_smoke');
  document.querySelector<HTMLButtonElement>('button[aria-label="Refresh Changes"]')!.click();
  await waitForUi(() => !!fileCheckbox('RELEASE_NOTES.md') && !document.querySelector<HTMLButtonElement>('button[aria-label="Refresh Changes"]')!.disabled, 'm5-conflict-doc-loaded');
  const m5DocBox = fileCheckbox('RELEASE_NOTES.md')!;
  const m5LockBox = fileCheckbox('pnpm-lock.yaml')!;
  const m5ExtraBox = findExtraUntrackedCheckbox()!;
  if (checkboxState(m5DocBox) === 'false') m5DocBox.click();
  if (checkboxState(m5LockBox) === 'true') m5LockBox.click();
  if (checkboxState(m5ExtraBox) === 'true') m5ExtraBox.click();
  await waitForUi(() => checkboxState(m5DocBox) === 'true' && checkboxState(m5LockBox) === 'false' && checkboxState(m5ExtraBox) === 'false', 'm5-conflict-selection-ready');

  findButton('C-Push')!.click();
  await waitForUi(() => !!document.querySelector('.message-conflict [data-option-id="agent-merge"]:not(:disabled)'), 'm5-conflict-detected', 15_000);
  document.querySelector<HTMLButtonElement>('.message-conflict [data-option-id="agent-merge"]')!.click();
  await waitForUi(
    () => !!document.querySelector('.message-done')
      && (document.querySelector('.workbench')?.textContent ?? '').includes('origin/feat/branch-proof')
      && document.querySelectorAll('.d2-commits > div').length === 1,
    'm5-conflict-merged-and-pushed',
    15_000,
  );
  await invoke('verify_m5_conflict_smoke');
}

async function checkOpenWindowGlass() {
  if ((await readTrayState()).liquidGlass === undefined) return;
  document.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')!.click();
  await waitForUi(() => document.querySelector(LIQUID_GLASS_SWITCH)?.getAttribute('aria-checked') === 'true', 'open-windows-glass-setting');
  // Check the existing AppKit layers on each toggle, then leave glass off to verify the opt-out after restart.
  for (const enabled of [false, true, false]) {
    await setGlassFromSettings(enabled);
    if ((await readTrayState()).liquidGlass !== enabled) throw new Error('Tray snapshot returned stale glass');
  }
  document.querySelector<HTMLButtonElement>('button[aria-label="Close Settings"]')!.click();
  await waitForUi(() => !document.querySelector('.overlay'), 'open-windows-glass-settings-closed');
}

// Runs only when the native harness explicitly signals after WebView loading.
export function registerUiSmoke() {
  const smokeGlobal = window as {
    __PICKET_UI_SMOKE__?: boolean;
    __PICKET_PENDING_SMOKE_EVENT__?: string;
  };
  smokeGlobal.__PICKET_UI_SMOKE__ = true;
  const formatError = (error: unknown) => {
    const labels = [...document.querySelectorAll('button')].map((el) => el.getAttribute('aria-label') || el.textContent?.trim()).filter(Boolean).slice(0, 12).join(', ');
    const overlayCount = document.querySelectorAll('.overlay').length;
    const dockStatus = document.querySelector('.message-expanded .message-status, .message-collapsed .message-status')?.textContent?.trim() ?? 'none';
    const dockTitle = document.querySelector('.message-expanded h2')?.textContent?.trim() ?? '';
    const base = error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error);
    return `${base} [overlays=${overlayCount}, visibility=${document.visibilityState}, dock=${dockStatus}:${dockTitle}, buttons: ${labels}]`;
  };
  const runSmoke = () => {
    delete smokeGlobal.__PICKET_PENDING_SMOKE_EVENT__;
    let closing = false;
    const fail = (error: unknown) => invoke('fail_ui_smoke', { message: formatError(error) });
    void (async () => {
      await checkDefaultWorkbench();
      await checkReadOnlyRepository();
      await checkBranchOperations();
      await checkPersistenceOperations();
      await checkModelAndPreviewPlanOperations();
      await waitForUi(() => !!document.querySelector('button[aria-label="Open Git Log"]:not(:disabled)'), 'git-log-ready');
      const gitLog = document.querySelector<HTMLButtonElement>('button[aria-label="Open Git Log"]')!;
      gitLog.click();
      await new Promise((resolve) => setTimeout(resolve, 0));
      await waitForUi(() => !gitLog.disabled, 'git-log-opened');
      await invoke('verify_git_history_motion_smoke');
      await checkOpenWindowGlass();
      // Leave both Pin and Compact Mode active before shutdown so Launch 2 verifies cold-process pinned compact window restoration:
      await waitForUi(
        () => !!document.querySelector('button[aria-label="Pin Window"]:not(:disabled)')
          && !!document.querySelector('button[aria-label="Collapse to Compact Mode"]:not(:disabled)'),
        'pre-shutdown-pin-ready',
      );
      document.querySelector<HTMLButtonElement>('button[aria-label="Pin Window"]')!.click();
      await waitForUi(() => !!document.querySelector('button[aria-label="Unpin Window"]:not(:disabled)'), 'pre-shutdown-pinned');
      document.querySelector<HTMLButtonElement>('button[aria-label="Collapse to Compact Mode"]')!.click();
      await waitForUi(() => !!document.querySelector('.compact-bar'), 'pre-shutdown-compact-persisted');
      await new Promise((resolve) => setTimeout(resolve, 150));
      await runPiProbe('ui-complete', () => {});
      await runGitProbe();
      await runPiProbe('ui-close', (event) => {
        if (event.type === 'textDelta' && !closing) {
          closing = true;
          void invoke('close_smoke_window').catch(fail);
        }
      });
    })().catch((error: unknown) => { if (!closing) void fail(error); });
  };
  window.addEventListener('picket:foundation-smoke', runSmoke, { once: true });

  const runRestartSmoke = () => {
    delete smokeGlobal.__PICKET_PENDING_SMOKE_EVENT__;
    const fail = (error: unknown) => invoke('fail_ui_smoke', { message: formatError(error) });
    void (async () => {
      const win = getCurrentWindow();
      const findButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === label || item.getAttribute('aria-label') === label);
      await waitForUi(
        () => !!document.querySelector('.compact-bar')
          && !!document.querySelector('button[aria-label="Expand Workbench"]:not(:disabled)')
          && (document.querySelector('.compact-branch')?.textContent ?? '').includes('feat/branch-proof'),
        'restart-compact-bar-hydrated',
      );
      const [coldPinned, coldAllSpaces, coldSize, coldPos, coldScale, coldResizable] = await Promise.all([
        win.isAlwaysOnTop(),
        invoke<boolean>('read_smoke_window_spaces_state'),
        win.outerSize(),
        win.outerPosition(),
        win.scaleFactor(),
        win.isResizable(),
      ]);
      const coldHeight = coldSize.height / coldScale;
      if (!coldPinned || !coldAllSpaces || coldResizable || coldHeight < 80 || coldHeight > 112) {
        throw new Error(`Cold restart must restore pinned Compact Mode with resizing locked (pinned=${coldPinned}, allSpaces=${coldAllSpaces}, height=${coldHeight}, resizable=${coldResizable})`);
      }
      await assertNativeHeaderAlignment(true);

      // Path 1 real WKWebView verification: Compact -> Standalone Settings -> Compact without mounting/flashing full workbench:
      let sawWorkbenchDuringCompactSettings = false;
      const compactSettingsObserver = new MutationObserver(() => {
        if (document.querySelector('.workbench-content, .changes-panel, .lower-workspace, .action-footer')) {
          sawWorkbenchDuringCompactSettings = true;
        }
      });
      compactSettingsObserver.observe(document.body, { childList: true, subtree: true });
      try {
        findButton('Settings')!.click();
        await waitForUi(
          () => document.querySelector('main')?.getAttribute('data-surface') === 'standaloneSettings'
            && !!document.querySelector('#settings-updates-section')
            && !!document.querySelector('button[aria-label="Close Settings"]:not(:disabled)')
            && !document.querySelector('.workbench-content'),
          'restart-compact-standalone-settings-open',
        );
        const settingsSize = await win.outerSize();
        if (settingsSize.height / coldScale < 680) {
          throw new Error(`Standalone Settings from Compact Mode did not enlarge window to full height (got ${settingsSize.height / coldScale})`);
        }
        findButton('Close Settings')!.click();
        await waitForUi(
          () => document.querySelector('main')?.getAttribute('data-surface') === 'compact'
            && !!document.querySelector('.compact-bar')
            && !document.querySelector('.overlay'),
          'restart-compact-standalone-settings-closed',
        );
        const [returnedSize, returnedPos] = await Promise.all([win.outerSize(), win.outerPosition()]);
        const returnedHeight = returnedSize.height / coldScale;
        const posDriftX = Math.abs(returnedPos.x - coldPos.x) / coldScale;
        const posDriftY = Math.abs(returnedPos.y - coldPos.y) / coldScale;
        if (sawWorkbenchDuringCompactSettings) {
          throw new Error('Compact -> Settings -> Compact mounted or flashed full workbench content in WKWebView');
        }
        if (returnedHeight < 80 || returnedHeight > 112 || posDriftX > 2 || posDriftY > 2) {
          throw new Error(`Closing standalone Settings did not restore compact geometry (height=${returnedHeight}, drift=${posDriftX},${posDriftY})`);
        }
      } finally {
        compactSettingsObserver.disconnect();
      }

      findButton('Expand Workbench')!.click();
      await waitForUi(
        () => !document.querySelector('.compact-bar')
          && !!document.querySelector('button[aria-label="Collapse to Compact Mode"]:not(:disabled)')
          && document.querySelector('.branch-anchor > button')?.textContent?.includes('feat/branch-proof') === true,
        'restart-repo-hydrated',
      );
      const expandedSize = await win.outerSize();
      if (expandedSize.height / coldScale < 680) {
        throw new Error(`Expanding after cold restart did not restore full window height (got ${expandedSize.height / coldScale})`);
      }
      await waitForUi(() => (document.querySelector('.model-button')?.textContent ?? '').includes('Smoke Coder'), 'restart-model-hydrated');
      await waitForUi(() => !!fileCheckbox('pnpm-lock.yaml'), 'restart-files-hydrated');

      findButton('Settings')!.click();
      await waitForUi(() => !!document.querySelector('[data-setting-group="editor"]'), 'restart-settings-open');
      const editorGrid = document.querySelector('[data-setting-group="editor"]')!;
      const editorGridText = editorGrid.textContent ?? '';
      if (!editorGridText.includes('RustRover')
        || !editorGrid.querySelector<HTMLButtonElement>('button[aria-pressed="true"]')?.textContent?.includes('VS Code')) {
        throw new Error(`Cold restart did not restore saved editor or detected editors: ${editorGridText}`);
      }
      const restartedTray = await readTrayState();
      if (restartedTray.liquidGlass !== undefined) {
        if (restartedTray.liquidGlass) throw new Error('Cold restart must preserve a saved Liquid Glass opt-out');
        await waitForUi(
          () => document.querySelector(LIQUID_GLASS_SWITCH)?.getAttribute('aria-checked') === 'false'
            && !document.querySelector('.workbench[data-liquid-glass]'),
          'restart-liquid-glass-disabled',
        );
        assertWorkbenchGlassCanvas(false);
      }
      findButton('Close Settings')!.click();
      await waitForUi(() => !document.querySelector('.overlay'), 'restart-settings-closed');

      findButton('C-Push Session History')!.click();
      await waitForUi(() => (document.querySelector('.history-menu')?.textContent ?? '').includes('origin/feat/branch-proof'), 'restart-cpush-history-hydrated');

      await invoke('verify_restart_smoke');
      await invoke('close_smoke_window');
    })().catch((error: unknown) => { void fail(error); });
  };
  window.addEventListener('picket:foundation-restart-smoke', runRestartSmoke, { once: true });

  // Multi-entry Vite builds split shared chunks, so WKWebView's PageLoadEvent::Finished can fire
  // before the module graph finishes executing `registerUiSmoke()`. Drain any pending signal now.
  const pendingEvent = smokeGlobal.__PICKET_PENDING_SMOKE_EVENT__;
  if (pendingEvent === 'picket:foundation-smoke') {
    window.removeEventListener('picket:foundation-smoke', runSmoke);
    runSmoke();
  } else if (pendingEvent === 'picket:foundation-restart-smoke') {
    window.removeEventListener('picket:foundation-restart-smoke', runRestartSmoke);
    runRestartSmoke();
  }
}
