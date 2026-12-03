// Adapted from shadcn/ui's Base UI Dropdown Menu (MIT; see ../LICENSE.md).
import { Menu as MenuPrimitive } from '@base-ui/react/menu';
import { useContext } from 'react';
import { useInstantMotion } from '../../motion';
import { OverlayPortalContext } from '../../overlayPortal';
import { Button } from '../button';
import '../shared/floating-surface.css';

export const DropdownMenu = MenuPrimitive.Root;
export const DropdownMenuTrigger = MenuPrimitive.Trigger;

export function DropdownMenuContent(props: MenuPrimitive.Popup.Props) {
  const host = useContext(OverlayPortalContext);
  const instant = useInstantMotion();
  return (
    <MenuPrimitive.Portal container={host ?? undefined}>
      <MenuPrimitive.Positioner data-slot="floating-positioner" side="top" align="end" sideOffset={5} collisionPadding={8}>
        <MenuPrimitive.Popup data-slot="floating-surface" data-instant-motion={instant || undefined} {...props} />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

export function DropdownMenuItem(props: MenuPrimitive.Item.Props) {
  return <MenuPrimitive.Item render={<Button />} nativeButton data-slot="dropdown-menu-item" {...props} />;
}
