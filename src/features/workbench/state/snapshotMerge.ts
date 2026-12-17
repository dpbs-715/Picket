import type { GitBranchReply } from '../../../../shared/git-branch-protocol';
import type { LocalGitReply } from '../../../../shared/local-git-protocol';
import { isValidRepoRelativePath } from '../../../../shared/git-read-protocol';
import type { GitLocalKeepReply, GitReadReply, GitRepositorySnapshot, GitWorktree } from '../../../../shared/git-read-protocol';
import type { PersistedWorktreeState } from '../../../../shared/workbench-persistence-protocol';
import { sha256Hex } from '../../../../shared/sha256';
import { getMessages } from '../../../i18n/messages';
import { recordBranchVisit, recordRepositoryVisit } from './navigationUsage';
import {
  changeSelection,
  computeNormalUnselectedIds,
  effectiveCommitLanguageFor,
  effectiveEditorFor,
  localKeepPathsFor,
} from './selectors';
import type { RepositorySettings, WorkbenchState, Worktree } from './types';

type ScopeInputs = Pick<Worktree, 'head' | 'branch' | 'files' | 'selectedIds' | 'statusVersion' | 'scopeVersion'>;

// Keep the exact legacy encoding for existing saved submodule selections. Never
// rewrite a live action's frozen target: retries must still use its original ID.
function encodeScope(tree: ScopeInputs): string {
  const { selected, kept } = changeSelection(tree);
  return JSON.stringify([
    tree.head,
    tree.branch,
    selected.map((file) => [file.id, file.contentVersion, file.range.kind, ...(file.localKeep ? ['localKeep'] : [])]),
    ...(kept.length ? [kept.map((file) => file.id)] : []),
  ]);
}

// This bounded UI invalidation key never replaces Rust's per-file commitTokens.
export function readScopeVersion(tree: ScopeInputs): string {
  if (tree.statusVersion === undefined) return tree.scopeVersion;
  return `scope1:${sha256Hex(encodeScope(tree))}`;
}

export function normalizeWorktreeLocalKeep(incoming: GitWorktree, keepSet: ReadonlySet<string>, hasSnapshotKeepList: boolean): GitWorktree {
  const resolveKeep = (file: GitWorktree['files'][number]) =>
    hasSnapshotKeepList ? keepSet.has(file.path) : Boolean(file.localKeep ?? keepSet.has(file.path));
  const needsUpdate = incoming.files.some((file) => Boolean(file.localKeep) !== resolveKeep(file));
  if (!needsUpdate) return incoming;
  return {
    ...incoming,
    files: incoming.files.map((file) => ({
      ...file,
      localKeep: resolveKeep(file),
    })),
  };
}

export function projectWorktree(
  incoming: GitWorktree,
  previous?: Worktree,
  options: { emptyPromptText?: string; committedRemainder?: ReadonlyMap<string, string>; replacedRepository?: boolean } = {},
): Worktree {
  const { emptyPromptText, committedRemainder, replacedRepository } = options;
  // Worktree IDs identify paths, not the Git metadata currently at those paths.
  // Carry the user's prompt across replacement, never an old run or its target.
  const replaced = previous && (replacedRepository || (!incoming.readError && (
    previous.repositoryId !== incoming.repositoryId
    || (incoming.gitMetadataId !== undefined && incoming.gitMetadataId !== previous.gitMetadataId)
  )));
  const prompt = previous?.prompt ?? { text: emptyPromptText ?? '', revision: 0 };
  if (replaced) previous = undefined;
  const prior = previous && changeSelection(previous);
  const previousUnselectedSet = prior && new Set(previous?.unselectedIds ?? prior.unselectedIds);
  const selectedIds = prior
    ? incoming.files
        .filter((nextFile) => {
          const committedVersion = committedRemainder?.get(nextFile.id);
          if (committedVersion !== undefined && committedVersion === nextFile.contentVersion) return false;
          const prevFile = prior.byId.get(nextFile.id);
          if (nextFile.submodule) {
            return Boolean(prevFile?.submodule && prevFile.contentVersion === nextFile.contentVersion
              && Boolean(prevFile.localKeep) === Boolean(nextFile.localKeep) && prior.selectedIdSet.has(nextFile.id));
          }
          if (nextFile.localKeep) {
            return Boolean(prevFile?.localKeep && prior.selectedIdSet.has(nextFile.id));
          }
          return !previousUnselectedSet?.has(nextFile.id);
        })
        .map((file) => file.id)
    : incoming.files.filter((file) => !file.localKeep && !file.submodule).map((file) => file.id);
  const unselectedIds = computeNormalUnselectedIds(incoming.files, selectedIds);
  const projected: Worktree = {
    ...previous, ...incoming,
    readError: incoming.readError ? { kind: 'readFailed', detail: incoming.readError } : null,
    readIssueSequence: undefined,
    submoduleChanges: incoming.submoduleChanges,
    canRemove: incoming.canRemove,
    mergeInProgress: incoming.mergeInProgress,
    pendingMerge: incoming.pendingMerge,
    sessionId: previous?.sessionId ?? crypto.randomUUID(), scopeVersion: previous?.scopeVersion ?? incoming.statusVersion,
    selectedIds,
    unselectedIds,
    prompt,
    sessionStatus: previous?.sessionStatus ?? 'idle', messages: previous?.messages ?? [],
    activeRun: previous?.activeRun, closedRunId: previous?.closedRunId,
    dockExpanded: previous?.dockExpanded ?? false, replies: previous?.replies ?? {},
  };
  if (incoming.readError && previous) {
    return {
      ...projected,
      files: previous.files,
      selectedIds: previous.selectedIds,
      unselectedIds: previous.unselectedIds ?? computeNormalUnselectedIds(previous.files, previous.selectedIds),
      scopeVersion: previous.scopeVersion,
      prompt: previous.prompt,
    };
  }
  return { ...projected, scopeVersion: readScopeVersion(projected) };
}

