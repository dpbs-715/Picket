import { act } from 'react';
import { version as PACKAGE_VERSION } from '../../../../../package.json';
import type { ModelSaveReply, ProviderRevealKeyReply, ProviderUpdateReply } from '../../../../../shared/model-protocol';
import { PICKET_RELEASES_URL, UPDATE_PROTOCOL_VERSION, type UpdateStateSnapshot } from '../../../../../shared/update-protocol';
import type { WorkbenchSaveRequest } from '../../../../../shared/workbench-persistence-protocol';
import { DesktopCommandError } from '../../../../desktop/errors';
import type { WindowController } from '../../../../desktop/window';
import type { ModelConfiguration, ProviderConnection } from '../../../settings/modelProviders';
import { disconnectedBackend, type WorkbenchBackend } from '../backend';
import { fixture } from '../fixtures';
import { assert, button, click, clickElement, createControlledWindow, isPointerTarget, openSettingsTab, pressKey, text, tick, type, type BrowserCheckHarness } from './harness';

export async function runSettingsUpdaterMotionChecks(harness: BrowserCheckHarness) {
  const { checks, setInstantMotion, waitUntil, mount } = harness;
  // 18. Provider key hints, Edit Connection reveal (30s / toggle / blur / close auto-hide), key rotation impact, adding child models under a connection, and footer duplicate-name disambiguation:
  const fakeRevealedSecret = 'fake-revealed-gateway-secret-9001';
  let revealOutcome: ProviderRevealKeyReply = {
    protocolVersion: 2,
    connectionId: 'conn-gw',
    outcome: 'cancelled',
    message: 'Authentication cancelled.',
  };
  const tracker = {
    revealCalls: 0,
    testCalls: [] as unknown[],
    failNextTestMessage: null as string | null,
    updateCalls: [] as unknown[],
    saveModelCalls: [] as unknown[],
  };
  const getRevealCalls = () => tracker.revealCalls;
  let finishAuthentication!: () => void;
  const firstAuthentication = new Promise<void>((resolve) => { finishAuthentication = resolve; });
  const persistedPayloads: WorkbenchSaveRequest[] = [];
  let liveConnections: ProviderConnection[] = [
    {
      id: 'conn-gw',
      name: 'Company Gateway',
      provider: 'custom',
      baseUrl: 'https://gw.example.com/v1',
      keyHint: 'fake…9001',
    },
    {
      id: 'conn-ollama',
      name: 'Local Ollama',
      provider: 'ollama',
      baseUrl: 'http://127.0.0.1:11434/v1',
    },
  ];
  let liveModels: ModelConfiguration[] = [
    {
      id: 'm-gw-1',
      connectionId: 'conn-gw',
      name: 'Coder',
      provider: 'custom',
      apiFormat: 'openai-completions',
      modelId: 'coder-alpha',
      baseUrl: 'https://gw.example.com/v1',
      contextWindow: 128_000,
      maxOutputTokens: 16_384,
    },
    {
      id: 'm-ollama',
      connectionId: 'conn-ollama',
      name: 'Coder',
      provider: 'ollama',
      apiFormat: 'openai-completions',
      modelId: 'qwen2.5-coder:14b',
      baseUrl: 'http://127.0.0.1:11434/v1',
      contextWindow: 32_768,
      maxOutputTokens: 4_096,
    },
  ];
  let liveActiveModelId: string | null = 'm-gw-1';

  const credentialState = fixture('typing');
  credentialState.connections = liveConnections.map((item) => ({ ...item }));
  credentialState.models = liveModels.map((item) => ({ ...item }));
  credentialState.activeModelId = liveActiveModelId;

  await mount(credentialState, {
    ...disconnectedBackend,
    async saveWorkbenchState(request) {
      persistedPayloads.push(request);
    },
    async revealProviderApiKey(connectionId) {
      tracker.revealCalls += 1;
      if (tracker.revealCalls === 1) await firstAuthentication;
      return { ...revealOutcome, connectionId };
    },
    async testModel(input) {
      tracker.testCalls.push(input);
      if (tracker.failNextTestMessage) {
        const msg = tracker.failNextTestMessage;
        tracker.failNextTestMessage = null;
        throw new Error(msg);
      }
      const modelId = 'modelId' in input && input.modelId ? input.modelId : 'coder-alpha';
      return `Connected: ${modelId} (12 ms)`;
    },
    async updateProviderConnection(input): Promise<ProviderUpdateReply> {
      tracker.updateCalls.push(input);
      const nextHint = input.apiKey ? `fake…${input.apiKey.slice(-4)}` : undefined;
      liveConnections = liveConnections.map((conn) =>
        conn.id === input.connectionId
          ? { ...conn, name: input.name, ...(nextHint ? { keyHint: nextHint } : {}) }
          : conn,
      );
      const updated = liveConnections.find((conn) => conn.id === input.connectionId)!;
      return {
        protocolVersion: 2,
        connection: updated,
        connections: liveConnections.map((item) => ({ ...item })),
        models: liveModels.map((item) => ({ ...item })),
        activeModelId: liveActiveModelId,
      };
    },
    async saveModel(input): Promise<ModelSaveReply> {
      tracker.saveModelCalls.push(input);
      const parent = liveConnections.find((item) => item.id === input.connectionId)!;
      const savedModel: ModelConfiguration = {
        id: input.id ?? `m-child-${tracker.saveModelCalls.length}`,
        connectionId: parent.id,
        name: input.name,
        provider: parent.provider,
        apiFormat: input.apiFormat,
        modelId: input.modelId,
        ...(parent.baseUrl ? { baseUrl: parent.baseUrl } : {}),
        contextWindow: input.contextWindow,
        maxOutputTokens: input.maxOutputTokens,
      };
      liveModels = input.id
        ? liveModels.map((item) => (item.id === input.id ? savedModel : item))
        : [...liveModels, savedModel];
      if (!liveActiveModelId) liveActiveModelId = savedModel.id;
      return {
        protocolVersion: 2,
        model: savedModel,
        connections: liveConnections.map((item) => ({ ...item })),
        models: liveModels.map((item) => ({ ...item })),
        activeModelId: liveActiveModelId,
      };
    },
  });

  // Footer disambiguates duplicate model names across connections as `<Connection Name> / <Model Name>`:
  assert(
    (document.querySelector('.model-button')?.textContent ?? '').includes('Company Gateway / Coder'),
    'ActionFooter must disambiguate duplicate model display names across connections',
  );

  await click('Settings');
  assert(Boolean(document.querySelector('[data-setting-group="app-theme"]'))
    && !document.querySelector('[data-setting-group="action-approval"], [data-approval-option]'),
  'General settings should not offer an action approval switch');

  // A short content viewport makes both tab panels scroll even at the default window height.
  const settingsContent = document.querySelector<HTMLElement>('.settings-content')!;
  settingsContent.style.maxHeight = '180px';
  settingsContent.scrollTop = 100;
  assert(settingsContent.scrollTop > 0, 'General fixture should be scrolled before the tab changes');
  await openSettingsTab('skills');
  assert(settingsContent.scrollTop === 0, 'Skills should start at the top after leaving General');
  settingsContent.scrollTop = 100;
  assert(settingsContent.scrollTop > 0, 'Skills fixture should be scrolled before the tab changes');

  // Opening Models tab displays `keyHint` on provider cards without calling revealProviderApiKey:
  await openSettingsTab('models');
  assert(settingsContent.scrollTop === 0, 'Models should start at the top after leaving Skills');
  settingsContent.style.removeProperty('max-height');
  const providerCards = [...document.querySelectorAll<HTMLElement>('.provider-card')];
  assert(
    providerCards.length === 2
      && (providerCards[0].querySelector('.model-key-hint')?.textContent ?? '') === 'fake…9001'
      && !providerCards[1].querySelector('.model-key-hint')
      && getRevealCalls() === 0,
    'Settings provider list must show keyHint only for key-bearing connections without invoking reveal',
  );

  await click('Collapse connection Company Gateway');
  assert(providerCards[0].querySelector('.provider-card-header .model-active-badge')?.textContent === 'Active',
    'Collapsing a connection must keep the active model indicator visible');
  await click('Expand connection Company Gateway');
  assert(!providerCards[0].querySelector('.provider-card-header .model-active-badge'), 'Expanded connections should not duplicate the active badge');

  // Edit Connection shows immutable provider/URL + keyHint + Eye reveal button; Cancelled auth shows short notice without revealing secret:
  await click('Edit connection Company Gateway');
  await waitUntil(() => document.activeElement === document.querySelector('[data-field="connection-name"]'), 'Edit Connection autofocus');
  assert(
    !!document.querySelector('.model-form[data-form-mode="edit-provider"]')
      && text().includes('https://gw.example.com/v1')
      && !document.querySelector('[data-field="base-url"]')
      && (document.querySelector('.model-form .model-key-hint')?.textContent ?? '') === 'fake…9001'
      && !!document.querySelector('button[aria-label="Reveal saved API key"]'),
    'Edit Connection form must lock baseUrl as read-only identity and display keyHint + Reveal button',
  );
  const revealTrigger = button('Reveal saved API key');
  await act(async () => { revealTrigger.click(); revealTrigger.click(); });
  assert(getRevealCalls() === 1 && revealTrigger.getAttribute('aria-busy') === 'true' && !!revealTrigger.querySelector('[data-slot="spinner"]'),
    'Repeated reveal requests must show one pending authentication without exposing the key');
  await act(async () => { finishAuthentication(); });
  await tick();
  assert(
    getRevealCalls() === 1
      && !document.querySelector('.revealed-api-key')
      && text().includes('Authentication cancelled.')
      && !text().includes(fakeRevealedSecret),
    'Cancelled LocalAuthentication must not display secret and must show short inline notice',
  );

  // Authenticated reveal: verify exact 30,000ms timer registration + 30s auto-hide + password input untouched + zero persistence leak:
  revealOutcome = {
    protocolVersion: 2,
    connectionId: 'conn-gw',
    outcome: 'authenticated',
    apiKey: fakeRevealedSecret,
    keyHint: 'fake…9001',
  };
  const originalSetTimeout = window.setTimeout.bind(window);
  let captured30sCallback: (() => void) | undefined;
  window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
    if (timeout === 30_000 && typeof handler === 'function') {
      captured30sCallback = () => { (handler as () => void)(); };
    }
    return originalSetTimeout(handler, timeout, ...args);
  }) as typeof window.setTimeout;
  try {
    await click('Reveal saved API key');
    await tick();
    assert(
      getRevealCalls() === 2
        && document.querySelector('.revealed-api-key')?.textContent === fakeRevealedSecret
        && document.querySelector<HTMLInputElement>('input[type="password"]')?.value === ''
        && document.querySelector('.model-form [role="status"]')?.textContent?.includes('30 seconds')
        && !document.querySelector('.model-form [role="status"]')?.textContent?.includes(fakeRevealedSecret)
        && !!captured30sCallback,
      'Authenticated reveal must render read-only key, leave password input empty, and arm 30s auto-hide timer',
    );
    await act(async () => { captured30sCallback!(); });
    await tick();
    assert(
      !document.querySelector('.revealed-api-key') && !text().includes(fakeRevealedSecret)
        && document.querySelector('.model-form [role="status"]')?.textContent === 'API key hidden.',
      'Revealed API key must auto-hide and clear from memory after 30 seconds',
    );
  } finally {
    window.setTimeout = originalSetTimeout;
  }

  // Second click on Eye button hides immediately without re-invoking backend:
  await click('Reveal saved API key');
  await tick();
  assert(getRevealCalls() === 3 && document.querySelector('.revealed-api-key')?.textContent === fakeRevealedSecret, 'Reveal before toggle check failed');
  await click('Hide API key');
  await tick();
  assert(getRevealCalls() === 3 && !document.querySelector('.revealed-api-key') && !text().includes(fakeRevealedSecret), 'Second click on Eye button must immediately hide revealed key');

  // Window blur hides immediately:
  await click('Reveal saved API key');
  await tick();
  assert(document.querySelector('.revealed-api-key')?.textContent === fakeRevealedSecret, 'Reveal before blur check failed');
  await act(async () => { window.dispatchEvent(new Event('blur')); });
  await tick();
  assert(!document.querySelector('.revealed-api-key') && !text().includes(fakeRevealedSecret), 'Window blur must immediately hide and clear revealed key');

  // Closing form clears revealed key:
  await click('Reveal saved API key');
  await tick();
  assert(document.querySelector('.revealed-api-key')?.textContent === fakeRevealedSecret, 'Reveal before close check failed');
  await click('Cancel');
  await tick();
  assert(!text().includes(fakeRevealedSecret), 'Closing form must clear revealed key');
  assert(!JSON.stringify(persistedPayloads).includes(fakeRevealedSecret), 'Revealed API key must never enter persisted workbench payloads');

  const addChildBtn = document.querySelector<HTMLButtonElement>('.provider-card[data-connection-id="conn-gw"] .provider-add-model')!;
  const savedVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  const requestFrame = window.requestAnimationFrame;
  try {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
    window.requestAnimationFrame = () => 0;
    await clickElement(addChildBtn);
    const modelId = document.querySelector('.model-form[data-form-mode="add-model"] [data-field="model-id"]');
    assert(modelId && document.activeElement === modelId, 'Add Model must focus Model ID when the hidden WebView suspends animation frames');
  } finally {
    window.requestAnimationFrame = requestFrame;
    if (savedVisibility) Object.defineProperty(document, 'visibilityState', savedVisibility);
    else delete (document as { visibilityState?: unknown }).visibilityState;
    await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  }
  await click('Cancel');
  await waitUntil(() => !document.querySelector('.model-form'), 'Hidden Add Model form closed');

  // A visible workbench also focuses Model ID before testing and saving the model.
  await clickElement(addChildBtn);
  await tick();
  const childModelIdInput = document.querySelector<HTMLInputElement>('.model-form[data-form-mode="add-model"] [data-field="model-id"]')!;
  const childModelNameInput = document.querySelector<HTMLInputElement>('.model-form[data-form-mode="add-model"] [data-field="model-name"]')!;
  await waitUntil(() => document.activeElement === childModelIdInput, () => `Add Model autofocus (active=${document.activeElement?.tagName}:${document.activeElement?.getAttribute('aria-label')})`);
  assert(
    !!childModelIdInput
      && document.activeElement === childModelIdInput
      && !document.querySelector('.model-form input[type="password"]')
      && !document.querySelector('.model-form [data-field="base-url"]'),
    'Add Model under existing connection must focus Model ID and omit API Key / Base URL fields',
  );
  await click('Save');
  assert(document.activeElement === childModelIdInput && childModelIdInput.getAttribute('aria-invalid') === 'true'
    && document.querySelector('.model-form .form-result[role="alert"]')?.textContent === 'Enter a model ID'
    && !tracker.saveModelCalls.length, 'An empty Model ID should be focused and announced without attempting a save');
  type(childModelIdInput, 'coder-beta');
  assert(!childModelIdInput.hasAttribute('aria-invalid') && !document.querySelector('.model-form .form-result'),
    'Editing the failing model ID clears the invalid state');
  type(childModelNameInput, 'Coder Beta');
  await tick();
  tracker.testCalls = [];
  tracker.failNextTestMessage = 'Model coder-beta temporarily unreachable';
  await click('Test Connection');
  await tick();
  assert(
    tracker.testCalls.length === 1
      && (tracker.testCalls[0] as { kind?: string; connectionId?: string }).kind === 'connectionModel'
      && (tracker.testCalls[0] as { connectionId?: string }).connectionId === 'conn-gw'
      && text().includes('Model coder-beta temporarily unreachable')
      && !!button('Save Anyway'),
    'Failed child model Test Connection must show error and turn submit button into Save Anyway',
  );
  await click('Save Anyway');
  await tick();
  assert(
    Number(tracker.saveModelCalls.length) === 1
      && !!document.querySelector('#settings-models-section')
      && !document.querySelector('.model-form')
      && document.querySelectorAll('.provider-card[data-connection-id="conn-gw"] .model-row').length === 2
      && document.querySelector('.model-row.is-active strong')?.textContent === 'Coder',
    'Save Anyway must add child model under Company Gateway, stay in Settings, and keep original activeModelId',
  );

  // Rotating connection API key shows child-count impact notice (`Applies to all 2 models under this connection.`):
  await click('Edit connection Company Gateway');
  await tick();
  const rotateKeyInput = document.querySelector<HTMLInputElement>('.model-form input[type="password"]')!;
  type(rotateKeyInput, 'fake-new-connection-secret-2222');
  await tick();
  assert(
    text().includes('Updates all 2 models under this connection.'),
    'Entering a new key in Edit Connection must display child model impact notice',
  );
  await click('Save Changes');
  await tick();
  assert(
    tracker.updateCalls.length === 1
      && (document.querySelector('.provider-card[data-connection-id="conn-gw"] .model-key-hint')?.textContent ?? '') === 'fake…2222',
    'Saving rotated connection key must update connection keyHint in Settings',
  );
  await click('Close Settings');
  checks.push('Provider key hints, authenticated key reveal & 4 auto-hide rules, child model autofocus with suspended frames and saving, key rotation, and duplicate-name disambiguation');

  // 19. In-app updater UI: disconnected honesty, indicator dot in Full & Compact without auto-expand, Settings update card, download progress/cancel, and blocker fallback:
  await mount(fixture('empty'));
  await click('Settings');
  assert(
    document.querySelector('#settings-updates-section .model-count[data-slot="badge"]')?.textContent === `v${PACKAGE_VERSION}`,
    'Settings must display the current version badge in About & Updates',
  );
  const updateViewport = document.querySelector<HTMLElement>('.settings-content')!;
  updateViewport.style.maxHeight = '165px';
  updateViewport.scrollTop = updateViewport.scrollHeight;
  const beforeCheck = updateViewport.scrollTop;
  await click('Check for Updates');
  await tick();
  assert(updateViewport.scrollTop > beforeCheck && button('Download on GitHub').getBoundingClientRect().bottom
    <= updateViewport.getBoundingClientRect().bottom + 1, 'Check for Updates must scroll its newly inserted fallback into view');
  assert(text().includes('unavailable in browser preview') && !!button('Download on GitHub'), 'Browser preview Check for Updates must report honest error and offer GitHub fallback');
  await click('Close Settings');

  const updateSub: { receive?: (snapshot: UpdateStateSnapshot) => void } = {};
  let openedReleaseCount = 0;
  let cancelledDownloadCount = 0;
  let currentMockUpdate: UpdateStateSnapshot = {
    protocolVersion: UPDATE_PROTOCOL_VERSION,
    currentVersion: '0.1.0',
    phase: 'idle',
    releasePageUrl: PICKET_RELEASES_URL,
    installBlocker: 'none',
    canInstall: false,
  };
  const compactUpdateState = fixture('compact');
  const updateWin = createControlledWindow({ x: 180, y: 120 }, { width: 400, height: 700 });
  await mount(
    compactUpdateState,
    {
      ...disconnectedBackend,
      async getUpdateStatus() {
        return currentMockUpdate;
      },
      async checkForUpdate() {
        currentMockUpdate = {
          protocolVersion: UPDATE_PROTOCOL_VERSION,
          currentVersion: '0.1.0',
          phase: 'available',
          releasePageUrl: PICKET_RELEASES_URL,
          availableVersion: '0.1.1',
          releaseNotes: 'Faster diff reads and unified ~/.picket storage.',
          installBlocker: 'none',
          canInstall: true,
        };
        return currentMockUpdate;
      },
      async installUpdate() {
        currentMockUpdate = {
          ...currentMockUpdate,
          phase: 'downloading',
          downloadedBytes: 0,
          canInstall: false,
        };
        return currentMockUpdate;
      },
      async cancelUpdate() {
        cancelledDownloadCount += 1;
        currentMockUpdate = {
          ...currentMockUpdate,
          phase: 'available',
          downloadedBytes: undefined,
          totalBytes: undefined,
          canInstall: true,
        };
        return currentMockUpdate;
      },
      async openReleasePage() {
        openedReleaseCount += 1;
      },
      subscribeUpdateState(receive) {
        updateSub.receive = receive;
        return () => { updateSub.receive = undefined; };
      },
    },
    updateWin.controller,
  );
  await tick();
  assert(!document.querySelector('button[aria-label="Settings"][data-has-update="true"]'), 'Idle update state must not show Settings dot');
  await act(async () => {
    currentMockUpdate = {
      protocolVersion: UPDATE_PROTOCOL_VERSION,
      currentVersion: '0.1.0',
      phase: 'available',
      releasePageUrl: PICKET_RELEASES_URL,
      availableVersion: '0.1.1',
      releaseNotes: 'Faster diff reads and unified ~/.picket storage.',
      installBlocker: 'none',
      canInstall: true,
    };
    updateSub.receive?.(currentMockUpdate);
  });
  await tick();
  assert(
    !!document.querySelector('.compact-bar')
      && !!document.querySelector('.compact-tools button[aria-label="Settings"][data-has-update="true"]'),
    'Available update in Compact Mode must light up Settings dot without auto-expanding the bar',
  );
  await click('Settings');
  await tick();
  assert(
    !document.querySelector('.compact-bar')
      && text().includes('v0.1.1 available')
      && document.querySelector('#settings-tab-general .settings-sr-only')?.textContent === 'Update available'
      && text().includes('Faster diff reads')
      && !!button('Update & Restart')
      && !!button('Download on GitHub'),
    'Opening Settings from Compact Mode must display available update details and install/download actions',
  );
  const general = document.querySelector<HTMLElement>('.settings-content')!;
  general.style.maxHeight = '190px';
  assert(general.scrollTop === 0, 'An existing available update must not auto-scroll General settings');
  await act(async () => updateSub.receive?.({ ...currentMockUpdate, phase: 'idle' }));
  await act(async () => updateSub.receive?.({ ...currentMockUpdate }));
  assert(general.scrollTop === 0, 'Background update results must leave the current scroll position alone');
  await act(async () => updateSub.receive?.({ ...currentMockUpdate, phase: 'idle' }));
  button('Check for Updates').scrollIntoView({ block: 'end' });
  const beforeAvailable = general.scrollTop;
  await click('Check for Updates');
  assert(general.scrollTop > beforeAvailable && button('Update & Restart').getBoundingClientRect().bottom
    <= general.getBoundingClientRect().bottom + 1, 'A manual check must reveal the available update and actions');
  general.style.removeProperty('max-height');
  const downloadProgress = () => document.querySelector('#settings-updates-section [role="progressbar"]');
  const publishDownload = (downloadedBytes: number, totalBytes?: number) => act(async () => {
    currentMockUpdate = { ...currentMockUpdate, downloadedBytes, totalBytes };
    updateSub.receive?.(currentMockUpdate);
  });
  await click('Update & Restart');
  await tick();
  assert(
    text().includes('Preparing download…')
      && !!document.querySelector('.update-progress-row [data-slot="spinner"]')
      && !downloadProgress()
      && button('Cancel').matches('.secondary.compact:not(:disabled)')
      && getComputedStyle(document.querySelector('.update-progress-row > .row')!).fontSize === '11px',
    'Before any download data arrives, show a cancellable preparation message with no filled progress bar',
  );
  const packageBytes = 48 * 1024 * 1024;
  await publishDownload(64 * 1024, packageBytes);
  assert(
    downloadProgress()?.getAttribute('aria-label') === 'Download progress'
      && downloadProgress()?.getAttribute('aria-valuenow') === '0'
      && !document.querySelector('.update-progress-row [data-slot="spinner"]'),
    'The first measured download percentage should appear without a jump from placeholder progress',
  );
  await publishDownload(packageBytes / 2, packageBytes);
  assert(
    text().includes('50%')
      && downloadProgress()?.getAttribute('aria-valuenow') === '50'
      && !button('Cancel').disabled,
    'A known update size must set the progress value and keep the Cancel button available',
  );
  const track = downloadProgress()?.querySelector('[data-slot="progress-track"]');
  const fill = track?.querySelector('[data-slot="progress-indicator"]');
  assert(track && fill, 'A known-size update must render its progress track and fill');
  await waitUntil(() => {
    const trackRect = track.getBoundingClientRect();
    const fillRect = fill.getBoundingClientRect();
    return trackRect.height > 0 && fillRect.height === trackRect.height
      && fillRect.width > 0 && Math.abs(fillRect.width - trackRect.width / 2) <= 1;
  }, '50% update download progress fills half the visible track');
  await click('Cancel');
  await tick();
  assert(cancelledDownloadCount === 1 && !!button('Update & Restart'), 'Cancelling update download must restore available state cleanly');

  await click('Update & Restart');
  await publishDownload(packageBytes / 2);
  assert(
    text().includes('Downloading… 24.0 MB') && !downloadProgress(),
    'A download with an unknown total size must show received bytes without a percentage bar',
  );
  await click('Cancel');
  await tick();
  await click('Download on GitHub');
  assert(openedReleaseCount === 1, 'Download on GitHub button must invoke openReleasePage');

  // Signing-key-unconfigured blocker hides Update & Restart while keeping Download on GitHub:
  const longVersion = `0.1.0-beta.20261201+${'7'.repeat(48)}`;
  await act(async () => {
    updateSub.receive?.({
      ...currentMockUpdate,
      currentVersion: longVersion,
      availableVersion: longVersion,
      phase: 'available',
      installBlocker: 'signingKeyUnconfigured',
      canInstall: false,
    });
  });
  await tick();
  assert(
    text().includes('Signing key not configured')
      && ![...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Update & Restart')
      && !!button('Download on GitHub'),
    'Install blocker must hide Update & Restart and explain manual GitHub download',
  );
  const updateRow = document.querySelector<HTMLElement>('.settings-update-row')!;
  assert(updateRow.scrollWidth <= updateRow.clientWidth
    && updateRow.querySelector('.model-count')?.getAttribute('title') === `v${longVersion}`
    && button('Check for Updates').getBoundingClientRect().right <= updateRow.getBoundingClientRect().right + 1,
    'Long update tags must remain inspectable without pushing the check button off the Settings row');
  await click('Close Settings');
  await tick();
  assert(!!document.querySelector('.compact-bar'), 'Closing Settings opened from Compact Mode after inspecting updates must return to Compact Mode');
  checks.push('In-app updater UI: preparation without fake progress, visible known-size progress, unknown download size, cancel, Settings badge, blocker fallback, and compact return');

  // 31. Real DOM motion system: sliding Settings tab indicator, overlay sheet/drill exit animations, popover/collapse/rotating chevrons, dock expand/collapse, and zero-flash compact Settings with animations enabled:
  setInstantMotion(false);
  await mount({ ...fixture('question'), liquidGlass: true });
  await click('Settings');
  assert(
    document.querySelector('.overlay')?.getAttribute('data-overlay-variant') === 'sheet',
    'Settings opened from Full Workbench must use sheet overlay variant',
  );
  const generalTab = document.querySelector<HTMLButtonElement>('[data-settings-tab="general"]')!;
  const modelsTab = document.querySelector<HTMLButtonElement>('[data-settings-tab="models"]')!;
  const indicator = document.querySelector<HTMLElement>('.tab-active-indicator')!;
  await waitUntil(
    () => !!indicator && !indicator.hidden
      && Math.abs(indicator.getBoundingClientRect().width - generalTab.getBoundingClientRect().width) <= 2,
    'Settings tab indicator aligned with General',
  );
  const language = document.querySelector<HTMLElement>('[data-setting-group="commit-language"]')!;
  const alternative = language.querySelector<HTMLButtonElement>('[aria-pressed="false"]')!;
  await clickElement(alternative);
  await waitUntil(() => {
    const fill = language.querySelector('[data-slot="toggle-group-indicator"]')?.getBoundingClientRect();
    const target = alternative.getBoundingClientRect();
    return alternative.ariaPressed === 'true' && !!fill && Math.abs(fill.left - target.left) < 0.5
      && Math.abs(fill.width - target.width) < 0.5;
  }, 'Commit language highlight follows the selected label');
  await act(async () => { generalTab.focus(); });
  await pressKey(generalTab, 'ArrowRight');
  assert(modelsTab.getAttribute('aria-selected') === 'true', 'Arrow keys must activate the next Settings tab');
  await waitUntil(
    () => Math.abs(indicator.getBoundingClientRect().left - modelsTab.getBoundingClientRect().left) <= 2,
    'tab-indicator-slide-to-models',
  );
  const childDelete = button('Delete model GPT-4.1');
  await clickElement(childDelete);
  const confirmation = document.querySelector<HTMLElement>('.model-delete-confirm[role="alertdialog"]')!;
  const background = getComputedStyle(confirmation).backgroundColor;
  assert(!background.includes(' / ') && !background.startsWith('rgba('), 'Child delete must use a solid warning surface under glass');
  await waitUntil(() => isPointerTarget(confirmation.querySelector('.danger-action')), 'Child model confirmation above the glass backdrop');
  await click('Cancel');
  await waitUntil(() => !confirmation.isConnected && document.activeElement === childDelete, 'Child delete cancel restores focus');
  await click('Provider');
  assert(
    document.querySelectorAll('.overlay')[1]?.getAttribute('data-overlay-variant') === 'drill',
    'Nested provider form opened over Settings must use drill overlay variant',
  );
  await click('Cancel');
  await waitUntil(() => document.querySelectorAll('.overlay').length === 1, 'drill-overlay-exit');
  await click('Close Settings');
  await waitUntil(() => !document.querySelector('.overlay'), 'sheet-overlay-exit');

  // Branch popover + rotating chevron + smooth Collapse:
  await clickElement(document.querySelector<HTMLButtonElement>('.branch-anchor > button')!);
  assert(
    document.querySelector('.branch-menu')?.getAttribute('data-motion-popover') === 'top',
    'Branch popover must carry top popover motion metadata',
  );
  const remoteSectionToggle = [...document.querySelectorAll<HTMLButtonElement>('.branch-menu .branch-group-toggle')]
    .find((item) => item.textContent?.includes('Remote Branches'))!;
  assert(!remoteSectionToggle.querySelector('.chevron-rotator')?.classList.contains('is-open'), 'Collapsed Remote chevron must not be rotated open');
  await clickElement(remoteSectionToggle);
  const remoteChevronOpen = remoteSectionToggle.querySelector('.chevron-rotator')?.classList.contains('is-open');
  const remoteCollapseEl = document.querySelector('.branch-menu .motion-collapse:has([data-branch-group="remote"])');
  assert(
    remoteChevronOpen && !!remoteCollapseEl,
    `Expanding Remote Branches must rotate chevron and render inside animated Collapse container (chevronOpen=${remoteChevronOpen}, hasCollapse=${Boolean(remoteCollapseEl)}, mode=${remoteCollapseEl?.getAttribute('data-motion-mode')}, visibility=${document.visibilityState}, reduced=${window.matchMedia('(prefers-reduced-motion: reduce)').matches})`,
  );
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await waitUntil(() => !document.querySelector('.branch-menu'), 'branch-popover-exit');

  // MessageDock smooth collapse & expand within lower workspace bounds:
  await click('Collapse Message');
  await waitUntil(() => !document.querySelector('.message-expanded'), 'message-dock-initial-collapse');
  await click('Expand message: Include release notes in this commit?');
  await waitUntil(() => {
    const lowerRect = document.querySelector('.lower-workspace')?.getBoundingClientRect();
    const wrapRect = document.querySelector('.d2-wrap')?.getBoundingClientRect();
    return !!lowerRect && !!wrapRect && Math.abs(lowerRect.top - wrapRect.top) <= 1.5;
  }, 'message-dock-expand-settle');
  await click('Collapse Message');
  await waitUntil(() => !document.querySelector('.message-expanded'), 'message-dock-collapse-exit');

  // Standalone Settings from Compact Mode with real animations enabled must still never flash workbench content:
  const animatedCompactFixture = fixture('typing');
  animatedCompactFixture.windowPrefs = {
    pinned: true,
    compactMode: true,
    pinnedExpanded: false,
    fullSize: { width: 400, height: 700 },
    compactPosition: { x: 180, y: 120 },
  };
  let flashedWorkbenchWithMotion = false;
  const motionCompactObserver = new MutationObserver(() => {
    if (document.querySelector('.workbench-content, .changes-panel, .lower-workspace, .action-footer')) {
      flashedWorkbenchWithMotion = true;
    }
  });
  const motionWindowController: WindowController = {
    isDesktopWindow: true,
    async readSnapshot() {
      return { pinned: true, focused: true, position: { x: 180, y: 120 }, size: { width: 400, height: 86 }, scaleFactor: 2 };
    },
    async setPinned(next) { return next; },
    async applyWindowMode(options) {
      return {
        pinned: options.pinned,
        previousPosition: { x: 180, y: 120 },
        previousSize: options.compactMode ? { width: 400, height: 700 } : { width: 400, height: 86 },
        position: options.targetPosition ?? { x: 180, y: 120 },
        size: options.compactMode
          ? { width: options.compactWidth ?? 400, height: options.compactHeight ?? 86 }
          : options.fullSize,
      };
    },
    async adjustCompactHeight() {},
    async notifyBackgroundAttention() { return false; },
  };
  await mount(animatedCompactFixture, disconnectedBackend, motionWindowController);
  motionCompactObserver.observe(document.body, { childList: true, subtree: true });
  try {
    await click('Settings');
    await waitUntil(
      () => document.querySelector('.overlay')?.getAttribute('data-overlay-variant') === 'standalone'
        && !document.querySelector('.compact-bar'),
      'animated-standalone-settings-open',
    );
    await click('Close Settings');
    await waitUntil(
      () => !!document.querySelector('.compact-bar') && !document.querySelector('.overlay'),
      'animated-standalone-settings-close',
    );
    assert(!flashedWorkbenchWithMotion, 'Compact -> Settings -> Compact flashed workbench content when real animations were active');
  } finally {
    motionCompactObserver.disconnect();
  }
  checks.push('Motion system: sliding tab pill, sheet/drill/standalone overlay transitions, popover & collapse exit animations, rotating chevrons, dock glide, and zero-flash compact Settings');

  // Bottom notice placement and details, MessageDock dismissal, and message_user questionnaire:
  setInstantMotion(true);
  const fullNoticeText = [
    'Authentication failed (401/403). Verify your API key.',
    ...Array.from({ length: 10 }, () => 'The provider did not authorize this model connection.'),
  ].join('\n');
  await mount(fixture('typing'), {
    ...disconnectedBackend,
    async execute(command) {
      if (command.kind === 'startAction' && command.profile === 'cpush') {
        throw new DesktopCommandError({ code: 'modelAuthFailed', category: 'model', message: fullNoticeText });
      }
      return disconnectedBackend.execute(command);
    },
  });
  const promptEditor = document.querySelector<HTMLTextAreaElement>('.prompt-textarea')!;
  promptEditor.focus();
  const alertRegion = document.querySelector('.footer-notice-announcement [role="alert"]');
  const statusRegion = document.querySelector('.footer-notice-announcement [role="status"]');
  const changesBefore = document.querySelector('.changes-panel')!.getBoundingClientRect();
  await click('C-Push');
  const summary = document.querySelector<HTMLElement>('.action-footer .footer-notice-summary');
  const changesAfter = document.querySelector('.changes-panel')!.getBoundingClientRect();
  assert(
    summary?.dataset.noticeTone === 'error'
      && !document.querySelector('.footer-notice-details')
      && Math.abs(changesBefore.top - changesAfter.top) <= 0.5
      && Math.abs(changesBefore.height - changesAfter.height) <= 0.5
      && document.activeElement === promptEditor,
    'A long error must show a collapsed footer summary without moving the file list or stealing input focus',
  );
  const detailsTrigger = button('View details: Operation failed');
  const modelBounds = document.querySelector('.model-anchor')!.getBoundingClientRect();
  const actionsBounds = document.querySelector('.footer-right')!.getBoundingClientRect();
  const noticeBounds = summary!.getBoundingClientRect();
  const triggerBounds = detailsTrigger.getBoundingClientRect();
  const promptToggleBounds = document.querySelector('.prompt-footer-toggle')!.getBoundingClientRect();
  assert(Math.abs((noticeBounds.left + noticeBounds.right) - (modelBounds.right + actionsBounds.left)) <= 2
    && Math.abs((triggerBounds.top + triggerBounds.bottom) - (promptToggleBounds.top + promptToggleBounds.bottom)) <= 1
    && triggerBounds.height >= 28 && noticeBounds.left >= modelBounds.right && noticeBounds.right <= actionsBounds.left,
  'The notice group must be centered between the model and actions, aligned in the same row, and not overlap either side');
  assert(alertRegion?.isConnected && alertRegion.textContent && statusRegion?.isConnected && !statusRegion.textContent,
    'Errors update only the pre-existing alert region');
  await act(async () => { detailsTrigger.focus(); });
  await clickElement(detailsTrigger);
  const errorDetails = document.querySelector<HTMLElement>('.footer-notice-text')!;
  assert(
    detailsTrigger.getAttribute('aria-expanded') === 'true' && !!errorDetails
      && errorDetails.textContent === fullNoticeText && errorDetails.scrollHeight > errorDetails.clientHeight
      && errorDetails.closest('.footer-notice-details')!.getBoundingClientRect().bottom <= detailsTrigger.getBoundingClientRect().top + 1,
    'The error should open above the trigger with all of its text in a scrollable panel',
  );
  await act(async () => { errorDetails.focus(); });
  await pressKey(errorDetails, 'Escape');
  await waitUntil(() => !document.querySelector('.footer-notice-details') && document.activeElement === detailsTrigger,
    'Escape closes details and restores focus to the footer summary');
  assert(button('Model Settings'), 'Closing details must not remove the direct model settings action');
  await clickElement(detailsTrigger);
  await click('Dismiss notice');
  assert(!document.querySelector('.footer-notice-summary'), 'Dismissing the notice must clear its footer summary');

  // Done message dismissal via inline × (collapsed) and header × (expanded) also persists read state via backend:
  const dismissedDoneIds: string[] = [];
  const doneDismissBackend: WorkbenchBackend = {
    ...disconnectedBackend,
    async dismissSessionDone(_target, _runId, messageId) {
      dismissedDoneIds.push(messageId);
    },
  };
  await mount(fixture('terminal-done'), doneDismissBackend);
  assert(!!document.querySelector('.message-collapsed'), 'Collapsed done fixture must show completed summary bar initially');
  await click('Dismiss completed notice');
  assert(!document.querySelector('.message-collapsed') && !document.querySelector('.message-expanded'), 'Clicking inline × on done bar must dismiss the message completely');
  await mount(fixture('done'), doneDismissBackend);
  assert(!!document.querySelector('.message-expanded'), 'Expanded done fixture must open detail card');
  await click('Dismiss completed notice');
  assert(!document.querySelector('.message-collapsed') && !document.querySelector('.message-expanded'), 'Clicking header × on done card must dismiss the message instead of collapsing it back');
  assert(dismissedDoneIds.length === 2 && dismissedDoneIds.every((id) => id === 'done'), `Expected both done dismissals to notify backend persistence: ${JSON.stringify(dismissedDoneIds)}`);

  // Multi-question message_user questionnaire with preview, multi-select, and dontAskAgain:
  const questionnaireRequests: Array<{ runId: string; callId: string; response: import('../../../../../shared/message-user-protocol').MessageUserResponse }> = [];
  const qState = fixture('typing');
  qState.worktrees[0].dockExpanded = true;
  qState.worktrees[0].sessionStatus = 'needsDecision';
  qState.worktrees[0].activeRun = {
    profile: 'customAction',
    runId: 'run-ask-q-1',
    actionId: 'act-release-tag',
    actionLabel: 'Release Tag',
    frozenTarget: {
      repositoryId: qState.worktrees[0].repositoryId,
      worktreeId: qState.worktrees[0].worktreeId,
      sessionId: qState.worktrees[0].sessionId,
      scopeVersion: qState.worktrees[0].scopeVersion,
    },
    frozenFileIds: [],
    promptRevisionAtStart: 0,
    modelId: 'test-claude',
    pendingCallId: 'tc-ask-q-1',
    timeline: [],
    qaLog: [],
    commits: [],
    links: [],
    canRetryRemaining: false,
  };
  qState.worktrees[0].messages = [{
    id: 'msg-ask-q',
    kind: 'question',
    title: 'Confirm release tag action',
    scope: 'tag v0.2.0',
    description: 'Review commands and options before running.',
    questionnaire: {
      questions: [
        {
          id: 'strategy',
          header: 'Tag',
          question: 'How should v0.2.0 be created?',
          multiSelect: false,
          options: [
            {
              id: 'annotated',
              label: 'Annotated tag',
              recommended: true,
              description: 'Creates signed/annotated tag and pushes it.',
              preview: 'git tag -a v0.2.0 -m "Release v0.2.0"\ngit push origin v0.2.0',
            },
            {
              id: 'lightweight',
              label: 'Lightweight tag',
              description: 'Creates lightweight pointer only.',
            },
          ],
        },
        {
          id: 'checks',
          header: 'Checks',
          question: 'Which extra steps should run?',
          multiSelect: true,
          options: [
            { id: 'release', label: 'Draft GitHub release', description: 'Opens a draft release with notes.' },
            { id: 'changelog', label: 'Update changelog', description: 'Prepends v0.2.0 entry.' },
          ],
        },
      ],
      context: {
        scope: 'tag v0.2.0',
        allowDontAskAgain: true,
        dontAskAgainLabel: "Don't ask again for this button",
      },
    },
  }];
  await mount(qState, {
    ...disconnectedBackend,
    async respondActionQuestion(request) {
      questionnaireRequests.push({
        runId: request.runId,
        callId: request.callId,
        response: request.response,
      });
      return true;
    },
  });
  assert(document.querySelectorAll('.questionnaire-tab').length === 2, 'Multi-question dock must render one tab per question');
  await click('Preview');
  const previewTrigger = document.querySelector<HTMLButtonElement>('.d2-preview-btn')!;
  const previewId = previewTrigger.getAttribute('aria-controls');
  assert(
    previewTrigger.getAttribute('aria-expanded') === 'true' && !!previewId
      && !!document.getElementById(previewId)?.textContent?.includes('git tag -a v0.2.0'),
    'Clicking Preview must reveal the inline snippet in a panel controlled by the trigger',
  );
  const checkRoot = document.getElementById('root')!;
  const previousHeight = checkRoot.style.height;
  try {
    checkRoot.style.height = '480px';
    const tray = document.querySelector<HTMLElement>('.d2-bottom')!;
    const choices = tray.querySelector<HTMLElement>('.d2-option-list')!;
    const footer = tray.querySelector<HTMLElement>('.questionnaire-footer')!;
    const actionTop = footer.getBoundingClientRect().top;
    assert(choices.scrollHeight > choices.clientHeight && choices.clientHeight > 0 && isPointerTarget(footer.querySelector('.primary'))
      && isPointerTarget(footer.querySelector('.secondary')), 'A minimum-height questionnaire must keep Submit and Cancel visible before scrolling');
    choices.scrollTop = choices.scrollHeight;
    tray.scrollTop = tray.scrollHeight;
    assert(choices.scrollTop > 0 && footer.getBoundingClientRect().top === actionTop && isPointerTarget(footer.querySelector('.primary'))
      && isPointerTarget(footer.querySelector('.secondary')), 'Scrolling options must not displace either questionnaire action');
    choices.scrollTop = 0;
  } finally { checkRoot.style.height = previousHeight; }
  const lightweight = document.querySelector<HTMLButtonElement>('.d2-opt-btn[role="radio"][data-option-id="lightweight"]')!;
  const annotated = document.querySelector<HTMLButtonElement>('.d2-opt-btn[role="radio"][data-option-id="annotated"]')!;
  await clickElement(lightweight);
  await act(async () => { lightweight.focus(); });
  await pressKey(lightweight, 'ArrowLeft');
  assert(
    document.activeElement === annotated && annotated.getAttribute('aria-checked') === 'true'
      && lightweight.getAttribute('aria-checked') === 'false',
    'ArrowLeft must update the single selection without submitting the questionnaire',
  );
  const dontAskCheckbox = document.querySelector<HTMLElement>('.dont-ask-toggle [role="checkbox"]')!;
  await act(async () => { dontAskCheckbox.click(); });
  await clickElement(document.querySelectorAll<HTMLButtonElement>('.questionnaire-tab')[1]);
  const release = document.querySelector<HTMLLabelElement>('.d2-opt-btn[data-option-id="release"]')!;
  const changelog = document.querySelector<HTMLLabelElement>('.d2-opt-btn[data-option-id="changelog"]')!;
  await clickElement(release);
  await clickElement(changelog);
  assert(
    release.querySelector('[role="checkbox"]')?.getAttribute('aria-checked') === 'true'
      && changelog.querySelector('[role="checkbox"]')?.getAttribute('aria-checked') === 'true'
      && questionnaireRequests.length === 0,
    'Both multiple-choice cards must stay checked until the user submits',
  );
  await click('Submit');
  const submitted = questionnaireRequests[0];
  assert(
    submitted?.runId === 'run-ask-q-1'
      && submitted.callId === 'tc-ask-q-1'
      && submitted.response.dontAskAgain === true
      && submitted.response.answers.find((item) => item.questionId === 'strategy')?.selectedLabels.includes('Annotated tag')
      && submitted.response.answers.find((item) => item.questionId === 'checks')?.selectedLabels.length === 2,
    `message_user Submit did not forward structured answers and dontAskAgain: ${JSON.stringify(submitted)}`,
  );
  checks.push('Footer warnings and errors, scrollable details, direct actions, MessageDock dismissal, and multi-question message_user flow');

  // Model ID preset auto-fill (Kimi 1M/256K presets) without overwriting manual user edits:
  {
    await mount(fixture('empty'));
    await click('Configure Model');
    await click('Custom Compatible');
    const presetModelInput = document.querySelector<HTMLInputElement>('[data-field="model-id"]')!;
    const presetName = document.querySelector<HTMLInputElement>('[data-field="model-name"]')!;
    const presetUrl = document.querySelector<HTMLInputElement>('[data-field="base-url"]')!;
    const presetKey = document.querySelector<HTMLInputElement>('[data-field="api-key"]')!;
    assert(!presetModelInput.value && !presetName.value && !presetUrl.value
      && !document.querySelector<HTMLInputElement>('[data-field="connection-name"]')!.value
      && presetModelInput.placeholder === 'custom-code-model' && presetUrl.placeholder === 'https://api.example.com/v1',
      'Custom connection examples must be placeholders, not submitted draft values');
    await click('Save & Use');
    assert(document.activeElement === presetUrl && presetUrl.getAttribute('aria-invalid') === 'true'
      && document.querySelector('.model-form .form-result[role="alert"]')?.textContent === 'Enter a base URL',
      'Save must identify the missing custom endpoint first');
    type(presetUrl, 'https://gateway.example.org/v1');
    await click('Test Connection');
    assert(document.activeElement === presetKey && presetKey.getAttribute('aria-invalid') === 'true', 'Test must focus the missing API key');
    type(presetKey, 'placeholder');
    await click('Save & Use');
    assert(document.activeElement === presetModelInput && presetModelInput.getAttribute('aria-invalid') === 'true',
      'A custom endpoint and key must still require the user to enter a Model ID');
    await clickElement(document.querySelector<HTMLButtonElement>('.advanced-toggle')!);
    const readPresetCtx = () => document.querySelector<HTMLInputElement>('input[aria-label="Context Window"]')!;
    const readPresetOut = () => document.querySelector<HTMLInputElement>('input[aria-label="Max Output Tokens"]')!;
    type(presetModelInput, 'temporary-id'); await tick();
    assert(presetName.value === 'temporary-id', 'An untouched model display name should follow the typed ID');
    type(presetModelInput, ''); await tick();
    assert(!presetName.value, 'Clearing the ID must clear its automatic display name');
    type(presetName, 'Team model');
    type(presetModelInput, 'kimi-k3.1-pro'); await tick();
    assert(String(presetName.value) === 'Team model', 'A manually chosen display name must not follow the ID');
    assert(readPresetCtx().value === '1048576' && readPresetOut().value === '131072', `Typing kimi-k3.1-pro should auto-fill 1048576 / 131072 (got ${readPresetCtx().value} / ${readPresetOut().value})`);
    type(presetModelInput, 'k3-256k'); await tick();
    assert(readPresetCtx().value === '262144' && readPresetOut().value === '32768', 'Kimi Code K3 256K must use the smaller preset');
    type(presetModelInput, 'k3.2-flash'); await tick();
    assert(readPresetCtx().value === '1048576' && readPresetOut().value === '131072', 'Kimi Code K3.2 Flash must restore the 1M preset');
    type(presetModelInput, 'deepseek-v4-pro'); await tick();
    assert(readPresetCtx().value === '1048576' && readPresetOut().value === '393216', `Typing deepseek-v4-pro should auto-fill 1048576 / 393216 (got ${readPresetCtx().value} / ${readPresetOut().value})`);
    type(presetModelInput, 'deepseek-reasoner'); await tick();
    assert(readPresetCtx().value === '131072' && readPresetOut().value === '65536', `Typing deepseek-reasoner should auto-fill 131072 / 65536 (got ${readPresetCtx().value} / ${readPresetOut().value})`);
    type(presetModelInput, 'deepseek-chat'); await tick();
    assert(readPresetCtx().value === '131072' && readPresetOut().value === '8192', `Typing deepseek-chat should auto-fill 131072 / 8192 (got ${readPresetCtx().value} / ${readPresetOut().value})`);
    type(presetModelInput, 'kimi-k2.6'); await tick();
    assert(readPresetCtx().value === '262144' && readPresetOut().value === '32768', `Switching to kimi-k2.6 should update untouched defaults to 262144 / 32768 (got ${readPresetCtx().value} / ${readPresetOut().value})`);
    type(readPresetCtx(), '500000'); await tick();
    type(presetModelInput, 'kimi-k2.8'); await tick();
    assert(readPresetCtx().value === '500000' && readPresetOut().value === '131072', `Manual contextWindow edit must not be overwritten while untouched maxOutputTokens updates (got ${readPresetCtx().value} / ${readPresetOut().value})`);
    type(readPresetCtx(), '120000');
    await clickElement(document.querySelector<HTMLButtonElement>('.advanced-toggle')!);
    await click('Save & Use');
    assert(document.activeElement === readPresetOut() && readPresetOut().getAttribute('aria-invalid') === 'true'
      && document.querySelector('.model-form .form-result[role="alert"]')?.textContent === 'Max output tokens cannot exceed context window',
      'Saving with invalid advanced limits should reopen Advanced and focus the failing input');
    await click('Cancel');
    checks.push('Custom provider validation, Model ID/name sync and token presets while preserving manual user overrides');
  }

  // Fetch remote provider models + filter/select + manual fallback (both Add Provider and Add Model):
  {
    const listRequests: Array<Record<string, unknown>> = [];
    let shouldFailList = false;
    const remoteBackend: WorkbenchBackend = {
      ...disconnectedBackend,
      async listProviderModels(input) {
        listRequests.push(input as unknown as Record<string, unknown>);
        if (shouldFailList) {
          throw new DesktopCommandError({
            code: 'modelAuthFailed',
            category: 'model',
            message: 'Authentication failed (401/403).',
          });
        }
        return [
          { id: 'kimi-k3.1-pro', displayName: 'Kimi K3.1 Pro' },
          { id: 'kimi-k2.6' },
          { id: 'custom-gateway-512k', contextWindow: 512_000, maxOutputTokens: 65_536 },
        ];
      },
    };
    await mount(fixture('empty'), remoteBackend);
    await click('Configure Model');
    await click('Custom Compatible');
    type(document.querySelector<HTMLInputElement>('[data-field="base-url"]')!, 'https://api.moonshot.cn/v1');
    type(document.querySelector<HTMLInputElement>('[data-field="api-key"]')!, 'sk-test-fetch-1234');
    await tick();
    await clickElement(document.querySelector<HTMLButtonElement>('[data-action="fetch-models"]')!);
    await tick();
    const pickerEl = document.querySelector<HTMLElement>('.remote-model-picker')!;
    const nameFieldBeforeClose = document.querySelector<HTMLElement>('[data-field="model-name"]')!.getBoundingClientRect();
    assert(listRequests.length === 1 && listRequests[0].kind === 'newConnection', 'Fetch Models in Add Provider must dispatch newConnection list request');
    const positioner = pickerEl.closest('[data-slot="combobox-positioner"]')!;
    assert(pickerEl.querySelectorAll('[role="option"]').length === 3 && getComputedStyle(positioner).position === 'absolute', 'Fetched model picker must float as an absolute dropdown with all 3 remote models');
    const modelInput = document.querySelector<HTMLInputElement>('[data-field="model-id"]')!;
    type(modelInput, 'gateway'); await tick();
    assert(pickerEl.querySelectorAll('[role="option"]').length === 1, 'Typing in Model ID must live-filter the fetched model list');
    await clickElement(document.querySelector<HTMLElement>('[data-remote-model="custom-gateway-512k"]')!);
    const nameFieldAfterClose = document.querySelector<HTMLElement>('[data-field="model-name"]')!.getBoundingClientRect();
    assert(Math.abs(nameFieldBeforeClose.top - nameFieldAfterClose.top) <= 0.5, 'Opening/closing floating model dropdown must not shift fields below');
    await clickElement(document.querySelector<HTMLButtonElement>('.advanced-toggle')!);
    assert(
      document.querySelector<HTMLInputElement>('[data-field="model-id"]')!.value === 'custom-gateway-512k'
        && document.querySelector<HTMLInputElement>('input[aria-label="Context Window"]')!.value === '512000'
        && document.querySelector<HTMLInputElement>('input[aria-label="Max Output Tokens"]')!.value === '65536',
      'Selecting a fetched model with API token metadata must populate Model ID and token limits',
    );
    await pressKey(modelInput, 'ArrowDown');
    await clickElement(document.querySelector<HTMLElement>('[data-remote-model="kimi-k3.1-pro"]')!);
    assert(
      document.querySelector<HTMLInputElement>('[data-field="model-id"]')!.value === 'kimi-k3.1-pro'
        && document.querySelector<HTMLInputElement>('input[aria-label="Context Window"]')!.value === '1048576'
        && document.querySelector<HTMLInputElement>('input[aria-label="Max Output Tokens"]')!.value === '131072',
      'Switching to a fetched Kimi model must apply Kimi preset limits cleanly',
    );
    await act(async () => { modelInput.focus(); });
    const remoteName = document.querySelector<HTMLInputElement>('[data-field="model-name"]')!;
    assert(remoteName.value === 'Kimi K3.1 Pro', 'Choosing a fetched model should apply its display name');
    type(modelInput, 'manual-no-match'); await tick();
    assert(modelInput.getAttribute('aria-expanded') === 'true' && !document.querySelector('.remote-model-picker [role="option"]'),
      'An unmatched draft must keep the empty picker open before Enter');
    const prevented = await pressKey(modelInput, 'Enter');
    assert(prevented && modelInput.getAttribute('aria-expanded') === 'false' && modelInput.value === 'manual-no-match'
      && String(remoteName.value) === 'manual-no-match' && !document.querySelector('.model-form .form-result'),
      'Enter on an empty model list should close it without submitting the form or keeping a stale display name');
    type(modelInput, 'typed-after-fetch'); await tick();
    await pressKey(modelInput, 'Escape');
    assert(modelInput.getAttribute('aria-expanded') === 'false' && String(modelInput.value) === 'typed-after-fetch',
      'Dismissing the model list must preserve an unmatched ID and keep the provider form open');
    await click('Cancel');

    // Add Model under existing connection must pass ONLY connectionId (zero API keys) and keep manual entry working on error:
    await mount(fixture('typing'), remoteBackend);
    await click('Settings');
    await openSettingsTab('models');
    await clickElement(document.querySelector<HTMLButtonElement>('.provider-add-model')!);
    shouldFailList = true;
    type(document.querySelector<HTMLInputElement>('[data-field="model-id"]')!, 'manual-typed-model'); await tick();
    await clickElement(document.querySelector<HTMLButtonElement>('[data-action="fetch-models"]')!);
    await tick();
    const lastListReq = listRequests.at(-1)!;
    assert(
      lastListReq.kind === 'existingConnection'
        && typeof lastListReq.connectionId === 'string'
        && !('apiKey' in lastListReq)
        && document.querySelector<HTMLInputElement>('[data-field="model-id"]')!.value === 'manual-typed-model'
        && text().includes('401/403'),
      'Add Model fetch must transmit only connectionId and preserve manual input on fetch error',
    );
    await click('Cancel');
    await click('Close Settings');
    checks.push('Remote provider model list fetching, live filtering, auto-fill, connectionId-only child fetch, and manual fallback');
  }
}
