import { isRunProcessActive, type RunProcessSnapshot } from '../../../shared/run-protocol';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/controls';
import { Badge } from '../../ui/shadcn/badge';
import { Button } from '../../ui/shadcn/button';
import { formatLocalPortChip } from './runIcon';

interface Props {
  process: RunProcessSnapshot;
  stopping: boolean;
  onOpenLogs(processId: string): void;
  onOpenUrl(url: string): void;
}

export function RunServiceTelemetry({ process, stopping, onOpenLogs, onOpenUrl }: Props) {
  const { t } = useI18n();
  const active = isRunProcessActive(process.status);
  const urls = active ? process.detectedUrls.slice(0, 2) : [];
  const preview = process.lastLogLine || process.errorMessage || (active ? t.run.logsNoOutputYet : t.run.logsViewPreviousHint);

  return (
    <div className={`run-telemetry-strip ${process.status === 'failed' ? 'is-error' : ''}`}>
      <div className="run-telemetry-output mono truncate">
        {process.status === 'starting' && !stopping && <Badge className="run-inline-status">{t.run.statusStarting}</Badge>}
        {stopping && <Badge className="run-inline-status">{t.run.statusStopping}</Badge>}
        {process.status === 'failed' && <Badge className="run-inline-status is-failed">{t.run.statusFailed(process.exitCode)}</Badge>}
        {process.status === 'exited' && <Badge className="run-inline-status is-exited">{t.run.statusExited(process.exitCode)}</Badge>}
        <span className="truncate" title={preview}>{preview}</span>
      </div>
      <div className="run-telemetry-actions">
        {urls.map((url) => (
          <Button key={url} className="run-port-chip mono" tooltip={t.run.logsOpenUrlTitle(url)} onClick={() => onOpenUrl(url)}>
            <span>{formatLocalPortChip(url)}</span>
            <Icon name="external" />
          </Button>
        ))}
        <Button className="run-log-pill" aria-label={t.run.logsAction} tooltip={t.run.openLogsHint}
          onClick={() => onOpenLogs(process.processId)}>
          <Icon name="terminal" />
          <span>{t.run.logsAction}</span>
        </Button>
      </div>
    </div>
  );
}
