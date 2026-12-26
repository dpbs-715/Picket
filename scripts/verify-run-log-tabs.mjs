import assert from 'node:assert/strict';

function installRunLogsFixture() {
  const processes = [
    ['dev', 'Development Server (test-server)', 'pnpm dev', 'running', 'Example Repository'],
    ['build', 'Test Build', 'pnpm build:test', 'exited', 'Example Repository'],
    ['preview', 'Development Server (test-server)', 'pnpm preview', 'failed', 'Preview Workspace with a Long Repository Name'],
  ].map(([processId, label, command, status, repositoryName]) => ({
    processId, label, command, status, repositoryName,
    generation: 1, revision: 1, repositoryId: repositoryName, worktreeId: 'main', worktreeLabel: 'main', commandId: processId,
    cwd: processId === 'preview' ? 'apps/integration/frontend/demos/public-preview' : '.',
    startedAtMs: 1, detectedUrls: [], logLineCount: 1,
  }));
  processes[0].detectedUrls = ['http://127.0.0.1:5173/'];
  processes[2].detectedUrls = [`http://localhost:4173/${'preview-assets/'.repeat(6)}health`, 'http://127.0.0.1:4174/', 'http://localhost:4175/'];
  const lines = new Map(processes.map(({ processId }) => [processId, [
    { seq: 1, stream: 'stdout', text: `Saved output for ${processId}`, timestampMs: 1 },
  ]]));
  lines.set('dev', [
    ['system', '$ pnpm dev  (cwd: ., shell: /bin/zsh)'],
    ['stdout', ''],
    ['stdout', '> local-workbench@1.0.0 dev'],
    ['stdout', '> vite'],
    ['stdout', ''],
    ['stdout', '  VITE v8.3.8  ready in 148 ms'],
    ['stdout', '  ➜  Local: http://127.0.0.1:5173/'],
    ['stdout', ''],
    ['stderr', '[preview] Source maps are unavailable for the sample module.'],
  ].map(([stream, text], index) => ({ seq: index + 1, stream, text, timestampMs: 1 })));
  const listeners = new Map();
  const processControls = [];
  const openedUrls = [];
  let finishClear;
  let failNext;
  const failures = [];
  const logAttempts = { listen: 0, target: 0, history: 0 };
  const rejectLogs = new Set();
  let pauseLogStep;
  let resumeLogStep;
  let instanceUnavailable = false;
  let logTarget = null;
  let nextListenerId = 0;
  const emit = (name, payload) => {
    for (const [id, { event, handler }] of listeners) {
      if (event === name) handler({ event, id, payload });
    }
  };
  window.isTauri = true;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = {
    unregisterListener(_event, id) { listeners.delete(id); },
  };
  window.__TAURI_INTERNALS__ = {
    transformCallback: (callback) => callback,
    async invoke(command, args) {
      // Do not reject unrelated listeners or a preceding target detach.
      const step = command === 'plugin:event|listen' && args.event === 'picket:run-log-batch' ? 'listen'
        : command === 'set_run_log_target' && args.target ? 'target'
        : command === 'get_run_process_logs' ? 'history' : undefined;
      if (step) {
        logAttempts[step]++;
        if (step === pauseLogStep) {
          pauseLogStep = undefined;
          await new Promise((resolve, reject) => {
            resumeLogStep = (fail) => fail ? reject(new Error('Late log failure')) : resolve();
          });
        }
        if (rejectLogs.delete(step)) throw new Error(`Rejected log ${step}`);
      }
      if (command === failNext) {
        failNext = undefined;
        failures.push([command, args.request]);
        throw new Error(`Rejected ${command}`);
      }
      switch (command) {
        case 'plugin:event|listen':
          listeners.set(++nextListenerId, args);
          return nextListenerId;
        case 'plugin:event|unlisten': return;
        case 'read_tray_state': return { locale: 'en', theme: 'dark', liquidGlass: true };
        case 'list_run_processes': return processes;
        case 'get_tools_window_selection': return { kind: 'runLogs', processId: 'build' };
        case 'set_run_log_target': logTarget = args.target; return;
        case 'get_run_process_logs':
          if (instanceUnavailable) { instanceUnavailable = false; return { lines: [] }; }
          return {
            process: processes.find((p) => p.processId === args.request.processId && p.generation === args.request.generation),
            lines: lines.get(args.request.processId),
          };
        case 'open_run_local_url': openedUrls.push(args.request); return;
        case 'clear_run_process_logs':
          processControls.push([command, args.request.processId, args.request.generation]);
          return new Promise((resolve) => { finishClear = resolve; });
        default:
          processControls.push([command, args?.request?.processId]);
          throw new Error(`Unexpected Run Logs command: ${command}`);
      }
    },
  };
  window.runLogsFixture = {
    processControls, openedUrls, failures, logAttempts,
    rejectNext(command) { failNext = command; },
    rejectLogs(...steps) { for (const step of steps) rejectLogs.add(step); },
    missInstance() { instanceUnavailable = true; },
    pauseLogs(step) { pauseLogStep = step; resumeLogStep = undefined; },
    get paused() { return !!resumeLogStep; },
    resumeLogs(fail = false) { resumeLogStep(fail); resumeLogStep = undefined; },
    restartDev() {
      processes[0] = { ...processes[0], generation: 2, revision: 1 };
      lines.set('dev', [{ seq: 1, stream: 'stdout', text: 'Replacement output', timestampMs: 3 }]);
      emit('picket:run-state', [processes[0]]);
    },
    get logTarget() { return logTarget; },
    get logListeners() { return [...listeners.values()].filter(({ event }) => event === 'picket:run-log-batch').length; },
    setHidden(hidden) {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: hidden ? 'hidden' : 'visible' });
      document.dispatchEvent(new Event('visibilitychange'));
    },
    completeClear(accepted) { finishClear(accepted); },
    refreshProcesses() { emit('picket:run-state', processes.map((process) => ({ ...process, revision: 2, logLineCount: 2 }))); },
    openLogs(processId) { emit('picket:tools-window-select', { kind: 'runLogs', processId }); },
    setAppearance(locale, theme, liquidGlass = true) { emit('picket:tray-state', { locale, theme, liquidGlass }); },
    appendOutput(processId, output) {
      const saved = lines.get(processId);
      const lastSeq = saved.at(-1)?.seq ?? 0;
      const batch = output.map((text, index) => ({ seq: lastSeq + index + 1, stream: 'stdout', text, timestampMs: 2 }));
      saved.push(...batch);
      if (logTarget?.processId === processId && logTarget.generation === 1) {
        emit('picket:run-log-batch', { processId, generation: 1, lines: batch, detectedUrls: [], logLineCount: Math.min(saved.length, 2000) });
      }
    },
  };
}

