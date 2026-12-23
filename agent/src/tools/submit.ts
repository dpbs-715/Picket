import type { AgentTool } from '@earendil-works/pi-agent-core';
import type { ToolBridge } from './bridge';

export function createManageSubmitWorktreeTool(bridge: ToolBridge): AgentTool<any, { op: string }> {
  return {
    name: 'manage_submit_worktree',
    label: 'Manage Isolated Submit Worktree',
    description: 'Manage Picket-owned isolated submit worktrees. Create replays only the selected changes, including verified action edits or the staged portion of partial files. Picket asks for conflict authorization. For awaitingResolution, use read_conflict_file and write_conflict_resolution; the worktree is created only after all conflicts are resolved. Never omit a conflicting file, patch around a refusal, edit the original to match the base, or retry unchanged.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['op'],
      properties: {
        op: {
          type: 'string',
          enum: ['create', 'commit', 'list', 'remove'],
          description: 'Operation: `create` isolated worktree & transfer exact selected files; `commit` (& optionally push) inside owned isolated worktree; `list` worktrees with ownership flags; `remove` verified clean temporary worktree.',
        },
        groupId: {
          type: 'string',
          description: 'Stable group identifier (e.g. `group-1`). Required for `create`; optional lookup key for `commit` / `remove`.',
        },
        title: {
          type: 'string',
          description: 'Short human-readable group title (optional for `create`).',
        },
        branch: {
          type: 'string',
          description: 'Development branch name for `create` (never `main`/`master`/`HEAD`).',
        },
        baseRef: {
          type: 'string',
          description: 'Base Git ref or commit for `create` (e.g. `origin/main` or `origin/v1.9.0`; defaults to `HEAD`).',
        },
        reuseExistingBranch: {
          type: 'boolean',
          description: 'Set true in `create` for an existing issue branch. If already checked out, first `list` and pass its Picket-owned worktreePath, groupId and reviewed expectedHeadSha to transfer selected repair files there. Never copy or move files manually.',
        },
        fileIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'File IDs or "@1" through "@N" aliases from `Authorized selected files` to transfer into the isolated worktree (`create` only).',
        },
        worktreePath: {
          type: 'string',
          description: 'Owned isolated worktree path from `list` for review-fix `create`, or from `create` for `commit` or `remove`.',
        },
        message: {
          type: 'string',
          description: 'Two-part Conventional Commit message (`commit` only; real Git hooks run).',
        },
        push: {
          type: 'boolean',
          description: 'If true in `commit`, immediately push the isolated branch (`git push -u <remote> <branch>`).',
        },
        remote: {
          type: 'string',
          description: 'Optional remote name for `commit` push (defaults to `origin`).',
        },
        expectedHeadSha: {
          type: 'string',
          description: 'Full 40-hex reviewed PR/MR head SHA for `create` reusing a checked-out branch. Also guards `remove`.',
        },
        deleteLocalBranch: {
          type: 'boolean',
          description: 'If true in `remove`, safely run `git branch -d <branch>` (never `-D`) after the worktree is removed.',
        },
      },
    },
    executionMode: 'sequential',
    async execute(_toolCallId, params, signal) {
      const op = typeof params?.op === 'string' ? params.op.trim() : '';
      if (!['create', 'commit', 'list', 'remove'].includes(op)) {
        return {
          content: [{ type: 'text', text: 'Invalid `op`: expected one of create, commit, list, remove.' }],
          details: { op },
          isError: true,
        };
      }
      const payload: Record<string, unknown> = { op };
      for (const key of ['groupId', 'title', 'branch', 'baseRef', 'worktreePath', 'message', 'remote', 'expectedHeadSha'] as const) {
        if (typeof params?.[key] === 'string' && params[key].trim()) {
          payload[key] = params[key].trim();
        }
      }
      for (const key of ['reuseExistingBranch', 'push', 'deleteLocalBranch'] as const) {
        if (typeof params?.[key] === 'boolean') {
          payload[key] = params[key];
        }
      }
      if (Array.isArray(params?.fileIds)) {
        payload.fileIds = params.fileIds.filter((id: unknown): id is string => typeof id === 'string' && id.trim().length > 0);
      }
      const response = await bridge.invokeHostTool('manage_submit_worktree', payload, signal);
      const stopped = (response.details as { stopAgent?: boolean } | undefined)?.stopAgent === true;
      return {
        content: [{ type: 'text', text: response.content }],
        details: { op },
        ...(stopped ? { terminate: true } : {}),
        isError: response.isError || !response.ok,
      };
    },
  };
}