function restoreDraft(tree: Worktree, saved?: PersistedWorktreeState): Worktree {
  if (!saved) return tree;
  const prompt = { text: saved.promptText, revision: 0 };
  if (saved.repositoryId !== tree.repositoryId) return { ...tree, prompt };
  if (saved.runDiscovery && saved.runDiscovery.gitMetadataId === tree.gitMetadataId) {
    tree = { ...tree, runDiscovery: saved.runDiscovery };
  }
  if (tree.readError) return { ...tree, prompt };
  const { byId } = changeSelection(tree);
  let selectedIds: string[];
  if (saved.unselectedIds) {
    const selected = new Set(saved.selectedIds);
    const unselected = new Set(saved.unselectedIds);
    selectedIds = tree.files.filter((file) => file.localKeep || file.submodule ? selected.has(file.id) : !unselected.has(file.id))
      .map((file) => file.id);
  } else {
    selectedIds = saved.selectedIds.filter((id) => byId.has(id));
  }
  if (selectedIds.length === tree.selectedIds.length && selectedIds.every((id, i) => tree.selectedIds[i] === id)) {
    // The initial projection never checks a submodule, so no pointer needs revalidation.
    return { ...tree, prompt };
  }
  let scopeVersion = readScopeVersion({ ...tree, selectedIds });
  if (scopeVersion !== saved.scopeVersion && selectedIds.some((id) => byId.get(id)?.submodule)
    && !(saved.scopeVersion.startsWith('[') && saved.scopeVersion === encodeScope({ ...tree, selectedIds }))) {
    selectedIds = selectedIds.filter((id) => !byId.get(id)?.submodule);
    scopeVersion = readScopeVersion({ ...tree, selectedIds });
  }
  return { ...tree, prompt, selectedIds, unselectedIds: computeNormalUnselectedIds(tree.files, selectedIds), scopeVersion };
}

