import { useIsPresent } from 'motion/react';
import { useId, useRef } from 'react';
import type { ComponentPropsWithRef, MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { useI18n } from '../i18n';
import { Icon, type IconName } from './icon';
import { MOTION_DURATION, MOTION_EASE, m, useInstantMotion } from './motion';
import { OverlayPortalContext } from './overlayPortal';
import { Button } from './shadcn/button';
import { Dialog, DialogClose, DialogContent, DialogTitle } from './shadcn/dialog';
import { Spinner } from './shadcn/spinner';
import { Tooltip, TooltipContent, TooltipTrigger } from './shadcn/tooltip';

export { Icon, type IconName } from './icon';
export function RotatingChevron({
  open,
  direction = 'right-down',
  className = '',
}: {
  open: boolean;
  direction?: 'right-down' | 'down-up';
  className?: string;
}) {
  return (
    <Icon
      name={direction === 'down-up' ? 'down' : 'right'}
      className={`chevron-rotator chevron-${direction} ${open ? 'is-open' : ''} ${className}`.trim()}
    />
  );
}
export function IconButton({
  icon, label, busy, disabled, className = '', title = label, ...props
}: ComponentPropsWithRef<'button'> & { icon: IconName; label: string; busy?: boolean }) {
  return (
    <Button {...props} disabled={disabled} tooltip={title}
      className={`icon-button ${className}`.trim()} aria-label={label} aria-busy={busy || props['aria-busy']}>
      {busy ? <Spinner icon={icon} /> : <Icon name={icon} />}
    </Button>
  );
}

export function HelpTip({
  text,
  label,
  align = 'center',
  placement = 'top',
}: {
  text: string;
  label?: string;
  align?: 'start' | 'center' | 'end';
  placement?: 'top' | 'bottom';
}) {
  const tipId = useId();
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span tabIndex={0} />}
        className="help-tip"
        delay={100}
        data-help-tip
        aria-label={label ?? text}
        aria-describedby={tipId}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        <Icon name="help" />
      </TooltipTrigger>
      <TooltipContent id={tipId} role="tooltip" side={placement} align={align}>{text}</TooltipContent>
    </Tooltip>
  );
}

export function handleDragRegionDoubleClick(
  event: ReactMouseEvent<HTMLElement>,
  onDoubleClick?: () => void,
) {
  if (event.button !== 0 || event.detail !== 2) return;
  const target = event.target;
  if (!(target instanceof Element) || !target.hasAttribute('data-tauri-drag-region')) return;
  // Intercept before Tauri's document-level mousedown drag handler invokes
  // `plugin:window|internal_toggle_maximize`, allowing custom double-click actions on `main`.
  event.preventDefault();
  event.stopPropagation();
  event.nativeEvent.stopImmediatePropagation();
  onDoubleClick?.();
}

export type OverlayVariant = 'sheet' | 'standalone' | 'drill';

export function Overlay({
  title,
  children,
  onClose,
  onBack,
  backLabel,
  covered = false,
  depth = 0,
  closeDisabled = false,
  variant = 'sheet',
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  onBack?: () => void;
  backLabel?: string;
  covered?: boolean;
  depth?: number;
  closeDisabled?: boolean;
  variant?: OverlayVariant;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const instant = useInstantMotion();
  const isPresent = useIsPresent();
  const inert = covered || !isPresent;

  function initialFocus() {
    const panel = ref.current;
    const autofocusTarget = panel?.querySelector<HTMLElement>('[data-autofocus]:not(:disabled)');
    if (autofocusTarget instanceof HTMLInputElement && autofocusTarget.selectionStart !== null) {
      const end = autofocusTarget.value.length;
      autofocusTarget.setSelectionRange(end, end);
    }
    // Base UI queues initial focus on a rendering frame, which an occluded WebView can suspend.
    if (panel && autofocusTarget && panel.ownerDocument.visibilityState === 'hidden') {
      if (panel.isConnected && !panel.inert && !panel.contains(panel.ownerDocument.activeElement)) {
        autofocusTarget.focus({ preventScroll: true });
      }
      return false;
    }
    return autofocusTarget
      ?? panel?.querySelector<HTMLElement>('button:not([data-overlay-back]):not(:disabled)')
      ?? panel;
  }

  const initialProps = instant || variant === 'standalone'
    ? false
    : variant === 'drill'
      ? { opacity: 0, x: 16 }
      : { opacity: 0, y: 8 };
  const animateProps = variant === 'drill'
    ? { opacity: 1, x: 0 }
    : variant === 'standalone'
      ? { opacity: 1 }
      : { opacity: 1, y: 0 };
  const exitProps = instant || covered || variant === 'standalone'
    ? undefined
    : variant === 'drill'
      ? { opacity: 0, x: 14, transition: { duration: 0.13, ease: MOTION_EASE } }
      : { opacity: 0, y: 6, transition: { duration: 0.13, ease: MOTION_EASE } };

  return (
    <Dialog
      open={!inert}
      modal="trap-focus"
      disablePointerDismissal
      onOpenChange={(open, details) => {
        if (open || inert) return;
        if (details.reason === 'escape-key') {
          // The child dropdown or tooltip gets the first Escape.
          if (ref.current?.querySelector('[data-overlay-popup][data-open]')) {
            details.cancel();
            details.allowPropagation();
          } else if (onBack) onBack();
          else if (!closeDisabled) onClose();
        } else if (details.reason === 'close-press' && !closeDisabled) onClose();
      }}
    >
      <DialogContent
        ref={ref}
        className="overlay"
        style={{ zIndex: 40 + depth * 10 }}
        data-overlay-variant={variant}
        data-overlay-depth={depth}
        aria-modal={!inert}
        inert={inert}
        hidden={false}
        initialFocus={initialFocus}
        render={<m.div
          initial={initialProps}
          animate={animateProps}
          exit={exitProps}
          transition={instant ? { duration: 0 } : { duration: variant === 'standalone' ? MOTION_DURATION.fast : MOTION_DURATION.overlay, ease: MOTION_EASE }}
        />}
      >
        <OverlayPortalContext.Provider value={ref}>
          <div
            className="overlay-heading"
            data-tauri-drag-region
            onMouseDown={(event) => handleDragRegionDoubleClick(event)}
          >
            <div className="overlay-heading-leading" data-tauri-drag-region>
              {onBack && (
                <>
                  <Button
                    className="overlay-back-button"
                    data-overlay-back
                    aria-label={backLabel ? t.common.backTo(backLabel) : t.common.back}
                    onClick={onBack}
                  >
                    <Icon name="left" />
                    {backLabel && <span className="truncate">{backLabel}</span>}
                  </Button>
                  <span className="overlay-heading-sep" aria-hidden="true">/</span>
                </>
              )}
              <DialogTitle render={<h1 />} className="truncate" data-tauri-drag-region>{title}</DialogTitle>
            </div>
            <DialogClose render={<IconButton icon="close" label={t.common.closeOverlay(title)} />} disabled={closeDisabled} />
          </div>
          {children}
        </OverlayPortalContext.Provider>
      </DialogContent>
    </Dialog>
  );
}
