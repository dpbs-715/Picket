import type { KeyboardEvent, PointerEvent, ReactNode } from 'react';
import type { MessageTone } from '../../../../shared/message-user-protocol';
import { useI18n } from '../../../i18n';
import { Icon, type IconName } from '../../../ui/controls';
import { MOTION_DURATION, MOTION_EASE, m, useInstantMotion } from '../../../ui/motion';
import { Alert } from '../../../ui/shadcn/alert';
import { Button } from '../../../ui/shadcn/button';
import { Spinner } from '../../../ui/shadcn/spinner';
import type { Message } from '../state/workbench';
import { DOCK_MIN_HEIGHT_PX } from './dockResize';
import './message-dock-sheet.css';

export interface MessageDockResizeControls {
  fullHeight: boolean;
  resizing?: boolean;
  dockHeightPx?: number | null;
  dockMaxHeightPx?: number;
  onResizeStart?(event: PointerEvent<HTMLDivElement>): void;
  onResizeDoubleClick?(): void;
  onResizeKeyDown?(event: KeyboardEvent<HTMLDivElement>): void;
}

export function DockFormAlert({ children, id, tone = 'danger', role = 'alert' }: {
  children: string;
  id?: string;
  tone?: 'danger' | 'warning';
  role?: 'alert' | 'status';
}) {
  return (
    <Alert id={id} role={role} className={`form-result ${tone}`}>
      <Icon name={tone === 'danger' ? 'xCircle' : 'alertCircle'} />
      <span>{children}</span>
    </Alert>
  );
}

/** The one lower-workspace sheet frame, independent of the content it displays. */
export function MessageDockSheet({
  kind, tone, icon, spin, title, subtitle, fullHeight, resizing, dockHeightPx, dockMaxHeightPx,
  onResizeStart, onResizeDoubleClick, onResizeKeyDown, onCollapse, onDismiss, collapseOnEscape,
  content, actions, actionLayout = 'stack',
}: MessageDockResizeControls & {
  kind: Message['kind'];
  tone: MessageTone;
  icon: IconName;
  spin?: boolean;
  title: ReactNode;
  subtitle?: ReactNode;
  onCollapse(): void;
  collapseOnEscape?: boolean;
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
        role="region" aria-label={t.dock.activeRegionLabel}
        onKeyDown={(event) => {
          if (!collapseOnEscape || event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing
            || event.target instanceof Element && event.target.closest('[data-overlay-popup], [data-popup-open]')) return;
          event.preventDefault();
          event.stopPropagation();
          onCollapse();
        }}>
        <div
          role="separator"
          aria-orientation="horizontal"
          aria-label={t.dock.resizeDockLabel}
          aria-valuemin={dockMaxHeightPx && Math.min(DOCK_MIN_HEIGHT_PX, dockMaxHeightPx)}
          aria-valuemax={dockMaxHeightPx}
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
