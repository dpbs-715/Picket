import { Workbench } from '../Workbench';
import { disconnectedBackend, type WorkbenchBackend } from '../commands';
import { fixture } from './fixtures';

// Development-only previews of the two feedback surfaces, with no Git or model calls.
const previewBackend: WorkbenchBackend = {
  ...disconnectedBackend,
  repositoryReadsAvailable: true,
  async execute(command) {
    if (command.kind === 'openRepository') return { protocolVersion: 1, requestId: command.requestId, snapshot: null };
    if (command.kind === 'startAction') throw new Error('The model connection timed out. No commits were created.');
    return disconnectedBackend.execute(command);
  },
};

export function WorktreeFeedbackPreview({ missingGit, light }: { missingGit: boolean; light: boolean }) {
  const state = fixture(missingGit ? 'typing' : 'single');
  state.locale = 'zh';
  state.theme = light ? 'light' : 'dark';
  state.liquidGlass = !light;
  const worktree = state.worktrees.find((tree) => tree.worktreeId === state.activeWorktreeId)!;
  state.repositories.find((repo) => repo.id === worktree.repositoryId)!.name = 'test';
  state.models[0].name = 'Kimi K2.7 Coding Model';
  worktree.prompt.text = '';
  if (missingGit) worktree.readError = { kind: 'notInitialized' };
  return <Workbench initialState={state} backend={previewBackend} />;
}
