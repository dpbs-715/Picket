import type { UpdateStateSnapshot } from '../../../shared/update-protocol';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/controls';
import { Alert } from '../../ui/shadcn/alert';
import { Badge } from '../../ui/shadcn/badge';
import { Button } from '../../ui/shadcn/button';
import { Spinner } from '../../ui/shadcn/spinner';
import { Progress } from '../../ui/shadcn/progress';
import { MOTION_DURATION, MOTION_EASE, m, useInstantMotion } from '../../ui/motion';
import { useRevealSettingsResult } from './useRevealSettingsResult';

function formatMegabytes(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

interface UpdatesSectionProps {
  updateState: UpdateStateSnapshot;
  gitBusyForUpdate?: boolean;
  onCheckUpdate?(): void;
  onInstallUpdate?(version: string): void;
  onCancelUpdate?(): void;
  onOpenReleasePage?(): void;
}

export function UpdatesSection({
  updateState,
  gitBusyForUpdate,
  onCheckUpdate,
  onInstallUpdate,
  onCancelUpdate,
  onOpenReleasePage,
}: UpdatesSectionProps) {
  const { t } = useI18n();
  const instantMotion = useInstantMotion();
  const { section, revealNext } = useRevealSettingsResult<HTMLDivElement>(updateState.phase === 'checking' ? null : updateState);
  const currentVersion = t.settings.updates.currentVersion(updateState.currentVersion);
  const downloaded = updateState.downloadedBytes ?? 0;
  const total = updateState.totalBytes ?? 0;
  const downloadPercent = total > 0 ? Math.min(100, Math.round((downloaded / total) * 100)) : null;
  const downloadText = downloadPercent !== null
    ? t.settings.updates.downloading(downloadPercent, formatMegabytes(downloaded), formatMegabytes(total))
    : downloaded > 0
      ? t.settings.updates.downloadingUnknown(formatMegabytes(downloaded))
      : t.settings.updates.preparingDownload;

  function checkForUpdates() {
    revealNext();
    onCheckUpdate?.();
  }

  return (
    <div ref={section} id="settings-updates-section" className="settings-updates-block" data-update-phase={updateState.phase}>
      <div className="settings-row-item settings-update-row">
        <div className="row min-width-zero">
          <span className="settings-row-label">{t.settings.updates.heading}</span>
          <Badge className="model-count mono truncate" title={currentVersion}>{currentVersion}</Badge>
          {updateState.phase === 'upToDate' && (
            <span className="settings-uptodate-inline" role="status">
              <Icon name="check" className="success" />
              <span>{t.settings.updates.upToDate}</span>
            </span>
          )}
        </div>
        {onCheckUpdate && (
          <Button
            className="secondary compact"
            disabled={
              updateState.phase === 'checking'
              || updateState.phase === 'downloading'
              || updateState.phase === 'installing'
            }
            onClick={checkForUpdates}
          >
            {updateState.phase === 'checking' && <Spinner icon="refresh" />}
            {updateState.phase === 'checking' ? t.settings.updates.checking : t.settings.updates.checkButton}
          </Button>
        )}
      </div>

      {updateState.phase !== 'idle'
        && updateState.phase !== 'checking'
        && updateState.phase !== 'upToDate' && (
        <m.div
          key={`update-card:${updateState.phase}:${updateState.availableVersion ?? ''}`}
          initial={instantMotion ? false : { opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE }}
        >
          {updateState.phase === 'available' && updateState.availableVersion && (
            <div className="update-card" role="region" aria-label={t.settings.updates.availableTitle(updateState.availableVersion)}>
              <div className="row update-card-title">
                <strong>{t.settings.updates.availableTitle(updateState.availableVersion)}</strong>
              </div>
              {updateState.releaseNotes && (
                <p className="muted update-notes">{updateState.releaseNotes}</p>
              )}
              {updateState.installBlocker !== 'none' && (
                <p className="help muted">
                  {t.settings.updates.blockers[updateState.installBlocker]}
                </p>
              )}
              {updateState.installBlocker === 'none' && gitBusyForUpdate && (
                <p className="help warning">{t.settings.updates.gitBusyNote}</p>
              )}
              {updateState.error && (
                <Alert render={<p />} className="help danger">{updateState.error}</Alert>
              )}
              <div className="row update-actions">
                {updateState.canInstall && onInstallUpdate && (
                  <Button
                    className="primary compact"
                    disabled={gitBusyForUpdate}
                    onClick={() => onInstallUpdate?.(updateState.availableVersion!)}
                  >
                    {t.settings.updates.updateAndRestart}
                  </Button>
                )}
                {onOpenReleasePage && (
                  <Button className="secondary compact" onClick={onOpenReleasePage}>
                    {t.settings.updates.downloadFromGithub}
                  </Button>
                )}
              </div>
            </div>
          )}

          {updateState.phase === 'downloading' && (
            <div className="update-card" role="status">
              <div className="row update-progress-row">
                <span className="row">
                  {downloadPercent === null && <Spinner icon="refresh" />}
                  {downloadText}
                </span>
                {onCancelUpdate && (
                  <Button className="secondary compact" onClick={onCancelUpdate}>
                    {t.common.cancel}
                  </Button>
                )}
              </div>
              {downloadPercent !== null && (
                <Progress value={downloadPercent} aria-label={t.settings.updates.downloadProgressLabel}
                  aria-valuetext={downloadText} />
              )}
            </div>
          )}

          {updateState.phase === 'installing' && (
            <div className="update-card update-card-installing" role="status">
              <Spinner icon="refresh" />
              <span>{t.settings.updates.installing}</span>
            </div>
          )}

          {updateState.phase === 'error' && (
            <Alert className="update-card update-card-error">
              {updateState.error && <p className="help danger">{updateState.error}</p>}
              <div className="row update-actions">
                {onCheckUpdate && (
                  <Button className="secondary compact" onClick={checkForUpdates}>
                    {t.settings.updates.retry}
                  </Button>
                )}
                {onOpenReleasePage && (
                  <Button className="secondary compact" onClick={onOpenReleasePage}>
                    {t.settings.updates.downloadFromGithub}
                  </Button>
                )}
              </div>
            </Alert>
          )}
        </m.div>
      )}
    </div>
  );
}
