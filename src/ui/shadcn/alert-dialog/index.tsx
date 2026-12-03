// Adapted from shadcn/ui's Base UI Alert Dialog (MIT; see ../LICENSE.md).
import { AlertDialog as AlertDialogPrimitive } from '@base-ui/react/alert-dialog';
import { useState } from 'react';
import './alert-dialog.css';

export const AlertDialog = AlertDialogPrimitive.Root;
export const AlertDialogClose = AlertDialogPrimitive.Close;
export const AlertDialogTitle = AlertDialogPrimitive.Title;
export const AlertDialogDescription = AlertDialogPrimitive.Description;

export function InlineAlertDialogContent(props: AlertDialogPrimitive.Popup.Props) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return (
    <div ref={setHost}>
      <AlertDialogPrimitive.Portal container={host} data-slot="alert-dialog-portal">
        <AlertDialogPrimitive.Popup
          data-slot="alert-dialog-content"
          data-overlay-popup=""
          aria-modal="true"
          initialFocus={() => {
            host?.scrollIntoView({ block: 'nearest' });
            return true;
          }}
          {...props}
        />
      </AlertDialogPrimitive.Portal>
    </div>
  );
}
