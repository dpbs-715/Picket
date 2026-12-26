import { StrictMode, act, createElement } from 'react';
import type { DiscoverRunCommandsReply, RunEnvEntry, RunProcessSnapshot } from '../../../../../shared/run-protocol';
import type { TrayStateSnapshot } from '../../../../../shared/tray-protocol';
import { I18nProvider } from '../../../../i18n';
import { MotionRoot } from '../../../../ui/motion';
import { DiscoverRunCommandsModal } from '../../../runner/DiscoverRunCommandsModal';
import { TrayPopover } from '../../../tray/TrayPopover';
import trayStylesRaw from '../../../tray/tray.css?raw';
import { disconnectedBackend, type WorkbenchBackend } from '../backend';
import { fixture } from '../fixtures';
import { assert, button, clickElement, createControlledWindow, isPointerTarget, pressKey, text, tick, type, type BrowserCheckHarness } from './harness';

async function checkScanWithoutModel({ checks, mount, waitUntil, zh }: BrowserCheckHarness) {
  let scanCalls = 0;
  const backend: WorkbenchBackend = {
    ...disconnectedBackend,
    async discoverRunCommands() {
      scanCalls += 1;
      throw new Error('Discovery must not call the backend without a model');
    },
  };

  function assertFooterGuidance() {
    const primary = document.querySelector<HTMLButtonElement>('.action-split-main');
    assert(primary?.textContent?.trim() === zh.primaryActions.configureModel && !primary.disabled
      && !document.querySelector('.action-split-toggle'),
    'Without a model, the footer must offer Configure Model and hide the Custom Actions switcher');
  }

  function assertScanGuidance() {
    const empty = document.querySelector('.run-discover-empty');
    const configure = empty?.querySelector<HTMLButtonElement>('button.primary');
    const manual = empty?.querySelector<HTMLButtonElement>('button.secondary');
    assert(scanCalls === 0 && !document.querySelector('.run-discover-scanning')
      && document.querySelector('.overlay-heading h1')?.textContent === 'Picket 扫描运行命令'
      && configure?.textContent?.trim() === zh.run.discoverConfigureModel && !configure.disabled
      && manual?.textContent?.trim() === zh.run.addManualButton && !manual.disabled,
    'Picket Scan must open without starting discovery and offer model setup or manual entry');
    return configure;
  }

  const noModel = { ...fixture('no-model'), locale: 'zh' as const };
  await mount(noModel, backend);
  assertFooterGuidance();
  await clickElement(document.querySelector<HTMLButtonElement>('[data-main-view="run"]')!);
  assert(!button('Picket 扫描').disabled, 'The Run toolbar must keep Picket Scan enabled without a model');
  await clickElement(button('Picket 扫描项目'));
  await clickElement(assertScanGuidance());
  assert(document.querySelector('.model-form[data-form-mode="create-provider"]'),
    'Configure Model from Picket Scan must open the provider form');

  const repo = noModel.worktrees[0].repositoryId;
  const compact = {
    ...noModel,
    windowPrefs: fixture('compact').windowPrefs,
    repositorySettings: {
      ...noModel.repositorySettings,
      [repo]: { ...noModel.repositorySettings[repo], runCommands: [{ id: 'existing', label: 'Dev', command: 'pnpm dev' }] },
    },
  };
  await mount(compact, backend, createControlledWindow().controller);
  assertFooterGuidance();
  await clickElement(document.querySelector<HTMLButtonElement>('[data-compact-run-trigger]')!);
  await clickElement(button('扫描'));
  await waitUntil(() => !!document.querySelector('.run-discover-empty'), 'Picket Scan opens from Compact Mode');
  assertScanGuidance();
  const cached = fixture('no-model');
  cached.worktrees.find((tree) => tree.worktreeId === cached.activeWorktreeId)!.runDiscovery = {
    commands: [{ label: 'Cached build', command: 'pnpm build', description: '', category: 'build' }],
  };
  await mount(cached, backend);
  await clickElement(document.querySelector<HTMLButtonElement>('[data-main-view="run"]')!);
  await clickElement(button('Scan Project with Picket'));
  assert(scanCalls === 0 && text().includes('Cached build') && !button('Add Selected (1)').disabled,
    'A saved inventory is usable after the model is removed, with no background scan');
  await clickElement(button('Scan Again'));
  assert(scanCalls === 0 && document.querySelector('.model-form[data-form-mode="create-provider"]'),
    'Only requesting a new scan should prompt to configure a model');
  checks.push('Without a model: Picket Scan opens in Full and Compact Mode without making a scan request, while the Custom Actions switcher is hidden');
}

