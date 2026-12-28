import type { LocalGitOperation } from '../../../../shared/local-git-protocol';
import type { Repository } from './types';

const UPSTREAM_FRESH_MS = 30_000;
const BRANCH_LIST_FRESH_MS = 60_000;
// A single return to the window can emit both visibility and focus events,
// including when an offline fetch fails immediately.
const FAILURE_COOLDOWN_MS = 10_000;

type Fetch = Extract<LocalGitOperation, { kind: 'fetchUpstream' | 'fetchBranchList' | 'fetchRemote' }>;
type Receipt = { at: number; success: boolean };

function key(repo: Repository, remote: string, upstream?: string) {
  return JSON.stringify([repo.id, repo.gitMetadataId, remote, upstream]);
}

// Only the common repository owns remote-tracking refs. Linked worktrees
// share a full fetch, but an upstream fetch never refreshes the branch list.
export class FetchHistory {
  constructor(private readonly receipts = new Map<string, Receipt>()) {}

  listFailed(repo: Repository) {
    return repo.remotes?.some((remote) => this.receipts.get(key(repo, remote))?.success === false) ?? false;
  }

  private keys(repo: Repository, operation: Fetch) {
    if (operation.kind !== 'fetchUpstream') return { exact: key(repo, operation.remote) };
    const remote = repo.remotes?.find((name) => operation.upstream.startsWith(`${name}/`));
    if (remote) return { exact: key(repo, remote, operation.upstream), full: key(repo, remote) };
  }

  shouldFetch(repo: Repository, operation: Fetch, now: number) {
    if (operation.kind === 'fetchRemote') return true;
    const keys = this.keys(repo, operation);
    if (!keys) return false;
    const exact = this.receipts.get(keys.exact);
    const full = keys.full ? this.receipts.get(keys.full) : undefined;
    const last = full?.success && (!exact || full.at > exact.at) ? full : exact;
    if (!last) return true;
    const ttl = operation.kind === 'fetchUpstream' ? UPSTREAM_FRESH_MS : BRANCH_LIST_FRESH_MS;
    return now - last.at >= (last.success ? ttl : FAILURE_COOLDOWN_MS);
  }

  withResult(repo: Repository, operation: Fetch, success: boolean, now: number) {
    const keys = this.keys(repo, operation);
    if (!keys) return this;
    const next = new Map<string, Receipt>();
    for (const [id, receipt] of this.receipts) {
      if (now - receipt.at < BRANCH_LIST_FRESH_MS) next.set(id, receipt);
    }
    next.set(keys.exact, { at: now, success });
    return new FetchHistory(next);
  }
}
