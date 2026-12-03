import type { RefObject } from 'react';
import { useI18n } from '../../i18n';
import { AlertDialog, AlertDialogClose, AlertDialogDescription, AlertDialogTitle, InlineAlertDialogContent } from '../../ui/shadcn/alert-dialog';
import { Button } from '../../ui/shadcn/button';

export function RunDeleteConfirmation({ runningCount, deleting, returnFocus, onCancel, onConfirm }: {
  runningCount: number;
  deleting: boolean;
  returnFocus: RefObject<HTMLButtonElement | null>;
  onCancel(): void;
  onConfirm(): void;
}) {
  const { t } = useI18n();
  return (
    <AlertDialog open onOpenChange={(open, details) => {
      if (open) return;
      if (deleting) details.cancel();
      else onCancel();
    }}>
      <InlineAlertDialogContent className="run-delete-confirm" data-run-delete-confirm finalFocus={returnFocus}>
        <AlertDialogTitle render={<span />} className="run-delete-confirm-title">{t.run.deleteRunningConfirmTitle}</AlertDialogTitle>
        <AlertDialogDescription className="run-delete-confirm-copy">{t.run.deleteRunningConfirmMessage(runningCount)}</AlertDialogDescription>
        <div className="run-delete-confirm-actions">
          <AlertDialogClose render={<Button className="secondary compact" />} data-run-delete-cancel disabled={deleting}>
            {t.common.cancel}
          </AlertDialogClose>
          <Button className="secondary compact danger-text" disabled={deleting} aria-busy={deleting || undefined}
            data-run-delete-confirm-btn onClick={onConfirm}>
            {deleting ? t.run.deleteRunningStopping : t.run.deleteRunningConfirmAction}
          </Button>
        </div>
      </InlineAlertDialogContent>
    </AlertDialog>
  );
}
