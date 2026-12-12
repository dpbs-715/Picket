import type { TrayRepositorySummary, TraySessionStatus } from '../../../shared/tray-protocol';

export const AUTO_FOLD_REPO_THRESHOLD = 5;

const URGENT_RANK: Record<TraySessionStatus, number> = {
  conflict: 0,
  needsDecision: 1,
  pushFailed: 2,
  waitingManual: 3,
  running: 4,
  idle: 5,
  done: 5,
};

export function isTrayRepoUrgent(repo: TrayRepositorySummary): boolean {
  return URGENT_RANK[repo.sessionStatus] < 5;
}

export function isTrayRepoNeedsDock(repo: TrayRepositorySummary): boolean {
  return repo.sessionStatus === 'conflict'
    || repo.sessionStatus === 'needsDecision'
    || repo.sessionStatus === 'pushFailed'
    || repo.sessionStatus === 'waitingManual';
}

export function isTrayRepoCleanIdle(repo: TrayRepositorySummary): boolean {
  return !isTrayRepoUrgent(repo)
    && !repo.readError
    && !repo.detached
    && repo.changeCount === 0
    && repo.ahead === 0
    && repo.behind === 0;
}

function repoSortTuple(repo: TrayRepositorySummary): [number, number, number] {
  const urgentRank = URGENT_RANK[repo.sessionStatus];
  if (urgentRank < 5) {
    return [0, urgentRank, repo.active ? 0 : 1];
  }
  if (!isTrayRepoCleanIdle(repo)) {
    const subRank = repo.readError ? 0 : repo.detached ? 1 : repo.changeCount > 0 ? 2 : 3;
    return [1, repo.active ? 0 : 1, subRank];
  }
  return [2, repo.active ? 0 : 1, 0];
}

export function sortTrayRepositories(
  repositories: readonly TrayRepositorySummary[],
): TrayRepositorySummary[] {
  return repositories
    .map((repo, index) => ({ repo, index, key: repoSortTuple(repo) }))
    .sort((a, b) => {
      if (a.key[0] !== b.key[0]) return a.key[0] - b.key[0];
      if (a.key[1] !== b.key[1]) return a.key[1] - b.key[1];
      if (a.key[2] !== b.key[2]) return a.key[2] - b.key[2];
      return a.index - b.index;
    })
    .map((entry) => entry.repo);
}

export interface PartitionedTrayRepositories {
  primary: TrayRepositorySummary[];
  foldedClean: TrayRepositorySummary[];
}

/**
 * Sorts repositories by urgency and auto-folds completely clean idle workspaces into a single
 * collapsible row when more than `AUTO_FOLD_REPO_THRESHOLD` (5) repositories are open.
 */
export function partitionTrayRepositories(
  repositories: readonly TrayRepositorySummary[],
): PartitionedTrayRepositories {
  const sorted = sortTrayRepositories(repositories);
  if (sorted.length <= AUTO_FOLD_REPO_THRESHOLD) {
    return { primary: sorted, foldedClean: [] };
  }

  const nonClean: TrayRepositorySummary[] = [];
  const clean: TrayRepositorySummary[] = [];
  for (const repo of sorted) {
    if (isTrayRepoCleanIdle(repo)) {
      clean.push(repo);
    } else {
      nonClean.push(repo);
    }
  }

  // If every single repository is clean, keep the top (active/first) card visible so the popover
  // never collapses down to a lone disclosure bar.
  if (nonClean.length === 0) {
    if (clean.length <= 2) {
      return { primary: sorted, foldedClean: [] };
    }
    return { primary: [clean[0]], foldedClean: clean.slice(1) };
  }

  // Do not replace a single clean card with a disclosure row.
  if (clean.length < 2) {
    return { primary: sorted, foldedClean: [] };
  }

  return { primary: nonClean, foldedClean: clean };
}
