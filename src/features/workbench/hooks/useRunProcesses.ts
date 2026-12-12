import { useCallback, useRef, useState } from 'react';
import { runTarget } from '../../../../shared/run-process-protocol';
import {
  isRunProcessActive,
  makeRunProcessId,
  type RunCommandConfig,
  type RunProcessSnapshot,
} from '../../../../shared/run-protocol';
import { getMessages } from '../../../i18n';
import { useRunSnapshots } from '../../runner/useRunSnapshots';
import type { RunService } from '../services';
import { runSharedEnvFor, targetOf, type WorkbenchState, type Worktree } from '../state/workbench';
import type { NotifyFn, WorkbenchDispatch } from '../types';

export interface RunProcessesController {
  processes: RunProcessSnapshot[];
  busyIds: string[];
  activeCountForWorktree: number;
  processForCommand: (commandId: string) => RunProcessSnapshot | undefined;
  start: (command: RunCommandConfig) => Promise<void>;
  stop: (process: RunProcessSnapshot) => Promise<void>;
  stopAll: () => Promise<void>;
  stopAllForCommand: (repositoryId: string, commandId: string) => Promise<boolean>;
  restart: (command: RunCommandConfig, process: RunProcessSnapshot) => Promise<void>;
  openLogs: (processId?: string) => Promise<void>;
  openUrl: (url: string) => Promise<void>;
  refreshEnv: () => Promise<void>;
}

export function useRunProcesses({
  backend,
  showPreviews,
  state,
  worktree,
  notify,
  dispatch,
}: {
  backend: RunService;
  showPreviews: boolean;
  state: WorkbenchState;
  worktree: Worktree | undefined;
  notify: NotifyFn;
  dispatch: WorkbenchDispatch;
}): RunProcessesController {
  const { processes, upsertProcess } = useRunSnapshots(
    backend.listRunProcesses, backend.subscribeRunState, showPreviews ? worktree?.worktreeId ?? null : null,
  );
  const [busyIds, setBusyIds] = useState<string[]>([]);
  const inFlight = useRef(new Set<string>());
  const locale = state.locale;
  const t = getMessages(locale).run;

  const withBusy = useCallback(async (key: string, fn: () => Promise<void>) => {
    if (inFlight.current.has(key)) return false;
    inFlight.current.add(key);
    setBusyIds([...inFlight.current]);
    try {
      await fn();
      return true;
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), undefined, { tone: 'error' });
      return false;
    } finally {
      inFlight.current.delete(key);
      setBusyIds([...inFlight.current]);
    }
  }, [notify]);

  async function launch(command: RunCommandConfig, replacing?: RunProcessSnapshot) {
    if (!worktree) return;
    const target = targetOf(worktree);
    const processId = makeRunProcessId(target.worktreeId, command.id);
    if (replacing && (replacing.processId !== processId || replacing.repositoryId !== target.repositoryId)) return;
    const sharedEnv = runSharedEnvFor(state, target.repositoryId);
    const request = { target, command, ...(sharedEnv.length > 0 ? { sharedEnv } : {}), locale };
    await withBusy(replacing ? `restarting:${processId}` : processId, async () => {
      const snapshot = replacing
        ? await backend.restartRunCommand?.({ ...request, generation: replacing.generation })
        : await backend.startRunCommand?.(request);
      if (!snapshot || snapshot.processId !== processId || snapshot.repositoryId !== target.repositoryId
        || snapshot.worktreeId !== target.worktreeId || snapshot.commandId !== command.id
        || (replacing && snapshot.generation <= replacing.generation)) return;
      const current = upsertProcess(snapshot);
      if (current.generation !== snapshot.generation || !isRunProcessActive(current.status) || current.status === 'stopping') return;
      if (snapshot.status === 'running') dispatch({ type: 'runCommandStarted', target, commandId: command.id });
      if (snapshot.status === 'running' || snapshot.status === 'starting') {
        notify(replacing ? t.restartedNotice(command.label) : t.startedNotice(command.label), target.worktreeId, { tone: 'success' });
      }
    });
  }

  // Capture the rendered instances, not whatever happens to occupy these slots
  // when a confirmation, an earlier stop, or a retry finishes.
  async function stopInstances(items: RunProcessSnapshot[], key: string, notice?: (count: number) => string) {
    if (!items.length) return true;
    const send = backend.stopRunCommand;
    if (!send) return false;
    return withBusy(key, async () => {
      const results = await Promise.allSettled(items.map(async (item) => {
        const snapshot = await send.call(backend, { ...runTarget(item), locale });
        if (snapshot.processId !== item.processId || snapshot.generation !== item.generation || isRunProcessActive(snapshot.status)) {
          throw new Error(getMessages(locale).workbench.genericOperationFailed);
        }
        const current = upsertProcess(snapshot);
        if (current.generation !== item.generation) throw new Error(t.instanceReplaced);
      }));
      const count = results.filter((r) => r.status === 'fulfilled').length;
      if (notice && count) notify(notice(count), worktree?.worktreeId, { tone: 'info' });
      const failure = results.find((r) => r.status === 'rejected');
      if (failure) throw failure.reason;
    });
  }

  async function stop(process: RunProcessSnapshot) {
    await stopInstances([process], `stopping:${process.processId}`, () => t.stoppedNotice(process.label));
  }

  const active = processes.filter((p) => p.repositoryId === worktree?.repositoryId
    && p.worktreeId === worktree.worktreeId && isRunProcessActive(p.status));
  async function stopAll() {
    await stopInstances(active, 'global:stopAll', (count) => t.stoppedAllNotice(count));
  }

  function stopAllForCommand(repositoryId: string, commandId: string) {
    const items = processes.filter((p) => p.repositoryId === repositoryId && p.commandId === commandId && isRunProcessActive(p.status));
    return stopInstances(items, `stopCmd:${repositoryId}:${commandId}`);
  }

  const openLogs = useCallback(async (processId?: string) => {
    try {
      await backend.openRunLogsWindow?.(processId ? { processId } : {});
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), undefined, { tone: 'error' });
    }
  }, [backend, notify]);

  const openUrl = useCallback(async (url: string) => {
    try {
      await backend.openRunLocalUrl?.({ url, locale });
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), undefined, { tone: 'error' });
    }
  }, [backend, notify, locale]);

  async function refreshEnv() {
    await withBusy('global:refreshEnv', async () => {
      const summary = await backend.refreshUserShellEnv?.(locale);
      if (summary) notify(summary.warning ?? t.refreshEnvDone(summary.shell, summary.pathCount), undefined,
        { tone: summary.warning ? 'warning' : 'success' });
    });
  }

  function processForCommand(commandId: string) {
    if (!worktree) return undefined;
    const id = makeRunProcessId(worktree.worktreeId, commandId);
    return processes.find((item) => item.processId === id && item.repositoryId === worktree.repositoryId);
  }

  return {
    processes, busyIds, activeCountForWorktree: active.length, processForCommand,
    start: (command) => launch(command), stop, stopAll, stopAllForCommand, restart: launch,
    openLogs, openUrl, refreshEnv,
  };
}
