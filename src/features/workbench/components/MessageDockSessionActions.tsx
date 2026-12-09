import { useI18n } from '../../../i18n';
import { Icon } from '../../../ui/controls';
import { Button } from '../../../ui/shadcn/button';
import { Input } from '../../../ui/shadcn/input';
import { Spinner } from '../../../ui/shadcn/spinner';
import type { Message } from '../state/workbench';

export type PendingDockAction =
  | { kind: 'option'; optionId: string }
  | { kind: 'reply' }
  | { kind: 'cancelAction' };

interface Props {
  message: Message;
  busy: boolean;
  pending: PendingDockAction | null;
  editorShort: string;
  reply?: {
    text: string;
    placeholder: string;
    onChange(text: string): void;
    onSend(text: string): void;
  };
  onChoose(optionId: string): void;
  onOpenFile(fileId: string): void;
  onCancelRun?(): void;
}

export function MessageDockSessionActions({ message, busy, pending, editorShort, reply, onChoose, onOpenFile, onCancelRun }: Props) {
  const { t } = useI18n();
  const cancelling = pending?.kind === 'cancelAction';
  const sending = pending?.kind === 'reply';
  const conflictFile = message.kind === 'waitingManual' ? message.files?.[0] : undefined;
  return (
    <>
      {!!message.options?.length && (
        <div className="d2-option-list">
          {message.options.map((option) => {
            const loading = pending?.kind === 'option' && pending.optionId === option.id;
            return (
              <Button key={option.id} data-option-id={option.id} aria-busy={loading || undefined}
                className={`d2-action-btn ${option.recommended ? 'is-primary' : ''} ${loading ? 'is-loading' : ''}`}
                disabled={busy} onClick={() => onChoose(option.id)}>
                <span className="d2-opt-copy">
                  <span className="d2-opt-label">{option.label}</span>
                  {option.description && <span className="d2-opt-desc">{option.description}</span>}
                </span>
                {loading && <span className="d2-opt-spinner" aria-hidden="true"><Spinner /></span>}
              </Button>
            );
          })}
        </div>
      )}
      {message.kind === 'waitingManual' && (
        <Button className="d2-action-btn is-primary d2-centered-btn" disabled={!conflictFile}
          onClick={() => { if (conflictFile) onOpenFile(conflictFile.id); }}>
          <Icon name="external" />
          <span>{t.dock.openConflictInEditor(editorShort)}</span>
        </Button>
      )}
      {onCancelRun && (
        <Button className={`d2-action-btn d2-centered-btn d2-cancel-btn ${cancelling ? 'is-loading' : ''}`}
          aria-busy={cancelling || undefined} disabled={pending !== null} onClick={onCancelRun}>
          {cancelling && <Spinner className="d2-btn-spinner" />}
          <span>{t.dock.cancelAction}</span>
        </Button>
      )}
      {reply && (
        <form className="d2-composer" data-field-focus="frame" onSubmit={(event) => {
          event.preventDefault();
          const trimmed = reply.text.trim();
          if (trimmed && !busy) reply.onSend(trimmed);
        }}>
          <Input data-field-focus="inner" aria-label={t.dock.replyLabel} value={reply.text} disabled={busy}
            onChange={(event) => reply.onChange(event.target.value)} placeholder={reply.placeholder} />
          <Button type="submit" className="d2-send-btn" aria-label={t.dock.sendReply} tooltip={t.dock.sendReply}
            aria-busy={sending || undefined} disabled={!reply.text.trim() || busy}>
            {sending ? <Spinner /> : <Icon name="sendUp" />}
          </Button>
        </form>
      )}
    </>
  );
}
