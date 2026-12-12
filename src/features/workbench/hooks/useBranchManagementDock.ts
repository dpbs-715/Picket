import { useId, useRef, useState, type RefObject } from 'react';
import type { LocalGitOperation } from '../../../../shared/local-git-protocol';
import { getMessages } from '../../../i18n';
import type { RepositoryService } from '../services';
import { branchDraft, type BranchManagementDraft, type BranchManagementIntent } from '../state/branchManagement';
import { targetOf, type Target, type WorkbenchState, type Worktree } from '../state/workbench';
import type { useWorkbenchCommands } from './useWorkbenchCommands';

interface PanelOwner {
  key: string;
  target: Target;
  gitMetadataId?: string;
  branchToken?: string | null;
  branch: string;
  path: string;
}

export interface BranchManagementPanel {
  id: string;
  owner: PanelOwner;
  intent: BranchManagementIntent;
  draft: BranchManagementDraft;
  phase: 'editing' | 'picking' | 'submitting';
  error?: string;
}

const ownerKey = (tree: Worktree) => JSON.stringify([tree.repositoryId, tree.worktreeId, tree.sessionId, tree.gitMetadataId]);

export function useBranchManagementDock({ backend, state, latestState, worktree, execute }: {
  backend: Pick<RepositoryService, 'pickWorktreeParent'>;
  state: WorkbenchState;
  latestState: RefObject<WorkbenchState>;
  worktree?: Worktree;
  execute: ReturnType<typeof useWorkbenchCommands>['execute'];
}) {
  const [panels, setPanels] = useState<Record<string, BranchManagementPanel>>({});
  const [opened, setOpened] = useState<{ id: string; navigationRevision: number }>();
  const operationGuard = useRef(new Set<string>());
  const prefix = useId();
  const sequence = useRef(0);
  const key = worktree && ownerKey(worktree);
  const panel = key ? panels[key] : undefined;
  const expanded = !!panel && opened?.id === panel.id && opened.navigationRevision === state.navigationRevision;
  const stale = !!panel && panel.intent.kind !== 'mergeStatus' && (!!worktree?.readError || worktree?.branchToken !== panel.owner.branchToken);

  function update(owner: BranchManagementPanel, apply: (current: BranchManagementPanel) => BranchManagementPanel) {
    setPanels((previous) => {
      const current = previous[owner.owner.key];
      return current?.id === owner.id ? { ...previous, [owner.owner.key]: apply(current) } : previous;
    });
  }

  function hide() { setOpened(undefined); }

  function show(current: BranchManagementPanel) {
    setOpened({ id: current.id, navigationRevision: latestState.current.navigationRevision });
  }

  function discard(current: BranchManagementPanel) {
    if (operationGuard.current.has(current.id)) return;
    setPanels((previous) => {
      if (previous[current.owner.key]?.id !== current.id) return previous;
      const next = { ...previous };
      delete next[current.owner.key];
      return next;
    });
    setOpened((visible) => visible?.id === current.id ? undefined : visible);
  }

  function open(intent: BranchManagementIntent, replace = false): boolean {
    if (!backend.pickWorktreeParent || !key || !worktree) return false;
    if (panel && operationGuard.current.has(panel.id)) {
      show(panel);
      return true;
    }
    if (!replace && panel && !stale && JSON.stringify(panel.intent) === JSON.stringify(intent)) {
      show(panel);
      return true;
    }
    const next: BranchManagementPanel = {
      id: `${prefix}-${++sequence.current}`,
      owner: { key, target: targetOf(worktree), branchToken: worktree.branchToken, gitMetadataId: worktree.gitMetadataId,
        branch: worktree.branch, path: worktree.path },
      intent,
      draft: branchDraft(intent),
      phase: 'editing',
    };
    // Drafts follow their own checkouts. Drop records for departed checkouts, not the current user's input.
    const liveKeys = new Set(latestState.current.worktrees.map(ownerKey));
    setPanels((previous) => ({
      ...Object.fromEntries(Object.entries(previous).filter(([id, value]) => liveKeys.has(id) || operationGuard.current.has(value.id))),
      [key]: next,
    }));
    show(next);
    return true;
  }

  function edit(current: BranchManagementPanel, patch: Partial<BranchManagementDraft>) {
    if (!operationGuard.current.has(current.id)) update(current, (panel) => ({ ...panel, draft: { ...panel.draft, ...patch }, error: undefined }));
  }

  function verifyOwner(current: BranchManagementPanel) {
    const live = latestState.current;
    const active = live.worktrees.find((tree) => tree.worktreeId === live.activeWorktreeId);
    if (!active || active.readError || ownerKey(active) !== current.owner.key || active.branchToken !== current.owner.branchToken
      || !current.owner.branchToken || !current.owner.gitMetadataId) throw new Error(getMessages(live.locale).localGit.stale);
    return { branchToken: current.owner.branchToken, gitMetadataId: current.owner.gitMetadataId, locale: live.locale };
  }

  async function pickParent(current: BranchManagementPanel) {
    if (operationGuard.current.has(current.id) || !backend.pickWorktreeParent) return;
    operationGuard.current.add(current.id);
    update(current, (panel) => ({ ...panel, phase: 'picking', error: undefined }));
    try {
      const { locale } = verifyOwner(current);
      const parent = await backend.pickWorktreeParent({ target: current.owner.target, requestId: crypto.randomUUID(), locale });
      update(current, (panel) => ({ ...panel, phase: 'editing', draft: parent ? { ...panel.draft, parent } : panel.draft }));
    } catch (error) {
      update(current, (panel) => ({ ...panel, phase: 'editing', error: error instanceof Error ? error.message : getMessages(latestState.current.locale).localGit.failure }));
    } finally {
      operationGuard.current.delete(current.id);
    }
  }

  async function submit(current: BranchManagementPanel, operation: LocalGitOperation) {
    if (operationGuard.current.has(current.id)) return;
    operationGuard.current.add(current.id);
    update(current, (panel) => ({ ...panel, phase: 'submitting', error: undefined }));
    let failure: unknown;
    let mergePending = false;
    try {
      const scope = verifyOwner(current);
      const currentRevision = latestState.current.navigationRevision;
      // A Git write reserves one navigation revision for its result. Follow that
      // reservation, but still let later navigation or an explicit collapse win.
      setOpened((visible) => visible?.id === current.id && visible.navigationRevision === currentRevision
        ? { ...visible, navigationRevision: currentRevision + 1 } : visible);
      const accepted = await execute({ kind: 'localGit', target: current.owner.target, requestId: crypto.randomUUID(), operation, ...scope }, false, {
        onReject: (error) => { failure = error; },
        onReply: (reply) => { mergePending = !!reply && 'kind' in reply && reply.kind === 'localGit' && reply.outcome === 'mergePending'; },
      });
      if (!accepted) {
        if (failure === undefined) setOpened((visible) => visible?.id === current.id && visible.navigationRevision === currentRevision + 1
          ? { ...visible, navigationRevision: currentRevision } : visible);
        throw failure ?? new Error(getMessages(scope.locale).localGit.failure);
      }
      if (mergePending) {
        // Keep the existing visibility. A late conflict belongs to the original checkout,
        // and must not open the panel if the user collapsed it or navigated away.
        update(current, (panel) => ({ ...panel, phase: 'editing', error: undefined, intent: { kind: 'mergeStatus' } }));
      } else {
        operationGuard.current.delete(current.id);
        discard(current);
      }
    } catch (error) {
      update(current, (panel) => ({ ...panel, phase: 'editing', error: error instanceof Error ? error.message : getMessages(latestState.current.locale).localGit.failure }));
    } finally {
      operationGuard.current.delete(current.id);
    }
  }

  return { panel, expanded, stale, enabled: !!backend.pickWorktreeParent, open, hide, show, discard, edit, pickParent, submit };
}