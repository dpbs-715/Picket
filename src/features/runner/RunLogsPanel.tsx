import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isRunProcessActive, type RunLogBatchEvent, type RunLogLine, type RunProcessSnapshot } from '../../../shared/run-protocol';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/controls';
import { Badge } from '../../ui/shadcn/badge';
import { Button } from '../../ui/shadcn/button';
import { Empty, EmptyDescription, EmptyMedia, EmptyTitle } from '../../ui/shadcn/empty';
import { Spinner } from '../../ui/shadcn/spinner';
import { applyClearToBucket, applyLogBatchToBucket, mergeLoadedLogBucket, type RunLogBucket } from './runLogBuffer';

export interface RunLogsPanelProps {
  process: RunProcessSnapshot | undefined;
  loadLogs: (processId: string) => Promise<RunLogLine[]>;
  subscribeLogs: (receive: (batch: RunLogBatchEvent) => void) => () => void;
  onStop: (processId: string) => Promise<void>;
  onClear: (processId: string) => Promise<boolean>;
  onOpenUrl: (url: string) => Promise<void>;
}

type RunLogAction = 'clear' | 'stop';
const EMPTY_LINES: readonly RunLogLine[] = [];
const FOLLOW_BOTTOM_THRESHOLD_PX = 32;

export function RunLogsPanel({ process, loadLogs, subscribeLogs, onStop, onClear, onOpenUrl }: RunLogsPanelProps) {
  const { t: { run: t } } = useI18n();
  const [logsByProcess, setLogsByProcess] = useState<Record<string, RunLogBucket>>({});
  const actionLock = useRef(new Map<string, RunLogAction>());
  const [pendingActions, setPendingActions] = useState(() => new Map<string, RunLogAction>());
  const processId = process?.processId;
  const generation = process?.generation ?? 0;

  useEffect(() => {
    if (!processId) return;
    let active = true;
    setLogsByProcess((previous) => {
      const existing = previous[processId];
      if (!existing || existing.generation >= generation) return previous;
      return { ...previous, [processId]: { generation, clearedSeq: 0, lines: [] } };
    });
    void loadLogs(processId).then((lines) => {
      if (!active) return;
      setLogsByProcess((previous) => {
        const existing = previous[processId];
        if (existing && existing.generation > generation) return previous;
        return { ...previous, [processId]: mergeLoadedLogBucket(existing, generation, lines) };
      });
    }).catch(() => {});
    return () => { active = false; };
  }, [processId, generation, loadLogs]);

  useEffect(() => subscribeLogs((batch) => {
    setLogsByProcess((previous) => {
      const existing = previous[batch.processId];
      const next = applyLogBatchToBucket(existing, batch.generation ?? 0, batch.lines);
      return next && next !== existing ? { ...previous, [batch.processId]: next } : previous;
    });
  }), [subscribeLogs]);

  if (!process) {
    return (
      <Empty className="run-logs-empty">
        <EmptyMedia className="run-logs-empty-icon"><Icon name="terminal" /></EmptyMedia>
        <EmptyTitle render={<h2 />}>{t.logsEmptyTitle}</EmptyTitle>
        <EmptyDescription>{t.logsEmptyDescription}</EmptyDescription>
      </Empty>
    );
  }

  const bucket = logsByProcess[process.processId];
  const activeBucket = bucket?.generation === generation ? bucket : undefined;
  const lines = activeBucket?.lines ?? EMPTY_LINES;
  const isActive = isRunProcessActive(process.status);
  const pendingAction = pendingActions.get(process.processId);
  const statusText = {
    starting: t.statusStarting,
    running: t.statusRunning,
    stopping: t.statusStopping,
    failed: t.statusFailed(process.exitCode),
    exited: t.statusExited(process.exitCode),
  }[process.status];
  const location = process.cwd === '.' ? process.repositoryName : `${process.repositoryName} / ${process.cwd}`;

  async function runAction(action: RunLogAction) {
    if (!processId || !process || actionLock.current.has(processId)) return;
    if (action === 'stop' ? !isActive || process.status === 'stopping' : !lines.length) return;
    actionLock.current.set(processId, action);
    setPendingActions(new Map(actionLock.current));
    try {
      if (action === 'stop') {
        await onStop(processId);
      } else {
        const watermark = lines.at(-1)?.seq ?? 0;
        if (await onClear(processId)) {
          setLogsByProcess((previous) => ({
            ...previous,
            [processId]: applyClearToBucket(previous[processId], generation, watermark),
          }));
        }
      }
    } catch {
      // A failed command must not change the displayed process state or erase output.
    } finally {
      actionLock.current.delete(processId);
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
      <RunLogsOutput key={process.processId} lines={lines} />
    </section>
  );
}

function RunLogsOutput({ lines }: { lines: readonly RunLogLine[] }) {
  const { t: { run: t } } = useI18n();
  const [following, setFollowing] = useState(true);
  const viewportRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (viewport && following) viewport.scrollTop = viewport.scrollHeight;
  }, [following, lines]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !following) return;
    const observer = new ResizeObserver(() => { viewport.scrollTop = viewport.scrollHeight; });
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [following]);

  return (
    <>
      <div
        ref={viewportRef}
        className="run-logs-viewport"
        role="log"
        aria-label={t.logsWindowTitle}
        aria-live="off"
        tabIndex={0}
        onScroll={({ currentTarget: viewport }) => {
          const distanceFromBottom = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight;
          setFollowing(distanceFromBottom <= FOLLOW_BOTTOM_THRESHOLD_PX);
        }}
      >
        {lines.length === 0 ? (
          <EmptyDescription className="run-logs-no-output">{t.logsNoOutputYet}</EmptyDescription>
        ) : lines.map((line) => (
          <div key={line.seq} className={`run-logs-line stream-${line.stream}`}>
            {line.text || '\u00a0'}
          </div>
        ))}
      </div>
      <footer className="run-logs-footer">
        <span>{t.logsLineCount(lines.length)}</span>
        {lines.length > 0 && (following ? (
          <span className="run-logs-follow-state"><Icon name="check" />{t.logsFollowingLatest}</span>
        ) : (
          <Button
            className="run-logs-follow-button"
            onClick={() => {
              viewportRef.current?.focus({ preventScroll: true });
              setFollowing(true);
            }}
          >
            <Icon name="down" />{t.logsFollowBottom}
          </Button>
        ))}
      </footer>
    </>
  );
}
