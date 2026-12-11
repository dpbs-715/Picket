// Adapted from shadcn/ui's Base UI Popover (MIT; see ../LICENSE.md).
import { Popover as PopoverPrimitive } from '@base-ui/react/popover';
import { useContext, type ReactElement, type ReactNode } from 'react';
import { useInstantMotion } from '../../motion';
import { OverlayPortalContext } from '../../overlayPortal';
import '../shared/floating-surface.css';

export function Popover({
  open,
  onOpenChange,
  trigger,
  title,
  className,
  side = 'bottom',
  align = 'start',
  disabled,
  initialFocus,
  finalFocus,
  children,
}: {
  open: boolean;
  onOpenChange: NonNullable<PopoverPrimitive.Root.Props['onOpenChange']>;
  trigger: ReactElement;
  title: string;
  className?: string;
  side?: 'top' | 'bottom';
  align?: 'start' | 'end';
  disabled?: boolean;
  initialFocus?: PopoverPrimitive.Popup.Props['initialFocus'];
  finalFocus?: PopoverPrimitive.Popup.Props['finalFocus'];
  children: ReactNode;
}) {
  const host = useContext(OverlayPortalContext);
  const instant = useInstantMotion();
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={onOpenChange} modal={false}>
      <PopoverPrimitive.Trigger render={trigger} disabled={disabled} data-popover-trigger />
      <PopoverPrimitive.Portal container={host ?? undefined}>
        <PopoverPrimitive.Positioner data-slot="floating-positioner" side={side} align={align} sideOffset={5} collisionPadding={8}>
          <PopoverPrimitive.Popup
            data-slot="floating-surface"
            data-overlay-popup=""
            data-motion-popover={side === 'bottom' ? 'top' : 'bottom'}
            data-instant-motion={instant || undefined}
            className={`popover ${className ?? ''}`.trim()}
            aria-label={title}
            initialFocus={initialFocus}
            finalFocus={finalFocus}
          >
            {children}
          </PopoverPrimitive.Popup>
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
