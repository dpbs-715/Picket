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
  return decodeRunLogs(await invokeDesktop('get_run_process_logs', { request }), request);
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
let streamChange = Promise.resolve();
function setLogTarget(target: GetRunLogsRequest | null) {
  streamChange = streamChange.then(() => invokeDesktop<void>('set_run_log_target', { target })).catch(() => {});
  return streamChange;
}

export function subscribeDesktopRunLogBatch(
  target: GetRunLogsRequest,
  receive: (batch: RunLogBatchEvent) => void,
  ready: () => void,
): () => void {
  if (!isTauri()) { ready(); return () => {}; }
  let disposed = false;
  let unlisten: (() => void) | undefined;
  void listen<unknown>(RUN_LOG_BATCH_EVENT, (event) => {
    if (disposed) return;
    let next: RunLogBatchEvent;
    try { next = decodeRunLogBatch(event.payload); } catch { return; }
    if (next.processId === target.processId && next.generation === target.generation) receive(next);
  }, { target: 'run-logs' }).then(async (stop) => {
    if (disposed) { stop(); return; }
    unlisten = stop;
    await setLogTarget(target);
  }).catch(() => {}).then(() => {
    // Load the native tail only after live delivery is attached, or as a fallback.
    if (!disposed) ready();
  });
  return () => {
    disposed = true;
    if (unlisten) {
      unlisten();
      void setLogTarget(null);
    }
  };
}
