import { useState } from 'react';
import { useI18n } from '../../i18n';
import { AlertDialog, AlertDialogClose, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from '../../ui/shadcn/alert-dialog';
import { Button } from '../../ui/shadcn/button';

export function RunDeleteConfirmation({ runningCount, deleting, onCancel, onConfirm }: {
  runningCount: number;
  deleting: boolean;
  onCancel(): void;
  onConfirm(): void;
}) {
  const { t } = useI18n();
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  return (
    <div ref={setHost}>
      <AlertDialog open onOpenChange={(open, details) => {
        if (open) return;
        if (deleting) details.cancel();
        else onCancel();
      }}>
        <AlertDialogContent
          container={host}
          className="run-delete-confirm"
          data-run-delete-confirm
          data-overlay-popup=""
          aria-modal="true"
          initialFocus={() => {
            host?.scrollIntoView({ block: 'nearest' });
            return host?.querySelector<HTMLButtonElement>('[data-run-delete-cancel]');
          }}
        >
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
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
