// Adapted from shadcn/ui's Base UI Dropdown Menu (MIT; see ../LICENSE.md).
import { Menu as MenuPrimitive } from '@base-ui/react/menu';
import { useContext } from 'react';
import { useInstantMotion } from '../../motion';
import { OverlayPortalContext } from '../../overlayPortal';
import { Button } from '../button';
import '../shared/floating-surface.css';
import './dropdown-menu.css';

export const DropdownMenu = MenuPrimitive.Root;
export const DropdownMenuTrigger = MenuPrimitive.Trigger;

export function DropdownMenuSeparator(props: MenuPrimitive.Separator.Props) {
  return <MenuPrimitive.Separator data-slot="dropdown-menu-separator" {...props} />;
}

export function DropdownMenuContent({ side = 'top', align = 'end', sideOffset = 5, collisionAvoidance, anchor, positionMethod, ...props }: MenuPrimitive.Popup.Props
  & Pick<MenuPrimitive.Positioner.Props, 'side' | 'align' | 'sideOffset' | 'collisionAvoidance' | 'anchor' | 'positionMethod'>) {
  const host = useContext(OverlayPortalContext);
  const instant = useInstantMotion();
  return (
    <MenuPrimitive.Portal container={host ?? undefined}>
      <MenuPrimitive.Positioner data-slot="floating-positioner" side={side} align={align}
        sideOffset={sideOffset} collisionPadding={8} collisionAvoidance={collisionAvoidance} anchor={anchor} positionMethod={positionMethod}>
        <MenuPrimitive.Popup data-slot="floating-surface" data-instant-motion={instant || undefined} {...props} />
      </MenuPrimitive.Positioner>
    </MenuPrimitive.Portal>
  );
}

export function DropdownMenuItem(props: MenuPrimitive.Item.Props) {
  return <MenuPrimitive.Item render={<Button />} nativeButton data-slot="dropdown-menu-item" {...props} />;
}
