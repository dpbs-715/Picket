// Adapted from shadcn/ui's Base UI Dialog (MIT; see ../LICENSE.md).
import { Dialog as DialogPrimitive } from '@base-ui/react/dialog';
import { useContext } from 'react';
import { OverlayPortalContext } from '../../overlayPortal';

export const Dialog = DialogPrimitive.Root;
export const DialogClose = DialogPrimitive.Close;
export const DialogTitle = DialogPrimitive.Title;

export function DialogContent(props: DialogPrimitive.Popup.Props) {
  const host = useContext(OverlayPortalContext);
  return (
    <DialogPrimitive.Portal container={host ?? undefined} keepMounted>
      <DialogPrimitive.Popup data-slot="dialog-content" {...props} />
    </DialogPrimitive.Portal>
  );
}
