import { useRef, useState } from 'react';
import type { CleanupReport, CleanupSelection } from '../../../shared/generated';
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

export function CleanupSection({ service }: { service: LocalCleanupService }) {
  const { t } = useI18n();
  const copy = t.settings.cleanup;
  const trigger = useRef<HTMLButtonElement>(null);
  const [preview, setPreview] = useState<CleanupSelection>();
  const [selection, setSelection] = useState(empty);
  const [confirm, setConfirm] = useState<CleanupSelection>();
  const [scanning, setScanning] = useState(false);
  const [report, setReport] = useState<CleanupReport>();
  const [error, setError] = useState<'scanFailed' | 'unknown'>();
  const selected = (selection.temporary?.count ?? 0) + (selection.history?.count ?? 0);
  const nothingToClear = preview?.temporary?.count === 0 && preview.history?.count === 0;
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
        <div className="cleanup-list" role="group" aria-label={copy.title} aria-busy={scanning}>
          {(['temporary', 'history'] as const).map((kind) => {
            const group = preview[kind];
            const disabled = scanning || !!confirm || !group?.count;
            return (
              <FieldLabel key={kind} className="cleanup-row" data-disabled={disabled || undefined}>
                <Checkbox checked={!!selection[kind]} disabled={disabled}
                  aria-label={copy[kind]} aria-describedby={`cleanup-${kind}-count`} data-cleanup-kind={kind}
                  onCheckedChange={(checked) => setSelection((previous) => ({ ...previous, [kind]: checked ? group : null }))} />
                <span>{copy[kind]}</span>
                <Badge className="cleanup-count" id={`cleanup-${kind}-count`}>{group?.count ?? copy.unavailable}</Badge>
              </FieldLabel>
            );
          })}
        </div>
        <div className="cleanup-footer">
          <span aria-live="polite">{nothingToClear ? copy.empty : copy.selected(selected)}</span>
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
