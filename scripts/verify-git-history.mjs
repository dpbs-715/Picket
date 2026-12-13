import assert from 'node:assert/strict';
import fixture from '../shared/fixtures/git-history.json' with { type: 'json' };

function installGitHistoryFixture({ selection, page, detail }) {
  const listeners = new Map();
  const requests = [];
  const copied = [];
  let nextId = 0;
  let hold;
  let refs = page.refs;
  const emit = (event, payload) => {
    for (const [id, listener] of listeners) if (listener.event === event) listener.handler({ id, event, payload });
  };
  const process = {
    processId: 'service', repositoryId: 'repo-orders', repositoryName: 'orders', worktreeId: 'wt-orders',
    worktreeLabel: 'payments', commandId: 'service', generation: 1, revision: 1, label: 'Orders API', command: 'pnpm dev',
    cwd: '.', status: 'running', detectedUrls: [], startedAtMs: 1, logLineCount: 1,
  };
  window.isTauri = true;
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener(_event, id) { listeners.delete(id); } };
  Object.defineProperty(navigator, 'clipboard', { value: { async writeText(text) { copied.push(text); } } });
  window.__TAURI_INTERNALS__ = {
    transformCallback: (callback) => callback,
    async invoke(command, args = {}) {
      const { request } = args;
      if (hold?.command === command) await hold.promise;
      switch (command) {
        case 'plugin:event|listen': listeners.set(++nextId, args); return nextId;
        case 'plugin:event|unlisten': return;
        case 'read_tray_state': return { locale: 'en', theme: 'dark', liquidGlass: true };
        case 'get_tools_window_selection': return selection;
        case 'set_run_log_target': return;
        case 'list_run_processes': return [process];
        case 'get_run_process_logs': return { process, lines: [{ seq: 1, text: 'Orders API ready', stream: 'stdout', timestampMs: 1 }] };
        case 'list_git_history': {
          requests.push({ command, request });
          const inScope = request.scope.kind === 'branch' ? page.commits.filter((commit) => commit.oid[0] === '3' || commit.oid[0] === '4') : page.commits;
          const results = request.query ? inScope.filter((commit) => commit.subject.includes(request.query) || commit.oid.startsWith(request.query)) : inScope;
          const limit = 3;
          const nextOffset = request.offset + limit < results.length ? request.offset + limit : null;
          return { ...page, refs, requestId: request.requestId, target: request.target, commits: results.slice(request.offset, request.offset + limit), nextOffset };
        }
        case 'get_git_history_detail': {
          requests.push({ command, request });
          const commit = page.commits.find((entry) => entry.oid === request.oid);
          const message = request.oid === detail.commit.oid ? detail.message : `${commit.subject}\n\nFixture details for the selected commit.`;
          return { ...detail, requestId: request.requestId, target: request.target, commit, message, comparisonParent: commit.parents[0] ?? null };
        }
        case 'open_git_history_diff': requests.push({ command, request }); return;
        default: throw new Error(`Unexpected Git Log command: ${command}`);
      }
    },
  };
  window.historyFixture = {
    requests, copied,
    showAdjacentBranch(show) {
      refs = show ? [{ kind: 'local', name: 'hotfix', fullName: 'refs/heads/hotfix', oid: page.commits[2].oid }, ...page.refs] : page.refs;
    },
    holdRequest(command) { hold = { command, ...Promise.withResolvers() }; },
    releaseRequest() { hold.resolve(); hold = undefined; },
    openHistory(repositoryId, repositoryName) {
      const original = selection.context;
      const target = { ...original.target, repositoryId, scopeVersion: 'v2' };
      emit('picket:tools-window-select', { kind: 'gitHistory', context: { ...original, repositoryName, target } });
    },
    setAppearance(locale, theme) { emit('picket:tray-state', { locale, theme, liquidGlass: true }); },
    refreshProcesses() { emit('picket:run-state', [{ ...process, logLineCount: 2 }]); },
  };
}