export function mergeSnapshot(
  state: WorkbenchState, snapshot: GitRepositorySnapshot, focus: boolean,
  drafts?: ReadonlyMap<string, PersistedWorktreeState>,
): WorkbenchState {
  const previousRepository = state.repositories.find((repository) => repository.id === snapshot.repository.id);
  if ((previousRepository?.readSequence ?? -1) >= snapshot.readSequence) {
    return focus && state.worktrees.some((tree) => tree.worktreeId === snapshot.activeWorktreeId && tree.repositoryId === snapshot.repository.id)
      ? { ...state, activeWorktreeId: snapshot.activeWorktreeId }
      : state;
  }
  const replacedRepository = Boolean(previousRepository?.gitMetadataId && snapshot.repository.gitMetadataId
    && previousRepository.gitMetadataId !== snapshot.repository.gitMetadataId);
  const existingSettings = state.repositorySettings[snapshot.repository.id];
  const resolvedKeepPaths = snapshot.repository.localKeepPaths !== undefined
    ? [...new Set(snapshot.repository.localKeepPaths.filter(isValidRepoRelativePath))].sort()
    : localKeepPathsFor(state, snapshot.repository.id);
  const keepSet = new Set(resolvedKeepPaths);
  const nextRepoSetting: RepositorySettings = {
    editor: existingSettings?.editor ?? effectiveEditorFor(state, null),
    commitLanguage: existingSettings?.commitLanguage ?? state.defaultCommitLanguage,
    ...(resolvedKeepPaths.length ? { localKeepPaths: resolvedKeepPaths } : {}),
    ...(existingSettings?.customActions?.length ? { customActions: existingSettings.customActions } : {}),
    ...(existingSettings?.activeActionId ? { activeActionId: existingSettings.activeActionId } : {}),
    ...(existingSettings?.runCommands?.length ? { runCommands: existingSettings.runCommands } : {}),
    ...(existingSettings?.runSharedEnv?.length ? { runSharedEnv: existingSettings.runSharedEnv } : {}),
  };
  const repositorySettings = {
    ...state.repositorySettings,
    [snapshot.repository.id]: nextRepoSetting,
  };
  // A manual open may deliver the first live snapshot before the background scan.
  // Apply its saved scope before autosave, never on a refresh or after removal.
  const pending = state.deferredRestore;
  const initialDrafts = drafts ?? (!previousRepository && pending?.order.includes(snapshot.repository.id) ? pending.drafts : undefined);
  const previousById = new Map(state.worktrees.map((tree) => [tree.worktreeId, tree]));
  const repoSequences = new Map(state.repositories.map((repo) => [repo.id, repo.readSequence ?? -1]));
  const sameRepository = state.worktrees.filter((tree) => tree.repositoryId === snapshot.repository.id);
  const authoritative = snapshot.repository.localKeepPaths !== undefined;
  const effect = snapshot.commitSelection;
  const remaining = effect && new Map(effect.remaining.map((file) => [file.fileId, file.contentVersion]));
  const worktrees = snapshot.worktrees.flatMap((rawIncoming) => {
    const previous = previousById.get(rawIncoming.worktreeId);
    const moved = previous && previous.repositoryId !== snapshot.repository.id;
    if (moved && (rawIncoming.readError || snapshot.readSequence <= (repoSequences.get(previous.repositoryId) ?? -1))) return [];
    if (previous && snapshot.readSequence <= (previous.readIssueSequence ?? -1)) return moved ? [] : [previous];
    const incoming = normalizeWorktreeLocalKeep(rawIncoming, keepSet, authoritative);
    const tree = projectWorktree(incoming, previous, {
      emptyPromptText: state.unopenedPrompts?.[incoming.worktreeId]
        ?? (focus && !state.activeWorktreeId && incoming.worktreeId === snapshot.activeWorktreeId ? state.emptyPrompt : undefined),
      committedRemainder: effect?.worktreeId === incoming.worktreeId ? remaining : undefined,
      replacedRepository,
    });
    return [previous ? tree : restoreDraft(tree, initialDrafts?.get(tree.worktreeId))];
  });
  const claimed = new Set(worktrees.map((tree) => tree.worktreeId));
  const otherWorktrees = state.worktrees.filter((tree) => tree.repositoryId !== snapshot.repository.id && !claimed.has(tree.worktreeId));
  const displacedRepos = new Set(state.worktrees.filter((tree) => tree.repositoryId !== snapshot.repository.id && claimed.has(tree.worktreeId))
    .map((tree) => tree.repositoryId));
  const missingError = getMessages(state.locale).workbench.missingWorktreeError;
  const missing = sameRepository
    .filter((tree) =>
      !claimed.has(tree.worktreeId)
      && (
        tree.worktreeId === state.activeWorktreeId
        || tree.prompt.text.trim().length > 0
        || (!replacedRepository && (tree.sessionStatus !== 'idle' || tree.messages.length > 0))
      ),
    )
    .map((tree): Worktree => {
      if (snapshot.readSequence <= (tree.readIssueSequence ?? -1)) return tree;
      const unavailable: Worktree = { ...tree, readError: { kind: 'readFailed', detail: missingError }, readIssueSequence: undefined };
      return replacedRepository ? { ...unavailable, runDiscovery: undefined, sessionId: crypto.randomUUID(), sessionStatus: 'idle', activeRun: undefined,
        messages: [], replies: {}, dockExpanded: false } : unavailable;
    });
  const liveOwners = new Map([...otherWorktrees, ...worktrees].map((tree) => [tree.worktreeId, tree.repositoryId]));
  const nextRepoPayload = {
    ...snapshot.repository,
    hasRemotes: snapshot.repository.hasRemotes,
    ...(resolvedKeepPaths.length ? { localKeepPaths: resolvedKeepPaths } : { localKeepPaths: undefined }),
    readSequence: snapshot.readSequence,
  };
  const unopenedPrompts = state.unopenedPrompts && Object.fromEntries(Object.entries(state.unopenedPrompts).filter(([id]) => !claimed.has(id)));
  return {
    ...state,
    ...(state.unopenedPrompts ? { unopenedPrompts } : {}),
    repositorySettings,
    repositories: (previousRepository
      ? state.repositories.map((repository) => repository.id === snapshot.repository.id ? { ...repository, ...nextRepoPayload } : repository)
      : [...state.repositories, nextRepoPayload])
      .filter((repo) => !displacedRepos.has(repo.id) || otherWorktrees.some((tree) => tree.repositoryId === repo.id))
      .map((repo) => {
        const looksUpAnotherRepository = (branch: (typeof repo.branches)[number]) =>
          branch.worktreeId && liveOwners.has(branch.worktreeId) && liveOwners.get(branch.worktreeId) !== repo.id;
        return repo.branches.some(looksUpAnotherRepository)
          ? { ...repo, branches: repo.branches.map((branch) => looksUpAnotherRepository(branch) ? { ...branch, worktreeId: undefined } : branch) }
          : repo;
      }),
    worktrees: [...otherWorktrees, ...worktrees, ...missing],
    activeWorktreeId: focus && claimed.has(snapshot.activeWorktreeId) ? snapshot.activeWorktreeId : state.activeWorktreeId,
  };
}

