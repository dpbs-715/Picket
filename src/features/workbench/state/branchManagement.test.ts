import { describe, expect, it } from 'vitest';
import { fixture } from '../testing/fixtures';
import { activationFetchRequest, branchCreationIntent, branchDraft, describeWorktreeDraft, fetchRemoteRequest } from './branchManagement';

const current = fixture().worktrees[0];
const head = 'a'.repeat(40);
const branches = [{ name: current.branch, head, worktreeId: current.worktreeId }, { name: 'feat/free', head }];
const parent = { id: 'native-folder', path: '/test/worktrees' };

function creation(from?: string) {
  const intent = branchCreationIntent('newWorktree', current, branches, current.branch, from);
  if (!('sources' in intent)) throw new Error('Expected worktree creation');
  return { source: intent.sources.find((source) => source.id === intent.defaultSource)!, draft: { ...branchDraft(intent), parent } };
}

it('binds Fetch to one configured remote and rejects a stale picker target', () => {
  const state = fixture();
  const owner = { ...current, branchToken: 'branch-token', gitMetadataId: 'metadata' };
  state.activeWorktreeId = owner.worktreeId;
  state.worktrees = [owner];
  const repo = state.repositories.find((repo) => repo.id === owner.repositoryId)!;
  repo.remotes = ['upstream', 'other'];
  expect(fetchRemoteRequest(state, owner, 'other', 'fetch-1')).toMatchObject({
    requestId: 'fetch-1', branchToken: 'branch-token', gitMetadataId: 'metadata',
    target: { repositoryId: owner.repositoryId, worktreeId: owner.worktreeId, sessionId: owner.sessionId, scopeVersion: owner.scopeVersion },
    operation: { kind: 'fetchRemote', remote: 'other' },
  });
  expect(fetchRemoteRequest(state, owner, 'origin', 'fetch-2')).toBeUndefined();
  for (const change of [{ branchToken: 'changed' }, { gitMetadataId: 'replaced' }, { sessionId: 'new-session' },
    { scopeVersion: 'new-scope' }, { mergeInProgress: true }]) {
    state.worktrees = [{ ...owner, ...change }];
    expect(fetchRemoteRequest(state, owner, 'upstream', 'fetch-3')).toBeUndefined();
  }
  state.worktrees = [owner];
  repo.remotes = [];
  expect(fetchRemoteRequest(state, owner, 'upstream', 'fetch-4')).toBeUndefined();
});

it('only auto-fetches the accepted activation read for an idle checkout with a tracked upstream', () => {
  const state = fixture();
  const owner = state.worktrees.find((tree) => tree.worktreeId === 'pay-tree')!;
  state.activeWorktreeId = owner.worktreeId;
  owner.branchToken = 'after-local-edit';
  owner.gitMetadataId = 'checkout';
  const repo = state.repositories.find((repo) => repo.id === owner.repositoryId)!;
  repo.readSequence = 8;
  repo.remotes = ['other', 'upstream'];
  const read = { repositoryId: repo.id, worktreeId: owner.worktreeId, sessionId: owner.sessionId, gitMetadataId: owner.gitMetadataId, readSequence: 8 };
  const request = () => activationFetchRequest(state, read, 'activation');
  expect(request()).toMatchObject({ branchToken: 'after-local-edit', target: { scopeVersion: owner.scopeVersion },
    operation: { kind: 'fetchUpstream', upstream: 'upstream/feat/pay' } });
  const list = () => activationFetchRequest(state, read, 'menu', 'branchList');
  expect(list()?.operation).toEqual({ kind: 'fetchBranchList', remote: 'upstream' });
  for (const change of [{ readSequence: 7 }, { sessionId: 'old' }, { gitMetadataId: 'old' }, { repositoryId: 'other' }, { worktreeId: 'fix-tree' }]) {
    expect(activationFetchRequest(state, { ...read, ...change }, 'stale')).toBeUndefined();
    expect(activationFetchRequest(state, { ...read, ...change }, 'stale', 'branchList')).toBeUndefined();
  }
  for (const change of [{ detached: true }, { mergeInProgress: true }, { readError: { kind: 'notInitialized' } },
    { remote: { kind: 'missing', reason: 'untracked' } }, { remote: { kind: 'error', reason: 'unavailable' } }] as const) {
    const changed = { ...state, worktrees: [{ ...owner, ...change }] };
    expect(activationFetchRequest(changed, read, 'skip')).toBeUndefined();
    expect(activationFetchRequest(changed, read, 'skip', 'branchList')).toBeUndefined();
  }
  const sibling = state.worktrees.find((tree) => tree.worktreeId === 'fix-tree')!;
  sibling.sessionStatus = 'running';
  expect(request()).toBeUndefined();
  expect(list()).toBeUndefined();
  sibling.sessionStatus = 'idle';
  repo.remotes = ['other'];
  expect(request()).toBeUndefined();
  owner.remote = { kind: 'missing', reason: 'untracked' };
  expect(list()?.operation).toEqual({ kind: 'fetchBranchList', remote: 'other' });
  repo.remotes = ['other', 'upstream'];
  owner.remote = { kind: 'error', reason: 'tracking ref missing' };
  repo.branches.find((branch) => branch.name === owner.branch)!.upstream = 'upstream/feat/pay';
  expect(list()?.operation).toEqual({ kind: 'fetchBranchList', remote: 'upstream' });
  expect(request()).toBeUndefined();
  repo.remotes = [];
  expect(list()).toBeUndefined();
});

describe('New Worktree draft', () => {
  it('starts on the current branch and requires a different branch for the new directory', () => {
    const { source, draft } = creation();
    expect(source.label).toBe(current.branch);
    expect(describeWorktreeDraft(source, draft)).toMatchObject({ mustCreateBranch: true, createBranch: true, operation: undefined });
    expect(describeWorktreeDraft(source, { ...draft, name: 'feat/parallel' })).toMatchObject({
      path: '/test/worktrees/feat-parallel',
      operation: { kind: 'createWorktree', parentId: parent.id, folder: 'feat-parallel', branch: {
        kind: 'new', name: 'feat/parallel', start: { kind: 'branch', tip: { name: current.branch, head } },
      } },
    });
  });

  it('can check out an unused branch or use it as the starting point for a new one', () => {
    const { source, draft } = creation('feat/free');
    expect(describeWorktreeDraft(source, draft)).toMatchObject({ mustCreateBranch: false,
      operation: { branch: { kind: 'existing', tip: { name: 'feat/free', head } } } });
    expect(describeWorktreeDraft(source, { ...draft, createNew: true, name: 'feat/new', folder: 'custom-folder' })).toMatchObject({
      folder: 'custom-folder', operation: { branch: { kind: 'new', name: 'feat/new' } },
    });
    expect(describeWorktreeDraft(source, { ...draft, folder: '../not-a-name' }).operation).toBeUndefined();
  });
});