export async function verifyRunLogTabs({ send, evaluate, navigate, capture }) {
  const setSize = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(${installRunLogsFixture.toString()})()`,
  });
  await setSize(480, 320);
  try {
    await navigate('', 'run-logs.html');
  } finally {
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  }

  const waitFor = (condition, message) => evaluate(`new Promise((resolve, reject) => {
    const deadline = performance.now() + 5000;
    const inspect = () => {
      if (${condition}) resolve(true);
      else if (performance.now() >= deadline) reject(new Error(${JSON.stringify(message)}));
      else requestAnimationFrame(inspect);
    };
    inspect();
  })`);
  const emptyPanel = '.run-logs-empty[data-slot="empty"]';
  const emptyHeading = `${emptyPanel} > h2[data-slot="empty-title"]`;
  const expectLayout = (count, command) => waitFor(`
    document.querySelectorAll('[role="tab"]').length === ${count}
    && (document.querySelector('.run-logs-command')?.textContent.trim() ?? null) === ${JSON.stringify(command)}
    && !!document.querySelector('${emptyHeading}') === ${count === 0}
  `, `Expected ${count} Run Logs tabs with ${command ?? 'no selection'}`);
  const expectHighlight = () => waitFor(`(() => {
    const indicator = document.querySelector('.run-logs-tabs [data-slot="tabs-indicator"]');
    const tab = document.querySelector('.run-logs-tab.is-active').getBoundingClientRect();
    const fill = indicator.getBoundingClientRect();
    return Math.abs(fill.left - tab.left) < 0.5 && Math.abs(fill.width - tab.width) < 0.5
      && getComputedStyle(indicator).pointerEvents === 'none';
  })()`, 'The moving highlight must cover the selected log tab, including its Close control');
  const closeTab = (index) => evaluate(`document.querySelectorAll('.run-logs-tab-close')[${index}].click()`);
  const pressKey = async (key, keyCode, code = key) => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: keyCode });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode });
  };
  const activeTab = '[role="tab"][aria-selected="true"]';
  const expectGlass = (enabled) => waitFor(`(() => {
    const shell = document.querySelector('.run-logs-shell');
    if (!shell || shell.hasAttribute('data-liquid-glass') !== ${enabled}) return false;
    const solidRequested = matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more)').matches;
    const visible = ${enabled} && !solidRequested;
    const canvas = getComputedStyle(shell);
    return visible
      ? canvas.backgroundImage.startsWith('linear-gradient(')
        && getComputedStyle(document.body).backgroundColor === 'rgba(0, 0, 0, 0)'
        && getComputedStyle(document.querySelector('.run-logs-viewport')).backgroundColor.includes(' / 0.')
      : canvas.backgroundImage === 'none' && getComputedStyle(document.body).backgroundColor !== 'rgba(0, 0, 0, 0)';
  })()`, 'Run Logs must apply its saved glass preference and protect the reading pane');
  await expectLayout(3, '$ pnpm build:test');
  await expectGlass(true);
  assert(await evaluate(`(() => {
    const titlebar = document.querySelector('.run-logs-titlebar');
    const tabs = document.querySelector('.run-logs-tabs');
    const close = tabs.querySelector('.run-logs-tab-close').getBoundingClientRect();
    if (getComputedStyle(titlebar).paddingLeft !== '84px' || close.width < 24 || close.height < 24) return false;
    document.documentElement.classList.remove('native-titlebar');
    const browserInset = getComputedStyle(titlebar).paddingLeft;
    document.documentElement.classList.add('native-titlebar');
    tabs.scrollLeft = 0;
    return browserInset === '12px' && tabs.scrollWidth > tabs.clientWidth;
  })()`), 'The native titlebar inset must apply only in the desktop window and leave room for tab Close targets');
  await waitFor(`(() => {
    const tabs = document.querySelector('.run-logs-tabs');
    return tabs.hasAttribute('data-overflow-right') && !tabs.hasAttribute('data-overflow-left')
      && getComputedStyle(tabs).maskImage !== 'none';
  })()`, 'Only the overflowing edge should fade at the start of the strip');
  await evaluate(`document.querySelector('.run-logs-tabs').dispatchEvent(new WheelEvent('wheel', { deltaY: 72, cancelable: true }))`);
  await waitFor(`document.querySelector('.run-logs-tabs[data-overflow-left]')?.scrollLeft > 0`,
    'Vertical wheel input must reveal more tabs and update the overflow cue');
  assert(await evaluate(`(() => {
    const root = document.documentElement.style;
    const token = '--text-strong';
    const saved = root.getPropertyValue(token);
    const color = 'rgb(184, 204, 222)';
    try {
      root.setProperty(token, color);
      return getComputedStyle(document.querySelector('.run-logs-command')).color === color;
    } finally {
      if (saved) root.setProperty(token, saved);
      else root.removeProperty(token);
    }
  })()`), 'Run Logs must use the shared text token');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.run-logs-tab-context')].map(node => node.textContent)`), [
    'Example Repository', 'Preview Workspace with a Long Repository Name',
  ], 'Only matching service names need a qualifier in the tab strip');
  assert(await evaluate(`(() => {
    const tab = document.querySelector('${activeTab}');
    const panel = document.querySelector('[role="tabpanel"]');
    return tab.getAttribute('aria-controls') === panel.id && panel.getAttribute('aria-labelledby') === tab.id;
  })()`), 'The selected tab names its log panel');
  await evaluate(`document.querySelector('${activeTab}').focus()`);
  await pressKey('End', 35);
  await expectLayout(3, '$ pnpm preview');
  assert(await evaluate(`(() => {
    const tabs = document.querySelector('.run-logs-tabs');
    const selected = tabs.querySelector('.is-active');
    return tabs.scrollLeft > 0 && selected.getBoundingClientRect().right <= tabs.getBoundingClientRect().right + 1
      && document.activeElement.matches('${activeTab}');
  })()`), 'Keyboard selection should reveal the last tab without losing focus');
  await expectHighlight();

  await evaluate(`window.runLogsFixture.setAppearance('zh', 'light', false)`);
  await waitFor(`document.documentElement.dataset.theme === 'light' && document.documentElement.lang === 'zh-CN'
    && document.querySelector('.run-logs-status.is-failed[data-slot="badge"]')?.textContent.includes('失败')`,
    'The Run Logs status badge must follow the light theme and Chinese labels');
  await expectGlass(false);
  await evaluate(`window.runLogsFixture.setAppearance('zh', 'light', true)`);
  await expectGlass(true);
  await expectLayout(3, '$ pnpm preview');
  const minOutputHeight = 180;
  const classicScrollbarHeight = 15;
  // Reproduce a space-reserving scrollbar without changing macOS settings.
  const classicScrollbarStyle = `
    .run-logs-urls { scrollbar-width: auto; scrollbar-color: auto; }
    .run-logs-urls::-webkit-scrollbar { height: ${classicScrollbarHeight}px; }
  `;
  for (const scrollbar of ['system', 'classic']) {
    const layout = await evaluate(`(() => {
      const style = document.createElement('style');
      style.textContent = ${JSON.stringify(scrollbar === 'classic' ? classicScrollbarStyle : '')};
      document.head.append(style);
      try {
        const bounds = (selector) => document.querySelector(selector).getBoundingClientRect();
        const toolbar = bounds('.run-logs-toolbar');
        const viewport = bounds('.run-logs-viewport');
        const footer = bounds('.run-logs-footer');
        const links = document.querySelector('.run-logs-urls');
        return {
          ordered: toolbar.bottom <= viewport.top && viewport.bottom <= footer.top && footer.bottom <= innerHeight + 1,
          controlsFit: bounds('.run-logs-command').right <= bounds('.run-logs-actions').left
            && bounds('.run-logs-filter').height === 28 && bounds('.run-logs-filter').width >= 120
            && bounds('.run-logs-filter').right <= bounds('.run-logs-btn').left
            && bounds('.run-logs-actions').right <= toolbar.right
            && bounds('.run-logs-url-chip').height >= 24 && links.getBoundingClientRect().right <= toolbar.right,
          linksScroll: links.scrollWidth > links.clientWidth,
          urlScrollbarHeight: links.offsetHeight - links.clientHeight,
          outputHeight: viewport.height,
        };
      } finally {
        style.remove();
      }
    })()`);
    if (scrollbar === 'classic') {
      assert.equal(layout.urlScrollbarHeight, classicScrollbarHeight, 'The classic URL scrollbar must take up layout space');
    }
    assert(layout.ordered && layout.controlsFit && layout.linksScroll && layout.outputHeight >= minOutputHeight,
      `Long paths and URLs must not squeeze out the output at 480×320 (${scrollbar} scrollbars): ${JSON.stringify(layout)}`);
  }
  await capture?.('run-logs-light-min.png');
  await evaluate(`document.querySelector('.run-logs-url-chip:last-child').focus()`);
  assert(await evaluate(`document.querySelector('.run-logs-urls').scrollLeft > 0`), 'The last local URL should be reachable by keyboard');

  await evaluate(`window.runLogsFixture.setAppearance('en', 'dark'); document.querySelector('${activeTab}').focus()`);
  await pressKey('Home', 36);
  await expectLayout(3, '$ pnpm dev');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, modifiers: 4 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70 });
  const filter = '.run-logs-filter input[data-slot="input-group-control"]';
  await waitFor(`document.activeElement.matches('${filter}[aria-label="Filter logs"]')`, 'Cmd+F should focus the shared log filter');
  await send('Input.insertText', { text: 'PREVIEW' });
  await waitFor(`document.querySelector('.run-logs-footer').textContent.includes('1 of 9 lines matched')
    && document.querySelector('[role="log"]').textContent.startsWith('[preview]') && !!document.querySelector('.stream-stderr')
    && document.querySelector('.run-logs-filter button').getBoundingClientRect().width >= 24
    && document.querySelector('.run-logs-actions').getBoundingClientRect().right <= innerWidth
    && document.querySelector('.run-logs-command').getBoundingClientRect().width >= 100`,
    'Case-insensitive filtering should keep the matching stream and count only matching lines');
  await evaluate(`window.runLogsFixture.appendOutput('dev', ['Unrelated update', 'New preview output'])`);
  await waitFor(`document.querySelector('.run-logs-footer').textContent.includes('2 of 11 lines matched')
    && document.querySelector('[role="log"]').textContent.endsWith('New preview output')
    && !document.querySelector('[role="log"]').textContent.includes('Unrelated update')`, 'The filter must apply to live output');
  await send('Input.insertText', { text: '-missing' });
  await waitFor(`document.querySelector('[role="log"] [data-slot="empty-description"]')?.textContent === 'No matching log lines'
    && document.querySelector('.run-logs-footer').textContent.includes('0 of 11 lines matched')`, 'An unmatched filter must not appear to erase output');
  await evaluate(`document.querySelector('.run-logs-filter button[aria-label="Clear filter"]').click()`);
  await waitFor(`document.activeElement.matches('${filter}') && !document.activeElement.value
    && document.querySelector('.run-logs-footer').textContent.includes('11 lines shown')`, 'Clearing the log filter restores the full tail and input focus');
  await send('Input.insertText', { text: 'vite' });
  await evaluate(`document.querySelector('${activeTab}').focus()`);
  await pressKey('ArrowRight', 39);
  await expectLayout(3, '$ pnpm build:test');
  assert.equal(await evaluate(`document.querySelector('${filter}').value`), '', 'A log filter must not hide another service’s output');
  await closeTab(0);
  await expectLayout(2, '$ pnpm build:test');
  await expectHighlight();

  await evaluate(`document.querySelector('.run-logs-tab-close').focus()`);
  await pressKey(' ', 32, 'Space');
  await expectLayout(1, '$ pnpm preview');
  assert(await evaluate(`document.activeElement.matches('${activeTab}')`));

  await evaluate(`window.runLogsFixture.openLogs('dev')`);
  await expectLayout(2, '$ pnpm dev');
  await evaluate(`document.querySelectorAll('[role="tab"]')[1].click()`);
  await expectLayout(2, '$ pnpm preview');
  await closeTab(1);
  await expectLayout(1, '$ pnpm dev');
  await closeTab(0);
  await expectLayout(0, null);
  await waitFor('window.runLogsFixture.logTarget === null && window.runLogsFixture.logListeners === 0', 'Closing the last tab must detach the log stream');
  assert.equal(await evaluate(`document.querySelector('${emptyHeading}').textContent`), 'No log tabs open');
  assert.equal(
    await evaluate(`document.querySelector('${emptyPanel} > [data-slot="empty-description"]').textContent`),
    'Open Logs for a command in Picket’s Run view.',
  );
  if (capture) {
    await setSize(760, 500);
    await capture('run-logs-empty.png');
    await setSize(480, 320);
  }

  await evaluate(`new Promise(resolve => {
    window.runLogsFixture.refreshProcesses();
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  })`);
  await expectLayout(0, null);
  await evaluate(`window.runLogsFixture.openLogs('build')`);
  await expectLayout(1, '$ pnpm build:test');
  await waitFor(`document.querySelector('[role="log"]')?.textContent.includes('Saved output for build')`, 'Reopened Run Logs tab did not load its output');
  assert.deepEqual(await evaluate('window.runLogsFixture.processControls'), []);

  await setSize(760, 500);
  await evaluate(`window.runLogsFixture.openLogs('dev'); window.runLogsFixture.setAppearance('zh', 'dark')`);
  await expectLayout(2, '$ pnpm dev');
  await waitFor(`document.documentElement.lang === 'zh-CN'
    && !!document.querySelector('.run-logs-follow-state:not(:empty)')
    && document.querySelector('.run-logs-follow-state').textContent !== 'Following latest'
    && !!document.querySelector('.run-logs-block.stream-stderr')`, 'Localized footer and stream colors did not render');
  await capture?.('run-logs-dark.png');
  assert.deepEqual(await evaluate('window.runLogsFixture.logTarget'), { processId: 'dev', generation: 1 });
  await evaluate('window.runLogsFixture.setHidden(true)');
  await waitFor('window.runLogsFixture.logTarget === null && window.runLogsFixture.logListeners === 0', 'Hidden logs must unsubscribe');
  await evaluate(`window.runLogsFixture.appendOutput('dev', ['Buffered while hidden']); window.runLogsFixture.setHidden(false)`);
  await waitFor(`window.runLogsFixture.logListeners === 1 && document.querySelector('[role="log"]').textContent.endsWith('Buffered while hidden')`,
    'Showing the window must attach once and reload the native tail');
  await evaluate(`document.querySelector('.run-logs-url-chip').click()`);
  assert.deepEqual(await evaluate('window.runLogsFixture.openedUrls'), [{ url: 'http://127.0.0.1:5173/', locale: 'zh' }]);

  await evaluate(`window.runLogsFixture.setAppearance('en', 'dark');
    for (let batch = 0; batch < 80; batch += 1) {
      window.runLogsFixture.appendOutput('dev', Array.from({ length: 32 }, (_, index) => 'Live output ' + (batch * 32 + index)));
    }`);
  const outputAtBottom = `(() => { const log = document.querySelector('[role="log"]');
    return Math.abs(log.scrollHeight - log.clientHeight - log.scrollTop) <= 1; })()`;
  await waitFor(`document.querySelector('.run-logs-footer').textContent.includes('2,000 lines shown') && ${outputAtBottom}
    && document.querySelector('[role="log"]').textContent.endsWith('Live output 2559')`,
    'A burst of live logs should follow the retained tail without losing the last batch');
  assert(await evaluate(`(() => {
    const log = document.querySelector('[role="log"]');
    const blocks = log.querySelectorAll('.run-logs-block');
    if (blocks.length > 64 || !blocks[0]?.textContent.startsWith('Live output 560\\n')) return false;
    const tail = blocks[blocks.length - 1].firstChild;
    const range = document.createRange();
    range.setStart(tail, tail.textContent.lastIndexOf('Live output 2559'));
    range.setEnd(tail, tail.length);
    const text = range.getBoundingClientRect();
    const viewport = log.getBoundingClientRect();
    return text.width > 0 && text.top >= viewport.top && text.bottom <= viewport.bottom;
  })()`), 'Thousands of lines should use a small number of text blocks with the last line visible');
  await evaluate(`document.querySelector('[role="log"]').scrollTop -= 4`);
  await waitFor(`!!document.querySelector('.run-logs-follow-button') && !${outputAtBottom}`,
    'Even a small upward scroll must pause following inside the resume threshold');
  const scrollFromBottom = (distance) => evaluate(`new Promise(resolve => {
    const log = document.querySelector('[role="log"]');
    log.scrollTop = log.scrollHeight - log.clientHeight - ${distance};
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  })`);
  await scrollFromBottom(20);
  await scrollFromBottom(9);
  assert(await evaluate(`!!document.querySelector('.run-logs-follow-button') && !${outputAtBottom}`),
    'Scrolling down outside the eight-pixel threshold must stay paused');
  await scrollFromBottom(8);
  await waitFor(`!!document.querySelector('.run-logs-follow-state') && ${outputAtBottom}`, 'Scrolling down within eight pixels must resume following');
  await evaluate(`document.querySelector('[role="log"]').scrollTop = 0`);
  await waitFor(`!!document.querySelector('.run-logs-follow-button')`, 'Scrolling up should reveal Jump to latest');
  await evaluate(`window.runLogsFixture.appendOutput('dev', ['Output while paused'])`);
  await waitFor(`document.querySelector('[role="log"]').textContent.includes('Output while paused') && !${outputAtBottom}`,
    'New output should not pull a paused reader to the bottom');
  await evaluate(`document.querySelector('.run-logs-follow-button').click()`);
  await waitFor(`!!document.querySelector('.run-logs-follow-state') && ${outputAtBottom}`, 'Jump to latest should resume following');
  assert(await evaluate(`document.activeElement.matches('[role="log"]')`), 'Focus should move to the output when Jump to latest disappears');
  await evaluate(`window.runLogsFixture.appendOutput('dev', ['Long tail output ' + 'wrapped content '.repeat(40)])`);
  await waitFor(`document.querySelector('[role="log"]').textContent.includes('Long tail output') && ${outputAtBottom}`,
    'Following should update even when new wrapped lines replace old lines at the cap');
  await setSize(480, 320);
  await waitFor(`innerHeight === 320 && ${outputAtBottom}`, 'Resizing the Run Logs window should keep the tail visible when following');

  await evaluate(`(() => {
    const [clear, stop] = document.querySelectorAll('.run-logs-btn');
    clear.click(); clear.click(); stop.click();
  })()`);
  await waitFor(`(() => {
    const spinner = document.querySelector('.run-logs-btn[aria-busy="true"] [data-slot="spinner"]');
    return document.querySelectorAll('.run-logs-btn:disabled').length === 2
      && spinner && getComputedStyle(spinner).animationName === 'picket-spin';
  })()`, 'A pending Clear must lock both process controls and use the shared spinner animation');
  assert.deepEqual(await evaluate('window.runLogsFixture.processControls'), [['clear_run_process_logs', 'dev', 1]]);
  await evaluate(`window.runLogsFixture.completeClear(false)`);
  await waitFor(`!document.querySelector('.run-logs-btn').disabled
    && document.querySelector('.run-logs-error[role="alert"]')?.textContent.includes('Could not clear the logs.')
    && document.querySelector('[role="log"]').textContent.includes('Long tail output')`, 'A rejected Clear should report failure, keep the output and allow retry');
  for (const [command, selector] of [
    ['clear_run_process_logs', '.run-logs-btn'], ['stop_run_command', '.run-logs-btn.is-danger'], ['open_run_local_url', '.run-logs-url-chip'],
  ]) {
    await evaluate(`window.runLogsFixture.rejectNext('${command}');
      document.querySelector('${selector}').click(); document.querySelector('${selector}').click()`);
    await waitFor(`document.querySelector('.run-logs-error[role="alert"]')?.textContent.includes('Rejected ${command}')
      && !document.querySelector('${selector}').disabled && !!document.querySelector('.run-logs-status.is-running')
      && document.querySelector('[role="log"]').textContent.includes('Long tail output')`, `${command} should report rejection without losing output or mutating service status`);
    await evaluate(`document.querySelector('.run-logs-error button[aria-label="Dismiss notice"]').click()`);
    await waitFor(`!document.querySelector('.run-logs-error')`, 'The error should be dismissible inline');
  }
  assert.deepEqual(await evaluate('window.runLogsFixture.failures'), [
    ['clear_run_process_logs', { processId: 'dev', generation: 1 }],
    ['stop_run_command', { processId: 'dev', generation: 1, locale: 'en' }],
    ['open_run_local_url', { url: 'http://127.0.0.1:5173/', locale: 'en' }],
  ], 'The errors must belong to the currently displayed instance and URL');
  assert.deepEqual(await evaluate('window.runLogsFixture.processControls'), [['clear_run_process_logs', 'dev', 1]], 'Rapid repeated clicks must not send another process request');
  assert.equal(await evaluate('window.runLogsFixture.openedUrls.length'), 1, 'Rapid repeated clicks must not open the URL twice');
  await evaluate(`window.runLogsFixture.appendOutput('dev', ['Buffered before Clear']);
    document.querySelector('.run-logs-btn').click();
    window.runLogsFixture.appendOutput('dev', ['Output after Clear was clicked']); window.runLogsFixture.completeClear(true)`);
  await waitFor(`document.querySelector('.run-logs-footer').textContent.includes('1 line shown')
    && document.querySelector('[role="log"]').textContent === 'Output after Clear was clicked'`, 'Clear should keep live lines that arrived after the click');
  await evaluate(`document.querySelector('.run-logs-btn').click()`);
  await waitFor(`document.querySelector('.run-logs-btn[aria-busy="true"]') !== null`, 'Wait for the next Clear');
  await evaluate(`window.runLogsFixture.completeClear(true)`);
  await waitFor(
    `document.querySelector('[role="log"] > [data-slot="empty-description"]')?.textContent === 'No output to show'`,
    'Clearing the last output line should show the shared inline empty description',
  );
  await verifyLogDelivery({ evaluate, waitFor });
}

