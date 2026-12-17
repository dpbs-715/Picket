import { describe, expect, it } from 'vitest';
import { fixture } from '../testing/fixtures';
import { branchCreationIntent, branchDraft, describeWorktreeDraft, fetchRemoteRequest } from './branchManagement';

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
