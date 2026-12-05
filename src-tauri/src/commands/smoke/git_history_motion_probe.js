// Injected only by the packaged smoke harness into its own tools window.
(() => {
  const frame = () => new Promise((resolve) => {
    const timeout = setTimeout(() => { cancelAnimationFrame(frameId); resolve(); }, 100);
    const frameId = requestAnimationFrame(() => { clearTimeout(timeout); resolve(); });
  });
  const opacity = (node) => Number(getComputedStyle(node).opacity);

  async function waitFor(check, label, timeout = 4000) {
    const deadline = performance.now() + timeout;
    while (performance.now() < deadline) {
      const value = check();
      if (value) return value;
      await frame();
    }
    const mode = document.querySelector('.git-history-panel')?.dataset.motionMode;
    throw new Error(`${label} (visibility=${document.visibilityState}, motion=${mode})`);
  }

  async function verifyFade(button, selector) {
    const before = await waitFor(() => {
      const node = document.querySelector(selector);
      return node && !node.inert && opacity(node) === 1 ? node : null;
    }, `Initial ${selector} did not settle`);
    const heading = document.querySelector('.git-history-details-heading');
    const list = document.querySelector('.git-history-commit-scroll');
    let fadedOut = false;
    let fadedIn = false;
    button.focus();
    button.click();
    await waitFor(() => {
      if (before.isConnected && before.inert) {
        const alpha = opacity(before);
        fadedOut ||= alpha > 0 && alpha < 0.99;
      }
      const next = document.querySelector(selector);
      if (!next || next === before || before.isConnected) return false;
      const alpha = opacity(next);
      fadedIn ||= alpha > 0 && alpha < 0.99;
      return fadedOut && fadedIn && alpha === 1;
    }, `Expected rendered fade-out and fade-in for ${selector}`);
    if (document.activeElement !== button || heading !== document.querySelector('.git-history-details-heading')
      || list !== document.querySelector('.git-history-commit-scroll')) {
      throw new Error(`Git Log lost focus or replaced a fixed region when switching ${selector}`);
    }
  }

  async function verifyAppearance() {
    const state = await window.__TAURI_INTERNALS__.invoke('read_tray_state');
    const enabled = state.liquidGlass === true;
    const shell = await waitFor(() => {
      const node = document.querySelector('.run-logs-shell');
      return node && node.hasAttribute('data-liquid-glass') === enabled ? node : null;
    }, 'The tools window did not receive its appearance');
    const solidRequested = matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more)').matches;
    const transparent = 'rgba(0, 0, 0, 0)';
    const glassVisible = enabled && !solidRequested;
    const canvasColors = [document.documentElement, document.body, shell.parentElement, shell.querySelector('.run-logs-titlebar')]
      .map((node) => getComputedStyle(node).backgroundColor);
    const { backgroundColor: shellColor, backgroundImage: gradient } = getComputedStyle(shell);
    // Without glass, the shell sits over the solid document canvas.
    const shellShouldBeTransparent = !enabled || glassVisible;
    if ((glassVisible ? !gradient.startsWith('linear-gradient(') : gradient !== 'none')
      || !canvasColors.every((color) => (color === transparent) === glassVisible)
      || (shellColor === transparent) !== shellShouldBeTransparent) {
      throw new Error(`The tools WKWebView canvas did not match its Liquid Glass setting: ${JSON.stringify({ enabled, solidRequested, canvasColors, shellColor, gradient })}`);
    }
    if (glassVisible && getComputedStyle(shell.querySelector('.git-history-commits')).backgroundColor === transparent) {
      throw new Error('Git Log must tint its reading pane over the glass');
    }
  }

  async function verify() {
    await waitFor(() => document.visibilityState === 'visible', 'The tools WebView did not become visible');
    const commit = await waitFor(() => document.querySelector('.git-history-commit[aria-pressed="false"]'), 'Git Log did not load multiple fixture commits');
    await verifyAppearance();
    await verifyFade(commit, '.git-history-detail-content');
    const currentBranch = document.querySelector('.git-history-branch-item[aria-pressed="true"]')?.title;
    const branch = [...document.querySelectorAll('.git-history-branch-group[data-open] .git-history-branch-item')]
      .find((button) => button.title !== currentBranch);
    if (!branch) throw new Error('Git Log did not load a second fixture branch');
    await verifyFade(branch, '.git-history-commit-list');
    return { commitFadeVerified: true, branchFadeVerified: true, toolsAppearanceVerified: true };
  }

  void verify().catch((error) => ({ error: String(error) })).then((payload) => {
    return window.__TAURI_INTERNALS__.invoke('plugin:event|emit', {
      event: 'picket:git-history-motion-smoke', payload,
    });
  });
})();
