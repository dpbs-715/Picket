import { describe, expect, it } from 'vitest';
import { fixture } from '../testing/fixtures';
import { branchCreationIntent, branchDraft, describeWorktreeDraft } from './branchManagement';

const current = fixture().worktrees[0];
const head = 'a'.repeat(40);
const branches = [{ name: current.branch, head, worktreeId: current.worktreeId }, { name: 'feat/free', head }];
const parent = { id: 'native-folder', path: '/test/worktrees' };

function creation(from?: string) {
  const intent = branchCreationIntent('newWorktree', current, branches, current.branch, from);
  if (!('sources' in intent)) throw new Error('Expected worktree creation');
  return { source: intent.sources.find((source) => source.id === intent.defaultSource)!, draft: { ...branchDraft(intent), parent } };
}

it('defaults Fetch only when the repository has one remote', () => {
  expect(branchDraft({ kind: 'fetchRemote', remotes: ['origin'] }).selectedRemote).toBe('origin');
  expect(branchDraft({ kind: 'fetchRemote', remotes: ['origin', 'upstream'] }).selectedRemote).toBeUndefined();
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