export async function runRunCommandsChecks(harness: BrowserCheckHarness) {
  const { root, checks, mount, waitUntil } = harness;
  await checkScanWithoutModel(harness);

  let liveProcesses: RunProcessSnapshot[] = [];
  let notifyRunState: ((next: RunProcessSnapshot[]) => void) | undefined;
  const openedLogs: string[] = [];
  const openedUrls: string[] = [];
  const startedCommands: string[] = [];
  const stoppedProcesses: string[] = [];

  const runBackend: WorkbenchBackend = {
    ...disconnectedBackend,
    async listRunProcesses() {
      return liveProcesses;
    },
    subscribeRunState(receive) {
      notifyRunState = receive;
      return () => { notifyRunState = undefined; };
    },
    async discoverRunCommands(request, onProgress) {
      onProgress?.({
        protocolVersion: 1,
        requestId: request.requestId,
        status: 'running',
        statusLabel: 'Reading package.json...',
      });
      return {
        protocolVersion: 1,
        kind: 'discoverRunCommands',
        requestId: request.requestId,
        status: 'done',
        summary: 'Detected 2 runnable commands.',
        commands: [
          {
            label: 'Desktop Dev',
            command: 'pnpm desktop dev --no-watch',
            description: 'Launch desktop dev environment.',
            category: 'dev',
          },
          {
            label: 'Web Dev',
            command: 'pnpm dev',
            cwd: 'apps/frontend/development/preview/internal-dashboard',
            description: 'Launch frontend dev server.',
            category: 'dev',
          },
        ],
      };
    },
    async startRunCommand(request) {
      startedCommands.push(request.command.command);
      const snap: RunProcessSnapshot = {
        processId: `${request.target.worktreeId}::${request.command.id}`,
        generation: startedCommands.length, revision: 1,
        repositoryId: request.target.repositoryId,
        repositoryName: 'orders-service',
        worktreeId: request.target.worktreeId,
        worktreeLabel: 'orders-service',
        commandId: request.command.id,
        label: request.command.label,
        command: request.command.command,
        cwd: request.command.cwd ?? '.',
        status: 'running',
        pid: 4242,
        startedAtMs: Date.now(),
        detectedUrls: ['http://localhost:1420/'],
        logLineCount: 3,
        lastLogLine: 'Local: http://localhost:1420/ (ready in 140ms)',
      };
      liveProcesses = [
        snap,
        ...liveProcesses.filter((p) => p.processId !== snap.processId),
      ];
      notifyRunState?.(liveProcesses);
      return snap;
    },
    async restartRunCommand(request) {
      assert(request.generation === liveProcesses.find((p) => p.commandId === request.command.id)?.generation, 'Restart must target the rendered generation');
      return runBackend.startRunCommand!(request);
    },
    async stopRunCommand(request) {
      stoppedProcesses.push(request.processId);
      const prev = liveProcesses.find((p) => p.processId === request.processId)!;
      assert(request.generation === prev.generation, 'Stop must target the rendered generation');
      const stopped: RunProcessSnapshot = {
        ...prev, revision: prev.revision + 1,
        status: 'exited',
        pid: undefined,
        exitCode: 0,
        endedAtMs: Date.now(),
      };
      liveProcesses = liveProcesses.map((p) => (p.processId === request.processId ? stopped : p));
      notifyRunState?.(liveProcesses);
      return stopped;
    },
    async openRunLogsWindow(request) {
      openedLogs.push(request?.processId ?? '');
    },
    async openRunLocalUrl(request) {
      openedUrls.push(request.url);
    },
  };

  // 1. Full mode: Git | Run segmented view switch -> empty panel -> scan dialog -> start -> port chip -> live log preview -> stop:
  await mount(fixture('typing'), runBackend);
  const runTab = document.querySelector<HTMLButtonElement>('[data-main-view="run"]');
  const gitTab = document.querySelector<HTMLButtonElement>('[data-main-view="git"]');
  assert(!!runTab && !!gitTab, 'Header Row 2 must render Git | Run segmented view tabs when a repository worktree is open');
  await clickElement(runTab);
  assert(
    !!document.querySelector('.run-services-panel') && text().includes('No run commands yet'),
    'Switching to Run view on an empty repository should show clean 0-command empty panel',
  );

  await clickElement(button('Scan Project with Picket'));
  await tick();
  assert(
    !!document.querySelector('.overlay .overlay-footer .form-actions')
      && !document.querySelector('.run-discover-hint')
      && text().includes('Detected 2 runnable commands.'),
    'Scan dialog must use padded .overlay-footer without redundant hint text and list scanned commands',
  );
  const webEditor = () => document.querySelectorAll<HTMLButtonElement>('.run-discover-edit-btn')[1];
  const webFields = () => document.querySelectorAll<HTMLInputElement>('[data-discover-editing] .run-discover-edit-input');
  const cwd = document.querySelector<HTMLElement>('.run-discover-row .run-cwd-badge')!;
  assert(cwd.title === cwd.textContent && cwd.clientWidth <= 112 && cwd.scrollWidth > cwd.clientWidth
    && getComputedStyle(cwd).textOverflow === 'ellipsis', 'Scanned directories must truncate with a full path title');
  await clickElement(webEditor());
  const [name, command] = webFields();
  assert(document.activeElement === name && name.getAttribute('aria-label') === 'Name' && name.placeholder
    && command.getAttribute('aria-label') === 'Shell Command' && command.placeholder,
    'Both inline Run editors must be labelled and have placeholders');
  type(name, 'Web Dev (edited)');
  type(command, 'pnpm dev --host localhost');
  assert(await pressKey(command, 'Enter') && !webFields().length && document.activeElement === webEditor(),
    'Enter must commit the row and return to Edit without submitting the scan');
  await clickElement(webEditor());
  const [editedName, editedCommand] = webFields();
  assert(editedName.value === 'Web Dev (edited)' && editedCommand.value === 'pnpm dev --host localhost',
    'Committed scan fields must survive re-entering the editor');
  type(editedName, 'Discard this name');
  type(editedCommand, 'discard this command');
  await pressKey(editedName, 'Enter', { isComposing: true });
  assert(editedName.isConnected, 'IME confirmation must not end the inline edit');
  assert(await pressKey(editedName, 'Escape') && !webFields().length && document.activeElement === webEditor()
    && text().includes('Web Dev (edited)') && text().includes('pnpm dev --host localhost') && !text().includes('Discard this name'),
    'Escape must restore both scan fields and leave the dialog open');
  await clickElement(button('Add Selected (2)'));
  await tick();

  assert(
    text().includes('Desktop Dev') && text().includes('Web Dev (edited)') && text().includes('pnpm dev --host localhost')
      && document.querySelector<HTMLElement>('.run-service-card .run-cwd-badge')?.title === cwd.title,
    'Added run commands should render as service cards in RunServicesPanel',
  );
  await clickElement(document.querySelector<HTMLButtonElement>('.run-start-icon')!);
  await tick();
  assert(
    startedCommands.includes('pnpm desktop dev --no-watch')
      && runTab.classList.contains('has-running')
      && runTab.querySelector('.main-view-run-pill[data-slot="badge"]')?.textContent?.trim() === '1'
      && text().includes(':1420')
      && text().includes('ready in 140ms'),
    'Starting a service must update Run tab running indicator, show clickable port chip, and render live last-line output preview',
  );

  await waitUntil(() => {
    const selection = runTab.parentElement!.querySelector('[data-slot="toggle-group-indicator"]')?.getBoundingClientRect();
    const target = runTab.getBoundingClientRect();
    return !!selection && Math.abs(selection.left - target.left) < 0.5 && Math.abs(selection.width - target.width) < 0.5;
  }, 'The active Run highlight must resize with the running service count');

  const runningCard = document.querySelector<HTMLElement>('.run-service-card.is-running')!;
  const edit = runningCard.querySelector<HTMLButtonElement>('[aria-label="Edit"]');
  assert(edit && !edit.disabled && Number(getComputedStyle(edit).opacity) >= 0.45
    && !runningCard.querySelector('button.run-telemetry-output')
    && runningCard.querySelectorAll('.run-telemetry-strip button').length === 2
    && [...runningCard.querySelectorAll('button.run-port-chip, button.run-log-pill')].every((chip) => chip.getBoundingClientRect().height >= 24),
    'Running cards must expose Edit and one Logs action alongside the accessible port chip');
  await clickElement(edit);
  assert(button('Delete').classList.contains('danger-action') && button('Delete').getAttribute('aria-haspopup') === 'dialog',
    'Edit on the running card must offer a guarded destructive action');
  await clickElement(button('Cancel'));
  assert(!stoppedProcesses.length, 'Inspecting a running command must not stop it');

  // Clicking port chip opens validated local URL; clicking Logs pill opens pop-out logs window; starting a second service exposes Stop All:
  await clickElement(document.querySelector<HTMLButtonElement>('.run-port-chip')!);
  assert(openedUrls.includes('http://localhost:1420/'), 'Clicking detected port chip must invoke openRunLocalUrl');
  await clickElement(document.querySelector<HTMLButtonElement>('.run-log-pill')!);
  assert(openedLogs.length === 1 && openedLogs[0].length > 0, 'Clicking Logs pill must invoke openRunLogsWindow with processId');

  // A delayed exit event for the previous process must not replace the new instance.
  const oldProcess = liveProcesses[0];
  await clickElement(document.querySelector<HTMLButtonElement>('.run-restart-icon')!);
  await act(async () => { notifyRunState?.([{ ...oldProcess, status: 'exited', revision: 99 }]); });
  assert(document.querySelector('.run-restart-icon') && liveProcesses[0].generation > oldProcess.generation,
    'A delayed exit from the old instance must not undo the restart');
  // Launch Web Dev more recently but with fewer starts.
  await clickElement(document.querySelector<HTMLButtonElement>('.run-start-icon')!);
  await tick();
  const stopAllBtn = button('Stop All');
  assert(!!stopAllBtn, 'Toolbar must reveal Stop All when 2+ services are running');
  await clickElement(stopAllBtn);
  await tick();
  assert(stoppedProcesses.length === 2, `Stop All must stop both running services (got ${stoppedProcesses.length})`);
  assert(document.querySelector('.run-services-list .run-service-name')?.textContent?.trim() === 'Desktop Dev',
    'Successful restarts must count so a frequently started command outranks a more recent one');
  assert(document.querySelector('.run-inline-status.is-exited[data-slot="badge"]')?.textContent === 'Exited (0)',
    'Stopped services with logs must keep their exit code in the status badge');
  const telemetryStrip = document.querySelector<HTMLElement>('.run-telemetry-strip');
  const telemetryOutput = telemetryStrip?.querySelector<HTMLElement>('.run-telemetry-output');
  const telemetryActions = telemetryStrip?.querySelector<HTMLElement>('.run-telemetry-actions');
  const telemetryStyle = telemetryOutput ? getComputedStyle(telemetryOutput) : null;
  const stripRect = telemetryStrip?.getBoundingClientRect();
  const outputRect = telemetryOutput?.getBoundingClientRect();
  const outputChildRect = telemetryOutput?.firstElementChild?.getBoundingClientRect();
  const actionsRect = telemetryActions?.getBoundingClientRect();
  assert(
    !!telemetryStyle
      && !!stripRect
      && !!outputRect
      && !!outputChildRect
      && !!actionsRect
      && telemetryStyle.justifyContent !== 'center'
      && telemetryStyle.textAlign === 'left'
      && outputRect.width >= 150
      && outputChildRect.left - outputRect.left <= 2
      && stripRect.right - actionsRect.right <= 12,
    `Telemetry strip must left-align status/log output while keeping actions pinned right (justifyContent=${telemetryStyle?.justifyContent}, inset=${outputRect && outputChildRect ? Math.round(outputChildRect.left - outputRect.left) : 'n/a'})`,
  );

  // Edit command modal supports picking a custom built-in language icon (e.g. Java / JVM) and saves it onto the card:
  await clickElement(document.querySelector<HTMLButtonElement>('[aria-label="Edit"]')!);
  await tick();
  const autoIcon = button('Auto');
  const firstManualIcon = document.querySelector<HTMLButtonElement>('.run-icon-picker-cell')!;
  await clickElement(autoIcon);
  await act(async () => { autoIcon.focus(); });
  await pressKey(autoIcon, 'ArrowRight');
  assert(
    document.activeElement === firstManualIcon && firstManualIcon.getAttribute('aria-checked') === 'true'
      && autoIcon.getAttribute('aria-checked') === 'false',
    'The automatic and manual Run icon choices must share a keyboard-selectable radio group',
  );
  await clickElement(button('Java / JVM'));
  await clickElement(button('Save Command'));
  await tick();
  assert(
    !!document.querySelector('.run-service-card .run-icon-well.tone-java'),
    'Manual icon selection in RunCommandModal must persist and render the selected built-in SVG icon',
  );

  // Starting state must keep Stop enabled so startup can be cancelled before spawn completes:
  let releasePendingStart: ((snap: RunProcessSnapshot) => void) | undefined;
  let startingCancelRequested = false;
  const pendingStartBackend: WorkbenchBackend = {
    ...runBackend,
    async startRunCommand(request) {
      const pid = `${request.target.worktreeId}::${request.command.id}`;
      const startingSnap: RunProcessSnapshot = {
        processId: pid,
        generation: 1, revision: 0,
        repositoryId: request.target.repositoryId,
        repositoryName: 'orders-service',
        worktreeId: request.target.worktreeId,
        worktreeLabel: 'orders-service',
        commandId: request.command.id,
        label: request.command.label,
        command: request.command.command,
        cwd: request.command.cwd ?? '.',
        status: 'starting',
        startedAtMs: Date.now(),
        detectedUrls: [],
        logLineCount: 0,
      };
      liveProcesses = [startingSnap, ...liveProcesses.filter((p) => p.processId !== pid)];
      notifyRunState?.(liveProcesses);
      return await new Promise<RunProcessSnapshot>((resolve) => {
        releasePendingStart = resolve;
      });
    },
    async stopRunCommand(request) {
      startingCancelRequested = true;
      const prev = liveProcesses.find((p) => p.processId === request.processId)!;
      const cancelled: RunProcessSnapshot = {
        ...prev, revision: prev.revision + 1,
        status: 'exited',
        endedAtMs: Date.now(),
      };
      liveProcesses = liveProcesses.map((p) => (p.processId === request.processId ? cancelled : p));
      notifyRunState?.(liveProcesses);
      releasePendingStart?.(cancelled);
      return cancelled;
    },
  };
  const startingState = fixture('typing');
  const startRepoId = startingState.worktrees[0].repositoryId;
  startingState.repositorySettings[startRepoId] = {
    editor: 'idea',
    commitLanguage: 'en',
    runCommands: [
      { id: 'run-unused', label: 'Unused', command: 'pnpm unused' },
      { id: 'run-slow-start', label: 'Slow Start API', command: 'sleep 60' },
    ],
  };
  await mount(startingState, pendingStartBackend);
  await clickElement(document.querySelector<HTMLButtonElement>('[data-main-view="run"]')!);
  // Click Start without awaiting the blocked IPC; emit puts the card into `starting` immediately:
  await act(async () => {
    document.querySelector<HTMLButtonElement>('[data-run-card="run-slow-start"] .run-start-icon')!.click();
  });
  await tick();
  const stopWhileStartingBtn = document.querySelector<HTMLButtonElement>('.run-stop-icon');
  assert(
    !!stopWhileStartingBtn && !stopWhileStartingBtn.disabled
      && document.querySelector('.run-inline-status[data-slot="badge"]')?.textContent === 'Starting',
    'Stop button must remain enabled while process status is starting so users can cancel startup',
  );
  await clickElement(stopWhileStartingBtn!);
  await tick();
  assert(
    startingCancelRequested && !text().includes('Started Slow Start API.')
      && document.querySelector('.run-services-list .run-service-card')?.getAttribute('data-run-card') === 'run-unused',
    'Cancelling during startup must neither announce nor count a successful start',
  );

  // Switch back to Git view cleanly:
  const gitTabAfterCancel = document.querySelector<HTMLButtonElement>('[data-main-view="git"]')!;
  await clickElement(gitTabAfterCancel);
  assert(!!document.querySelector('.changes-panel'), 'Switching back to Git tab must restore ChangesPanel');

  // 2. Multi-module Spring Cloud workflow: grouped scan -> filter -> Shared Env -> Running Now pinning & collapsible groups:
  let multiScans = 0;
  let finishCancelledScan: (() => void) | undefined;
  let multiSharedEnvSeen: RunEnvEntry[] | undefined;
  let multiLiveProcesses: RunProcessSnapshot[] = [];
  let notifyMultiState: ((next: RunProcessSnapshot[]) => void) | undefined;
  const multiBackend: WorkbenchBackend = {
    ...disconnectedBackend,
    async listRunProcesses() {
      return multiLiveProcesses;
    },
    subscribeRunState(receive) {
      notifyMultiState = receive;
      return () => { notifyMultiState = undefined; };
    },
    async discoverRunCommands(request) {
      multiScans += 1;
      if (multiScans === 2) throw new Error('Rescan failed');
      if (multiScans === 4) {
        return new Promise<DiscoverRunCommandsReply>((resolve) => {
          finishCancelledScan = () => resolve({ protocolVersion: 1, kind: 'discoverRunCommands',
            requestId: request.requestId, status: 'done', summary: 'Stale scan', commands: [] });
        });
      }
      return {
        protocolVersion: 1,
        kind: 'discoverRunCommands',
        requestId: request.requestId,
        status: 'done',
        summary: 'Detected root Maven install and 6 Spring Boot services.',
        commands: [
          {
            label: 'scm-service [install]',
            command: './mvnw install -DskipTests',
            group: 'Maven',
            icon: 'java',
            description: 'Install root workspace dependencies skipping tests.',
            category: 'build',
          },
          ...['Aggregation', 'Alarm', 'Business', 'Contract', 'Data', 'Fee'].map((name) => ({
            label: `${name}ServerApplication`,
            command: `./mvnw -pl scm-modules/scm-${name.toLowerCase()}-starter spring-boot:run`,
            group: 'Spring Boot',
            icon: 'spring',
            description: `Start ${name} microservice.`,
            springProfiles: (name === 'Aggregation' ? ['dev', 'local', 'test'] : ['dev', 'pg']).map((profile) => ({
              profile, command: `./mvnw -pl scm-modules/scm-${name.toLowerCase()}-starter spring-boot:run -Dspring-boot.run.profiles=${profile}`,
            })),
            category: 'dev',
          })),
        ],
      };
    },
    async startRunCommand(request) {
      multiSharedEnvSeen = request.sharedEnv;
      const snap: RunProcessSnapshot = {
        processId: `${request.target.worktreeId}::${request.command.id}`,
        generation: 1, revision: 1,
        repositoryId: request.target.repositoryId,
        repositoryName: 'scm-service',
        worktreeId: request.target.worktreeId,
        worktreeLabel: 'scm-service',
        commandId: request.command.id,
        label: request.command.label,
        command: request.command.command,
        cwd: request.command.cwd ?? '.',
        status: 'running',
        pid: 5150,
        startedAtMs: Date.now(),
        detectedUrls: ['http://localhost:8082/'],
        logLineCount: 2,
        lastLogLine: 'Started BusinessServerApplication in 4.2s',
      };
      multiLiveProcesses = [snap, ...multiLiveProcesses.filter((p) => p.processId !== snap.processId)];
      notifyMultiState?.(multiLiveProcesses);
      return snap;
    },
  };

  await mount(fixture('typing'), multiBackend);
  await clickElement(document.querySelector<HTMLButtonElement>('[data-main-view="run"]')!);
  await clickElement(button('Scan Project with Picket'));
  await tick();
  const firstDiscoverCopy = document.querySelector<HTMLButtonElement>('.run-discover-row-copy');
  assert(
    !!document.querySelector('[data-discover-group="Maven"]')
      && !!document.querySelector('[data-discover-group="Spring Boot"]')
      && !!document.querySelector('[data-run-discover-filter][data-slot="input-group-control"]')
      && document.querySelector('[data-discover-group="Spring Boot"] .run-discover-group-count[data-slot="badge"]')?.textContent?.trim() === '6/6'
      && document.querySelectorAll('.run-discover-row input[type="text"]').length === 0
      && !!firstDiscoverCopy
      && getComputedStyle(firstDiscoverCopy).alignItems === 'stretch'
      && getComputedStyle(firstDiscoverCopy).textAlign === 'left',
    'Multi-module scan dialog must group candidates cleanly, left-align row copy, and avoid permanent text inputs',
  );
  // Collapsing and expanding a group inside DiscoverRunCommandsModal works smoothly:
  await clickElement(document.querySelector<HTMLButtonElement>('[data-discover-group-toggle="Spring Boot"]')!);
  await tick();
  assert(
    document.querySelector('[data-discover-group="Spring Boot"] .run-discover-group-list') === null,
    'Clicking a group toggle in DiscoverRunCommandsModal must collapse its candidate rows',
  );
  await clickElement(document.querySelector<HTMLButtonElement>('[data-discover-group-toggle="Spring Boot"]')!);
  await tick();
  assert(
    !!document.querySelector('[data-discover-group="Spring Boot"] .run-discover-group-list'),
    'Clicking a collapsed group toggle in DiscoverRunCommandsModal must expand its candidate rows',
  );
  const discoverFilter = document.querySelector<HTMLInputElement>('[data-run-discover-filter]')!;
  type(discoverFilter, 'no match');
  assert(document.querySelector('.run-discover-empty [data-slot="empty-description"]')?.textContent === 'No services match "no match".',
    'An unmatched scan filter must use the shared empty description');
  await clickElement(button('Clear filter'));
  assert(document.activeElement === discoverFilter && !discoverFilter.value && document.querySelectorAll('.run-discover-row').length === 7,
    'Clearing the scan filter must restore all rows and return focus to the input');
  const aggToggle = () => document.querySelector<HTMLButtonElement>('[data-profile-toggle="AggregationServerApplication"]')!;
  const profileButton = (profile: string) => document.querySelector<HTMLButtonElement>(`[data-profile-choice="${profile}"] .run-discover-row-copy`)!;
  assert(aggToggle().textContent?.includes('Project default'), 'Each Spring service must initially follow the project');
  await clickElement(aggToggle());
  assert(profileButton('local') && !profileButton('pg'), 'Only the expanded service’s profiles should appear');
  await clickElement(profileButton('Project default'));
  await clickElement(profileButton('dev'));
  await clickElement(profileButton('test'));
  assert(aggToggle().textContent?.includes('2 selected') && !button('Add Selected (8)').disabled,
    'Two explicit environments must count as two commands for one service');
  await clickElement(aggToggle());
  await clickElement(button('Cancel'));
  await tick();
  await clickElement(button('Scan Project with Picket'));
  await tick();
  assert(multiScans === 1 && text().includes('Last scan') && aggToggle().textContent?.includes('Project default'),
    'Closing and reopening must reuse the inventory but not a previous unconfirmed profile selection');
  await clickElement(button('Scan Again'));
  await tick();
  assert(Number(multiScans) === 2 && text().includes('Rescan failed') && !!aggToggle(), 'Failed rescan must preserve cached choices');
  await clickElement(button('Scan Again'));
  await tick();
  assert(Number(multiScans) === 3 && !text().includes('Last scan') && !text().includes('Rescan failed'), 'Manual rescan replaces the cache on success');
  await clickElement(aggToggle());
  await clickElement(profileButton('Project default'));
  await clickElement(profileButton('dev'));
  await clickElement(button('Add Selected (7)'));
  await tick();
  const firstRunGroupHeader = document.querySelector<HTMLButtonElement>('[data-run-group-toggle="Maven"]');
  const headerStyle = firstRunGroupHeader ? getComputedStyle(firstRunGroupHeader) : null;
  const headerRect = firstRunGroupHeader?.getBoundingClientRect();
  const headerFirstChildRect = firstRunGroupHeader?.firstElementChild?.getBoundingClientRect();
  assert(
    !!document.querySelector('[data-run-filter-input][data-slot="input-group-control"]')
      && firstRunGroupHeader?.querySelector('.run-section-count[data-slot="badge"]')?.textContent === '1'
      && !!document.querySelector('[data-run-group="Maven"]')
      && !!document.querySelector('[data-run-group="Spring Boot"]')
      && !!headerStyle
      && !!headerRect
      && !!headerFirstChildRect
      && headerStyle.justifyContent !== 'center'
      && headerStyle.textAlign === 'left'
      && headerRect.width >= 200
      && headerFirstChildRect.left - headerRect.left <= 16
      && document.querySelectorAll('.run-service-card.is-compact').length === 7,
    `Multi-module RunServicesPanel must show quick filter, left-aligned collapsible groups, and compact rows for >= 6 commands (justifyContent=${headerStyle?.justifyContent}, textAlign=${headerStyle?.textAlign}, inset=${headerRect && headerFirstChildRect ? Math.round(headerFirstChildRect.left - headerRect.left) : 'n/a'})`,
  );

  assert(text().includes('AggregationServerApplication (dev)'), 'An explicitly chosen profile must be saved as its own command');
  await clickElement(button('Scan'));
  await tick();
  await clickElement(aggToggle());
  assert(Number(multiScans) === 3 && profileButton('dev').disabled && !profileButton('local').disabled && !profileButton('Project default').disabled,
    'Opening the cache must recalculate duplicates independently for each profile');
  await clickElement(button('Scan Again'));
  assert(finishCancelledScan && document.querySelector('.run-discover-scanning'), 'Manual scan should be pending');
  await clickElement(button('Cancel'));
  await act(async () => { finishCancelledScan!(); });
  await tick();
  await clickElement(button('Scan'));
  assert(Number(multiScans) === 4 && !!aggToggle() && !text().includes('Stale scan'), 'Late success after cancellation must not replace the cache');
  await clickElement(button('Cancel'));
  await tick();
  checks.push('Spring profiles: per-service expansion, multiple choices, default selection, cached reopening, rescan recovery and variant deduplication');

  // Configure repository Shared Env with preset chips and verify it propagates on Start:
  await clickElement(document.querySelector<HTMLButtonElement>('[data-run-shared-env-btn]')!);
  await tick();
  const env = document.querySelector<HTMLTextAreaElement>('.overlay textarea')!;
  type(env, 'LOG_LEVEL =warn\n# PORT=8080\nincomplete');
  await clickElement(button('Save Shared Env'));
  assert(document.querySelector('.overlay-footer .form-result.danger[role="alert"]')?.textContent?.includes('KEY=VALUE')
    && button('✓ LOG_LEVEL').disabled && !button('+ PORT=3000').disabled,
    'Invalid shared env must show an error in the footer and recognize completed, uncommented keys');
  type(env, 'LOG_LEVEL=warn');
  assert(!document.querySelector('.overlay-footer .form-result'), 'Editing the shared env must dismiss its validation error');
  await clickElement(button('+ PORT=3000'));
  assert(button('✓ PORT').disabled && env.value === 'LOG_LEVEL=warn\nPORT=3000', 'General presets must insert once without replacing edits');
  await clickElement(button('Clear'));
  await clickElement(button('+ SPRING_PROFILES_ACTIVE=dev'));
  assert(button('✓ SPRING_PROFILES_ACTIVE').disabled, 'An inserted JVM preset must become a checked, disabled chip');
  await clickElement(button('Save Shared Env'));
  await tick();
  const envCount = document.querySelector<HTMLElement>('.run-toolbar-env-count[data-slot="badge"]');
  assert(envCount?.textContent?.trim() === '1' && getComputedStyle(envCount).fontSize === '9px'
    && envCount.offsetWidth >= 13 && envCount.offsetHeight >= 13,
    'Toolbar Shared Env button must show a readable count badge after saving shared env');

  // Filter down to BusinessServerApplication, start it, clear filter, and verify it pins into Running Now:
  const filterInput = document.querySelector<HTMLInputElement>('[data-run-filter-input]')!;
  const searchIcon = document.querySelector<HTMLElement>('.run-filter-bar [data-slot="input-group-addon"][data-align="inline-start"]')!;
  await clickElement(searchIcon);
  assert(document.activeElement === filterInput, 'Clicking the Run search icon must focus the input');
  type(filterInput, 'Business');
  await tick();
  assert(
    document.querySelectorAll('.run-service-card').length === 1 && text().includes('BusinessServerApplication'),
    'Quick filter must narrow visible services by query',
  );
  await clickElement(document.querySelector<HTMLButtonElement>('.run-start-icon')!);
  await tick();
  await clickElement(button('Clear filter'));
  assert(
    multiSharedEnvSeen?.some((e) => e.key === 'SPRING_PROFILES_ACTIVE' && e.value === 'dev')
      && document.activeElement === filterInput && !filterInput.value
      && document.querySelector('[data-run-running-section] .run-section-count[data-slot="badge"]')?.textContent === '1'
      && !!document.querySelector('[data-run-running-section] .run-service-card.is-running')
      && !!document.querySelector('[data-run-running-section] .run-group-inline-pill[data-slot="badge"]')
      && document.querySelector('.run-group-running-pill[data-slot="badge"]')?.textContent === '1 running',
    'Starting a service in a multi-module repo must forward sharedEnv, pin active card into Running Now, and show group running badge',
  );

  // Collapsing Spring Boot group hides its idle compact rows cleanly:
  await clickElement(document.querySelector<HTMLButtonElement>('[data-run-group-toggle="Spring Boot"]')!);
  await tick();
  assert(
    document.querySelector('[data-run-group="Spring Boot"] .run-group-body') === null,
    'Clicking a group header must collapse its idle services',
  );
  await act(async () => {
    multiLiveProcesses = multiLiveProcesses.map((proc) => ({ ...proc, revision: proc.revision + 1, status: 'exited', pid: undefined }));
    notifyMultiState?.(multiLiveProcesses);
  });
  await clickElement(document.querySelector<HTMLButtonElement>('[data-run-group-toggle="Spring Boot"]')!);
  assert(document.querySelector('[data-run-group]')?.getAttribute('data-run-group') === 'Maven'
    && document.querySelector('[data-run-group="Spring Boot"] .run-service-name')?.textContent?.trim() === 'BusinessServerApplication',
    'Run should rank commands inside their group without changing the order of the groups');

  await clickElement(document.querySelector<HTMLButtonElement>('[data-run-group-toggle="Spring Boot"]')!);
  type(filterInput, 'Business');
  await clickElement(document.querySelector<HTMLButtonElement>('.branch-anchor > button')!);
  const worktreesToggle = [...document.querySelectorAll<HTMLButtonElement>('.branch-menu .branch-group-toggle')]
    .find((item) => item.textContent?.includes('Worktrees'));
  assert(worktreesToggle, 'Worktrees group must be available to switch worktrees');
  if (worktreesToggle.getAttribute('aria-expanded') === 'false') await clickElement(worktreesToggle);
  const otherTree = [...document.querySelectorAll<HTMLButtonElement>('.branch-worktree-button')].find((item) => item.textContent?.includes('fix/npe'));
  assert(otherTree, 'A second worktree must be available to test Run view reset');
  await clickElement(otherTree);
  await waitUntil(() => !!document.querySelector('.context-bottom')?.textContent?.includes('fix/npe'), 'switch to the other worktree');
  assert(document.querySelector<HTMLInputElement>('[data-run-filter-input]')?.value === ''
    && document.querySelectorAll('[data-run-group="Spring Boot"] .run-service-card').length === 6,
    'A new worktree must clear the old filter and collapsed groups even for the same repository');

  // Compact Run: start a service and keep its receipt beside the footer controls, with or without a drawer.
  const compactState = { ...fixture('compact'), theme: 'dark' as const, liquidGlass: true };
  const repoId = compactState.worktrees[0].repositoryId;
  const longRunLabel = 'Development server for the internal dashboard and all background workers';
  compactState.repositorySettings[repoId] = {
    editor: 'idea',
    commitLanguage: 'en',
    runCommands: [
      { id: 'run-c1', label: 'Desktop Dev', command: 'pnpm desktop dev --no-watch' },
      { id: 'run-c2', label: longRunLabel, command: 'pnpm dev' },
    ],
  };
  compactState.navigationUsage = [{
    repositoryId: repoId, visits: 0, branches: [], runCommands: [{ commandId: 'run-c2', starts: 3 }],
  }];
  const winMock = createControlledWindow();
  await mount(compactState, runBackend, winMock.controller);
  const compactRunTrigger = document.querySelector<HTMLButtonElement>('[data-compact-run-trigger]');
  assert(!!compactRunTrigger, 'Compact mode must expose IDEA quick-run picker trigger');
  await clickElement(compactRunTrigger);
  assert(document.querySelector('.compact-run-drawer .run-command-label')?.textContent === longRunLabel,
    'Compact Run drawer should put the most-used command first');
  await clickElement(compactRunTrigger);
  const actions = document.querySelector<HTMLElement>('.compact-bottom-right')!;
  const rightEdge = actions.getBoundingClientRect().right;
  await clickElement(actions.querySelector<HTMLElement>('.compact-idea-act.run-start-icon')!);
  const notice = document.querySelector<HTMLElement>('.compact-notice-status')!;
  const summary = notice?.querySelector<HTMLElement>('.compact-notice-summary');
  assert(summary?.querySelector('[role="status"]')?.textContent === 'Started Desktop Dev.', 'Quick Run should show a compact success receipt');
  const transparent = 'rgba(0, 0, 0, 0)';
  assert(getComputedStyle(notice).backgroundColor === transparent
    && getComputedStyle(summary).backgroundColor !== transparent
    && getComputedStyle(summary).borderRadius !== '0px'
    && summary.getBoundingClientRect().width < notice.getBoundingClientRect().width,
  'On glass, a short receipt needs its own rounded tint without filling the whole status column');

  await clickElement(document.querySelector<HTMLElement>('.compact-repo-button')!);
  assert(document.querySelector('.compact-projects-drawer') && summary.isConnected,
    'Opening the project drawer must keep the receipt in the footer');
  await clickElement(compactRunTrigger);
  await clickElement(document.querySelector<HTMLElement>('.compact-run-drawer .run-start-icon')!);
  const receiptText = summary.querySelector<HTMLElement>('[role="status"]')!;
  assert(receiptText.textContent === `Started ${longRunLabel}.`
    && receiptText.scrollWidth > receiptText.clientWidth
    && getComputedStyle(receiptText).textOverflow === 'ellipsis'
    && summary.title === receiptText.textContent
    && summary.getBoundingClientRect().right < actions.getBoundingClientRect().left
    && actions.getBoundingClientRect().right === rightEdge,
  'A long receipt must truncate in the status column without shifting or covering the footer actions');

  // 3. Menu Bar Tray Popover: Running Services section with direct Stop & Open Logs actions:
  const trayEvents: string[] = [];
  const longTrayBranch = 'feature/long-branch-for-testing-the-menu-bar-popover-at-320-points';
  let finishTrayStop: (() => void) | undefined;
  let rejectTrayStop: (() => void) | undefined;
  const traySnap: TrayStateSnapshot = {
    protocolVersion: 1,
    locale: 'en',
    theme: 'dark',
    hasUpdate: false,
    refreshing: false,
    repositories: [
      {
        repositoryId: 'repo-1',
        worktreeId: 'wt-1',
        name: 'extremely-long-enterprise-microservice-repository-name',
        branch: longTrayBranch,
        detached: false,
        ahead: 12,
        behind: 4,
        hasUpstream: true,
        changeCount: 3,
        localKeepCount: 0,
        worktreeCount: 1,
        active: true,
        sessionStatus: 'idle',
      },
    ],
    runningServices: [
      {
        processId: 'wt-1::run-1', generation: 12,
        repositoryId: 'repo-1',
        repositoryName: 'Picket',
        worktreeId: 'wt-1',
        commandId: 'run-1',
        label: 'Desktop Dev',
        status: 'running',
      },
    ],
  };
  const trayStyleEl = document.createElement('style');
  trayStyleEl.textContent = trayStylesRaw;
  document.head.appendChild(trayStyleEl);
  try {
    await act(async () => {
      root.render(createElement(
        'div',
        { style: { width: '320px' } },
        createElement(TrayPopover, {
          snapshot: {
            ...traySnap,
            runningServices: [
              ...traySnap.runningServices!,
              {
                processId: 'wt-1::run-long', generation: 13,
                repositoryId: 'repo-1',
                repositoryName: 'extremely-long-enterprise-microservice-repository-name',
                worktreeId: 'wt-1',
                commandId: 'run-long',
                label: 'Spring Boot Business Gateway Starter Application Dev Server',
                status: 'running',
              },
            ],
          },
          onRefresh: () => {},
          onOpenSettings: () => {},
          onOpenMainWindow: () => {},
          onStopRunService: ({ processId, generation }) => {
            assert(generation === 12, 'Tray stop must use the displayed generation');
            trayEvents.push(`stop:${processId}`);
            return new Promise<void>((resolve, reject) => {
              finishTrayStop = resolve;
              rejectTrayStop = () => reject(new Error('Fixture stop failed'));
            });
          },
          onOpenRunLogs: (pid) => { trayEvents.push(`logs:${pid}`); },
          onQuit: () => {},
          onDismiss: () => {},
        }),
      ));
    });
    await tick();
    const trayText = document.body.textContent ?? '';
    assert(!!document.querySelector('[data-tray-running-services]') && trayText.includes('Desktop Dev')
      && document.querySelector('.tray-repo-heading')?.textContent === 'Repositories'
      && [...document.querySelectorAll('.tray-running-row')].every((row) => row.querySelectorAll('button').length === 2
        && row.querySelector('.tray-running-info')?.getAttribute('aria-label')?.includes('Open Run Logs')),
    'Tray should label both sections and offer one Logs target plus Stop per service');
    const trayCardRect = document.querySelector<HTMLElement>('.tray-card')!.getBoundingClientRect();
    const runningDots = document.querySelectorAll<HTMLElement>('.tray-running-info .tray-status-dot.tone-success.is-live');
    const repoCard = document.querySelector<HTMLButtonElement>('.tray-repo-card.is-current')!;
    const repoDot = repoCard.querySelector<HTMLElement>('.tray-status-dot');
    const repoName = repoCard.querySelector<HTMLElement>('.tray-repo-name')!;
    const repoSync = repoCard.querySelector<HTMLElement>('.tray-repo-sync')!;
    const repoBranch = repoCard.querySelector<HTMLElement>('.tray-repo-branch .mono')!;
    const repoSummary = repoCard.querySelector<HTMLElement>('.tray-repo-summary')!;
    const currentBadge = repoCard.querySelector<HTMLElement>('.tray-current-badge');
    const syncRect = repoSync.getBoundingClientRect();
    const nameRect = repoName.getBoundingClientRect();
    assert(
      repoSync.textContent === '↑12 ↓4' && repoSync.scrollWidth <= repoSync.clientWidth
        && !!currentBadge && currentBadge.textContent === 'Current'
        && nameRect.right <= currentBadge.getBoundingClientRect().left
        && currentBadge.getBoundingClientRect().right <= syncRect.left
        && repoName.scrollWidth > repoName.clientWidth
        && repoBranch.getBoundingClientRect().top >= nameRect.bottom
        && repoBranch.scrollWidth > repoBranch.clientWidth
        && getComputedStyle(repoBranch).textOverflow === 'ellipsis'
        && repoBranch.closest<HTMLElement>('.tray-repo-branch')?.title === longTrayBranch
        && repoSummary.scrollWidth <= repoSummary.clientWidth,
      'At tray width, long repository and branch names must not displace or clip sync counts or the working tree status',
    );
    const stopBtns = [...document.querySelectorAll<HTMLButtonElement>('.tray-stop-btn')];
    const currentCardBg = getComputedStyle(repoCard).backgroundColor;
    const runningInfoOverflow = getComputedStyle(document.querySelector<HTMLElement>('.tray-running-info')!).overflowX;
    assert(
      runningDots.length === 2
        && !document.querySelector('.tray-running-heading .tray-status-dot')
        && !!repoDot
        && Math.abs(runningDots[0].getBoundingClientRect().left - repoDot.getBoundingClientRect().left) <= 1
        && runningInfoOverflow === 'visible'
        && (currentCardBg === 'rgba(0, 0, 0, 0)' || currentCardBg === 'transparent')
        && repoCard.getAttribute('aria-current') === 'true' && getComputedStyle(repoCard).boxShadow === 'none'
        && syncRect.right <= trayCardRect.right && trayCardRect.right - syncRect.right <= 18
        && stopBtns.every((btn) => btn.getBoundingClientRect().right <= trayCardRect.right + 1),
      `Tray popover alignment/overflow failed (dotDelta=${repoDot ? Math.round(runningDots[0].getBoundingClientRect().left - repoDot.getBoundingClientRect().left) : 'n/a'}, infoOverflow=${runningInfoOverflow}, currentBg=${currentCardBg}, rightInset=${Math.round(trayCardRect.right - syncRect.right)}, maxStopRight=${Math.round(Math.max(...stopBtns.map((b) => b.getBoundingClientRect().right)))}, cardRight=${Math.round(trayCardRect.right)})`,
    );
    await act(async () => { stopBtns[0].click(); stopBtns[0].click(); });
    assert(stopBtns[0].disabled && stopBtns[0].getAttribute('aria-busy') === 'true'
      && trayEvents.filter((event) => event === 'stop:wt-1::run-1').length === 1,
    'Tray Stop must report a pending request and ignore duplicate presses');
    await act(async () => { rejectTrayStop?.(); });
    const trayStopError = () => document.querySelector('.tray-running-row [role="alert"]');
    assert(!stopBtns[0].disabled && !stopBtns[1].disabled && trayStopError()?.textContent?.includes('Could not stop'),
      'Failure should show an inline tray alert and allow the same service to be retried');
    await clickElement(stopBtns[0]);
    assert(!trayStopError() && stopBtns[0].disabled && trayEvents.filter((event) => event === 'stop:wt-1::run-1').length === 2,
      'Retry should clear the error and request one stop for the displayed instance');
    await act(async () => { finishTrayStop?.(); });
    await clickElement(document.querySelector<HTMLButtonElement>('.tray-running-info')!);
    assert(
      trayEvents.includes('stop:wt-1::run-1') && trayEvents.includes('logs:wt-1::run-1'),
      `Tray popover running service controls failed: ${JSON.stringify(trayEvents)}`,
    );
  } finally {
    trayStyleEl.remove();
  }

  // 4. Independent MessageDock over Run view (A3) & deleting a running Run command with confirmation (A4) & Discover error retry:
  {
    const a3State = fixture('question');
    const a3RepoId = a3State.worktrees[0].repositoryId;
    a3State.repositorySettings[a3RepoId] = {
      editor: 'idea',
      commitLanguage: 'en',
      runCommands: [
        { id: 'run-a4', label: 'Running API', command: 'node server.js' },
        ...Array.from({ length: 5 }, (_, i) => ({ id: `run-idle-${i}`, label: `Idle ${i}`, command: `echo ${i}` })),
      ],
    };
    let a4StoppedIds: string[] = [];
    let scanAttempts = 0;
    const a4RunningSnap: RunProcessSnapshot = {
      processId: `${a3State.worktrees[0].worktreeId}::run-a4`,
      generation: 1, revision: 1,
      repositoryId: a3RepoId,
      repositoryName: 'my-order-service',
      worktreeId: a3State.worktrees[0].worktreeId,
      worktreeLabel: 'wt/pay-retry',
      commandId: 'run-a4',
      label: 'Running API',
      command: 'node server.js',
      cwd: '.',
      status: 'running',
      pid: 9999,
      startedAtMs: Date.now(),
      detectedUrls: [],
      logLineCount: 1,
      lastLogLine: 'Listening on :3000',
    };
    let a4Processes: RunProcessSnapshot[] = [a4RunningSnap];
    let a4Notify: ((next: RunProcessSnapshot[]) => void) | undefined;
    const a34Backend: WorkbenchBackend = {
      ...disconnectedBackend,
      async listRunProcesses() {
        return a4Processes;
      },
      subscribeRunState(receive) {
        a4Notify = receive;
        return () => { a4Notify = undefined; };
      },
      async stopRunCommand(request) {
        a4StoppedIds.push(request.processId);
        const stopped: RunProcessSnapshot = {
          ...a4RunningSnap, generation: request.generation, revision: 2,
          status: 'exited',
          pid: undefined,
          exitCode: 0,
          endedAtMs: Date.now(),
        };
        a4Processes = [stopped];
        a4Notify?.(a4Processes);
        return stopped;
      },
      async discoverRunCommands(request) {
        if (++scanAttempts === 1) {
          throw new Error('Temporary scan failure');
        }
        return {
          protocolVersion: 1,
          kind: 'discoverRunCommands',
          requestId: request.requestId,
          status: 'done',
          summary: 'Recovered on retry.',
          commands: [],
        };
      },
    };
    await mount(a3State, a34Backend);
    await tick();
    // Switch to Run tab while MessageDock is expanded -> dock MUST stay expanded over RunServicesPanel:
    await clickElement(document.querySelector<HTMLButtonElement>('[data-main-view="run"]')!);
    await tick();
    const runPanelWithDock = document.querySelector<HTMLElement>('.run-services-panel');
    assert(
      !!runPanelWithDock
        && !!document.querySelector('.lower-workspace.is-dock-expanded')
        && !!document.querySelector('.message-expanded')
        && runPanelWithDock.dataset.layoutMode !== 'idle' && !runPanelWithDock.querySelector('.run-filter-bar'),
      'Switching to Run view must keep MessageDock expanded and share space with RunServicesPanel',
    );
    // Collapsing & re-expanding MessageDock while on Run view must stay on Run view:
    await clickElement(document.querySelector<HTMLButtonElement>('.message-expanded [aria-label="Collapse Message"]')!);
    await tick();
    assert(
      !!document.querySelector('.run-services-panel .run-filter-bar') && !!document.querySelector('.message-collapsed'),
      'Collapsing MessageDock on Run view must keep Run view active',
    );
    await clickElement(document.querySelector<HTMLButtonElement>('.message-collapsed')!);
    await tick();
    assert(
      !!document.querySelector('.run-services-panel') && !!document.querySelector('.message-expanded'),
      'Expanding MessageDock on Run view must stay on Run view instead of jumping back to Git',
    );
    await clickElement(document.querySelector<HTMLButtonElement>('.message-expanded [aria-label="Collapse Message"]')!);
    await tick();

    // First-scan failure in DiscoverRunCommandsModal must expose Scan Again retry button:
    await clickElement(button('Scan'));
    await tick();
    assert(
      document.querySelector('.overlay-footer .form-result.danger[role="alert"]')?.textContent === 'Temporary scan failure' && !!button('Scan Again'),
      'First-scan error in DiscoverRunCommandsModal must display error and Scan Again retry button',
    );
    const retryScan = button('Scan Again');
    await act(async () => { retryScan.click(); retryScan.click(); });
    await tick();
    assert(scanAttempts === 2 && text().includes('Recovered on retry.') && !document.querySelector('.overlay-footer .form-result'),
      'Repeated Scan Again presses after the initial error must retry discovery once and clear the error');
    await clickElement(button('Cancel'));
    await tick();

    // Deleting a running command shows inline confirmation, stops all active instances, then deletes config:
    await clickElement(document.querySelector<HTMLButtonElement>('[aria-label="Stop"]')!);
    await tick();
    // Re-activate process in backend state & edit command via modal:
    a4StoppedIds = [];
    a4Processes = [{ ...a4RunningSnap, generation: 2 }];
    await act(async () => { a4Notify?.(a4Processes); });
    await tick();
    // Temporarily open Edit via stopped state, then emit running before clicking Delete to exercise running-delete guard:
    await act(async () => { a4Notify?.([{ ...a4RunningSnap, generation: 2, revision: 2, status: 'exited' }]); });
    await tick();
    await clickElement(document.querySelector<HTMLButtonElement>('[aria-label="Edit"]')!);
    await tick();
    await act(async () => { a4Notify?.([{ ...a4RunningSnap, generation: 3 }]); });
    await tick();
    const deleteTrigger = button('Delete');
    await clickElement(deleteTrigger);
    await tick();
    const cancelDelete = document.querySelector<HTMLButtonElement>('[data-run-delete-cancel]');
    assert(cancelDelete?.closest('[role="alertdialog"][data-run-delete-confirm]'),
      'Deleting a running Run command must show an inline alert dialog');
    await waitUntil(() => document.activeElement === cancelDelete && isPointerTarget(cancelDelete), 'Run delete Cancel is focused and above the backdrop');
    await pressKey(cancelDelete!, 'Escape');
    await waitUntil(() => document.activeElement === deleteTrigger, 'Run delete Escape restores focus');
    assert(!document.querySelector('[data-run-delete-confirm]') && !!document.querySelector('.overlay') && a4StoppedIds.length === 0,
      'Escape must dismiss the confirmation only and leave the running service unchanged');
    await clickElement(button('Delete'));
    const confirmDelete = document.querySelector<HTMLButtonElement>('[data-run-delete-confirm-btn]')!;
    assert(confirmDelete.classList.contains('danger-action'), 'Stop & Delete must use the destructive button style');
    await waitUntil(() => isPointerTarget(confirmDelete), 'Run Stop and Delete can be reached by the pointer');
    await act(async () => { confirmDelete.click(); confirmDelete.click(); });
    await tick();
    assert(
      Number(a4StoppedIds.length) === 1 && a4StoppedIds[0] === a4RunningSnap.processId && !document.querySelector('[data-run-card="run-a4"]'),
      'Confirming Stop & Delete must stop the running process and remove the command config',
    );
  }

  // StrictMode regression: simulated unmount cancels Mount #1's early discovery request;
  // Mount #2 must launch a fresh request instead of freezing on "Scanning project manifests...".
  {
    let startedIds: string[] = [];
    const cancelledIds = new Set<string>();
    const pendingResolvers = new Map<string, (reply: DiscoverRunCommandsReply) => void>();

    const onDiscover = (requestId: string) => {
      startedIds.push(requestId);
      return new Promise<DiscoverRunCommandsReply>((resolve) => {
        if (cancelledIds.has(requestId)) {
          resolve({
            protocolVersion: 1,
            kind: 'discoverRunCommands',
            requestId,
            status: 'cancelled',
            summary: '',
            commands: [],
          });
          return;
        }
        pendingResolvers.set(requestId, resolve);
      });
    };
    const onCancelDiscover = (requestId: string) => {
      cancelledIds.add(requestId);
      const pending = pendingResolvers.get(requestId);
      if (pending) {
        pendingResolvers.delete(requestId);
        pending({
          protocolVersion: 1,
          kind: 'discoverRunCommands',
          requestId,
          status: 'cancelled',
          summary: '',
          commands: [],
        });
      }
    };

    const renderStrictDiscover = (hasModel: boolean, modalKey: string) => createElement(
      StrictMode,
      null,
      createElement(I18nProvider, {
        locale: 'en',
        children: createElement(MotionRoot, {
          children: createElement(DiscoverRunCommandsModal, {
            key: modalKey,
            repositoryName: 'strict-demo',
            existingCommands: [],
            hasModel,
            canDiscover: hasModel,
            onClose: () => {},
            onConfigureModel: () => {},
            onAddManual: () => {},
            onDiscover,
            onCancelDiscover,
            onAddCommands: () => {},
          }),
        }),
      }),
    );

    await act(async () => { root.render(renderStrictDiscover(true, 'strict-1')); });
    await tick();
    assert(
      startedIds.length >= 2 && cancelledIds.has(startedIds[0]) && !cancelledIds.has(startedIds[startedIds.length - 1]),
      `StrictMode remount must start a fresh discovery request after Mount #1 is cancelled (started=${startedIds.length}, cancelled=${cancelledIds.size})`,
    );
    const activeId = startedIds[startedIds.length - 1];
    const finishActive = pendingResolvers.get(activeId);
    assert(!!finishActive, 'Active StrictMode discovery request must be pending');
    const scanning = document.querySelector('.run-discover-scanning');
    const progress = scanning?.querySelector('[data-slot="progress"][data-indeterminate][aria-hidden="true"]');
    const indicator = progress?.querySelector('[data-slot="progress-indicator"]');
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
    assert(
      indicator && getComputedStyle(indicator).animationName === (reduceMotion ? 'none' : 'run-scan-beam')
        && scanning?.querySelectorAll('[data-slot="skeleton"].run-scan-skeleton-card').length === 3,
      'An active discovery must show the indeterminate progress animation and three skeleton cards',
    );
    await act(async () => {
      finishActive({
        protocolVersion: 1,
        kind: 'discoverRunCommands',
        requestId: activeId,
        status: 'done',
        summary: 'StrictMode scan completed.',
        commands: [
          {
            label: 'Strict Dev',
            command: 'pnpm dev',
            description: 'Start dev server.',
            category: 'dev',
          },
        ],
      });
    });
    await tick();
    assert(
      !document.querySelector('.run-discover-scanning')
        && (document.body.textContent ?? '').includes('StrictMode scan completed.')
        && (document.body.textContent ?? '').includes('Strict Dev'),
      'DiscoverRunCommandsModal under StrictMode must exit scanning state and render discovered commands',
    );

    // Also verify hasModel: false -> true auto-starts cleanly under StrictMode:
    startedIds = [];
    cancelledIds.clear();
    pendingResolvers.clear();
    const getStartedCount = () => startedIds.length;
    await act(async () => { root.render(renderStrictDiscover(false, 'strict-2')); });
    await tick();
    assert(getStartedCount() === 0
      && document.querySelector('.run-discover-empty [data-slot="empty-description"]')?.textContent?.includes('Configure a model first'),
    'The scan dialog must show an empty description instead of scanning without a model');
    await act(async () => { root.render(renderStrictDiscover(true, 'strict-2')); });
    await tick();
    assert(getStartedCount() === 1 && pendingResolvers.has(startedIds[0]), 'Configuring a model must trigger exactly one scan');
    await act(async () => {
      pendingResolvers.get(startedIds[0])!({
        protocolVersion: 1,
        kind: 'discoverRunCommands',
        requestId: startedIds[0],
        status: 'done',
        summary: 'Post-config scan completed.',
        commands: [],
      });
    });
    await tick();
    assert(
      !document.querySelector('.run-discover-scanning')
        && (document.body.textContent ?? '').includes('Post-config scan completed.')
        && document.querySelector('.run-discover-empty [data-slot="empty-description"]')?.textContent?.includes('No runnable commands were detected'),
      'DiscoverRunCommandsModal must complete scanning after hasModel transitions false -> true',
    );
  }

  checks.push('Local Run commands: Git|Run dual view switch, multi-module grouping/filter/Running Now/Shared Env, independent MessageDock over Run, running-delete confirmation, Discover StrictMode & error retry, Compact IDEA quick-run, and Tray controls');
}
