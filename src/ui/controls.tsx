import { useIsPresent } from 'motion/react';
import { useId, useRef } from 'react';
import type { ButtonHTMLAttributes, MouseEvent as ReactMouseEvent, ReactNode } from 'react';
import { useI18n } from '../i18n';
import { MOTION_DURATION, MOTION_EASE, m, useInstantMotion } from './motion';
import { OverlayPortalContext } from './overlayPortal';
import { Button } from './shadcn/button';
import { Dialog, DialogClose, DialogContent, DialogTitle } from './shadcn/dialog';
import { Tooltip, TooltipContent, TooltipTrigger } from './shadcn/tooltip';

const iconPaths = {
  down: 'm6 9 6 6 6-6', up: 'm6 15 6-6 6 6', right: 'm9 6 6 6-6 6', left: 'm15 18-6-6 6-6',
  close: 'm6 6 12 12M6 18 18 6', check: 'm5 12 4 4L19 6', plus: 'M12 5v14M5 12h14',
  history: 'M3 11a9 9 0 1 1 3 8M3 4v7h7M12 7v5l3 2',
  pin: 'm16 3 5 5-4 1-4 5v4l-3-3-6 6M4 11h4l5-4 1-4',
  expand: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7',
  collapse: 'M4 14h6v6M20 10h-6V4M14 10l7-7M3 21l7-7',
  settings: 'm9 3 1-1h4l1 4 3 2 4 1v5l-4 1-2 3-1 4h-5l-1-4-3-2-4-1v-5l4-1 2-3M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  branch: 'M6 5v14M6 9c0 5 12 5 12-3M9 4a3 3 0 1 1-6 0 3 3 0 0 1 6 0M9 20a3 3 0 1 1-6 0 3 3 0 0 1 6 0M21 4a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  tree: 'M4 3v15h5M4 7h5M12 5h8v5h-8zM12 16h8v5h-8z',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  loader: 'M21 12a9 9 0 1 1-6.219-8.56',
  refresh: 'M20 7a9 9 0 1 0 1 8M20 2v6h-6',
  folder: 'M3 6h6l2 2h10v12H3z',
  external: 'M14 3h7v7M21 3l-9 9M10 3H3v18h18v-7',
  sparkles: 'm12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5z',
  pencil: 'm16 3 5 5-13 13H3v-5zM13 6l5 5',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7ZM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0',
  eyeOff: 'M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.1A10.4 10.4 0 0 1 12 5c6.5 0 10 7 10 7a17.6 17.6 0 0 1-3.2 4.3M6.6 6.6C3.8 8.5 2 12 2 12s3.5 7 10 7a10.6 10.6 0 0 0 5.4-1.4',
  shield: 'M12 2 3 6v6c0 5 9 10 9 10s9-5 9-10V6zM8 12l3 3 5-6',
  send: 'm22 2-7 20-4-9-9-4zM22 2 11 13',
  commit: 'M2 12h5m10 0h5M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0',
  gitLog: 'M6 7v3m0 4v3M8 5a2 2 0 1 0-4 0 2 2 0 1 0 4 0M8 12a2 2 0 1 0-4 0 2 2 0 1 0 4 0M8 19a2 2 0 1 0-4 0 2 2 0 1 0 4 0M12 5h8m-8 7h8m-8 7h6',
  upload: 'M12 16V3m-5 5 5-5 5 5M4 16v5h16v-5',
  cpu: 'M6 6h12v12H6zM9 9h6v6H9zM9 2v4m6-4v4M9 18v4m6-4v4M2 9h4m-4 6h4m12-6h4m-4 6h4',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  alert: 'm12 3 10 18H2zM12 9v5m0 3h.01',
  help: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01',
  power: 'M12 2v10M18.36 6.64a9 9 0 1 1-12.73 0',
  checkCircle: 'M22 11.08V12a10 10 0 1 1-5.93-9.14M22 4 12 14.01l-3-3',
  xCircle: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM15 9l-6 6M9 9l6 6',
  alertCircle: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM12 8v4M12 16h.01',
  info: 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20ZM12 16v-4M12 8h.01',
  terminal: 'm4 17 6-6-6-6M12 19h8',
  play: 'm6 4 14 8-14 8z',
  square: 'M6 6h12v12H6z',
  fileCode: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8ZM14 2v6h6M10 13l-2 2 2 2M14 13l2 2-2 2',
  arrowUpRight: 'M7 17 17 7M7 7h10v10',
  sendUp: 'M12 19V5M5 12l7-7 7 7',
  messageSquare: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z',
  promptNote: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2zM8 9h8M8 13h5',
  search: 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16ZM21 21l-4.35-4.35',
  sliders: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
} as const;
export type IconName = keyof typeof iconPaths;
export function Icon({ name, className = '' }: { name: IconName; className?: string }) {
  return <svg className={`icon ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={iconPaths[name]} /></svg>;
}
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
export function IconButton({ icon, label, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string }) {
  return <Button {...props} className={`icon-button ${props.className ?? ''}`} aria-label={label} title={label}><Icon name={icon} /></Button>;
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
        <OverlayPortalContext.Provider value={ref}>{children}</OverlayPortalContext.Provider>
      </DialogContent>
    </Dialog>
  );
}
