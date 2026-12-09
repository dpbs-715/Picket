import { useEffect, useRef, useState } from 'react';
import type { AppLocale } from '../../../../shared/language-protocol';
import { getMessages } from '../../../i18n';
import type { WorkbenchCommand } from '../commands';
import { pendingRemoteBinding } from '../state/remoteBinding';
import { isActiveSession, targetOf, type Repository, type Target, type Worktree } from '../state/workbench';
import type { CommandObservers } from './commandHandlers';

type BindingDraft = {
  address: string;
  phase: 'editing' | 'saving' | 'saved' | 'refreshing';
  error?: string;
};

type PanelOwner = { id: string; target: Target } & (
  | { kind: 'bind'; repositoryName: string; gitMetadataId: string }
  | { kind: 'push'; branch: string; runId: string; messageId: string; hasRemote: boolean }
);

export type RemoteBindingPanel = PanelOwner & BindingDraft & {
  onAddressChange(address: string): void;
  submit(): void;
};

interface Params {
  repository?: Repository;
  worktree?: Worktree;
  worktrees: Worktree[];
  navigationRevision: number;
  locale: AppLocale;
  repositoryReadsAvailable: boolean;
  manualBlocked: boolean;
  execute(command: WorkbenchCommand, preserveFeedback?: boolean, observers?: CommandObservers): Promise<boolean>;
}

const emptyDraft: BindingDraft = { address: '', phase: 'editing' };
const manualKey = (tree: Worktree) => JSON.stringify(['bind', tree.repositoryId, tree.worktreeId, tree.sessionId]);
const decisionKey = (pending: NonNullable<ReturnType<typeof pendingRemoteBinding>>) => JSON.stringify([
  'push', pending.target.repositoryId, pending.target.worktreeId, pending.target.sessionId, pending.runId, pending.messageId,
]);
const awaitingStatus = (draft?: BindingDraft) => draft?.phase === 'saved' || draft?.phase === 'refreshing';

export function useRemoteBinding({
  repository, worktree, worktrees, navigationRevision, locale, repositoryReadsAvailable, manualBlocked, execute,
}: Params) {
  // Only visibility follows navigation. Keep input and outcomes in memory at the
  // original checkout/decision, even when the particular form unmounts.
  const [opened, setOpened] = useState<{ id: string; navigationRevision: number }>();
  const [drafts, setDrafts] = useState<Record<string, BindingDraft>>({});
  const submitting = useRef(new Set<string>());
  const id = worktree ? manualKey(worktree) : undefined;
  const pending = worktree?.readError ? undefined : pendingRemoteBinding(worktree);
  const currentManualDraft = id ? drafts[id] : undefined;
  const manualAwaitingStatus = repository?.hasRemotes !== true && awaitingStatus(currentManualDraft);
  const manualDisabled = manualBlocked && currentManualDraft?.phase !== 'saving' && currentManualDraft?.phase !== 'refreshing';
  const anotherBindingWasSaved = worktrees.some((tree) => tree.repositoryId === repository?.id
    && tree.worktreeId !== worktree?.worktreeId && awaitingStatus(drafts[manualKey(tree)]));
  const showManual = repositoryReadsAvailable && !!worktree && (
    manualAwaitingStatus && worktree.readError?.kind !== 'notInitialized'
    || (!worktree.readError && repository?.hasRemotes === false && !anotherBindingWasSaved)
  );
  const manual: PanelOwner | undefined = showManual && id && worktree && repository && !isActiveSession(worktree)
    ? { kind: 'bind', id, repositoryName: repository.name, target: targetOf(worktree), gitMetadataId: worktree.gitMetadataId ?? '' }
    : undefined;
  const owner: PanelOwner | undefined = manual && opened?.id === manual.id && opened.navigationRevision === navigationRevision
    ? manual
    : pending && { ...pending, kind: 'push', id: decisionKey(pending), hasRemote: repository?.hasRemotes === true };

  useEffect(() => {
    const liveKeys = new Set(worktrees.flatMap((tree) => {
      const pending = pendingRemoteBinding(tree);
      return pending ? [manualKey(tree), decisionKey(pending)] : [manualKey(tree)];
    }));
    const synced = new Set(repository?.hasRemotes === true ? worktrees.filter((tree) => tree.repositoryId === repository.id).map(manualKey) : []);
    setDrafts((current) => {
      const retained = Object.entries(current).filter(([id, draft]) => submitting.current.has(id)
        || (liveKeys.has(id) && !(synced.has(id) && awaitingStatus(draft))));
      return retained.length === Object.keys(current).length ? current : Object.fromEntries(retained);
    });
  }, [worktrees, repository?.id, repository?.hasRemotes]);

  function openManual(): boolean {
    if (!manual || manualDisabled || owner?.kind === 'bind') return false;
    setOpened({ id: manual.id, navigationRevision });
    return true;
  }

  function forget(owner: PanelOwner) {
    setDrafts((current) => {
      const { [owner.id]: _, ...rest } = current;
      return rest;
    });
    setOpened((current) => current?.id === owner.id ? undefined : current);
  }

  async function submit(owner: PanelOwner, draft: BindingDraft) {
    const url = draft.address.trim();
    const checking = owner.kind === 'bind' && awaitingStatus(draft);
    if (submitting.current.has(owner.id) || (!checking && !url) || (owner.kind === 'bind' && manualBlocked)) return;
    submitting.current.add(owner.id);
    const update = (next: BindingDraft) => setDrafts((current) => ({ ...current, [owner.id]: next }));
    update({ address: draft.address, phase: checking ? 'refreshing' : 'saving' });
    const base = { requestId: crypto.randomUUID(), target: owner.target, locale };
    const command: WorkbenchCommand = owner.kind === 'push'
      ? { ...base, kind: 'runRecovery', runId: owner.runId, messageId: owner.messageId, action: { kind: 'bindRemoteAndPush', url } }
      : checking ? { ...base, kind: 'refresh' }
        : { ...base, kind: 'bindRepositoryRemote', url, gitMetadataId: owner.gitMetadataId };
    const { remoteBinding: t } = getMessages(locale);
    let rejection: string | undefined;
    let hasRemotes: boolean | undefined;
    try {
      const accepted = await execute(command, false, {
        onReject(error) { rejection = error instanceof Error ? error.message : typeof error === 'string' ? error : undefined; },
        onReply(reply) { hasRemotes = reply && 'snapshot' in reply ? reply.snapshot?.repository.hasRemotes : undefined; },
      });
      if (!accepted) {
        update({ ...draft, error: rejection ?? (checking ? t.statusNotRefreshed : t.failed) });
      } else if (owner.kind === 'push' || hasRemotes === true) {
        forget(owner);
      } else if (checking && hasRemotes === false) {
        update({ ...draft, phase: 'editing', error: t.remoteNoLongerConfigured });
      } else {
        update({ address: '', phase: 'saved', ...(checking ? { error: t.statusNotRefreshed } : {}) });
      }
    } finally {
      submitting.current.delete(owner.id);
    }
  }

  const draft = owner && (drafts[owner.id] ?? emptyDraft);
  const panel: RemoteBindingPanel | undefined = owner && draft && {
    ...owner,
    ...draft,
    onAddressChange: (address) => {
      if (!submitting.current.has(owner.id)) {
        setDrafts((current) => ({ ...current, [owner.id]: { address, phase: 'editing' } }));
      }
    },
    submit: () => { void submit(owner, draft); },
  };
  return { panel, showManual, manualAwaitingStatus, manualDisabled, openManual, closeManual: () => setOpened(undefined) };
}