export async function verifyGitHistory({ send, evaluate, navigate, capture }) {
  const size = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(${installGitHistoryFixture.toString()})(${JSON.stringify(fixture)})`,
  });
  await size(760, 500);
  try { await navigate('', 'run-logs.html'); }
  finally { await send('Page.removeScriptToEvaluateOnNewDocument', { identifier }); }

  const waitFor = (condition, message) => evaluate(`new Promise((resolve, reject) => {
    const deadline = performance.now() + 5000;
    function check() {
      if (${condition}) resolve(true);
      else if (performance.now() >= deadline) reject(new Error(${JSON.stringify(message)}));
      else requestAnimationFrame(check);
    }
    check();
  })`);
  const click = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  const expectFadeSwap = async (trigger, surface, staleAction = null) => {
    const selector = JSON.stringify(surface);
    await waitFor(`getComputedStyle(document.querySelector(${selector})).opacity === '1'`, 'Wait for the current Git Log content to settle');
    return evaluate(`new Promise((resolve, reject) => {
      const current = () => document.querySelector(${selector});
      const before = current();
      const scrollHost = document.querySelector('.git-history-commit-scroll');
      const detailHeading = document.querySelector('.git-history-details-heading');
      const button = document.querySelector(${JSON.stringify(trigger)});
      const staleButton = ${JSON.stringify(staleAction)};
      const deadline = performance.now() + 5000;
      let fadedOut = false;
      let fadedIn = false;
      let attemptedStaleAction = false;
      const sample = () => {
        if (before.isConnected && before.inert) {
          const opacity = Number(getComputedStyle(before).opacity);
          fadedOut ||= opacity > 0 && opacity < 0.99;
          if (staleButton && !attemptedStaleAction) {
            attemptedStaleAction = true;
            before.querySelector(staleButton).click();
          }
        }
        const next = current();
        if (!next || next === before || before.isConnected) return false;
        const style = getComputedStyle(next);
        const opacity = Number(style.opacity);
        fadedIn ||= opacity > 0 && opacity < 0.99 && style.transform === 'none';
        return fadedOut && fadedIn && opacity === 1;
      };
      const observer = new MutationObserver(sample);
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['inert'] });
      button.focus();
      button.click();
      function check() {
        if (sample()) {
          observer.disconnect();
          resolve(document.activeElement === button && scrollHost === document.querySelector('.git-history-commit-scroll')
            && detailHeading === document.querySelector('.git-history-details-heading'));
        } else if (performance.now() >= deadline) {
          observer.disconnect();
          reject(new Error('Expected Git Log content to fade out and in: ' + ${selector}
            + ' ' + JSON.stringify({ fadedOut, fadedIn, attemptedStaleAction })));
        } else requestAnimationFrame(check);
      }
      check();
    })`);
  };
  const motionPreference = (value) => send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value }] });
  const spinner = (button) => `document.querySelector(${JSON.stringify(`${button}[aria-busy="true"] [data-slot="spinner"]`)})`;
  const expectSpinner = (button, animation) => waitFor(
    `${spinner(button)} && getComputedStyle(${spinner(button)}).animationName === '${animation}'`,
    `Expected ${button} to render the shared spinner with animation ${animation}`,
  );
  const tabs = 'document.querySelectorAll(\'[role="tab"]\')';
  const pane = '.tools-window-pane:not([hidden])';
  const captureSettled = async (name) => {
    if (!capture) return;
    await waitFor(`[...document.querySelectorAll('${pane} .git-history-commit-list, ${pane} .git-history-detail-content')]
      .every((surface) => getComputedStyle(surface).opacity === '1' && getComputedStyle(surface).transform === 'none')`,
    'Git Log should settle before capturing a screenshot');
    await capture(name);
  };
  const firstOid = fixture.page.commits[0].oid;
  const detailLoaded = `${`document.querySelector('${pane} .git-history-message')` }?.textContent.includes('Keep payment retries')`;
  await waitFor(`${tabs}.length === 2 && ${detailLoaded}`, 'Cold opening Git Log should activate the requested repository alongside Run Logs');
  const threeColumns = await evaluate(`(() => {
    const bounds = (c) => document.querySelector(c).getBoundingClientRect();
    const left = bounds('.git-history-branches');
    const center = bounds('.git-history-commits');
    const right = bounds('.git-history-details');
    return left.width === 164 && center.width > right.width && center.width > left.width && left.right === center.left && center.right === right.left;
  })()`);
  assert(threeColumns, 'Git Log must fit three separate columns at the existing window size');
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.git-history-branches .git-history-branch-item'),
    button => [button.title, button.getAttribute('aria-pressed')])`), [['main', 'true'], ['retry', 'false']],
    'The sidebar must only show the current branch once, as HEAD');
  assert(await evaluate(`!document.querySelector('.git-history-branches').textContent.includes('All branches')`),
    'Git Log should not offer a combined branch scope in the sidebar');
  assert.deepEqual(await evaluate(`[
    document.querySelector('.git-history-branches .git-history-head-marker[data-slot="badge"]')?.textContent,
    document.querySelector('[data-oid="${firstOid}"] .git-history-head-marker[data-slot="badge"]')?.textContent,
    document.querySelector('[data-oid="${firstOid}"] .git-history-ref-label[data-slot="badge"]')?.title,
  ]`), ['HEAD', 'HEAD', 'main'], 'Git Log must keep HEAD markers and the full branch name on the ref badge');
  assert(await evaluate(`(() => {
    const style = getComputedStyle(document.querySelector('.git-history-ref-label'));
    return style.display === 'block' && style.textOverflow === 'ellipsis';
  })()`), 'Long Git Log ref badges must support text truncation');
  assert.equal(await evaluate(`document.querySelector('[data-oid="${firstOid}"] .git-history-graph').querySelectorAll('path').length`), 2);
  const refreshButton = 'button[aria-label="Refresh Git Log"]';
  await evaluate(`window.historyFixture.holdRequest('list_git_history')`);
  await click(refreshButton);
  await expectSpinner(refreshButton, 'picket-spin');
  await evaluate('window.historyFixture.releaseRequest()');
  await waitFor(`!document.querySelector(${JSON.stringify(refreshButton)}).disabled`, 'Refresh must be enabled when Git Log finishes reading');
  await click('.git-history-more');
  await waitFor(`document.querySelectorAll('.git-history-commit').length === 4`, 'Older commits must append without replacing the selected row');
  assert(await evaluate(`document.querySelector('[data-oid="${firstOid}"]').matches('[aria-pressed="true"]')`));
  assert(await evaluate(`(() => {
    const commit = document.querySelector('.git-history-commit');
    const circle = commit.querySelector('circle');
    const rail = commit.querySelector('.git-history-graph path');
    const original = commit.clientHeight;
    commit.style.lineHeight = '36px';
    const bounds = commit.getBoundingClientRect();
    const node = circle.getBoundingClientRect();
    const valid = original >= 44 && bounds.height > original && Math.abs(rail.getBoundingClientRect().bottom - bounds.bottom) < 0.5
      && Math.abs(node.width - node.height) < 0.1 && getComputedStyle(circle).stroke === 'none';
    commit.style.lineHeight = '';
    return valid;
  })()`), 'Larger text must stretch the graph rails to the row edge without distorting nodes or painting opaque cutouts');
  await captureSettled('git-log-dark.png');

  const copyButton = 'button[aria-label="Copy full hash"]';
  const copyLayout = () => evaluate(`(() => {
    const copy = document.querySelector('.git-history-details-copy');
    const icon = copy.querySelector('button path');
    return { top: copy.offsetTop, height: copy.offsetHeight, icon: icon.getAttribute('d') };
  })()`);
  const beforeCopy = await copyLayout();
  assert(await evaluate(`(() => {
    const copy = document.querySelector('.git-history-details-copy');
    return getComputedStyle(copy).backgroundColor === 'rgba(0, 0, 0, 0)' && copy.clientHeight > copy.parentElement.clientHeight / 2;
  })()`), 'Short file lists must leave room for the commit message on the glass rail');
  await click(copyButton);
  await waitFor(`document.querySelector('.git-history-details-meta [role="status"][aria-live="polite"]')?.textContent === 'Copied'`,
    'Copying the full hash should announce success');
  assert.deepEqual(await evaluate('window.historyFixture.copied'), [firstOid]);
  const copied = await copyLayout();
  assert.notEqual(copied.icon, beforeCopy.icon);
  assert.equal(copied.top, beforeCopy.top, 'The success cue must not move commit details');
  assert.equal(copied.height, beforeCopy.height, 'The success cue must not resize commit details');
  assert(await evaluate(`!document.querySelector('.git-history-notice')`));
  await waitFor(`document.querySelector('.git-history-copy-status')?.textContent === ''`, 'The copy confirmation should clear automatically');
  assert.deepEqual(await copyLayout(), beforeCopy);
  await evaluate(`navigator.clipboard.writeText = async () => { throw new Error('Clipboard unavailable'); }`);
  await click(copyButton);
  await waitFor(`document.querySelector('.git-history-notice[role="alert"]') && document.querySelector('.git-history-details-meta code').textContent === '${firstOid}'`,
    'Copy failure must still show an alert and the full hash for manual copying');
  const diffButton = '.git-history-file .icon-button';
  await evaluate(`(() => {
    window.historyFixture.holdRequest('open_git_history_diff');
    const diff = document.querySelector(${JSON.stringify(diffButton)});
    diff.click(); diff.click();
  })()`);
  await expectSpinner(diffButton, 'picket-spin');
  await motionPreference('reduce');
  await expectSpinner(diffButton, 'picket-busy');
  assert.equal(await evaluate(`getComputedStyle(${spinner(diffButton)}).transform`), 'none',
    'Reduce Motion must keep the busy indicator legible without rotation');
  await evaluate('window.historyFixture.releaseRequest()');
  await waitFor(`!document.querySelector('${diffButton}').disabled`, 'Diff controls should be enabled after opening the diff');
  await motionPreference('no-preference');
  const diffRequests = await evaluate(`window.historyFixture.requests.filter(({ command }) => command === 'open_git_history_diff').map(({ request }) => ({ oid: request.oid, path: request.path, editor: request.editor, target: request.target }))`);
  assert.deepEqual(diffRequests, [{ oid: firstOid, path: fixture.detail.files[0].path, editor: 'idea', target: fixture.page.target }]);

  const nextOid = fixture.page.commits[1].oid;
  assert(await expectFadeSwap(`[data-oid="${nextOid}"]`, '.git-history-detail-content', '.git-history-file .icon-button'),
    'Selecting a commit should transition details without replacing the header, scroll host, or focus');
  assert(await evaluate(`document.querySelector('.git-history-details-meta code').title === '${nextOid}'`));
  assert.equal(await evaluate(`window.historyFixture.requests.filter(({ command }) => command === 'open_git_history_diff').length`), 1,
    'An outgoing commit must not launch a diff during the fade');

  for (const [key, oid] of [['End', fixture.page.commits.at(-1).oid], ['Home', firstOid], ['ArrowDown', nextOid]]) {
    await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: '${key}', bubbles: true, cancelable: true }))`);
    await waitFor(`document.activeElement?.matches('[data-oid="${oid}"][aria-pressed="true"]')
      && document.querySelector('.git-history-details-meta code')?.title === '${oid}'`, `${key} should focus and select the target commit`);
  }
  await motionPreference('reduce');
  await waitFor(`matchMedia('(prefers-reduced-motion: reduce)').matches`, 'Chrome should emulate Reduce Motion');
  assert(await expectFadeSwap(`[data-oid="${firstOid}"]`, '.git-history-detail-content'),
    'Reduce Motion should still allow the stationary detail fades');
  assert(await evaluate(detailLoaded));
  await evaluate('window.historyFixture.showAdjacentBranch(true)');
  assert(await expectFadeSwap('.git-history-branch-item[title="retry"]', '.git-history-commit-list'),
    'Choosing a branch should transition the list without moving the panes or losing focus');
  await motionPreference('no-preference');
  await waitFor(`document.querySelectorAll('.git-history-commit').length === 2 && !document.querySelector('[data-oid="${firstOid}"]')`, 'Choosing a branch must read only that branch history');
  const lastListRequest = await evaluate(`window.historyFixture.requests.filter(({ command }) => command === 'list_git_history').at(-1).request`);
  assert.deepEqual(lastListRequest.scope, { kind: 'branch', name: 'refs/heads/retry' });
  assert.deepEqual(lastListRequest.target, fixture.page.target);
  const { x, y } = await evaluate(`(() => {
    const { left, top, width, height } = document.querySelector('.git-history-branch-group .git-history-branch-item[title="hotfix"]').getBoundingClientRect();
    return { x: left + width / 2, y: top + height / 2 };
  })()`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await waitFor(`(() => {
    const hovered = document.querySelector('.git-history-branch-group .git-history-branch-item[title="hotfix"]');
    const selected = document.querySelector('.git-history-branch-item[title="retry"][aria-pressed="true"]');
    return selected && hovered.nextElementSibling === selected && hovered.matches(':hover') && getComputedStyle(hovered).backgroundColor !== 'rgba(0, 0, 0, 0)'
      && selected.getBoundingClientRect().top - hovered.getBoundingClientRect().bottom >= 1.5;
  })()`, 'The hovered and selected Git Log branches must have space between their backgrounds');

  await evaluate('window.historyFixture.showAdjacentBranch(false)');
  const searchInput = '.git-history-search[data-slot="input-group"] > [data-slot="input-group-control"]';
  const searchHistory = (query) => evaluate(`(() => {
    const input = document.querySelector('${searchInput}');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(query)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await searchHistory('missing fixture commit');
  await waitFor(
    `document.querySelector('.git-history-commits [data-slot="empty"]')?.textContent === 'No matching commits'`,
    'An unmatched Git Log search must render the shared empty state',
  );
  await evaluate(`(() => {
    const clear = document.querySelector('.git-history-search [data-slot="input-group-button"][aria-label="Clear commit search"]');
    clear.focus();
    clear.click();
  })()`);
  assert(await evaluate(`(() => {
    const input = document.activeElement;
    const inner = getComputedStyle(input);
    return input.matches('${searchInput}') && input.value === '' && getComputedStyle(input.parentElement).boxShadow !== 'none'
      && inner.boxShadow === 'none' && inner.outlineStyle === 'none';
  })()`), 'Clearing the Git Log query should return focus to the search input and show only the shared group halo');
  await waitFor(`document.querySelectorAll('.git-history-commit').length === 2`, 'Clearing the query must restore the current branch results');
  const search = 'bound payment';
  await searchHistory(search);
  await waitFor(`document.querySelectorAll('.git-history-commit').length === 1 && !document.querySelector('.git-history-graph')`, 'Filtered search results should not draw false ancestry');
  await click('[role="tab"][aria-label^="Orders API"]');
  await waitFor(`document.querySelector('[role="log"]')?.textContent === 'Orders API ready'`, 'The service tab should still load its logs');
  assert(await evaluate(`document.querySelector('.git-history-panel').dataset.motionMode === 'instant'`), 'A background Git Log tab should not animate');
  await evaluate(`window.historyFixture.openHistory('repo-orders', 'orders'); window.historyFixture.refreshProcesses()`);
  await waitFor(`${tabs}.length === 2 && document.querySelector('${pane} .git-history-search input')?.value === '${search}'`, 'Reopening the same repo should reuse its tab and keep the search');

  await size(740, 320);
  assert(await evaluate(`document.querySelector('.git-history-branches').offsetWidth === 164`), 'Three panes must fit at 740px');
  await size(739, 320);
  assert(await evaluate(`!document.querySelector('.git-history-branches').offsetWidth && document.querySelector('.git-history-branch-select').offsetWidth`),
    'Below 740px the branch selector must take over from the rail');
  await size(480, 320);
  await waitFor(`document.querySelector('.git-history-branch-select').getClientRects().length > 0 && document.querySelector('.git-history-branches').getClientRects().length === 0`, 'Narrow Git Log must collapse the branch sidebar');
  assert(await evaluate(`(() => {
    const input = document.querySelector('${searchInput}');
    const group = input.parentElement;
    const clear = group.querySelector('[data-slot="input-group-button"]');
    const location = document.querySelector('.git-history-location');
    return location.clientWidth >= 112 && group.offsetHeight === 28 && input.clientWidth > 0
      && clear.clientWidth > 0 && clear.getBoundingClientRect().right <= group.getBoundingClientRect().right;
  })()`), 'The minimum-width Git Log toolbar must fit the search input and clear button');
  await evaluate(`(() => {
    const trigger = document.querySelector('.git-history-branch-select');
    trigger.focus();
    trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
  })()`);
  await waitFor(`document.querySelectorAll('[data-history-ref]').length === 3`, 'The narrow branch menu should open with the keyboard');
  assert(await evaluate(`(() => {
    const trigger = document.querySelector('.git-history-branch-select');
    const selected = getComputedStyle(trigger);
    const halo = selected.boxShadow;
    const contrastMode = matchMedia('(prefers-contrast: more), (forced-colors: active)').matches;
    return trigger.matches('[data-popup-open]') && halo !== 'none' && (contrastMode || selected.outlineStyle === 'none');
  })()`), 'The narrow branch selector must keep its field highlight while the list is open');
  assert(await evaluate(`(() => {
    const menu = document.querySelector('[data-slot="select-content"]');
    const solid = matchMedia('(prefers-reduced-transparency: reduce), (prefers-contrast: more)').matches;
    const style = getComputedStyle(menu);
    return style.backdropFilter === style.getPropertyValue('--picket-picker-filter').trim()
      && (solid ? style.backgroundImage === 'none' : style.backgroundImage.startsWith('linear-gradient('));
  })()`), 'The tools window branch picker must apply the shared floating glass surface');
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('[data-history-ref]'), option => option.dataset.historyRef)`),
    ['@head', 'refs/heads/retry', 'refs/remotes/origin/main']);
  await evaluate(`(() => {
    const option = document.querySelector('[data-history-ref="refs/remotes/origin/main"]');
    option.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'mouse', bubbles: true }));
    option.click();
  })()`);
  await waitFor(`document.querySelector('.git-history-branch-select').textContent === 'origin/main'
    && window.historyFixture.requests.filter(({ command }) => command === 'list_git_history').at(-1).request.scope.name === 'refs/remotes/origin/main'`,
    'Selecting a remote branch must only change the history query scope');
  assert.deepEqual(await evaluate(`window.historyFixture.requests.filter(({ command }) => command === 'list_git_history').at(-1).request.target`), fixture.page.target);
  const narrowCommit = '.git-history-commit-list:not([inert]) .git-history-commit';
  await waitFor(`document.querySelector(${JSON.stringify(narrowCommit)}) !== null`, 'Wait for the new branch list to finish transitioning');
  await click(narrowCommit);
  await waitFor(`document.querySelector('.git-history-details').getClientRects().length > 0 && document.querySelector('.git-history-commits').getClientRects().length === 0`, 'Narrow commit selection should open the detail view');
  assert(await evaluate(`document.activeElement?.matches('.git-history-back')`));
  await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))`);
  await waitFor(`document.activeElement?.matches('${narrowCommit}[aria-pressed="true"]') && !document.querySelector('.git-history-details').getClientRects().length`,
    'Escape in narrow details should restore the selected commit and its focus');
  await click(narrowCommit);
  await waitFor(`document.activeElement?.matches('.git-history-back')`, 'Opening details again should focus Back');
  await evaluate(`window.historyFixture.setAppearance('zh', 'light')`);
  await waitFor(`document.documentElement.lang === 'zh-CN' && document.documentElement.dataset.theme === 'light'`, 'Git Log should follow locale and theme');
  await captureSettled('git-log-light-detail.png');
  await click('.git-history-back');
  await waitFor(`document.querySelector('.git-history-commits').getClientRects().length > 0 && document.querySelector('.git-history-search input').value === '${search}'`, 'Back should restore the commit list and search');

  await evaluate(`window.historyFixture.setAppearance('en', 'dark'); window.historyFixture.openHistory('repo-other', 'another repo')`);
  await waitFor(`${tabs}.length === 3 && document.querySelector('${pane} .git-history-location')?.textContent.includes('another repo')`, 'A different repository should open a separate history tab');
  await click('button[aria-label="Close Git Log for another repo"]');
  await waitFor(`${tabs}.length === 2 && document.querySelector('${pane} .git-history-search input')?.value === '${search}'`, 'Closing one history tab must preserve the other repository');
}
