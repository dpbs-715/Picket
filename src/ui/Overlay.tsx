import { useIsPresent } from 'motion/react';
import { useRef, type ReactNode } from 'react';
import { useI18n } from '../i18n';
import { Icon, IconButton, handleDragRegionDoubleClick } from './controls';
import { MOTION_DURATION, MOTION_EASE, m, useInstantMotion } from './motion';
import { OverlayPortalContext } from './overlayPortal';
import { Button } from './shadcn/button';
import { Dialog, DialogClose, DialogContent, DialogTitle } from './shadcn/dialog';

export type OverlayVariant = 'sheet' | 'standalone' | 'drill';

export function Overlay({
  title,
  children,
  onClose,
  onBack,
  onEscape,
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
  onEscape?: () => void;
  backLabel?: string;
  covered?: boolean;
  depth?: number;
  closeDisabled?: boolean;
  variant?: OverlayVariant;
}) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const lastFocused = useRef<HTMLElement | null>(null);
  const instant = useInstantMotion();
  const isPresent = useIsPresent();
  const inert = covered || !isPresent;

  function initialFocus() {
    const panel = ref.current;
    const previous = lastFocused.current;
    const restore = previous && panel?.contains(previous) && !previous.closest(':disabled, [hidden], [inert], [role="tab"][aria-selected="false"]');
    const autofocusTarget = restore ? previous : panel?.querySelector<HTMLElement>('[data-autofocus]:not(:disabled)');
    if (!restore && autofocusTarget instanceof HTMLInputElement && autofocusTarget.selectionStart !== null) {
      const end = autofocusTarget.value.length;
      autofocusTarget.setSelectionRange(end, end);
    }
    const target = autofocusTarget
      ?? panel?.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden])')
      ?? panel?.querySelector<HTMLElement>('button:not([data-overlay-back], [data-overlay-close], :disabled, [tabindex="-1"])')
      ?? panel;
    // A queued frame can be suspended in a hidden WebView or reactivate a tab after the user switches it.
    if (panel?.isConnected && !panel.inert && !panel.contains(panel.ownerDocument.activeElement)) {
      target?.focus({ preventScroll: true });
    }
    return false;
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
          } else if (onEscape) {
            details.cancel();
            onEscape();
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
        finalFocus={depth === 0 && !covered}
        onFocusCapture={(event) => {
          // Record focus before inert hides the covered page and the browser clears activeElement.
          if (!inert && event.target instanceof HTMLElement && event.currentTarget.contains(event.target)) {
            lastFocused.current = event.target;
          }
        }}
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
                    tooltip={backLabel ? t.common.backTo(backLabel) : t.common.back}
                    aria-label={backLabel ? t.common.backTo(backLabel) : t.common.back}
                    onClick={onBack}
                  >
                    <Icon name="left" />
                    {backLabel && <span className="truncate">{backLabel}</span>}
                  </Button>
                  <span className="overlay-heading-sep" aria-hidden="true">/</span>
                </>
              )}
              <DialogTitle title={title} render={<h1 />} className="truncate" data-tauri-drag-region>{title}</DialogTitle>
            </div>
            <DialogClose data-overlay-close render={<IconButton icon="close" label={t.common.closeOverlay(title)} />} disabled={closeDisabled} />
          </div>
          {children}
        </OverlayPortalContext.Provider>
      </DialogContent>
    </Dialog>
  );
}
