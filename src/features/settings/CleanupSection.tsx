import { useRef, useState } from 'react';
import type { BuildDirectorySize, CleanupPreview, CleanupReport, CleanupSelection } from '../../../shared/generated';
import { useI18n } from '../../i18n';
import { HelpTip, Icon } from '../../ui/controls';
import { Alert } from '../../ui/shadcn/alert';
import { Badge } from '../../ui/shadcn/badge';
import { Button } from '../../ui/shadcn/button';
import { Checkbox } from '../../ui/shadcn/checkbox';
import { FieldLabel } from '../../ui/shadcn/field';
import { Spinner } from '../../ui/shadcn/spinner';
import type { LocalCleanupService } from '../workbench/services';
import { SettingsConfirmation } from './SettingsConfirmation';
import { useRevealSettingsResult } from './useRevealSettingsResult';
import './cleanup.css';

const empty: CleanupSelection = { temporary: null, history: null };
const categories = ['temporary', 'history'] as const;
const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];

function formatSize(bytes: number | null, unavailable: string) {
  if (bytes === null) return unavailable;
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024;
    unit++;
  }
  return `${Number(bytes.toFixed(1))} ${units[unit]}`;
}

function selectedBytes(preview: CleanupPreview, selection: CleanupSelection) {
  let total = 0;
  for (const kind of categories) {
    if (!selection[kind]) continue;
    const bytes = preview[kind]?.bytes;
    if (bytes == null) return null;
    total += bytes;
  }
  return total;
}

function BuildSizes({ builds }: { builds: BuildDirectorySize[] }) {
  const { t } = useI18n();
  const copy = t.settings.cleanup;
  return (
    <div className="cleanup-builds">
      <h3>{copy.builds}</h3>
      <dl>{builds.map(({ directory, bytes }) => (
        <div key={directory}>
          <dt className="mono">src-tauri/{directory}</dt>
          <dd>{formatSize(bytes, copy.unavailable)}</dd>
        </div>
      ))}</dl>
    </div>
  );
}

export function CleanupSection({ service }: { service: LocalCleanupService }) {
  const { t } = useI18n();
  const copy = t.settings.cleanup;
  const trigger = useRef<HTMLButtonElement>(null);
  const [preview, setPreview] = useState<CleanupPreview>();
  const [selection, setSelection] = useState(empty);
  const [confirm, setConfirm] = useState<CleanupSelection>();
  const [scanning, setScanning] = useState(false);
  const [report, setReport] = useState<CleanupReport>();
  const [error, setError] = useState<'scanFailed' | 'unknown'>();
  const selected = (selection.temporary?.count ?? 0) + (selection.history?.count ?? 0);
  const nothingToClear = preview?.temporary?.group.count === 0 && preview.history?.group.count === 0;
  const total = preview && selected ? selectedBytes(preview, selection) : null;
  const { section, revealNext } = useRevealSettingsResult<HTMLElement>(scanning || confirm ? null : error ?? report ?? preview);

  async function scan() {
    setScanning(true);
    setSelection(empty);
    setError(undefined);
    try {
      setPreview(await service.preview());
    } catch {
      setPreview(undefined);
      setError('scanFailed');
    } finally {
      setScanning(false);
    }
  }

  async function clean(request: CleanupSelection) {
    revealNext();
    setReport(undefined);
    try {
      setReport(await service.clean(request));
      await scan();
    } catch {
      // A lost IPC reply doesn't establish that nothing was deleted.
      setPreview(undefined);
      setSelection(empty);
      setError('unknown');
    }
  }

  return (
    <section ref={section} className="settings-tab-section cleanup-section" data-cache-cleanup>
      <div className="section-heading">
        <div className="row">
          <h2>{copy.title}</h2>
          <HelpTip label={copy.title} text={copy.help} />
        </div>
        <Button className="secondary compact" disabled={scanning || !!confirm} onClick={() => {
          revealNext();
          setReport(undefined);
          void scan();
        }}>
          {scanning ? <Spinner icon="refresh" /> : preview && <Icon name="refresh" />}
          {preview ? copy.refresh : copy.scan}
        </Button>
      </div>
      {preview && <>
        {preview.builds.length > 0 && <BuildSizes builds={preview.builds} />}
        <div className="cleanup-list" role="group" aria-label={copy.title} aria-busy={scanning}>
          {categories.map((kind) => {
            const estimate = preview[kind];
            const group = estimate?.group;
            const disabled = scanning || !!confirm || !group?.count;
            return (
              <FieldLabel key={kind} className="cleanup-row" data-disabled={disabled || undefined}>
                <Checkbox checked={!!selection[kind]} disabled={disabled}
                  aria-label={copy[kind]} aria-describedby={`cleanup-${kind}-count`} data-cleanup-kind={kind}
                  onCheckedChange={(checked) => setSelection((previous) => ({ ...previous, [kind]: checked && group ? group : null }))} />
                <span>{copy[kind]}</span>
                <span className="cleanup-details" id={`cleanup-${kind}-count`}>
                  {estimate && formatSize(estimate.bytes, copy.unavailable)}
                  <Badge className="cleanup-count">{group?.count ?? copy.unavailable}</Badge>
                </span>
              </FieldLabel>
            );
          })}
        </div>
        <div className="cleanup-footer">
          <span aria-live="polite">
            {nothingToClear ? copy.empty : copy.selected(selected)}
            {selected > 0 && ` · ${total === null ? copy.unavailable : copy.estimate(formatSize(total, copy.unavailable))}`}
          </span>
          <Button ref={trigger} className={`compact ${selected ? 'primary' : 'secondary'}`} disabled={scanning || !selected}
            onClick={() => setConfirm(selection)}><Icon name="trash" />{copy.review}</Button>
        </div>
      </>}
      {confirm && <SettingsConfirmation
        kind="local-cleanup" returnFocus={trigger}
        action={confirm.history && confirm.temporary ? copy.deleteBoth : confirm.history ? copy.deleteHistory : copy.clear}
        description={copy.confirm(confirm.temporary?.count ?? 0, confirm.history?.count ?? 0)}
        onClose={() => setConfirm(undefined)} onConfirm={() => clean(confirm)}
      />}
      {!confirm && report && <Alert render={<p />} className={`form-result ${report.failed || report.skipped ? 'warning' : 'success'}`} role="status">
        {copy.result(report.temporaryRemoved, report.removedRunIds.length, report.skipped)}
        {report.failed ? ` ${copy.partial}` : report.skipped ? ` ${copy.skipped}` : ''}
      </Alert>}
      {!confirm && error && <Alert render={<p />} className="form-result danger">{copy[error]}</Alert>}
    </section>
  );
}
