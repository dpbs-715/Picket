import { useRef, useState } from 'react';
import { isRunProcessActive, type RunLogLine, type RunProcessSnapshot } from '../../../shared/run-protocol';
import type { RunProcessTarget } from '../../../shared/run-process-protocol';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/controls';
import { Badge } from '../../ui/shadcn/badge';
import { Button } from '../../ui/shadcn/button';
import { Empty, EmptyDescription, EmptyMedia, EmptyTitle } from '../../ui/shadcn/empty';
import { Spinner } from '../../ui/shadcn/spinner';
import { RunLogsOutput } from './RunLogsOutput';
import { useRunLogBuckets, type SubscribeRunLogs } from './useRunLogBuckets';

export interface RunLogsPanelProps {
  process: RunProcessSnapshot | undefined;
  loadLogs: (target: RunProcessTarget) => Promise<RunLogLine[]>;
  subscribeLogs: SubscribeRunLogs;
  onStop: (target: RunProcessTarget) => Promise<void>;
  onClear: (target: RunProcessTarget) => Promise<boolean>;
  onOpenUrl: (url: string) => Promise<void>;
}

type RunLogAction = 'clear' | 'stop';
const EMPTY_LINES: readonly RunLogLine[] = [];

export function RunLogsPanel({ process, loadLogs, subscribeLogs, onStop, onClear, onOpenUrl }: RunLogsPanelProps) {
  const { t: { run: t } } = useI18n();
  const actionLock = useRef(new Map<string, RunLogAction>());
  const [pendingActions, setPendingActions] = useState(() => new Map<string, RunLogAction>());
  const processId = process?.processId;
  const generation = process?.generation ?? 0;
  const { bucket, lastReceivedSeq, clearThrough } = useRunLogBuckets(processId, generation, loadLogs, subscribeLogs);

  if (!process) {
    return (
      <Empty className="run-logs-empty">
        <EmptyMedia className="run-logs-empty-icon"><Icon name="terminal" /></EmptyMedia>
        <EmptyTitle render={<h2 />}>{t.logsEmptyTitle}</EmptyTitle>
        <EmptyDescription>{t.logsEmptyDescription}</EmptyDescription>
      </Empty>
    );
  }

  const isActive = isRunProcessActive(process.status);
  const lines = !isActive && process.logLineCount === 0 ? EMPTY_LINES : bucket?.lines ?? EMPTY_LINES;
  const instance = `${generation}:${process.processId}`;
  const pendingAction = pendingActions.get(instance);
  const statusText = {
    starting: t.statusStarting,
    running: t.statusRunning,
    stopping: t.statusStopping,
    failed: t.statusFailed(process.exitCode),
    exited: t.statusExited(process.exitCode),
  }[process.status];
  const location = process.cwd === '.' ? process.repositoryName : `${process.repositoryName} / ${process.cwd}`;

  async function runAction(action: RunLogAction) {
    if (!processId || !process || actionLock.current.has(instance)) return;
    if (action === 'stop' ? !isActive || process.status === 'stopping' : !lines.length) return;
    actionLock.current.set(instance, action);
    setPendingActions(new Map(actionLock.current));
    try {
      if (action === 'stop') {
        await onStop({ processId, generation });
      } else {
        const watermark = lastReceivedSeq(processId, generation);
        if (await onClear({ processId, generation })) {
          clearThrough(processId, generation, watermark);
        }
      }
    } catch {
      // A failed command must not change the displayed process state or erase output.
    } finally {
      actionLock.current.delete(instance);
      setPendingActions(new Map(actionLock.current));
    }
  }

  return (
    <section className="run-logs-panel">
      <div className="run-logs-toolbar">
        <div className="run-logs-command" title={process.command}>
          <span className="run-logs-prompt" aria-hidden="true">$</span>{' '}
          <code className="truncate">{process.command}</code>
        </div>
        <div className="run-logs-actions">
          <Button
            className="run-logs-btn"
            disabled={!!pendingAction || lines.length === 0}
            aria-busy={pendingAction === 'clear' || undefined}
            onClick={() => void runAction('clear')}
          >
            {pendingAction === 'clear' ? <Spinner /> : <Icon name="trash" />}
            {t.logsClearButton}
          </Button>
          {isActive && (
            <Button
              className="run-logs-btn is-danger"
              disabled={!!pendingAction || process.status === 'stopping'}
              aria-busy={pendingAction === 'stop' || undefined}
              onClick={() => void runAction('stop')}
            >
              {pendingAction === 'stop' ? <Spinner /> : <Icon name="square" />}
              {t.stopAction}
            </Button>
          )}
        </div>
        <div className="run-logs-submeta">
          <Badge className={`run-logs-status is-${process.status}`}>
            <span className={`run-logs-dot is-${process.status}`} aria-hidden="true" />
            {statusText}
          </Badge>
          <span className="run-logs-location" title={location}>
            <Icon name="folder" />
            <span className="truncate">{location}</span>
          </span>
          {process.detectedUrls.length > 0 && (
            <div className="run-logs-urls">
              {process.detectedUrls.map((url) => (
                <Button
                  key={url}
                  className="run-logs-url-chip"
                  tooltip={t.logsOpenUrlTitle(url)}
                  aria-label={t.logsOpenUrlTitle(url)}
                  onClick={() => void onOpenUrl(url).catch(() => {})}
                >
                  <span className="truncate">{url.replace(/^https?:\/\//, '')}</span>
                  <Icon name="arrowUpRight" />
                </Button>
              ))}
            </div>
          )}
        </div>
      </div>
      <RunLogsOutput key={instance} lines={lines} />
    </section>
  );
}
