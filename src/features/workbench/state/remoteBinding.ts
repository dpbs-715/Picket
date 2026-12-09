import type { Target, Worktree } from './types';

export interface RemotePushBinding {
  target: Target;
  runId: string;
  messageId: string;
  branch: string;
}

/** A host recovery step, not an Agent question or an ordinary missing upstream. */
export function pendingRemoteBinding(worktree: Worktree | undefined): RemotePushBinding | undefined {
  const run = worktree?.activeRun;
  if (!run?.firstPushBranch || worktree?.sessionStatus !== 'needsDecision') return undefined;
  const message = worktree.messages.find((item) => item.kind === 'question');
  if (!message) return undefined;
  return { target: run.frozenTarget, runId: run.runId, messageId: message.id, branch: run.firstPushBranch };
}