export function applyLocalKeepUpdate(
  state: WorkbenchState,
  repositoryId: string,
  paths: string[],
  keep: boolean,
): WorkbenchState {
  const validPaths = paths.filter(isValidRepoRelativePath);
  if (!repositoryId || !validPaths.length) return state;
  const keepSet = new Set(localKeepPathsFor(state, repositoryId));
  let mutated = false;
  for (const path of validPaths) {
    if (keep && !keepSet.has(path)) {
      keepSet.add(path);
      mutated = true;
    } else if (!keep && keepSet.has(path)) {
      keepSet.delete(path);
      mutated = true;
    }
  }
  const hasFileMismatch = state.worktrees.some(
    (tree) => tree.repositoryId === repositoryId && tree.files.some((file) => Boolean(file.localKeep) !== keepSet.has(file.path)),
  );
  if (!mutated && !hasFileMismatch) return state;
  const nextKeepList = [...keepSet].sort();
  const existingSettings = state.repositorySettings[repositoryId];
  const repositorySettings: Record<string, RepositorySettings> = {
    ...state.repositorySettings,
    [repositoryId]: {
      editor: effectiveEditorFor(state, repositoryId),
      commitLanguage: effectiveCommitLanguageFor(state, repositoryId),
      ...(nextKeepList.length ? { localKeepPaths: nextKeepList } : {}),
      ...(existingSettings?.customActions?.length ? { customActions: existingSettings.customActions } : {}),
      ...(existingSettings?.activeActionId ? { activeActionId: existingSettings.activeActionId } : {}),
      ...(existingSettings?.runCommands?.length ? { runCommands: existingSettings.runCommands } : {}),
      ...(existingSettings?.runSharedEnv?.length ? { runSharedEnv: existingSettings.runSharedEnv } : {}),
    },
  };
  const repositories = state.repositories.map((repo) =>
    repo.id === repositoryId
      ? { ...repo, ...(nextKeepList.length ? { localKeepPaths: nextKeepList } : { localKeepPaths: undefined }) }
      : repo,
  );
  const worktrees = state.worktrees.map((tree) => {
    if (tree.repositoryId !== repositoryId) return tree;
    const newlyKeptIds = new Set<string>();
    const newlyNormalIds = new Set<string>();
    const files = tree.files.map((file) => {
      const isKept = keepSet.has(file.path);
      if (isKept && !file.localKeep) newlyKeptIds.add(file.id);
      if (!isKept && file.localKeep && !file.submodule) newlyNormalIds.add(file.id);
      return Boolean(file.localKeep) === isKept ? file : { ...file, localKeep: isKept };
    });
    let selectedIds = newlyKeptIds.size > 0
      ? tree.selectedIds.filter((id) => !newlyKeptIds.has(id))
      : tree.selectedIds;
    if (newlyNormalIds.size > 0) {
      const existing = new Set(selectedIds);
      const added = files.filter((file) => newlyNormalIds.has(file.id) && !existing.has(file.id)).map((file) => file.id);
      if (added.length > 0) {
        selectedIds = [...selectedIds, ...added];
      }
    }
    const unselectedIds = computeNormalUnselectedIds(files, selectedIds);
    const scopeVersion = readScopeVersion({ ...tree, files, selectedIds });
    return {
      ...tree,
      files,
      selectedIds,
      unselectedIds,
      scopeVersion,
    };
  });
  return {
    ...state,
    repositorySettings,
    repositories,
    worktrees,
    settingsModified: true,
  };
}

