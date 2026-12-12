import { useRef, useState, type RefObject } from 'react';
import type { CloneDestination, CloneOutcome, CloneProgress, RepositorySnapshot } from '../../../../shared/generated';
import { getMessages } from '../../../i18n';
import type { RepositoryCloneBackend } from '../services';
import type { WorkbenchState } from '../state/workbench';

export type CloneStage =
  | { kind: 'editing'; error?: string; cancelled?: boolean }
  | { kind: 'picking' }
  | { kind: 'cloning'; requestId: string; progress?: CloneProgress; cancelling?: boolean; error?: string }
  | { kind: 'saved'; requestId: string; path: string; opening?: boolean; error?: string };

interface CloneDraft { url: string; customName?: string; destination?: CloneDestination }

const emptyDraft: CloneDraft = { url: '' };
const messageOf = (error: unknown, fallback: string) => error instanceof Error && error.message ? error.message : fallback;

function suggestedName(url: string): string {
  const value = url.trim();
  try {
    const path = value.includes('://') ? new URL(value).pathname : value.split(':').slice(1).join(':');
    const leaf = decodeURIComponent(path.split('/').filter(Boolean).at(-1) ?? '').replace(/\.git$/i, '');
    return /[/\\:]/.test(leaf) || leaf === '..' || leaf === '.' ? '' : leaf;
  } catch { return ''; }
}

export function useRepositoryClone({ backend, latestState, pickerBlocked, canFocus, onOpened }: {
  backend?: RepositoryCloneBackend;
  latestState: RefObject<WorkbenchState>;
  pickerBlocked(): boolean;
  canFocus(): boolean;
  onOpened(snapshot: RepositorySnapshot, focusAtRevision?: number): void;
}) {
  const [draft, setDraft] = useState<CloneDraft>(emptyDraft);
  const [stage, setStage] = useState<CloneStage>({ kind: 'editing' });
  const [visibleAt, setVisibleAt] = useState<number>();
  const visibleRevision = useRef<number | undefined>(undefined);
  const operation = useRef<string | undefined>(undefined);
  const cancelling = useRef<string | undefined>(undefined);
  const presentation = useRef({ canFocus, onOpened });
  presentation.current = { canFocus, onOpened };
  const isLocked = () => operation.current !== undefined;
  const locale = () => latestState.current.locale;
  const visible = visibleAt === latestState.current.navigationRevision;
  const folderName = draft.customName ?? suggestedName(draft.url);
  const locked = stage.kind === 'picking' || stage.kind === 'cloning' || (stage.kind === 'saved' && !!stage.opening);
  const destinationPath = draft.destination && folderName.trim()
    ? `${draft.destination.path.replace(/\/$/, '')}/${folderName.trim()}` : undefined;

  function open() {
    if (!backend || pickerBlocked()) return false;
    visibleRevision.current = latestState.current.navigationRevision;
    setVisibleAt(visibleRevision.current);
    return true;
  }

  function hide() {
    visibleRevision.current = undefined;
    setVisibleAt(undefined);
  }

  function discard() {
    if (isLocked()) return;
    setDraft(emptyDraft);
    setStage({ kind: 'editing' });
    hide();
  }

  function edit(patch: Partial<CloneDraft>) {
    if (isLocked()) return;
    setDraft((current) => ({ ...current, ...patch }));
    setStage({ kind: 'editing' });
  }

  async function pickDestination() {
    if (!backend || isLocked() || pickerBlocked()) return;
    const requestId = crypto.randomUUID();
    operation.current = requestId;
    setStage({ kind: 'picking' });
    try {
      const destination = await backend.pickDestination({ requestId, locale: locale() });
      if (destination) setDraft((current) => ({ ...current, destination }));
      setStage({ kind: 'editing' });
    } catch (error) {
      setStage({ kind: 'editing', error: messageOf(error, getMessages(locale()).repositoryClone.pickFailed) });
    } finally { operation.current = undefined; }
  }

  function settle(outcome: CloneOutcome, requestId: string) {
    if (outcome.kind === 'cancelled') {
      setStage({ kind: 'editing', cancelled: true });
      return;
    }
    if (!outcome.snapshot) {
      setStage({ kind: 'saved', requestId, path: outcome.path });
      return;
    }
    const focusAtRevision = presentation.current.canFocus() && visibleRevision.current === latestState.current.navigationRevision
      ? visibleRevision.current : undefined;
    presentation.current.onOpened(outcome.snapshot, focusAtRevision);
    hide();
    setStage({ kind: 'editing' });
    setDraft(emptyDraft);
  }

  async function start() {
    if (!backend || isLocked() || pickerBlocked() || stage.kind !== 'editing' || !draft.destination
      || !draft.url.trim() || !folderName.trim()) return;
    const requestId = crypto.randomUUID();
    operation.current = requestId;
    setStage({ kind: 'cloning', requestId });
    try {
      const outcome = await backend.start({ requestId, locale: locale(), destinationToken: draft.destination.token,
        url: draft.url.trim(), folderName: folderName.trim() }, (progress) => {
        if (operation.current !== requestId) return;
        setStage((current) => current.kind === 'cloning' && current.requestId === requestId ? { ...current, progress } : current);
      });
      settle(outcome, requestId);
    } catch (error) {
      setStage({ kind: 'editing', error: messageOf(error, getMessages(locale()).repositoryClone.failed) });
    } finally {
      operation.current = undefined;
      cancelling.current = undefined;
    }
  }

  async function cancel() {
    if (!backend || stage.kind !== 'cloning' || !stage.progress || stage.progress.phase === 'opening'
      || cancelling.current || operation.current !== stage.requestId) return;
    const { requestId } = stage;
    cancelling.current = requestId;
    setStage({ ...stage, cancelling: true, error: undefined });
    function release(error?: string) {
      if (cancelling.current !== requestId) return;
      cancelling.current = undefined;
      setStage((current) => current.kind === 'cloning' && current.requestId === requestId
        ? { ...current, cancelling: false, error } : current);
    }
    try {
      if (!await backend.cancel({ requestId, locale: locale() })) release();
    } catch (error) { release(messageOf(error, getMessages(locale()).repositoryClone.failed)); }
  }

  async function retryOpen() {
    if (!backend || isLocked() || pickerBlocked() || stage.kind !== 'saved') return;
    const { requestId } = stage;
    operation.current = requestId;
    setStage({ ...stage, opening: true, error: undefined });
    try {
      const outcome = await backend.reopen({ requestId, locale: locale() });
      if (outcome.kind === 'cloned') settle(outcome, requestId);
      else setStage({ ...stage, opening: false });
    } catch (error) {
      setStage({ ...stage, opening: false, error: messageOf(error, getMessages(locale()).repositoryClone.openFailed) });
    } finally { operation.current = undefined; }
  }

  return {
    visible, locked, isLocked, stage, draft, folderName, destinationPath, open, hide, discard,
    pickDestination, start, cancel, retryOpen,
    setUrl: (url: string) => edit({ url }),
    setFolderName: (customName: string) => edit({ customName }),
  };
}

export type RepositoryClonePanel = ReturnType<typeof useRepositoryClone>;
