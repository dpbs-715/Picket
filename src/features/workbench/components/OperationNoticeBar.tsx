import { useState } from 'react';
import { useI18n } from '../../../i18n';
import { Icon, IconButton } from '../../../ui/controls';
import { MOTION_DURATION, MOTION_EASE, MotionPresence, m, useInstantMotion } from '../../../ui/motion';
import { Button } from '../../../ui/shadcn/button';
import { Popover } from '../../../ui/shadcn/popover';
import type { NoticeItem } from '../types';
import './operation-notice.css';

export function isPersistentNotice(notice: NoticeItem) {
  return notice.showModelSettings || (notice.tone !== 'success' && notice.tone !== 'info');
}

export function noticeIcon(notice: NoticeItem) {
  if (notice.tone === 'success') return 'check';
  return isPersistentNotice(notice) ? 'alert' : 'info';
}

interface NoticeActions {
  onPauseChange: (paused: boolean) => void;
  onOpenModelSettings: () => void;
  onDismiss: () => void;
}

function FooterReceipt({ notice, onPauseChange }: Pick<NoticeActions, 'onPauseChange'> & { notice: NoticeItem }) {
  const { t } = useI18n();
  const instant = useInstantMotion();
  const shortLabel = notice.shortLabel ?? (notice.tone === 'success' ? t.messageLabels.done : t.workbench.infoReceipt);
  return (
    <m.div
      className="footer-receipt"
      data-notice-tone={notice.tone}
      title={notice.text}
      aria-hidden="true"
      initial={instant ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={instant ? { duration: 0 } : { duration: MOTION_DURATION.fast, ease: MOTION_EASE }}
      onMouseEnter={() => onPauseChange(true)}
      onMouseLeave={() => onPauseChange(false)}
    >
      <Icon name={noticeIcon(notice)} className="operation-notice-icon" />
      <span className="footer-receipt-full truncate">{notice.text}</span>
      <span className="footer-receipt-short truncate">{shortLabel}</span>
    </m.div>
  );
}

function FooterNoticeSummary({ notice, onOpenModelSettings, onDismiss }: Pick<NoticeActions, 'onOpenModelSettings' | 'onDismiss'> & { notice: NoticeItem }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const tone = notice.tone ?? 'error';
  const label = notice.title ?? (tone === 'warning' ? t.workbench.warningReceipt
    : tone === 'error' ? t.workbench.errorReceipt : t.workbench.infoReceipt);
  const shortLabel = notice.shortLabel ?? (tone === 'warning' ? t.workbench.warningReceipt
    : tone === 'error' ? t.workbench.errorReceiptShort : t.workbench.infoReceipt);

  function openSettings() {
    setOpen(false);
    onOpenModelSettings();
  }

  return (
    <div className="footer-notice-summary" data-notice-tone={tone}>
      <Popover
        open={open}
        onOpenChange={setOpen}
        side="top"
        title={label}
        className="footer-notice-details"
        trigger={(
          <Button className="footer-notice-trigger" aria-label={`${t.workbench.showNoticeDetails}: ${label}`} tooltip={label}>
            <Icon name={noticeIcon(notice)} className="operation-notice-icon" />
            <span className="footer-notice-label truncate">{label}</span>
            <span className="footer-notice-short truncate">{shortLabel}</span>
            <Icon name={open ? 'down' : 'up'} className="footer-notice-chevron" />
          </Button>
        )}
      >
        <header className="footer-notice-heading" data-notice-tone={tone}>
          <Icon name={noticeIcon(notice)} className="operation-notice-icon" />
          <h2>{label}</h2>
          <IconButton icon="close" label={t.workbench.hideNoticeDetails} onClick={() => setOpen(false)} />
        </header>
        <div className="footer-notice-text scroll-area" tabIndex={0}>{notice.text}</div>
        <div className="footer-notice-actions">
          <Button className="secondary compact" onClick={onDismiss}>{t.common.dismissNotice}</Button>
        </div>
      </Popover>
      {notice.showModelSettings && (
        <Button className="footer-notice-cta" aria-label={t.workbench.openModelSettingsAction}
          tooltip={t.workbench.openModelSettingsAction} onClick={openSettings}>
          <Icon name="settings" />
          <span className="truncate">{t.workbench.openModelSettingsAction}</span>
        </Button>
      )}
    </div>
  );
}

export function OperationNoticeBar({ notice, ...actions }: NoticeActions & { notice: NoticeItem | undefined }) {
  const current = notice?.text ? notice : undefined;
  const persistent = !!current && isPersistentNotice(current);
  const error = persistent && (current.tone ?? 'error') === 'error';
  const announcement = persistent ? current.title ?? current.text.split('\n')[0] : current?.text;
  return (
    <div className="footer-notice-slot">
      <span className="footer-notice-announcement">
        <span role="status">{!error && announcement}</span>
        <span role="alert">{error && announcement}</span>
      </span>
      <MotionPresence initial={false}>
        {current && !persistent && (
          <FooterReceipt key={current.seq ?? current.text} notice={current} onPauseChange={actions.onPauseChange} />
        )}
      </MotionPresence>
      {current && persistent && (
        <FooterNoticeSummary key={current.seq ?? current.text} notice={current} {...actions} />
      )}
    </div>
  );
}
