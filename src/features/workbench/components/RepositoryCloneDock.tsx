import { useEffect, useId, useRef } from 'react';
import { useI18n } from '../../../i18n';
import { Icon } from '../../../ui/controls';
import { Button } from '../../../ui/shadcn/button';
import { Field, FieldLabel } from '../../../ui/shadcn/field';
import { Input } from '../../../ui/shadcn/input';
import { InputGroup, InputGroupAddon, InputGroupInput } from '../../../ui/shadcn/input-group';
import { Progress } from '../../../ui/shadcn/progress';
import { Spinner } from '../../../ui/shadcn/spinner';
import type { RepositoryClonePanel } from '../hooks/useRepositoryClone';
import { DockFormAlert, MessageDockSheet, type MessageDockResizeControls } from './MessageDockSheet';
import './repository-clone-dock.css';

export function RepositoryCloneDock({ clone, focusAddress, onShow, ...resize }: MessageDockResizeControls & {
  clone: RepositoryClonePanel;
  focusAddress: boolean;
  onShow(): void;
}) {
  const { t } = useI18n();
  const copy = t.repositoryClone;
  const formId = useId();
  const urlId = useId();
  const locationId = useId();
  const folderId = useId();
  const url = useRef<HTMLInputElement>(null);
  const focused = useRef(false);
  const { stage, draft } = clone;
  const editing = stage.kind === 'editing' || stage.kind === 'picking';
  const running = stage.kind === 'cloning';
  const saved = stage.kind === 'saved';
  const picking = stage.kind === 'picking';
  const submitDisabled = clone.locked || !draft.url.trim() || !draft.destination || !clone.folderName.trim();
  const progress = running ? stage.progress : undefined;
  const step = running && stage.cancelling ? copy.cancelling : copy.phases[progress?.phase ?? 'connecting'];
  const progressLabel = progress?.percent != null && running && !stage.cancelling ? `${step} ${progress.percent}%` : step;
  const error = 'error' in stage ? stage.error : undefined;

  useEffect(() => {
    if (!focusAddress || focused.current || !editing || document.visibilityState !== 'visible' || !document.hasFocus()) return;
    url.current?.focus({ preventScroll: true });
    focused.current = true;
  }, [editing, focusAddress]);

  if (!clone.visible) {
    const kind = running ? 'message-progress' : 'message-question';
    const status = running ? progressLabel : saved && stage.opening ? copy.opening : copy.viewSaved;
    const summary = `${status} · ${clone.folderName}`;
    return (
      <div className={`message-collapsed-wrap ${kind}`} data-clone-stage={stage.kind}>
        <Button className={`message-collapsed ${kind}`} aria-label={t.dock.expandMessage(`${copy.title} · ${summary}`)} onClick={onShow}>
          <Spinner className="message-status" />
          <span className="truncate" title={summary}>{summary}</span>
          <Icon name="up" />
        </Button>
      </div>
    );
  }

  return <MessageDockSheet {...resize} kind={running ? 'progress' : 'question'} tone={error ? 'error' : saved ? 'warning' : 'info'}
    title={copy.title} icon="download" spin={running || (saved && stage.opening)} onCollapse={clone.hide}
    collapseOnEscape={!clone.locked} actionLayout="row"
    content={editing ? (
      <form className="d2-form-content clone-dock-form scroll-area" id={formId} aria-busy={picking || undefined}
        onSubmit={(event) => { event.preventDefault(); if (!submitDisabled) void clone.start(); }}>
        <Field className="clone-dock-field">
          <FieldLabel htmlFor={urlId}>{copy.url}</FieldLabel>
          <InputGroup className="clone-dock-address">
            <InputGroupAddon><Icon name="link" /></InputGroupAddon>
            <InputGroupInput ref={url} id={urlId} value={draft.url} onChange={(event) => clone.setUrl(event.target.value)}
              placeholder={copy.addressExample} autoComplete="off" spellCheck={false} readOnly={picking} maxLength={2048} />
          </InputGroup>
        </Field>
        <div className="clone-dock-destination">
          <Field className="clone-dock-field">
            <span className="clone-dock-label" id={locationId}>{copy.location}</span>
            <Button className="clone-dock-location" data-field-focus="control" disabled={picking} aria-busy={picking || undefined}
              aria-labelledby={`${locationId} ${locationId}-action`} aria-describedby={`${locationId}-value`}
              title={draft.destination?.path} onClick={() => void clone.pickDestination()}>
              {picking ? <Spinner /> : <Icon name="folder" />}
              <span className={`clone-dock-location-value truncate${draft.destination ? ' mono' : ' muted'}`} id={`${locationId}-value`}>
                {draft.destination?.path ?? copy.chooseLocation}
              </span>
              <span className="clone-dock-location-action" id={`${locationId}-action`}>{picking ? copy.choosing : copy.choose}</span>
            </Button>
          </Field>
          <Field className="clone-dock-field">
            <FieldLabel htmlFor={folderId}>{copy.folderName}</FieldLabel>
            <Input className="mono" id={folderId} value={clone.folderName} readOnly={picking}
              onChange={(event) => clone.setFolderName(event.target.value)} autoComplete="off" spellCheck={false} maxLength={255} />
          </Field>
        </div>
        {clone.destinationPath && <p className="clone-dock-path small muted">{copy.destination(clone.destinationPath)}</p>}
        {stage.kind === 'editing' && stage.cancelled && <p role="status" className="small muted">{copy.cancelled}</p>}
        {error && <DockFormAlert>{error}</DockFormAlert>}
      </form>
    ) : (
      <div className="d2-form-content clone-dock-result scroll-area" data-clone-stage={stage.kind}>
        {running && <>
          <p role="status" className="clone-dock-status">{progressLabel}</p>
          {progress?.percent != null && !stage.cancelling && <Progress aria-label={step} value={progress.percent} max={100} />}
          {clone.destinationPath && <p className="clone-dock-path small muted">{clone.destinationPath}</p>}
        </>}
        {saved && <>
          <p className="clone-dock-status">{copy.saved}</p>
          <p className="clone-dock-path mono">{stage.path}</p>
        </>}
        {(saved || error) && <DockFormAlert tone={error ? 'danger' : 'warning'}>{error ?? copy.openFailed}</DockFormAlert>}
      </div>
    )}
    actions={running ? (
      <Button className="secondary" disabled={!!stage.cancelling || !progress || progress.phase === 'opening'}
        aria-busy={stage.cancelling || undefined} onClick={() => void clone.cancel()}>
        {stage.cancelling && <Spinner />}{stage.cancelling ? copy.cancelling : copy.cancelClone}
      </Button>
    ) : (
      <>
        <Button className="secondary" disabled={clone.locked} onClick={clone.discard}>{saved ? copy.close : t.common.cancel}</Button>
        {saved ? (
          <Button className="primary" disabled={stage.opening} aria-busy={stage.opening || undefined} onClick={() => void clone.retryOpen()}>
            {stage.opening && <Spinner />}{stage.opening ? copy.opening : copy.retryOpen}
          </Button>
        ) : <Button className="primary" type="submit" form={formId} disabled={submitDisabled}>{copy.submit}</Button>}
      </>
    )}
  />;
}