async function verifyLogDelivery({ evaluate, waitFor }) {
  const log = `document.querySelector('[role="log"]').textContent`;
  const notice = `document.querySelector('.run-logs-delivery')`;
  const retry = `document.querySelector('.run-logs-delivery button')`;
  const attached = `runLogsFixture.logListeners === 1 && runLogsFixture.logTarget?.processId === 'dev'`;
  const detached = 'runLogsFixture.logListeners === 0 && runLogsFixture.logTarget === null';
  const focus = `window.dispatchEvent(new Event('focus'))`;
  const attempts = () => evaluate('runLogsFixture.logAttempts');
  const hide = async () => {
    await evaluate('runLogsFixture.setHidden(true)');
    await waitFor(detached, 'Hiding must release the log listener and target');
  };
  const warning = (text) => waitFor(`${notice}?.getAttribute('role') === 'status' && ${notice}.textContent.includes('${text}') && ${retry}?.disabled === false
    && !!document.querySelector('.run-logs-status.is-running')`, `Missing log warning: ${text}`);

  for (const step of ['listen', 'target']) {
    await hide();
    await evaluate(`runLogsFixture.rejectLogs('${step}'); runLogsFixture.appendOutput('dev', ['Saved during ${step} failure']); runLogsFixture.setHidden(false)`);
    await waitFor(`${log}.includes('Saved during ${step} failure') && !${log}.includes('Buffered before Clear')`,
      'Failed setup must still load history without resurrecting cleared lines');
    await warning('Showing saved logs only');
    assert(await evaluate(`${detached} && !document.querySelector('.run-logs-follow-state')`), 'No failed listener or claim of live output should remain');
    await evaluate(`runLogsFixture.appendOutput('dev', ['Missed during ${step}']); ${focus}`);
    await waitFor(`${attached} && !${notice} && ${log}.includes('Missed during ${step}')`, 'Focus must reconnect and catch up');
    await evaluate(`runLogsFixture.appendOutput('dev', ['Live after ${step}'])`);
    await waitFor(`${log}.split('Live after ${step}').length === 2`, 'New output must arrive exactly once without another focus');
  }

  const before = await attempts();
  await evaluate(`runLogsFixture.rejectLogs('history'); ${focus}`);
  await warning('Earlier logs may be missing');
  await evaluate(`runLogsFixture.appendOutput('dev', ['Still streaming'])`);
  await waitFor(`${attached} && ${log}.includes('Still streaming') && ${log}.includes('Live after target')`, 'History failure must preserve previous and live lines');
  await evaluate(`runLogsFixture.pauseLogs('history'); ${retry}.click(); ${retry}.click()`);
  await waitFor(`runLogsFixture.paused && ${retry}?.disabled`, 'A history retry must lock while the read is pending');
  await evaluate(`runLogsFixture.appendOutput('dev', ['During history retry'])`);
  await waitFor(`${log}.includes('During history retry')`, 'New lines must continue to arrive during a history retry');
  await evaluate(`runLogsFixture.resumeLogs()`);
  await waitFor(`!${notice} && ${log}.split('During history retry').length === 2`, 'Retry must repair history without duplicating live lines');
  assert.deepEqual(await attempts(), { ...before, history: before.history + 2 }, 'History repair must not replace a healthy listener');

  await evaluate(`runLogsFixture.missInstance(); ${focus}`);
  await warning('Earlier logs may be missing');
  assert(await evaluate(`${log}.includes('Still streaming')`), 'An unavailable instance is not an empty history');
  await hide();
  await evaluate(`runLogsFixture.rejectLogs('target', 'history'); runLogsFixture.setHidden(false)`);
  await warning('Logs are unavailable');
  assert(await evaluate(`${detached} && ${log}.includes('Still streaming')`), 'A double failure must retain the last visible lines');
  await evaluate(`runLogsFixture.setAppearance('zh', 'light')`);
  await warning('日志暂不可用');
  const failed = await attempts();
  await evaluate(`runLogsFixture.pauseLogs('target'); ${retry}.click(); ${retry}.click()`);
  await waitFor(`runLogsFixture.paused && ${retry}?.disabled && ${retry}.getAttribute('aria-busy') === 'true'`, 'Retry must remain pending until setup and history settle');
  await evaluate(`runLogsFixture.resumeLogs()`);
  await waitFor(`${attached} && !${notice}`, 'Manual retry must reattach once');
  assert.deepEqual(await attempts(), { listen: failed.listen + 1, target: failed.target + 1, history: failed.history + 1 });

  // Race each phase of attachment with a switch away from the tab.
  for (const step of ['listen', 'target']) {
    await evaluate(`runLogsFixture.pauseLogs('${step}'); runLogsFixture.openLogs('build')`);
    await waitFor('runLogsFixture.paused', `Expected paused ${step} for the build tab`);
    await evaluate(`runLogsFixture.openLogs('dev')`);
    await waitFor(`document.querySelector('.run-logs-command').textContent.includes('pnpm dev')`, 'Switch back before attachment resolves');
    await evaluate(`runLogsFixture.resumeLogs(${step === 'target'})`);
    await waitFor(`${attached} && !${notice} && ${log}.includes('Still streaming') && !${log}.includes('Saved output for build')`,
      `Late ${step} must not replace the new target, lose its listener or show an old failure`);
  }
  await evaluate(`runLogsFixture.pauseLogs('history'); ${focus}`);
  await waitFor('runLogsFixture.paused', 'The old history request should be pending');
  await evaluate(`runLogsFixture.restartDev()`);
  await waitFor(`${attached} && runLogsFixture.logTarget.generation === 2 && ${log} === 'Replacement output'`, 'Restart must switch to the new generation');
  await evaluate(`runLogsFixture.resumeLogs(true); runLogsFixture.setAppearance('en', 'dark')`);
  await waitFor(`document.documentElement.lang === 'en' && !${notice} && ${log} === 'Replacement output'`, 'A stale failure cannot affect the replacement');
  await hide();
  await evaluate(`runLogsFixture.openLogs('build')`);
  await waitFor(`!!document.querySelector('.run-logs-status.is-exited') && ${detached}`, 'A hidden tab switch must not subscribe');
  await evaluate(`runLogsFixture.rejectLogs('listen', 'history'); runLogsFixture.setHidden(false)`);
  await waitFor(`${notice}?.textContent.includes('Logs are unavailable') && !!document.querySelector('.run-logs-status.is-exited')
    && !document.querySelector('.run-logs-no-output') && ${detached}`, 'A failed first read must not claim there is no output or change the exit status');
  await hide();
}
