// Adapted from shadcn/ui's Base UI Alert Dialog (MIT; see ../LICENSE.md).
import { AlertDialog as AlertDialogPrimitive } from '@base-ui/react/alert-dialog';

export const AlertDialog = AlertDialogPrimitive.Root;
export const AlertDialogClose = AlertDialogPrimitive.Close;
export const AlertDialogTitle = AlertDialogPrimitive.Title;
export const AlertDialogDescription = AlertDialogPrimitive.Description;

export function AlertDialogContent({ container, ...props }: AlertDialogPrimitive.Popup.Props & Pick<AlertDialogPrimitive.Portal.Props, 'container'>) {
  return (
    <AlertDialogPrimitive.Portal container={container}>
      <AlertDialogPrimitive.Popup data-slot="alert-dialog-content" {...props} />
    </AlertDialogPrimitive.Portal>
  );
}
