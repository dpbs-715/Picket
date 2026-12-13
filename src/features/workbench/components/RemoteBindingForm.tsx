import { useEffect, useId, useRef } from 'react';
import { useI18n } from '../../../i18n';
import { HelpTip, Icon } from '../../../ui/controls';
import { Button } from '../../../ui/shadcn/button';
import { FieldLabel } from '../../../ui/shadcn/field';
import { InputGroup, InputGroupAddon, InputGroupInput } from '../../../ui/shadcn/input-group';
import { Spinner } from '../../../ui/shadcn/spinner';
import type { RemoteBindingPanel } from '../hooks/useRemoteBinding';
import { DockFormAlert } from './MessageDockSheet';
import './remote-binding-form.css';

interface BindingFormProps {
  formId: string;
  panel: RemoteBindingPanel;
  busy: boolean;
}

function bindingFormState(panel: RemoteBindingPanel, busy: boolean) {
  const saved = panel.phase === 'saved' || panel.phase === 'refreshing';
  const saving = panel.phase === 'saving' || panel.phase === 'refreshing';
  return { saved, saving, submitDisabled: busy || saving || (!saved && !panel.address.trim()) };
}

export function RemoteBindingForm({ formId, panel, busy, focusAddress }: BindingFormProps & { focusAddress?: boolean }) {
  const { t } = useI18n();
  const text = t.remoteBinding;
  const { saved, saving, submitDisabled } = bindingFormState(panel, busy);
  const { error } = panel;
  const addressHelp = panel.kind === 'bind' ? text.addressHelp : panel.hasRemote ? text.existingRemoteHelp : undefined;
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
    <form id={formId} className="d2-form-content remote-binding-form scroll-area"
      data-after-message={panel.kind === 'push' || undefined} aria-busy={saving || undefined}
      onSubmit={(event) => { event.preventDefault(); if (!submitDisabled) panel.submit(); }}>
      {panel.kind === 'push' && <p className="muted remote-binding-branch">{text.pushBranch(panel.branch)}</p>}
      {saved ? <DockFormAlert role="status" tone="warning">{text.savedRefresh}</DockFormAlert> : (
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
      {error && <DockFormAlert id={errorId}>{error}</DockFormAlert>}
    </form>
  );
}

export function RemoteBindingActions({ formId, panel, busy, secondary }: BindingFormProps & {
  secondary?: { label: string; busy?: boolean; activate(): void };
}) {
  const { t: { remoteBinding: text } } = useI18n();
  const { saved, saving, submitDisabled } = bindingFormState(panel, busy);
  const submitLabel = saved ? text.refreshStatus
    : panel.kind === 'bind' ? text.bind : panel.hasRemote ? text.confirmAndPush : text.bindAndPush;
  return (
    <>
      {secondary && <Button className="secondary" disabled={saving || busy}
        aria-busy={secondary.busy || undefined} onClick={secondary.activate}>
        {secondary.busy && <Spinner />}{secondary.label}
      </Button>}
      <Button className="primary" form={formId} type="submit" disabled={submitDisabled} aria-busy={saving || undefined}>
        {saving && <Spinner />}{submitLabel}
      </Button>
    </>
  );
}
