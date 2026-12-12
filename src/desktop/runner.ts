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

export function subscribeDesktopRunState(
  receive: (snapshots: RunProcessSnapshot[]) => void,
): () => void {
  if (!isTauri()) return () => {};
  let disposed = false;
  let unlisten: (() => void) | null = null;
  void listen<unknown>(RUN_STATE_EVENT, (event) => {
    if (disposed) return;
    let next: RunProcessSnapshot[];
    try { next = decodeRunProcesses(event.payload); } catch { return; }
    receive(next);
  }).then((fn) => {
    if (disposed) fn();
    else unlisten = fn;
  }).catch(() => {});
  return () => {
    disposed = true;
    unlisten?.();
  };
}

export function subscribeDesktopRunLogBatch(
  receive: (batch: RunLogBatchEvent) => void,
): () => void {
  if (!isTauri()) return () => {};
  let disposed = false;
  let unlisten: (() => void) | null = null;
  void listen<unknown>(RUN_LOG_BATCH_EVENT, (event) => {
    if (disposed) return;
    let next: RunLogBatchEvent;
    try { next = decodeRunLogBatch(event.payload); } catch { return; }
    receive(next);
  }).then((fn) => {
    if (disposed) fn();
    else unlisten = fn;
  }).catch(() => {});
  return () => {
    disposed = true;
    unlisten?.();
  };
}