export function createFinalizeSubmitCleanupTool(bridge: ToolBridge): AgentTool<any, { finalized: boolean }> {
  return {
    name: 'finalize_submit_cleanup',
    label: 'Finish Submission Cleanup',
    description: 'After verifying both merges, closing the associated Issues, and checking that the development branches have no other open requests or unintegrated work, use this once to let Picket confirm and execute verified local duplicate cleanup and exact-SHA remote branch deletion together. If available is false, no changes were made and the normal cleanup workflow still applies.',
    parameters: { type: 'object', additionalProperties: false, properties: {} },
    executionMode: 'sequential',
    async execute(_toolCallId, _params, signal) {
      const response = await bridge.invokeHostTool('finalize_submit_cleanup', {}, signal);
      return {
        content: [{ type: 'text', text: response.content }],
        details: { finalized: response.ok && !response.isError },
        isError: response.isError || !response.ok,
      };
    },
  };
}

export function createCleanupSubmitDuplicatesTool(bridge: ToolBridge): AgentTool<any, { userConfirmed?: boolean }> {
  return {
    name: 'cleanup_submit_duplicates',
    label: 'Backup & Clean Submitted Duplicates',
    description: 'Back up and clean verified local duplicates from `submit` in the original checkout. For two named targets, wait for both merges to be verified and use `finalize_submit_cleanup` for combined cleanup. Omit userConfirmed for full cleanup: Picket handles confirmation and may fast-forward the original branch at completion after a verified merge back. A shared file requires all contributing groups and exact coverage at the live first merge target. Keeps unverifiable, partially staged or edited files and backs up verified paths before writing.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        userConfirmed: {
          type: 'boolean',
          description: 'Only for a groupIds subset outside Always Allow: set true after explicit approval via message_user. This never authorizes a branch update.',
        },
        groupIds: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional subset of group IDs to verify and clean; defaults to all recorded groups.',
        },
      },
    },
    executionMode: 'sequential',
    async execute(_toolCallId, params, signal) {
      const userConfirmed = typeof params?.userConfirmed === 'boolean' ? params.userConfirmed : undefined;
      const payload: Record<string, unknown> = {};
      if (userConfirmed !== undefined) payload.userConfirmed = userConfirmed;
      if (Array.isArray(params?.groupIds)) {
        payload.groupIds = params.groupIds.filter((id: unknown): id is string => typeof id === 'string' && id.trim().length > 0);
      }
      const response = await bridge.invokeHostTool('cleanup_submit_duplicates', payload, signal);
      return {
        content: [{ type: 'text', text: response.content }],
        details: { userConfirmed },
        isError: response.isError || !response.ok,
      };
    },
  };
}

export function createRecordActionCheckpointTool(bridge: ToolBridge): AgentTool<any, { saved: boolean }> {
  return {
    name: 'record_action_checkpoint',
    label: 'Record Action Checkpoint',
    description: 'Record verified milestones so a retry resumes without duplicate writes. Include the verified firstTarget with the first submit milestone. For two targets also include finalTarget and workflowKind: "submitPromote". Do not use a separate user confirmation to record progress.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        workflowKind: {
          type: 'string',
          enum: ['custom', 'submit', 'submitMerge', 'submitPromote'],
        },
        firstTarget: { type: 'string', description: 'First PR/MR destination branch, without remote prefix.' },
        finalTarget: { type: 'string', description: 'Only for a second merge: its destination branch.' },
        group: {
          type: 'object',
          additionalProperties: false,
          required: ['groupId'],
          properties: {
            groupId: { type: 'string' },
            title: { type: 'string' },
            issueUrl: { type: 'string' },
            issueNumber: { type: 'string' },
            issueClosed: { type: 'boolean' },
            branch: { type: 'string' },
            baseRef: { type: 'string' },
            remote: { type: 'string' },
            verifiedHeadSha: { type: 'string' },
            prUrl: { type: 'string' },
            prNumber: { type: 'string' },
            prState: { type: 'string', enum: ['open', 'merged', 'closed'] },
          },
        },
        promotion: {
          type: 'object',
          additionalProperties: false,
          required: ['sourceBranch', 'targetBranch'],
          properties: {
            sourceBranch: { type: 'string' },
            targetBranch: { type: 'string' },
            prUrl: { type: 'string' },
            prNumber: { type: 'string' },
            prState: { type: 'string', enum: ['open', 'merged', 'closed'] },
            verifiedHeadSha: { type: 'string' },
          },
        },
        links: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['label', 'url'],
            properties: {
              label: { type: 'string' },
              url: { type: 'string' },
            },
          },
        },
      },
    },
    executionMode: 'sequential',
    async execute(_toolCallId, params, signal) {
      const payload: Record<string, unknown> = params && typeof params === 'object' ? { ...params } : {};
      const response = await bridge.invokeHostTool('record_action_checkpoint', payload, signal);
      return {
        content: [{ type: 'text', text: response.content }],
        details: { saved: response.ok && !response.isError },
        isError: response.isError || !response.ok,
      };
    },
  };
}
