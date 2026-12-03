// Adapted from shadcn/ui's Base UI Context Menu (MIT; see ../LICENSE.md).
import { Menu } from '@base-ui/react/menu';
import { useContext, useMemo } from 'react';
import { useInstantMotion } from '../../motion';
import { OverlayPortalContext } from '../../overlayPortal';
import '../shared/floating-surface.css';

export { DropdownMenuItem as ContextMenuItem } from '../dropdown-menu';

export function ContextMenu({ point, onDismiss, ...props }: Menu.Popup.Props & {
  point: { x: number; y: number };
  onDismiss(): void;
}) {
  const host = useContext(OverlayPortalContext);
  const instant = useInstantMotion();
  const { x, y } = point;
  const anchor = useMemo(() => ({ getBoundingClientRect: () => DOMRect.fromRect({ x, y }) }), [x, y]);

  // Keep the rows available for another right-click. Base UI's ContextMenu root
  // is modal; use the same Menu primitive without a backdrop for this surface.
  return (
    <Menu.Root open modal={false} onOpenChange={(open) => { if (!open) onDismiss(); }}>
      <Menu.Portal container={host ?? undefined}>
        <Menu.Positioner
          anchor={anchor}
          positionMethod="fixed"
          align="start"
          sideOffset={3}
          collisionPadding={8}
          data-slot="floating-positioner"
        >
          <Menu.Popup data-slot="floating-surface" data-instant-motion={instant || undefined} {...props} />
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
