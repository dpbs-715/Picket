import { useId, useLayoutEffect, useRef } from 'react';
import type { LocalGitOperation } from '../../../../shared/local-git-protocol';
import { useI18n } from '../../../i18n';
import { HelpTip, Icon, IconButton, type IconName } from '../../../ui/controls';
import { Alert } from '../../../ui/shadcn/alert';
import { Button } from '../../../ui/shadcn/button';
import { Checkbox } from '../../../ui/shadcn/checkbox';
import { Field, FieldLabel } from '../../../ui/shadcn/field';
import { Input } from '../../../ui/shadcn/input';
import { Select, SelectContent, SelectItem, SelectTrigger } from '../../../ui/shadcn/select';
import { Spinner } from '../../../ui/shadcn/spinner';
import type { BranchManagementPanel } from '../hooks/useBranchManagementDock';
import { describeWorktreeDraft, type BranchManagementDraft, type BranchManagementIntent } from '../state/branchManagement';
import type { Repository, Worktree } from '../state/workbench';
import { MessageDockSheet, type MessageDockResizeControls } from './MessageDockSheet';
import './branch-management-dock.css';

interface BranchManagementDockProps extends MessageDockResizeControls {
  panel: BranchManagementPanel;
  worktree: Worktree;
  worktrees: Worktree[];
  repository?: Repository;
  stale: boolean;
  expanded: boolean;
  mayFocus: boolean;
  repoBusy: boolean;
  refreshing: boolean;
  onShow(): void;
  onCollapse(): void;
  onDismiss(): void;
  onEdit(patch: Partial<BranchManagementDraft>): void;
  onPickParent(): void;
  onSubmit(operation: LocalGitOperation): void;
  onConfirmRecovery(intent: BranchManagementIntent): void;
  onRefresh(): void;
  onOpenConflict(fileId: string): void;
}

