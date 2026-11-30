import assert from 'node:assert/strict';

function installRunLogsFixture() {
  const processes = [
    ['dev', 'Development Server', 'pnpm dev', 'running'],
    ['build', 'Test Build', 'pnpm build:test', 'exited'],
    ['preview', 'Preview Server', 'pnpm preview', 'exited'],
  ].map(([processId, label, command, status]) => ({
    processId, label, command, status,
    generation: 1, repositoryId: 'repo', repositoryName: 'Example Repository',
    worktreeId: 'main', worktreeLabel: 'main', commandId: processId, cwd: '.',
    startedAtMs: 1, detectedUrls: [], logLineCount: 1,
  }));
  const listeners = new Map();
  const processControls = [];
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
      switch (command) {
        case 'plugin:event|listen':
          listeners.set(++nextListenerId, args);
          return nextListenerId;
        case 'plugin:event|unlisten': return;
        case 'read_tray_state': return { locale: 'en', theme: 'dark' };
        case 'list_run_processes': return processes;
        case 'get_selected_run_logs_process': return 'build';
        case 'get_run_process_logs':
          return { lines: [{ seq: 1, stream: 'stdout', text: `Saved output for ${args.request.processId}`, timestampMs: 1 }] };
        default:
          processControls.push(command);
          throw new Error(`Unexpected Run Logs command: ${command}`);
      }
    },
  };
  window.runLogsFixture = {
    processControls,
    refreshProcesses() { emit('picket:run-state', processes.map((process) => ({ ...process, logLineCount: 2 }))); },
    openLogs(processId) { emit('picket:run-logs-select', processId); },
  };
}

export async function verifyRunLogTabs({ send, evaluate, navigate }) {
  const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(${installRunLogsFixture.toString()})()`,
  });
  await send('Emulation.setDeviceMetricsOverride', { width: 480, height: 320, deviceScaleFactor: 1, mobile: false });
  try {
    await navigate('', 'run-logs.html');
  } finally {
    await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
  }

  const expectLayout = (count, command) => evaluate(`new Promise((resolve, reject) => {
    const deadline = performance.now() + 5000;
    const inspect = () => {
      const count = document.querySelectorAll('[role="tab"]').length;
      const command = document.querySelector('.run-logs-command')?.textContent.trim() ?? null;
      const empty = document.querySelector('.run-logs-empty h2')?.textContent === 'No log tabs open';
      if (count === ${count} && command === ${JSON.stringify(command)} && empty === ${count === 0}) resolve(true);
      else if (performance.now() >= deadline) reject(new Error('Unexpected Run Logs layout: ' + JSON.stringify({ count, command, empty })));
      else requestAnimationFrame(inspect);
    };
    inspect();
  })`);
  const closeTab = (index) => evaluate(`document.querySelectorAll('.run-logs-tab-close')[${index}].click()`);
  await expectLayout(3, '$ pnpm build:test');
  await closeTab(0);
  await expectLayout(2, '$ pnpm build:test');

  assert(await evaluate(`(() => {
    const closeButton = document.querySelector('.run-logs-tab-close');
    closeButton.focus();
    return document.activeElement === closeButton;
  })()`));
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32, text: ' ' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await expectLayout(1, '$ pnpm preview');
  assert(await evaluate(`document.activeElement.matches('[role="tab"][aria-selected="true"]')`));

  await evaluate(`window.runLogsFixture.openLogs('dev')`);
  await expectLayout(2, '$ pnpm dev');
  await evaluate(`document.querySelectorAll('[role="tab"]')[1].click()`);
  await expectLayout(2, '$ pnpm preview');
  await closeTab(1);
  await expectLayout(1, '$ pnpm dev');
  await closeTab(0);
  await expectLayout(0, null);

  await evaluate(`new Promise(resolve => {
    window.runLogsFixture.refreshProcesses();
    requestAnimationFrame(() => requestAnimationFrame(resolve));
  })`);
  await expectLayout(0, null);
  await evaluate(`window.runLogsFixture.openLogs('build')`);
  await expectLayout(1, '$ pnpm build:test');
  await evaluate(`new Promise((resolve, reject) => {
    const deadline = performance.now() + 5000;
    const inspect = () => {
      if (document.querySelector('[role="log"]')?.textContent.includes('Saved output for build')) resolve(true);
      else if (performance.now() >= deadline) reject(new Error('Reopened Run Logs tab did not load its output'));
      else requestAnimationFrame(inspect);
    };
    inspect();
  })`);
  assert.deepEqual(await evaluate('window.runLogsFixture.processControls'), []);
}
