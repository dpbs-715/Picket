import { useRef, useState, type RefObject } from 'react';
import { useI18n } from '../../i18n';
import { AlertDialog, AlertDialogClose, AlertDialogDescription, InlineAlertDialogContent } from '../../ui/shadcn/alert-dialog';
import { Button } from '../../ui/shadcn/button';
import { Spinner } from '../../ui/shadcn/spinner';

interface SettingsConfirmationProps {
  kind: 'provider-delete' | 'model-delete' | 'skills-reset' | 'local-cleanup';
  action: string;
  description: string;
  returnFocus: RefObject<HTMLButtonElement | null>;
  onClose(): void;
  onConfirm(): Promise<void>;
}

export function SettingsConfirmation({ kind, action, description, returnFocus, onClose, onConfirm }: SettingsConfirmationProps) {
  const { t } = useI18n();
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);

  async function confirm() {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    // The command owner reports errors in Settings and resolves after applying the snapshot.
    await onConfirm();
    onClose();
  }

  return (
    <AlertDialog open onOpenChange={(open, details) => {
      if (open) return;
      if (inFlight.current) details.cancel();
      else onClose();
    }}>
      <InlineAlertDialogContent
        className={`settings-confirm ${kind}-confirm`}
        aria-label={action}
        finalFocus={returnFocus}
      >
        <AlertDialogDescription className="help">{description}</AlertDialogDescription>
        <div className={`row ${kind}-actions`}>
          <AlertDialogClose render={<Button className="secondary compact" />} disabled={pending}>{t.common.cancel}</AlertDialogClose>
          <Button className="compact danger-action" disabled={pending} aria-busy={pending || undefined} onClick={() => void confirm()}>
            {pending && <Spinner />}
            {action}
          </Button>
        </div>
      </InlineAlertDialogContent>
    </AlertDialog>
  );
}
