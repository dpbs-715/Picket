import { useEffect, useId, useRef } from 'react';
import { useI18n } from '../../../i18n';
import { HelpTip, Icon } from '../../../ui/controls';
import { Alert } from '../../../ui/shadcn/alert';
import { Button } from '../../../ui/shadcn/button';
import { FieldLabel } from '../../../ui/shadcn/field';
import { InputGroup, InputGroupAddon, InputGroupInput } from '../../../ui/shadcn/input-group';
import { Spinner } from '../../../ui/shadcn/spinner';
import type { RemoteBindingPanel } from '../hooks/useRemoteBinding';
import './remote-binding-form.css';

export function RemoteBindingForm({ panel, busy, focusAddress, secondary }: {
  panel: RemoteBindingPanel;
  busy: boolean;
  focusAddress?: boolean;
  secondary?: { label: string; busy?: boolean; activate(): void };
}) {
  const { t } = useI18n();
  const text = t.remoteBinding;
  const saved = panel.phase === 'saved' || panel.phase === 'refreshing';
  const saving = panel.phase === 'saving' || panel.phase === 'refreshing';
  const { error } = panel;
  const addressHelp = panel.kind === 'bind' ? text.addressHelp : panel.hasRemote ? text.existingRemoteHelp : undefined;
  const submitLabel = saved ? text.refreshStatus
    : panel.kind === 'bind' ? text.bind : panel.hasRemote ? text.confirmAndPush : text.bindAndPush;
  const addressId = useId();
  const errorId = useId();
  const addressRef = useRef<HTMLInputElement>(null);
  const focusedAddress = useRef(false);
  useEffect(() => {
    // Only the explicit header action asks for focus, never a background C-Push result.
    if (!focusAddress || focusedAddress.current || document.visibilityState !== 'visible' || !document.hasFocus()) return;
    addressRef.current?.focus({ preventScroll: true });
    focusedAddress.current = true;
  }, [focusAddress]);

  return (
    <form className="remote-binding-form" aria-busy={saving || undefined}
      onSubmit={(event) => { event.preventDefault(); if (!busy && !saving) panel.submit(); }}>
      {panel.kind === 'push' && <p className="muted remote-binding-branch">{text.pushBranch(panel.branch)}</p>}
      {saved ? <Alert>{text.savedRefresh}</Alert> : (
        <>
          <div className="label-row remote-binding-label">
            <FieldLabel htmlFor={addressId}>{text.address}</FieldLabel>
            {addressHelp && <HelpTip text={addressHelp} align="start" placement="bottom" />}
          </div>
          <InputGroup className="remote-binding-address" data-invalid={error ? '' : undefined}>
            <InputGroupAddon><Icon name="link" /></InputGroupAddon>
            <InputGroupInput
              id={addressId}
              ref={addressRef}
              value={panel.address}
              onChange={(event) => panel.onAddressChange(event.target.value)}
              readOnly={saving}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? errorId : undefined}
              autoComplete="off"
              spellCheck={false}
              maxLength={2048}
              placeholder={text.addressExample}
            />
          </InputGroup>
        </>
      )}
      {error && <Alert id={errorId} className="remote-binding-error">{error}</Alert>}
      <div className="remote-binding-actions">
        {secondary && <Button className="secondary" type="button" disabled={saving || busy}
          aria-busy={secondary.busy || undefined} onClick={secondary.activate}>
          {secondary.busy && <Spinner />}{secondary.label}
        </Button>}
        <Button className="primary" type="submit" disabled={saving || busy || (!saved && !panel.address.trim())}>
          {saving && <Spinner />}{submitLabel}
        </Button>
      </div>
    </form>
  );
}
