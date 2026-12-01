import { useIsPresent } from 'motion/react';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useI18n } from '../../../i18n';
import { Icon, IconButton } from '../../../ui/controls';
import { MOTION_DURATION, MOTION_EASE, MotionPresence, m, useInstantMotion } from '../../../ui/motion';
import type { NoticeItem } from '../types';

export function isPersistentNotice(notice: NoticeItem) {
  return notice.tone !== 'success' && notice.tone !== 'info';
}

export function noticeIcon(notice: NoticeItem) {
  if (notice.tone === 'success') return 'check';
  return isPersistentNotice(notice) ? 'alert' : 'help';
}

interface NoticeActions {
  onPauseChange: (paused: boolean) => void;
  onOpenModelSettings: () => void;
  onDismiss: () => void;
}

function NoticeCard({ notice, ...actions }: NoticeActions & { notice: NoticeItem }) {
  const { t } = useI18n();
  const instant = useInstantMotion();
  const isPresent = useIsPresent();
  const bodyId = useId();
  const textRef = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const persistent = isPersistentNotice(notice);
  const tone = notice.tone ?? 'error';

  useLayoutEffect(() => {
    const text = textRef.current;
    if (!text || !persistent || expanded) return;
    const measure = () => setHasMore(text.scrollHeight > text.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(text);
    return () => observer.disconnect();
  }, [expanded, notice.text, persistent]);

  return (
    <m.div
      className={`operation-notice operation-notice-${tone}`}
      data-notice-tone={tone}
      inert={!isPresent}
      initial={instant ? false : { opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      exit={instant ? undefined : { opacity: 0 }}
      transition={instant ? { duration: 0 } : { duration: MOTION_DURATION.fast, ease: MOTION_EASE }}
      onMouseEnter={() => actions.onPauseChange(true)}
      onMouseLeave={() => actions.onPauseChange(false)}
    >
      <Icon name={noticeIcon(notice)} className="operation-notice-icon" />
      <div className="operation-notice-copy">
        <div role={persistent ? 'alert' : 'status'}>
          {notice.title && <div className="operation-notice-title">{notice.title}</div>}
          <div
            ref={textRef}
            id={bodyId}
            className={`operation-notice-text ${expanded ? 'is-expanded' : ''}`}
            title={persistent ? undefined : notice.text}
            tabIndex={expanded ? 0 : undefined}
          >
            {notice.text}
          </div>
        </div>
        {(hasMore || notice.showModelSettings) && (
          <div className="operation-notice-actions">
            {hasMore && (
              <button
                type="button"
                className="operation-notice-action"
                aria-expanded={expanded}
                aria-controls={bodyId}
                onClick={() => setExpanded((open) => !open)}
              >
                {expanded ? t.workbench.hideNoticeDetails : t.workbench.showNoticeDetails}
              </button>
            )}
            {notice.showModelSettings && (
              <button type="button" className="operation-notice-action" onClick={actions.onOpenModelSettings}>
                {t.workbench.openModelSettingsAction}
              </button>
            )}
          </div>
        )}
      </div>
      {persistent && <IconButton icon="close" label={t.common.dismissNotice} onClick={actions.onDismiss} />}
    </m.div>
  );
}

export function OperationNoticeBar({
  viewKey,
  notice,
  placement = 'floating',
  ...actions
}: NoticeActions & {
  viewKey: string;
  notice: NoticeItem | undefined;
  placement?: 'floating' | 'in-flow';
}) {
  return (
    <div className={`operation-notice-layer is-${placement}`}>
      <MotionPresence key={viewKey} initial={false}>
        {notice?.text && <NoticeCard key={`${notice.seq ?? 0}:${notice.text}`} notice={notice} {...actions} />}
      </MotionPresence>
    </div>
  );
}
