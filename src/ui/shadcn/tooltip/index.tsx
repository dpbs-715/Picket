// Adapted from shadcn/ui's Base UI Tooltip (MIT; see ../LICENSE.md).
import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip';
import { useContext, type ReactElement } from 'react';
import { OverlayPortalContext } from '../../overlayPortal';
import './tooltip.css';

export const Tooltip = TooltipPrimitive.Root;
export const TooltipTrigger = TooltipPrimitive.Trigger;

export function TooltipContent({
  side = 'top', align = 'center', ...props
}: TooltipPrimitive.Popup.Props & Pick<TooltipPrimitive.Positioner.Props, 'side' | 'align'>) {
  const sheet = useContext(OverlayPortalContext);
  return (
    <TooltipPrimitive.Portal container={sheet ?? undefined}>
      <TooltipPrimitive.Positioner side={side} align={align} sideOffset={6} data-slot="tooltip-positioner">
        <TooltipPrimitive.Popup data-slot="tooltip-content" data-overlay-popup="" {...props} />
      </TooltipPrimitive.Positioner>
    </TooltipPrimitive.Portal>
  );
}

export function ButtonTooltip({ text, disabled, children }: {
  text: string;
  disabled?: boolean;
  children: ReactElement;
}) {
  return (
    <Tooltip onOpenChange={(open, details) => {
      if (!open || details.reason !== 'trigger-focus') return;
      const sheet = details.trigger?.closest('[data-overlay-variant]');
      const previous = details.event.relatedTarget;
      // A sheet can initially focus its close button. Show the hint after navigation within the sheet.
      if (sheet && !(previous instanceof Node && sheet.contains(previous))) details.cancel();
    }}>
      <TooltipTrigger render={children} disabled={disabled} />
      <TooltipContent>{text}</TooltipContent>
    </Tooltip>
  );
}
