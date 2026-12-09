import type { KeyboardEvent, PointerEvent, ReactNode } from 'react';
import type { MessageTone } from '../../../../shared/message-user-protocol';
import { useI18n } from '../../../i18n';
import { Icon, type IconName } from '../../../ui/controls';
import { MOTION_DURATION, MOTION_EASE, m, useInstantMotion } from '../../../ui/motion';
import { Button } from '../../../ui/shadcn/button';
import { Spinner } from '../../../ui/shadcn/spinner';
import type { Message } from '../state/workbench';
import './message-dock-sheet.css';

export interface MessageDockResizeControls {
  fullHeight: boolean;
  resizing?: boolean;
  dockHeightPx?: number | null;
  onResizeStart?(event: PointerEvent<HTMLDivElement>): void;
  onResizeDoubleClick?(): void;
  onResizeKeyDown?(event: KeyboardEvent<HTMLDivElement>): void;
}

/** The one lower-workspace sheet frame, independent of the content it displays. */
export function MessageDockSheet({
  kind, tone, icon, spin, title, subtitle, fullHeight, resizing, dockHeightPx,
  onResizeStart, onResizeDoubleClick, onResizeKeyDown, onCollapse, onDismiss,
  content, actions, actionLayout = 'stack',
}: MessageDockResizeControls & {
  kind: Message['kind'];
  tone: MessageTone;
  icon: IconName;
  spin?: boolean;
  title: ReactNode;
  subtitle?: ReactNode;
  onCollapse(): void;
  onDismiss?(): void;
  content?: ReactNode;
  actions?: ReactNode;
  actionLayout?: 'stack' | 'row';
}) {
  const { t } = useI18n();
  const instant = useInstantMotion();
  return (
    <m.div
      className={`d2-wrap ${fullHeight ? 'is-full-height' : ''}`}
      initial={instant ? false : { opacity: 0, y: 18 }}
      animate={{ opacity: 1, y: 0 }}
      exit={instant ? undefined : { opacity: 0, y: 14, transition: { duration: 0.13, ease: MOTION_EASE } }}
      transition={instant ? { duration: 0 } : { duration: MOTION_DURATION.overlay, ease: MOTION_EASE }}
    >
      <section className={`d2-sheet message-expanded message-${kind} tone-${tone} ${resizing ? 'is-resizing' : ''}`}
        role="region" aria-label={t.dock.activeRegionLabel}>
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label={t.dock.resizeDockLabel}
          aria-valuenow={dockHeightPx ?? undefined}
          title={t.dock.resizeDockTitle}
          tabIndex={0}
          className={`d2-grab-zone ${resizing ? 'is-resizing' : ''}`}
          onPointerDown={onResizeStart}
          onDoubleClick={onResizeDoubleClick}
          onKeyDown={onResizeKeyDown}
        >
          <span className="d2-grab" aria-hidden="true" />
        </div>
        <header className="d2-header" data-slot="message-dock-title">
          <div className={`d2-squircle tone-${tone}`} aria-hidden="true">
            {spin ? <Spinner /> : <Icon name={icon} />}
          </div>
          <div className="d2-header-copy min-width-zero">
            <h2 className="d2-title">{title}</h2>
            {subtitle && <div className="d2-subtitle truncate">{subtitle}</div>}
          </div>
          <div className="d2-header-tools">
            <Button className="d2-ibtn" tooltip={t.dock.collapseMessage}
              aria-label={t.dock.collapseMessage} onClick={onCollapse}>
              <Icon name="down" />
            </Button>
            {onDismiss && (
              <Button className="d2-ibtn" tooltip={t.dock.dismissDone}
                aria-label={t.dock.dismissDone} onClick={onDismiss}>
                <Icon name="close" />
              </Button>
            )}
          </div>
        </header>
        {content}
        {actions != null && (
          <div className={`d2-bottom ${actionLayout === 'row' ? 'd2-form-actions' : 'scroll-area'}`}
            data-slot="message-dock-actions">
            {actions}
          </div>
        )}
      </section>
    </m.div>
  );
}