export function finishRepositoryLocalKeep(
  state: WorkbenchState,
  repositoryId: string,
  reply: GitLocalKeepReply,
): WorkbenchState {
  if (reply.snapshot.repository.id !== repositoryId || !state.worktrees.some((tree) =>
    tree.repositoryId === repositoryId && tree.worktreeId === reply.target.worktreeId
    && tree.sessionId === reply.target.sessionId,
  )) return state;
  return mergeSnapshot(state, reply.snapshot, false);
}

export function finishRepositoryBranch(state: WorkbenchState, repositoryId: string, reply: GitBranchReply | LocalGitReply): WorkbenchState {
  const request = state.repositoryBranches?.[repositoryId];
  if (!request || request.requestId !== reply.requestId) return state;
  const repositoryBranches = { ...state.repositoryBranches }; delete repositoryBranches[repositoryId];
  let next = { ...state, repositoryBranches };
  const { snapshot } = reply;
  if (!snapshot || snapshot.repository.id !== repositoryId) return next;
  const lastRead = state.repositories.find((repo) => repo.id === repositoryId)?.readSequence;
  const removedId = reply.kind === 'localGit' && (lastRead ?? -1) < snapshot.readSequence ? reply.removedWorktreeId : undefined;
  const removedTree = removedId && state.worktrees.find((tree) => tree.worktreeId === removedId && tree.repositoryId === repositoryId);
  if (removedTree && !snapshot.worktrees.some((tree) => tree.worktreeId === removedId)) {
    next = { ...next, worktrees: next.worktrees.filter((tree) => tree !== removedTree),
      ...(removedTree.prompt.text.trim() ? { unopenedPrompts: { ...next.unopenedPrompts, [removedTree.worktreeId]: removedTree.prompt.text } } : {}) };
  }
  const focus = request.navigationRevision === state.navigationRevision || (removedTree && removedId === state.activeWorktreeId) === true;
  const merged = mergeSnapshot(next, snapshot, focus);
  if (!focus || (lastRead ?? -1) >= snapshot.readSequence) return merged;
  const destination = merged.worktrees.find((tree) => tree.worktreeId === snapshot.activeWorktreeId && tree.repositoryId === repositoryId);
  const previous = state.worktrees.find((tree) => tree.worktreeId === state.activeWorktreeId);
  if (!destination || (previous?.worktreeId === destination.worktreeId && previous.branch === destination.branch && !previous.detached)) {
    return merged;
  }
  return recordBranchVisit(merged, destination);
}

export function finishRepositoryRead(state: WorkbenchState, key: string, reply: GitReadReply): WorkbenchState {
  const request = state.repositoryReads[key];
  if (!request || request.requestId !== reply.requestId) return state;
  const repositoryReads = { ...state.repositoryReads }; delete repositoryReads[key];
  const next = { ...state, repositoryReads };
  if (!reply.snapshot) return next;
  const focus = key === 'open' && request.navigationRevision === state.navigationRevision;
  const merged = mergeSnapshot(next, reply.snapshot, focus);
  const repositoryId = reply.snapshot.repository.id;
  const opened = focus && merged.worktrees.some((tree) =>
    tree.worktreeId === merged.activeWorktreeId && tree.repositoryId === repositoryId && !tree.readError,
  );
  return opened ? recordRepositoryVisit(merged, repositoryId) : merged;
}
