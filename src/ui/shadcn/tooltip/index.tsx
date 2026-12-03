// Adapted from shadcn/ui's Base UI Tooltip (MIT; see ../LICENSE.md).
import { Tooltip as TooltipPrimitive } from '@base-ui/react/tooltip';
import { useContext } from 'react';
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
