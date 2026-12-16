import { useRef, useState } from 'react';
import { isRunProcessActive, type RunLogLine, type RunProcessSnapshot } from '../../../shared/run-protocol';
import type { RunProcessTarget } from '../../../shared/run-process-protocol';
import { useI18n } from '../../i18n';
import { Icon, IconButton } from '../../ui/controls';
import { SearchInput } from '../../ui/searchInput';
import { Alert } from '../../ui/shadcn/alert';
import { Badge } from '../../ui/shadcn/badge';
import { Button } from '../../ui/shadcn/button';
import { Empty, EmptyDescription, EmptyMedia, EmptyTitle } from '../../ui/shadcn/empty';
import { Spinner } from '../../ui/shadcn/spinner';
import { RunLogsOutput } from './RunLogsOutput';
import { useRunLogBuckets, type LogDeliveryNotice, type SubscribeRunLogs } from './useRunLogBuckets';

export interface RunLogsPanelProps {
  process: RunProcessSnapshot | undefined;
  loadLogs: (target: RunProcessTarget) => Promise<RunLogLine[]>;
  subscribeLogs: SubscribeRunLogs;
  onStop: (target: RunProcessTarget) => Promise<void>;
  onClear: (target: RunProcessTarget) => Promise<boolean>;
  onOpenUrl: (url: string) => Promise<void>;
}

type RunLogAction = 'clear' | 'stop' | { url: string };
const EMPTY_LINES: readonly RunLogLine[] = [];

export function RunLogsPanel({ process, loadLogs, subscribeLogs, onStop, onClear, onOpenUrl }: RunLogsPanelProps) {
  const { t: { run: t } } = useI18n();
  const actionLock = useRef(new Map<string, RunLogAction>());
  const [pendingActions, setPendingActions] = useState(() => new Map<string, RunLogAction>());
  const processId = process?.processId;
  const generation = process?.generation ?? 0;
  const { bucket, notice, lastReceivedSeq, clearThrough } = useRunLogBuckets(processId, generation, loadLogs, subscribeLogs);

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
  const urlLock = `url:${instance}`;

  async function runAction(action: RunLogAction) {
    const lock = typeof action === 'string' ? instance : urlLock;
    if (!processId || !process || actionLock.current.has(lock)) return;
    if (action === 'stop' && (!isActive || process.status === 'stopping')) return;
    if (action === 'clear' && !lines.length) return;
    actionLock.current.set(lock, action);
    setPendingActions(new Map(actionLock.current));
    try {
      if (action === 'stop') {
        await onStop({ processId, generation });
      } else if (action === 'clear') {
        const watermark = lastReceivedSeq(processId, generation);
        const cleared = await onClear({ processId, generation });
        if (!cleared) throw new Error(t.logsClearFailed);
        clearThrough(processId, generation, watermark);
      } else {
        await onOpenUrl(action.url);
      }
    } finally {
      actionLock.current.delete(lock);
      setPendingActions(new Map(actionLock.current));
    }
  }

  // Keep the command locks across tab switches, but scope search and feedback to the displayed instance.
  const pendingLink = pendingActions.get(urlLock);
  return (
    <RunLogReader key={instance} process={process} lines={lines} notice={notice} pendingAction={pendingActions.get(instance)}
      openingUrl={typeof pendingLink === 'object' ? pendingLink.url : undefined} onAction={runAction} />
  );
}

function bindLogSearch(input: HTMLInputElement | null) {
  if (!input) return;
  const focusSearch = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey
      || !(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'f') return;
    event.preventDefault();
    input.focus({ preventScroll: true });
    input.select();
  };
  window.addEventListener('keydown', focusSearch);
  return () => window.removeEventListener('keydown', focusSearch);
}

function RunLogReader({ process, lines, notice, pendingAction, openingUrl, onAction }: {
  process: RunProcessSnapshot;
  lines: readonly RunLogLine[];
  notice?: LogDeliveryNotice;
  pendingAction?: RunLogAction;
  openingUrl?: string;
  onAction(action: RunLogAction): Promise<void>;
}) {
  const { t: { run: t, common, workbench } } = useI18n();
  const [query, setQuery] = useState('');
  const [error, setError] = useState<string>();
  const statusText = {
    starting: t.statusStarting,
    running: t.statusRunning,
    stopping: t.statusStopping,
    failed: t.statusFailed(process.exitCode),
    exited: t.statusExited(process.exitCode),
  }[process.status];
  const location = process.cwd === '.' ? process.repositoryName : `${process.repositoryName} / ${process.cwd}`;

  async function perform(action: RunLogAction) {
    setError(undefined);
    try {
      await onAction(action);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
      setError(message || workbench.genericOperationFailed);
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
          <SearchInput className="run-logs-filter" label={t.logsFilter} clearLabel={t.filterClearAction}
            value={query} onValueChange={setQuery} inputRef={bindLogSearch} spellCheck={false} />
          <Button
            className="run-logs-btn"
            disabled={!!pendingAction || lines.length === 0}
            aria-busy={pendingAction === 'clear' || undefined}
            onClick={() => void perform('clear')}
          >
            {pendingAction === 'clear' ? <Spinner /> : <Icon name="trash" />}
            {t.logsClearButton}
          </Button>
          {isRunProcessActive(process.status) && (
            <Button
              className="run-logs-btn is-danger"
              disabled={!!pendingAction || process.status === 'stopping'}
              aria-busy={pendingAction === 'stop' || undefined}
              onClick={() => void perform('stop')}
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
                  disabled={openingUrl !== undefined}
                  aria-busy={openingUrl === url || undefined}
                  onClick={() => void perform({ url })}
                >
                  <span className="truncate">{url.replace(/^https?:\/\//, '')}</span>
                  {openingUrl === url ? <Spinner /> : <Icon name="external" />}
                </Button>
              ))}
            </div>
          )}
        </div>
      </div>
      {error && (
        <Alert className="run-logs-error">
          <span>{error}</span>
          <IconButton icon="close" label={common.dismissNotice} onClick={() => setError(undefined)} />
        </Alert>
      )}
      {notice && (
        <Alert className="run-logs-delivery" role="status">
          <span>{t.logsDelivery[notice.issue]}</span>
          <Button className="run-logs-btn" disabled={notice.retrying} aria-busy={notice.retrying || undefined} onClick={notice.retry}>
            {notice.retrying && <Spinner />}{t.logsRetry}
          </Button>
        </Alert>
      )}
      <RunLogsOutput lines={lines} query={query} issue={notice?.issue} />
    </section>
  );
}
