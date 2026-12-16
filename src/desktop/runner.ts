import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { AppLocale } from '../../shared/language-protocol';
import {
  RUN_DISCOVER_PROGRESS_EVENT,
  RUN_LOG_BATCH_EVENT,
  RUN_STATE_EVENT,
  decodeDiscoverRunCommandsReply,
  type ClearRunLogsRequest,
  type DiscoverRunCommandsProgressEvent,
  type DiscoverRunCommandsReply,
  type DiscoverRunCommandsRequest,
  type GetRunLogsRequest,
  type OpenRunLocalUrlRequest,
  type OpenRunLogsWindowRequest,
  type RestartRunCommandRequest,
  type RunLogBatchEvent,
  type RunProcessLogsReply,
  type RunProcessSnapshot,
  type StartRunCommandRequest,
  type StopRunCommandRequest,
  type UserEnvSummary,
} from '../../shared/run-protocol';
import { decodeRunLogs, decodeRunLogBatch, decodeRunProcesses, decodeRunProcessSnapshot } from '../../shared/run-process-protocol';
import { invokeDesktop } from './errors';

export async function listDesktopRunProcesses(): Promise<RunProcessSnapshot[]> {
  if (!isTauri()) return [];
  return decodeRunProcesses(await invokeDesktop('list_run_processes'));
}

export async function startDesktopRunCommand(
  request: StartRunCommandRequest,
): Promise<RunProcessSnapshot> {
  return decodeRunProcessSnapshot(await invokeDesktop('start_run_command', { request }));
}

export async function stopDesktopRunCommand(
  request: StopRunCommandRequest,
): Promise<RunProcessSnapshot> {
  const stopped = decodeRunProcessSnapshot(await invokeDesktop('stop_run_command', { request }));
  if (stopped.processId !== request.processId || stopped.generation !== request.generation) throw new Error('Mismatched stop response.');
  return stopped;
}

export async function restartDesktopRunCommand(
  request: RestartRunCommandRequest,
): Promise<RunProcessSnapshot> {
  const started = decodeRunProcessSnapshot(await invokeDesktop('restart_run_command', { request }));
  if (started.generation <= request.generation) throw new Error('Stale restart response.');
  return started;
}

export async function getDesktopRunProcessLogs(
  request: GetRunLogsRequest,
): Promise<RunProcessLogsReply> {
  const reply = decodeRunLogs(await invokeDesktop('get_run_process_logs', { request }), request);
  // An absent instance (including a native read failure) is not an empty log.
  if (!reply.process) throw new Error('Run log instance unavailable.');
  return reply;
}

export async function clearDesktopRunProcessLogs(
  request: ClearRunLogsRequest,
): Promise<boolean> {
  return (await invokeDesktop('clear_run_process_logs', { request })) === true;
}

export async function openDesktopRunLogsWindow(
  request: OpenRunLogsWindowRequest = {},
): Promise<void> {
  if (!isTauri()) return;
  await invokeDesktop('open_run_logs_window', { request });
}

export async function openDesktopRunLocalUrl(
  request: OpenRunLocalUrlRequest,
): Promise<void> {
  if (!isTauri()) return;
  await invokeDesktop('open_run_local_url', { request });
}

export async function refreshDesktopUserShellEnv(
  locale?: AppLocale,
): Promise<UserEnvSummary> {
  return invokeDesktop<UserEnvSummary>('refresh_user_shell_env', { locale });
}

export async function discoverDesktopRunCommands(
  request: DiscoverRunCommandsRequest,
  onProgress?: (event: DiscoverRunCommandsProgressEvent) => void,
): Promise<DiscoverRunCommandsReply> {
  let unlisten: (() => void) | null = null;
  if (onProgress && isTauri()) {
    unlisten = await listen<DiscoverRunCommandsProgressEvent>(
      RUN_DISCOVER_PROGRESS_EVENT,
      (event) => {
        if (event.payload?.requestId === request.requestId) {
          onProgress(event.payload);
        }
      },
    );
  }
  try {
    const raw = await invokeDesktop('discover_run_commands', { request });
    return decodeDiscoverRunCommandsReply(raw);
  } finally {
    unlisten?.();
  }
}

export async function cancelDesktopDiscoverRunCommands(requestId: string): Promise<void> {
  if (!isTauri()) return;
  await invokeDesktop('cancel_discover_run_commands', { requestId });
}

export async function subscribeDesktopRunState(
  receive: (snapshots: RunProcessSnapshot[]) => void,
  target: 'main' | 'run-logs' = 'main',
): Promise<() => void> {
  if (!isTauri()) return () => {};
  return listen<unknown>(RUN_STATE_EVENT, (event) => {
    let next: RunProcessSnapshot[];
    try { next = decodeRunProcesses(event.payload); } catch { return; }
    receive(next);
  }, { target });
}

export function subscribeToolsRunState(receive: (snapshots: RunProcessSnapshot[]) => void) {
  return subscribeDesktopRunState(receive, 'run-logs');
}

// Order detach/attach even when a tab switch races a slow IPC acknowledgement.
let streamChange = Promise.resolve(true);
function setLogTarget(target: GetRunLogsRequest | null) {
  // Report this attempt's failure without poisoning the next tab's queue.
  streamChange = streamChange.then(async () => {
    try {
      await invokeDesktop<void>('set_run_log_target', { target });
      return true;
    } catch {
      if (!target) console.warn('Could not clear the Run Logs target.');
      return false;
    }
  });
  return streamChange;
}

// Tauri types this callback as void, but its native cleanup can reject asynchronously.
async function releaseLogListener(stop: () => void) {
  try { await stop(); } catch { console.warn('Could not release the Run Logs listener.'); }
}

export function subscribeDesktopRunLogBatch(
  target: GetRunLogsRequest,
  receive: (batch: RunLogBatchEvent) => void,
) {
  let disposed = false;
  let unlisten: (() => void) | undefined;

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (unlisten) {
      void releaseLogListener(unlisten);
      void setLogTarget(null);
    }
  }

  async function attach(): Promise<'live' | 'listenFailed' | 'targetFailed' | 'disposed'> {
    if (!isTauri()) return 'listenFailed';
    try {
      unlisten = await listen<unknown>(RUN_LOG_BATCH_EVENT, (event) => {
        if (disposed) return;
        let next: RunLogBatchEvent;
        try { next = decodeRunLogBatch(event.payload); } catch { return; }
        if (next.processId === target.processId && next.generation === target.generation) receive(next);
      }, { target: 'run-logs' });
    } catch {
      return 'listenFailed';
    }
    // A late listener never owned a target and must not detach the new tab's stream.
    if (disposed) { void releaseLogListener(unlisten); return 'disposed'; }
    const attached = await setLogTarget(target);
    if (disposed) return 'disposed';
    if (!attached) { dispose(); return 'targetFailed'; }
    return 'live';
  }

  return { setup: attach(), dispose };
}
