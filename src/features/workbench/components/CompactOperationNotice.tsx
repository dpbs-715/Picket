import { useI18n } from '../../../i18n';
import { Icon, IconButton, RotatingChevron } from '../../../ui/controls';
import { Button } from '../../../ui/shadcn/button';
import type { NoticeItem } from '../types';
import { isPersistentNotice, noticeIcon } from './OperationNoticeBar';

export function CompactNoticeStatus({
  notice,
  detailsId,
  expanded,
  onToggle,
  onPauseChange,
  onOpenModelSettings,
}: {
  notice: NoticeItem;
  detailsId: string;
  expanded: boolean;
  onToggle: () => void;
  onPauseChange?: (paused: boolean) => void;
  onOpenModelSettings: () => void;
}) {
  const { t } = useI18n();
  const persistent = isPersistentNotice(notice);
  const content = (
    <>
      <Icon name={noticeIcon(notice)} className="operation-notice-icon" />
      <span className="truncate" role={persistent ? 'alert' : 'status'}>{notice.title ?? notice.text}</span>
    </>
  );

  return (
    <div
      className={`compact-notice-status operation-notice-${notice.tone ?? 'error'}`}
      onMouseEnter={() => onPauseChange?.(true)}
      onMouseLeave={() => onPauseChange?.(false)}
    >
      {persistent ? (
        <Button
          className="compact-notice-trigger"
          aria-expanded={expanded}
          aria-controls={expanded ? detailsId : undefined}
          tooltip={expanded ? t.workbench.hideNoticeDetails : t.workbench.showNoticeDetails}
          onClick={onToggle}
        >
          {content}
          <RotatingChevron open={expanded} direction="down-up" className="compact-chevron" />
        </Button>
      ) : (
        <div className="compact-notice-summary" title={notice.text}>{content}</div>
      )}
      {notice.showModelSettings && (
        <Button className="operation-notice-action" onClick={onOpenModelSettings}
          aria-label={t.workbench.openModelSettingsAction} tooltip={t.workbench.openModelSettingsAction}>
          <Icon name="settings" />
          <span>{t.workbench.openModelSettingsAction}</span>
        </Button>
      )}
    </div>
  );
}

export function CompactNoticeDetails({ id, notice, onDismiss }: { id: string; notice: NoticeItem; onDismiss: () => void }) {
  const { t } = useI18n();
  return (
    <div id={id} className="compact-drawer compact-notice-details" role="region" aria-label={t.workbench.showNoticeDetails}>
      <div className="compact-notice-details-body" tabIndex={0}>{notice.text}</div>
      <IconButton icon="close" label={t.common.dismissNotice} onClick={onDismiss} />
    </div>
  );
}