export function BranchManagementDock({ panel, worktree, worktrees, repository, stale, expanded, mayFocus, repoBusy, refreshing,
  onShow, onCollapse, onDismiss, onEdit, onPickParent, onSubmit, onConfirmRecovery, onRefresh, onOpenConflict, ...resize }: BranchManagementDockProps) {
  const { t } = useI18n();
  const c = t.localGit;
  const formId = useId();
  const sourceId = useId();
  const nameId = useId();
  const folderId = useId();
  const locationId = useId();
  const newBranchId = useId();
  const newBranchLabelId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const focused = useRef('');
  const { draft, intent, phase, error } = panel;
  const busy = phase !== 'editing';
  const creating = 'sources' in intent;
  const source = creating ? intent.sources.find((source) => source.id === draft.selectedSource) : undefined;
  const worktreeDraft = intent.kind === 'newWorktree' && source ? describeWorktreeDraft(source, draft) : undefined;
  const fromRemote = source?.start.kind === 'remoteBranch';
  const merge = intent.kind === 'mergeBranch' || intent.kind === 'mergeRemoteBranch';
  const fetchRemotes = intent.kind === 'fetchRemote' ? intent.remotes.filter((remote) => repository?.remotes?.includes(remote)) : [];
  const fetchRemote = fetchRemotes.find((remote) => remote === draft.selectedRemote);
  const removal = intent.kind === 'removeWorktree' ? worktrees.find((tree) => tree.worktreeId === intent.tree.worktreeId && tree.repositoryId === worktree.repositoryId) : undefined;
  let removalBlocked: string | undefined;
  if (intent.kind === 'removeWorktree') {
    if (!removal || removal.readError || !removal.gitMetadataId) removalBlocked = c.removalUnavailable;
    else if (repository?.gitMetadataId === removal.gitMetadataId) removalBlocked = c.removalPrimary;
    else if (removal.detached) removalBlocked = c.removalDetached;
    else if (removal.mergeInProgress) removalBlocked = c.removalMergeActive;
    else if (!removal.branchToken || !removal.head) removalBlocked = c.removalUnavailable;
    else if (removal.canRemove !== true) removalBlocked = c.removalLocked;
    else if (removal.gitMetadataId !== intent.tree.gitMetadataId || removal.branchToken !== intent.tree.branchToken) removalBlocked = c.stale;
  }
  const pendingMerge = worktree.pendingMerge;
  const conflicts = worktree.files.filter((file) => file.status === 'C');
  const problem = error || (stale ? c.stale : removalBlocked || (!busy && repoBusy ? c.repositoryBusy : undefined));
  const disabled = busy || repoBusy || stale || !!removalBlocked;

  const title = intent.kind === 'newWorktree' ? c.newWorktree.replace(/…$/, '')
    : intent.kind === 'newBranch' ? c.newBranch.replace(/…$/, '')
      : merge ? c.merge
        : intent.kind === 'fetchRemote' ? (intent.remotes.length === 1 && fetchRemote ? c.fetchRemote(fetchRemote).replace(/…$/, '') : c.fetchUpdates)
        : intent.kind === 'mergeStatus' ? c.mergePaused
          : intent.kind === 'deleteBranch' ? c.deleteBranch.replace(/…$/, '')
            : intent.kind === 'removeWorktree' ? c.removeWorktree.replace(/…$/, '')
              : intent.kind === 'continueMerge' ? c.continueMerge : c.abortMerge;
  const icon: IconName = intent.kind === 'newWorktree' ? 'folder' : intent.kind === 'fetchRemote' ? 'download'
    : intent.kind === 'removeWorktree' || intent.kind === 'deleteBranch' ? 'trash' : 'branch';

  useLayoutEffect(() => {
    if (!expanded || !mayFocus || !formRef.current || document.visibilityState !== 'visible' || !document.hasFocus()
      || focused.current === panel.id) return;
    focused.current = panel.id;
    (inputRef.current ?? formRef.current).focus({ preventScroll: true });
  }, [expanded, mayFocus, panel.id]);

  if (!expanded) return <div className="message-collapsed-wrap message-question">
    <Button className="message-collapsed message-question" aria-label={t.dock.expandMessage(title)} onClick={onShow}>
      {busy ? <Spinner /> : <span className="status-dot" />}<span className="truncate">{title}</span><Icon name="up" />
    </Button>
    {!busy && <IconButton icon="close" className="message-collapsed-dismiss" label={t.dock.dismissDone} onClick={onDismiss} />}
  </div>;

  let operation: LocalGitOperation | undefined;
  if (intent.kind === 'newBranch' && source && draft.name.trim()) operation = { kind: 'createBranch', name: draft.name.trim(), start: source.start, checkout: true };
  if (intent.kind === 'newWorktree') operation = worktreeDraft?.operation;
  if (merge) operation = { kind: intent.kind, source: intent.source };
  if (intent.kind === 'fetchRemote' && fetchRemote) operation = { kind: 'fetchRemote', remote: fetchRemote };
  if (intent.kind === 'deleteBranch') operation = intent;
  if (intent.kind === 'continueMerge' || intent.kind === 'abortMerge') operation = { kind: intent.kind, mergeId: intent.mergeId };
  if (intent.kind === 'removeWorktree' && intent.tree.branchToken && intent.tree.gitMetadataId) operation = {
    kind: 'removeWorktree', worktreeId: intent.tree.worktreeId, worktreeToken: intent.tree.branchToken, worktreeMetadataId: intent.tree.gitMetadataId,
  };
  const destructive = intent.kind === 'removeWorktree' || intent.kind === 'deleteBranch' || intent.kind === 'abortMerge';
  const submitLabel = intent.kind === 'newBranch' ? c.createAndCheckout : intent.kind === 'newWorktree' ? c.createOpenWorktree
    : intent.kind === 'fetchRemote' ? c.fetchUpdates : title;
  const newName = (focus: boolean, enabled = true) => <Input className="mono" ref={focus ? inputRef : undefined} id={nameId}
    aria-label={intent.kind === 'newWorktree' ? c.branchName : undefined} placeholder={intent.kind === 'newBranch' ? 'feat/example' : undefined} maxLength={255}
    value={draft.name} onChange={(event) => onEdit({ name: event.target.value })}
    disabled={busy || !enabled} autoComplete="off" spellCheck={false} />;

  return <MessageDockSheet {...resize} kind={phase === 'submitting' ? 'progress' : 'question'} tone={problem ? 'warning' : 'info'}
    title={title} subtitle={repository?.name} icon={icon} spin={phase === 'submitting'}
    onCollapse={onCollapse} onDismiss={busy ? undefined : onDismiss} actionLayout="row"
    content={<form id={formId} ref={formRef} tabIndex={-1} className="d2-form-content local-git-dock-content scroll-area" data-local-git-form={intent.kind}
      aria-busy={busy || undefined} onSubmit={(event) => { event.preventDefault(); if (!disabled && operation) onSubmit(operation); }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || busy
          || event.target instanceof Element && event.target.closest('[data-slot="select-content"]')) return;
        event.preventDefault();
        event.stopPropagation();
        onCollapse();
      }}>
      {creating && <>
        <Field className="local-git-field">
          <FieldLabel htmlFor={sourceId}>{c.source}</FieldLabel>
          <Select value={draft.selectedSource} disabled={busy} onValueChange={(id) => { if (id) onEdit({ selectedSource: id }); }}>
            <SelectTrigger id={sourceId}>{source?.label}</SelectTrigger>
            <SelectContent>{intent.sources.map((item) => <SelectItem key={item.id} value={item.id}>{item.label}</SelectItem>)}</SelectContent>
          </Select>
        </Field>
        {intent.kind === 'newBranch' ? <Field className="local-git-field">
          <FieldLabel htmlFor={nameId}>{c.branchName}</FieldLabel>{newName(true)}
        </Field> : worktreeDraft && <>
          <Field className="local-git-field">
            <div className="local-git-new-branch">
              <Checkbox id={newBranchId} checked={worktreeDraft.createBranch} aria-labelledby={newBranchLabelId} disabled={busy || worktreeDraft.mustCreateBranch}
                onCheckedChange={(checked) => onEdit({ createNew: checked })} />
              <FieldLabel id={newBranchLabelId} htmlFor={newBranchId}>{c.newBranchOption}</FieldLabel>
              {worktreeDraft.mustCreateBranch && <HelpTip text={fromRemote ? c.remoteWorktreeNeedsBranch : c.newBranchRequired} />}
            </div>
            {newName(worktreeDraft.createBranch, worktreeDraft.createBranch)}
          </Field>
          <Field className="local-git-field">
            <FieldLabel htmlFor={folderId}>{c.folderName}</FieldLabel>
            <Input id={folderId} className="mono" value={worktreeDraft.folder} maxLength={255}
              onChange={(event) => onEdit({ folder: event.target.value })} disabled={busy} autoComplete="off" spellCheck={false} />
          </Field>
          <Field className="local-git-field">
            <span className="local-git-field-label" id={locationId}>{c.parentFolder}</span>
            <Button className="local-git-location" data-field-focus="control" disabled={busy || stale} aria-busy={phase === 'picking' || undefined}
              aria-labelledby={`${locationId} ${locationId}-action`} aria-describedby={`${locationId}-value`}
              title={draft.parent?.path} onClick={onPickParent}>
              {phase === 'picking' ? <Spinner /> : <Icon name="folder" />}
              <span className={`truncate${draft.parent ? ' mono' : ''}`} id={`${locationId}-value`}>{draft.parent?.path ?? c.chooseParent}</span>
              <span className="local-git-location-action" id={`${locationId}-action`}>{phase === 'picking' ? c.working : t.repositoryClone.choose}</span>
            </Button>
          </Field>
          {worktreeDraft.path && <p className="local-git-path small muted">{c.destination(worktreeDraft.path)}</p>}
        </>}
        {fromRemote && <p className="small muted">{c.remoteStartLocalCopy}</p>}
      </>}
      {merge && <>
        <p className="local-git-direction mono">{intent.source.name} → {panel.owner.branch}</p><p className="local-git-path mono">{panel.owner.path}</p>
        <p>{intent.kind === 'mergeRemoteBranch' ? c.confirmRemoteMerge : c.confirmMerge}</p>
      </>}
      {intent.kind === 'fetchRemote' && <>
        {intent.remotes.length > 1 && !!fetchRemotes.length && <Field className="local-git-field">
          <FieldLabel htmlFor={sourceId}>{c.fetchRemoteLabel}</FieldLabel>
          <Select value={fetchRemote ?? null} disabled={busy} onValueChange={(remote) => onEdit({ selectedRemote: remote ?? undefined })}>
            <SelectTrigger id={sourceId}>{fetchRemote ?? c.chooseFetchRemote}</SelectTrigger>
            <SelectContent>{fetchRemotes.map((name) => <SelectItem key={name} value={name}>{name}</SelectItem>)}</SelectContent>
          </Select>
        </Field>}
        {!!fetchRemote && <p>{c.confirmFetch(fetchRemote)}</p>}
        {!fetchRemotes.length && <Alert className="local-git-error">{c.fetchRemoteUnavailable}</Alert>}
      </>}
      {intent.kind === 'deleteBranch' && <p>{c.confirmDelete(intent.tip.name, panel.owner.branch)}</p>}
      {intent.kind === 'removeWorktree' && <><p className="local-git-path mono">{intent.tree.path}</p><p>{c.confirmRemove(intent.tree.branch)}</p></>}
      {(intent.kind === 'continueMerge' || intent.kind === 'abortMerge') && <>
        <p className="local-git-direction mono">{intent.source} → {panel.owner.branch}</p>
        <p>{intent.kind === 'continueMerge' ? c.confirmContinue : c.confirmAbort}</p>
      </>}
      {intent.kind === 'mergeStatus' && <>
        {pendingMerge && <p className="local-git-direction mono">{pendingMerge.source} → {worktree.branch}</p>}
        <p>{!worktree.mergeInProgress ? c.mergeNoLongerPending
          : !pendingMerge ? c.mergeInEditor : pendingMerge.canContinue ? c.confirmContinue : c.mergeResolution}</p>
        {worktree.mergeInProgress && !!conflicts.length && <ul className="local-git-conflicts">
          {conflicts.map((file) => <li key={file.id}><Button className="secondary" title={file.path} onClick={() => onOpenConflict(file.id)}>
            <Icon name="fileCode" /><span className="mono truncate">{file.path}</span><Icon name="arrowUpRight" />
          </Button></li>)}
        </ul>}
      </>}
      {problem && <Alert className="local-git-error">{problem}</Alert>}
    </form>}
    actions={intent.kind === 'mergeStatus' ? <>
      <Button className="secondary" disabled={refreshing} onClick={onRefresh}>{t.changes.refreshChanges}</Button>
      {pendingMerge && <>
        {!pendingMerge.canAbort && <HelpTip text={c.cannotAbort} />}
        <Button className="secondary" disabled={repoBusy || !pendingMerge.canAbort}
          onClick={() => onConfirmRecovery({ kind: 'abortMerge', mergeId: pendingMerge.id, source: pendingMerge.source })}>{c.abortMerge}…</Button>
        <Button className="primary" disabled={repoBusy || !pendingMerge.canContinue}
          onClick={() => onConfirmRecovery({ kind: 'continueMerge', mergeId: pendingMerge.id, source: pendingMerge.source })}>{c.continueMerge}…</Button>
      </>}
    </> : <>
      <Button className="secondary" disabled={busy} onClick={intent.kind === 'abortMerge' || intent.kind === 'continueMerge'
        ? () => onConfirmRecovery({ kind: 'mergeStatus' }) : onDismiss}>{t.common.cancel}</Button>
      {intent.kind === 'newBranch' && source && <Button className="secondary" disabled={disabled || !draft.name.trim()}
        onClick={() => onSubmit({ kind: 'createBranch', name: draft.name.trim(), start: source.start, checkout: false })}>{c.create}</Button>}
      <Button className={destructive ? 'local-git-danger' : 'primary'} type="submit" form={formId} data-local-git-confirm
        disabled={disabled || !operation}>{phase === 'submitting' ? c.working : submitLabel}</Button>
    </>}
  />;
}