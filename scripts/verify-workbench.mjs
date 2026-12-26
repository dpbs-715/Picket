import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyBranchMenuFocus } from './verify-branch-menu-focus.mjs';
import { verifyGitHistory } from './verify-git-history.mjs';
import { verifyProgressButton } from './verify-progress-button.mjs';
import { verifyRunLogTabs } from './verify-run-log-tabs.mjs';
import { verifySelectionMotion } from './verify-selection-motion.mjs';
import { verifyWindowBundles } from './verify-window-bundles.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const chromePath = process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
if (!existsSync(chromePath)) throw new Error('Local Chrome is required. Set CHROME_PATH to specify the binary; this check never installs a browser.');
const temporary = mkdtempSync(join(tmpdir(), 'picket-workbench-'));
const origin = 'http://127.0.0.1:1421';
const CDP_COMMAND_TIMEOUT_MS = 30_000;
const WORKBENCH_GROUP_TIMEOUT_MS = 30_000;
const WORKBENCH_SUITE_TIMEOUT_MS = 120_000;
const pause = () => new Promise((resolve) => setTimeout(resolve, 100));

async function waitForWorkbenchResult(evaluate) {
  // The page runs many independent checks. Do not hold one CDP request open for all of them.
  const started = performance.now();
  let groupStarted = started;
  let activeGroup = 'loading browser checks';
  while (true) {
    const { group, result } = await evaluate(`(() => {
      const output = document.querySelector('[data-workbench-result]');
      return {
        group: document.getElementById('root')?.dataset.workbenchCheck,
        result: output ? { status: output.dataset.workbenchResult, text: output.textContent } : null,
      };
    })()`, `workbench checks: ${activeGroup}`);
    const now = performance.now();
    if (group && group !== activeGroup) {
      activeGroup = group;
      groupStarted = now;
    }
    if (result) return { ...result, group: activeGroup };
    if (now - groupStarted >= WORKBENCH_GROUP_TIMEOUT_MS) {
      throw new Error(`Workbench UI check stalled at ${activeGroup} after ${WORKBENCH_GROUP_TIMEOUT_MS / 1000}s without progress`);
    }
    if (now - started >= WORKBENCH_SUITE_TIMEOUT_MS) {
      throw new Error(`Workbench UI checks exceeded ${WORKBENCH_SUITE_TIMEOUT_MS / 1000}s (last group: ${activeGroup})`);
    }
    await pause();
  }
}
const server = spawn(process.execPath, [join(root, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', '1421', '--strictPort'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
let serverOutput = '';
server.stdout.on('data', (chunk) => { serverOutput += chunk; });
server.stderr.on('data', (chunk) => { serverOutput += chunk; });
let serverError;
server.on('error', (error) => { serverError = error; });
let chrome, socket;
const stop = async (child) => {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill('SIGTERM');
  const timer = setTimeout(() => {
    if (child.exitCode === null) child.kill('SIGKILL');
  }, 5_000);
  await exited;
  clearTimeout(timer);
};
try {
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    if (serverError) throw serverError;
    if (server.exitCode !== null) throw new Error(`Dev server exited early: ${serverOutput}`);
    try { ready = (await fetch(`${origin}/dev.html`)).ok; } catch { /* Server is still starting. */ }
    if (ready) break;
    await pause();
  }
  if (!ready) throw new Error(`Dev server did not become ready: ${serverOutput}`);
  chrome = spawn(chromePath, ['--headless', '--disable-gpu', '--disable-crash-reporter', '--no-first-run', '--no-default-browser-check', '--disable-background-networking',
    `--user-data-dir=${join(temporary, 'chrome')}`, '--remote-debugging-port=0', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  let chromeOutput = '';
  chrome.stderr.on('data', (chunk) => { chromeOutput += chunk; });
  chrome.on('error', (error) => { chromeOutput += error.message; });
  const portFile = join(temporary, 'chrome/DevToolsActivePort');
  for (let attempt = 0; attempt < 100 && !existsSync(portFile); attempt++) {
    if (chrome.exitCode !== null) throw new Error(`Chrome exited early: ${chromeOutput}`);
    await pause();
  }
  if (!existsSync(portFile)) throw new Error(`Chrome did not become ready: ${chromeOutput}`);
  const port = readFileSync(portFile, 'utf8').split('\n')[0];
  const page = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener('open', resolve, { once: true }); socket.addEventListener('error', reject, { once: true }); });
  let sequence = 0;
  const pending = new Map();
  const events = new Map();
  const browserErrors = [];
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(String(data));
    if (message.method === 'Runtime.exceptionThrown') browserErrors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') browserErrors.push(message.params.args.map((argument) => argument.value ?? argument.description ?? '').join(' '));
    if (message.id) {
      const request = pending.get(message.id);
      if (request) { pending.delete(message.id); clearTimeout(request.timeout); message.error ? request.reject(new Error(JSON.stringify(message.error))) : request.resolve(message.result); }
    } else if (events.has(message.method)) { events.get(message.method)(); events.delete(message.method); }
  });
  const send = (method, params = {}, label) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timeout = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Chrome CDP command timed out: ${method}${label ? ` (${label})` : ''}`));
    }, CDP_COMMAND_TIMEOUT_MS);
    pending.set(id, { resolve, reject, timeout }); socket.send(JSON.stringify({ id, method, params }));
  });
  const evaluate = async (expression, label) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, label);
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  };
  const navigate = async (query, entry = 'dev.html') => {
    const loaded = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { events.delete('Page.loadEventFired'); reject(new Error('Dev page load timed out')); }, 20_000);
      events.set('Page.loadEventFired', () => { clearTimeout(timeout); resolve(); });
    });
    await send('Page.navigate', { url: `${origin}/${entry}?${query}` }); await loaded;
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.bringToFront');
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
  });
  await send('Emulation.setDeviceMetricsOverride', { width: 400, height: 700, deviceScaleFactor: 1, mobile: false });
  await navigate('verify=1');
  const result = await waitForWorkbenchResult(evaluate).catch((error) => {
    if (browserErrors.length) throw new Error(`${error.message}\nBrowser console errors:\n${browserErrors.join('\n')}`, { cause: error });
    throw error;
  });
  if (result.status !== 'passed') {
    const errSuffix = browserErrors.length ? `\nBrowser console errors:\n${browserErrors.join('\n')}` : '';
    throw new Error(`Workbench UI check failed at ${result.group}: ${result.text}${errSuffix}`);
  }
  if (browserErrors.length) throw new Error(`Browser console errors:\n${browserErrors.join('\n')}`);
  console.log(result.text);

  // Verify 400 x 480 full-mode minimum height (idle & expanded dock) and 400 x 86 compact bar viewport geometry:
  const readFullLayout = () => evaluate(`new Promise(resolve => {
    const inspect = () => {
      const header = document.querySelector('.context-header');
      const changes = document.querySelector('.changes-panel');
      const lower = document.querySelector('.lower-workspace');
      const footer = document.querySelector('.action-footer');
      if (!header || !changes || !lower || !footer) return false;
      requestAnimationFrame(() => {
        const h = header.getBoundingClientRect();
        const c = changes.getBoundingClientRect();
        const l = lower.getBoundingClientRect();
        const f = footer.getBoundingClientRect();
        resolve({
          innerHeight,
          changesHeight: c.height,
          lowerHeight: l.height,
          footerBottom: f.bottom,
          ordered: h.bottom <= c.top + 1 && c.bottom <= l.top + 1 && l.bottom <= f.top + 1 && f.bottom <= 480.5,
        });
      });
      return true;
    };
    if (!inspect()) {
      const observer = new MutationObserver(() => { if (inspect()) observer.disconnect(); });
      observer.observe(document.body, { childList: true, subtree: true });
    }
  })`);
  await send('Emulation.setDeviceMetricsOverride', { width: 400, height: 480, deviceScaleFactor: 1, mobile: false });
  await navigate('scenario=typing');
  const minHeightIdleCheck = await readFullLayout();
  assert(
    minHeightIdleCheck.innerHeight === 480
      && minHeightIdleCheck.changesHeight >= 250
      && minHeightIdleCheck.lowerHeight >= 34
      && minHeightIdleCheck.ordered,
    `400x480 full-mode idle minimum height layout overlapped or clipped: ${JSON.stringify(minHeightIdleCheck)}`,
  );
  const readCenter = (selector) => evaluate(`(() => {
    const element = document.querySelector(${JSON.stringify(selector)});
    const { left, top, width, height } = element.getBoundingClientRect();
    return { x: left + width / 2, y: top + height / 2, active: element.matches(':active') };
  })()`);
  // Use real reverse tab navigation so a hidden hover action cannot silently leave the tab order.
  await evaluate(`document.querySelectorAll('.file-row .file-checkbox')[1].focus()`);
  for (const selector of ['.file-more', '.file-diff-link', '.file-open', '.file-checkbox']) {
    for (const type of ['rawKeyDown', 'keyUp']) {
      await send('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers: 8 });
    }
    assert(await evaluate(`document.activeElement === document.querySelector('.file-row ${selector}')
      && document.activeElement.matches(':focus-visible') && document.activeElement.checkVisibility({ checkOpacity: true })`),
    `Shift+Tab should reveal and focus the first file's ${selector}`);
  }
  assert(await evaluate(`getComputedStyle(document.querySelector('.file-row .file-stats')).opacity === '1'`),
    'Focusing only a file checkbox must keep its stats visible');
  const rowCenter = await readCenter('.file-row');
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rowCenter.x, y: rowCenter.y });
  const more = await readCenter('.file-row:hover .file-more');
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: more.x, y: more.y });
  for (const open of [true, false]) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, button: 'left', clickCount: 1, x: more.x, y: more.y });
    }
    assert(await evaluate(`document.querySelector('.file-row .file-more').getAttribute('aria-expanded') === '${open}'
      && !!document.querySelector('.file-context-menu') === ${open}`), `Clicking the file menu should ${open ? 'open' : 'close'} it`);
  }
  const diffSelector = '.file-row:hover .file-diff-link';
  const { x, y } = await readCenter(diffSelector);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x, y });
  await pause();
  const pressedDiff = await readCenter(diffSelector);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', buttons: 1, x: 0, y: 0 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', x: 0, y: 0 });
  assert(pressedDiff.active, 'Editor diff button should be active while the mouse is down');
  assert(Math.abs(pressedDiff.y - y) < 1, `Editor diff button shifted on press from y=${y} to y=${pressedDiff.y}`);

  await navigate('scenario=local-keep-only&liquid-glass');
  await readFullLayout();
  const localKeepEmptyFits = await evaluate(`(() => {
    const status = document.querySelector('[data-changes-empty="local-keep-only"]');
    const badge = status?.querySelector('[data-slot="empty-icon"]').getBoundingClientRect();
    const title = status?.querySelector('[data-slot="empty-title"]').getBoundingClientRect();
    const list = document.querySelector('.changes-list').getBoundingClientRect();
    const keep = document.querySelector('.local-keep-section').getBoundingClientRect();
    return badge && title && badge.top >= list.top && badge.bottom < title.top && title.bottom < keep.top;
  })()`);
  assert(localKeepEmptyFits, 'The centered Local Keep status must fit above the group at the 400x480 minimum size');

  await navigate('scenario=question');
  const minHeightDockCheck = await readFullLayout();
  assert(await evaluate(`!!document.querySelector('.changes-panel.is-peek .changes-heading .icon-button')
    && !document.querySelector('.local-keep-section')
    && [...document.querySelectorAll('.changes-heading .icon-button')].every(button => button.getBoundingClientRect().height >= 24)`),
  'Minimum-height peek must omit the empty Local Keep bar and retain 24px toolbar targets');
  assert(
    minHeightDockCheck.innerHeight === 480
      && minHeightDockCheck.changesHeight === 84
      && minHeightDockCheck.lowerHeight >= 250
      && minHeightDockCheck.ordered,
    `400x480 full-mode expanded-dock minimum height layout overlapped or clipped: ${JSON.stringify(minHeightDockCheck)}`,
  );

  for (const height of [480, 600, 700]) {
    await send('Emulation.setDeviceMetricsOverride', { width: 400, height, deviceScaleFactor: 1, mobile: false });
    await navigate('scenario=write-confirmation');
    await readFullLayout();
    const layout = await evaluate(`(() => {
      const sheet = document.querySelector('.d2-sheet');
      const header = sheet.querySelector('[data-slot="message-dock-title"]').getBoundingClientRect();
      const tray = sheet.querySelector('[data-slot="message-dock-actions"]');
      const trayBounds = tray.getBoundingClientRect();
      const prompt = tray.querySelector('.d2-question-prompt').getBoundingClientRect();
      const choices = tray.querySelector('.d2-option-list').getBoundingClientRect();
      const separatePreview = tray.querySelector('.d2-preview-btn');
      const recommendation = tray.querySelector('.option-recommended-badge');
      const beforeScroll = tray.querySelector('.questionnaire-footer').getBoundingClientRect();
      tray.scrollTop = tray.scrollHeight;
      tray.querySelector('.d2-option-list').scrollTop = tray.querySelector('.d2-option-list').scrollHeight;
      const footer = tray.querySelector('.questionnaire-footer').getBoundingClientRect();
      return {
        startsBelowHeader: Math.abs(header.bottom - trayBounds.top) <= 1,
        usesRemainingHeight: Math.abs(sheet.getBoundingClientRect().bottom - trayBounds.bottom) <= 1,
        showsPromptAndChoices: prompt.top >= trayBounds.top && prompt.bottom <= choices.top && choices.bottom <= trayBounds.bottom,
        showsOnlyWriteChoices: !separatePreview && !recommendation,
        canReachFooter: footer.top === beforeScroll.top && footer.top >= trayBounds.top && footer.bottom <= trayBounds.bottom + 1,
        scrolls: [tray, ...tray.querySelectorAll('.scroll-area')].some((area) => area.scrollHeight > area.clientHeight + 1),
      };
    })()`);
    assert(
      layout.startsBelowHeader && layout.usesRemainingHeight && layout.showsPromptAndChoices && layout.showsOnlyWriteChoices && layout.canReachFooter,
      `400x${height} write confirmation must show the target and choices without a preview, with all content reachable: ${JSON.stringify(layout)}`,
    );
    if (height > 480) assert(!layout.scrolls, `400x${height} write confirmation should fit without scrolling`);
  }

  await send('Emulation.setDeviceMetricsOverride', { width: 400, height: 86, deviceScaleFactor: 1, mobile: false });
  await navigate('scenario=compact');
  const compactViewportCheck = await evaluate(`new Promise(resolve => {
    const inspect = () => {
      const bar = document.querySelector('.compact-bar');
      const top = document.querySelector('.compact-top');
      const bottom = document.querySelector('.compact-bottom');
      if (!bar || !top || !bottom) return false;
      requestAnimationFrame(() => {
        const b = bar.getBoundingClientRect();
        const t = top.getBoundingClientRect();
        const f = bottom.getBoundingClientRect();
        resolve({
          barHeight: b.height,
          topHeight: t.height,
          bottomBottom: f.bottom,
        });
      });
      return true;
    };
    if (!inspect()) {
      const observer = new MutationObserver(() => { if (inspect()) observer.disconnect(); });
      observer.observe(document.body, { childList: true, subtree: true });
    }
  })`);
  assert(
    compactViewportCheck.topHeight === 38
      && compactViewportCheck.barHeight >= 82
      && compactViewportCheck.barHeight <= 92
      && compactViewportCheck.bottomBottom <= 92,
    `400x86 compact viewport layout check failed: ${JSON.stringify(compactViewportCheck)}`,
  );
  const screenshotOption = process.argv.find((argument) => argument.startsWith('--screenshots='));
  const screenshotDestination = screenshotOption && resolve(screenshotOption.slice('--screenshots='.length));
  if (screenshotDestination) mkdirSync(screenshotDestination, { recursive: true });
  const capture = screenshotDestination ? async (name) => {
    const screenshot = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(screenshotDestination, name), Buffer.from(screenshot.data, 'base64'));
  } : undefined;
  await verifySelectionMotion({ send, evaluate, navigate });
  await verifyBranchMenuFocus({ send, evaluate, navigate, capture });
  const progressHoverAppearanceCases = await verifyProgressButton({ send, evaluate, navigate, capture });
  await verifyRunLogTabs({ send, evaluate, navigate, capture });
  await verifyGitHistory({ send, evaluate, navigate, capture });
  await send('Emulation.setDeviceMetricsOverride', { width: 400, height: 700, deviceScaleFactor: 1, mobile: false });
  if (browserErrors.length) throw new Error(`Viewport geometry browser console errors:\n${browserErrors.join('\n')}`);
  console.log(JSON.stringify({ minFullViewport400x480Verified: true, fileDiffButtonPressVerified: true, compactViewport400x86Verified: true, selectionMotionVerified: true, branchMenuFocusVerified: true, progressHoverAppearanceCases, runLogTabsVerified: true, gitLogVerified: true }));
  const { build } = await import('vite');
  let chunkLimitKB;
  const production = await build({
    root, logLevel: 'warn', build: { write: false },
    plugins: [{ name: 'read-chunk-budget', configResolved(config) { chunkLimitKB = config.build.chunkSizeWarningLimit; } }],
  });
  const builds = Array.isArray(production) ? production : [production];
  const output = builds.flatMap((entry) => entry.output);
  const chunks = output.filter((entry) => entry.type === 'chunk');
  const initialJsBytes = verifyWindowBundles(chunks, chunkLimitKB);
  const modules = chunks.flatMap((chunk) => chunk.moduleIds);
  assert(!modules.some((path) => /\/testing\/|\.test\.|\/Foundation\.tsx/.test(path)), 'Development fixtures or Foundation diagnostic page leaked into production build');
  assert(!output.some((entry) => entry.fileName === 'dev.html'), 'dev.html leaked into production build');
  // When stylesheets are concatenated, a stray heredoc terminator joins the next selector.
  for (const asset of output) {
    if (asset.type !== 'asset' || !asset.fileName.endsWith('.css')) continue;
    assert(
      !/(?:^|})\s*EOF\b/.test(Buffer.from(asset.source).toString('utf8')),
      `Stray EOF marker changes the next selector in ${asset.fileName}`,
    );
  }
  console.log(JSON.stringify({ productionModules: modules.length, initialJsBytes, developmentFixturesExcluded: true, productionBuildWritten: false }));
  if (screenshotDestination) {
    const destination = screenshotDestination;
    for (const scenario of ['empty', 'clean', 'local-keep-only', 'running', 'question', 'typing', 'done', 'rich-card', 'push-failed', 'conflict', 'manual', 'resolved', 'no-model', 'single', 'long-paths']) {
      await navigate(`scenario=${scenario}`);
      await evaluate(`new Promise(resolve => {
        const inspect = () => { if (document.querySelector('.workbench')) { requestAnimationFrame(() => requestAnimationFrame(resolve)); return true; } };
        if (!inspect()) { const observer = new MutationObserver(() => { if (inspect()) observer.disconnect(); }); observer.observe(document.body, { childList: true, subtree: true }); }
      })`);
      const screenshot = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(destination, `${scenario}.png`), Buffer.from(screenshot.data, 'base64'));
    }
    const clickForScreenshot = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click();
      new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`);
    const openSettings = () => clickForScreenshot('button[aria-label="Settings"]');
    const openModels = () => clickForScreenshot('#settings-tab-models');
    await navigate('scenario=typing');
    await openSettings();
    await openModels();
    let detail = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(destination, 'settings-models.png'), Buffer.from(detail.data, 'base64'));
    await navigate('scenario=no-model');
    await openSettings();
    detail = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(destination, 'settings.png'), Buffer.from(detail.data, 'base64'));
    await openModels();
    await clickForScreenshot('#settings-models-section .model-empty-action');
    detail = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(destination, 'add-model.png'), Buffer.from(detail.data, 'base64'));
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await send('Emulation.setDeviceMetricsOverride', { width: 400, height: 480, deviceScaleFactor: 2, mobile: false });
    await navigate('scenario=local-keep-only&liquid-glass');
    await readFullLayout();
    await capture('local-keep-only-glass.png');
    for (const [width, height, appearance, suffix] of [[400, 480, '', 'dark'], [640, 560, '&light', 'light']]) {
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false });
      await navigate(`scenario=worktree-feedback&issue=not-initialized${appearance}`);
      await readFullLayout();
      await capture(`git-not-initialized-${suffix}.png`);
      await navigate(`scenario=worktree-feedback${appearance}`);
      await readFullLayout();
      await clickForScreenshot('.action-split-main');
      assert(await evaluate(`!!document.querySelector('.footer-notice-trigger')`), 'Missing operation feedback in screenshot fixture');
      await capture(`footer-feedback-${suffix}.png`);
    }
    if (browserErrors.length) throw new Error(`Screenshot page console errors:\n${browserErrors.join('\n')}`);
    console.log(`Workbench and tools window fixture screenshots written to: ${destination}`);
  }
} finally {
  if (socket?.readyState === WebSocket.OPEN) {
    try { socket.send(JSON.stringify({ id: 999_999, method: 'Browser.close', params: {} })); } catch { /* ignore */ }
  }
  socket?.close();
  await stop(chrome);
  await stop(server);
  try {
    rmSync(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
  } catch (cleanupError) {
    console.warn(`Warning: failed to remove temporary Chrome profile ${temporary}: ${cleanupError}`);
  }
}
