import type { RefObject } from 'react';
import { useI18n } from '../../i18n';
import { AlertDialog, AlertDialogClose, AlertDialogDescription, InlineAlertDialogContent } from '../../ui/shadcn/alert-dialog';
import { Button } from '../../ui/shadcn/button';
import { Spinner } from '../../ui/shadcn/spinner';

export function ProviderDeleteConfirmation({ name, modelCount, includesActive, deleting, returnFocus, onCancel, onConfirm }: {
  name: string;
  modelCount: number;
  includesActive: boolean;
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
      <InlineAlertDialogContent
        className="provider-delete-confirm"
        aria-label={t.settings.confirmDeleteConnection}
        finalFocus={returnFocus}
      >
        <AlertDialogDescription className="help">{t.settings.deleteConnectionConfirm(name, modelCount, includesActive)}</AlertDialogDescription>
        <div className="row provider-delete-actions">
          <AlertDialogClose render={<Button className="compact" />} disabled={deleting}>{t.common.cancel}</AlertDialogClose>
          <Button className="compact danger-action" disabled={deleting} aria-busy={deleting || undefined} onClick={onConfirm}>
            {deleting && <Spinner />}
            {t.settings.confirmDeleteConnection}
          </Button>
        </div>
      </InlineAlertDialogContent>
    </AlertDialog>
  );
}
