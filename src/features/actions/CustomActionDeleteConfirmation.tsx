import { useRef, type RefObject } from 'react';
import { useI18n } from '../../i18n';
import { AlertDialog, AlertDialogClose, AlertDialogDescription, InlineAlertDialogContent } from '../../ui/shadcn/alert-dialog';
import { Button } from '../../ui/shadcn/button';

export function CustomActionDeleteConfirmation({ label, returnFocus, onCancel, onConfirm }: {
  label: string;
  returnFocus: RefObject<HTMLButtonElement | null>;
  onCancel(): void;
  onConfirm(): void;
}) {
  const { t } = useI18n();
  const confirmed = useRef(false);
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) onCancel(); }}>
      <InlineAlertDialogContent className="custom-action-delete-confirm" aria-label={t.actions.confirmDeleteAction} finalFocus={returnFocus}>
        <AlertDialogDescription>{t.actions.deleteActionConfirm(label)}</AlertDialogDescription>
        <div className="row">
          <AlertDialogClose render={<Button className="secondary compact" />}>{t.common.cancel}</AlertDialogClose>
          <Button className="compact danger-action" onClick={() => {
            if (confirmed.current) return;
            confirmed.current = true;
            onConfirm();
          }}>
            {t.actions.confirmDeleteAction}
          </Button>
        </div>
      </InlineAlertDialogContent>
    </AlertDialog>
  );
}
