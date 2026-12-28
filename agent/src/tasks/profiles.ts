import type { AgentTool } from '@earendil-works/pi-agent-core';
import { PI_RUNTIME } from '../../../shared/generated/PiRuntime';
import type { PiToolName } from '../../../shared/pi-protocol';
import type { SkillRegistry } from '../skills';
import {
  type ToolBridge,
  createCheckCliEnvTool,
  createCleanupSubmitDuplicatesTool,
  createFinalizeSubmitCleanupTool,
  createCommitExactScopeTool,
  createEditRepoFileTool,
  createHandoffToRecoveryTool,
  createInstallPlatformCliTool,
  createManageSubmitWorktreeTool,
  createMessageUserTool,
  createReadCommandOutputTool,
  createReadConflictFileTool,
  createReadRepoFileTool,
  createReadScopeDiffTool,
  createReadSkillDocTool,
  createRecordActionCheckpointTool,
  createRunGitTool,
  createRunPlatformCliTool,
  createRunProjectShellTool,
  createRunRepoCommandTool,
  createSearchRepoTool,
  createSyncAndPushTool,
  createWriteConflictResolutionTool,
  createWriteRepoFileTool,
} from '../tools';
import { CUSTOM_ACTION_GUARD_DEFAULTS, type ToolLoopGuardPolicy } from './tool-guard';

export type AgentExecutionProfileId = keyof typeof PI_RUNTIME.tools;

export interface AgentExecutionProfileConfig {
  id: AgentExecutionProfileId;
  guardPolicy: ToolLoopGuardPolicy;
  buildTools: (bridge: ToolBridge, registry: SkillRegistry) => AgentTool<any>[];
}

const MAX_GENERATE_ACTION_TOOL_CALLS = 16;
const MAX_DISCOVER_RUN_TOOL_CALLS = 12;

const guardPolicies: Record<AgentExecutionProfileId, ToolLoopGuardPolicy> = {
  testConnection: { kind: 'none' },
  cpush: { kind: 'adaptive', maxIdenticalConsecutive: 3, maxConsecutiveErrors: 6, runawayCeiling: 32 },
  resolveConflict: { kind: 'adaptive', maxIdenticalConsecutive: 3, maxConsecutiveErrors: 6, runawayCeiling: 64 },
  customAction: { kind: 'adaptive', ...CUSTOM_ACTION_GUARD_DEFAULTS },
  assistance: { kind: 'adaptive', ...CUSTOM_ACTION_GUARD_DEFAULTS },
  generateAction: { kind: 'fixed', maxCalls: MAX_GENERATE_ACTION_TOOL_CALLS },
  discoverRunCommands: { kind: 'fixed', maxCalls: MAX_DISCOVER_RUN_TOOL_CALLS },
};

type ToolFactory = (bridge: ToolBridge, registry: SkillRegistry, profile: AgentExecutionProfileId) => AgentTool<any> | undefined;

// Rust owns the ordered host capabilities. Pi owns model schemas and local skill lookup.
// A skill override is private transport, never an additional model-facing tool.
const factories: Record<PiToolName, ToolFactory> = {
  read_skill_override_doc: (_, registry, profile) => profile === 'customAction' || profile === 'generateAction'
    ? createReadSkillDocTool(registry) : undefined,
  check_cli_env: createCheckCliEnvTool,
  install_platform_cli: createInstallPlatformCliTool,
  run_git: (bridge, _, profile) => createRunGitTool(bridge, profile === 'generateAction' || profile === 'assistance'),
  run_platform_cli: createRunPlatformCliTool,
  read_command_output: createReadCommandOutputTool,
  edit_repo_file: createEditRepoFileTool,
  write_repo_file: createWriteRepoFileTool,
  run_repo_command: createRunRepoCommandTool,
  run_project_shell: (bridge) => process.platform === 'darwin' ? createRunProjectShellTool(bridge) : undefined,
  commit_exact_scope: (bridge, _, profile) => createCommitExactScopeTool(bridge, { cpushMode: profile === 'cpush' }),
  sync_and_push: (bridge, _, profile) => createSyncAndPushTool(bridge, profile === 'assistance'),
  handoff_to_recovery: (bridge, _, profile) => createHandoffToRecoveryTool(bridge, profile === 'assistance'),
  manage_submit_worktree: createManageSubmitWorktreeTool,
  cleanup_submit_duplicates: createCleanupSubmitDuplicatesTool,
  finalize_submit_cleanup: createFinalizeSubmitCleanupTool,
  record_action_checkpoint: createRecordActionCheckpointTool,
  read_scope_diff: createReadScopeDiffTool,
  read_repo_file: createReadRepoFileTool,
  search_repo: createSearchRepoTool,
  message_user: createMessageUserTool,
  read_conflict_file: createReadConflictFileTool,
  write_conflict_resolution: (bridge, _, profile) => createWriteConflictResolutionTool(bridge, profile === 'customAction'),
};

export function resolveAgentExecutionProfile(id: AgentExecutionProfileId): AgentExecutionProfileConfig {
  return {
    id,
    guardPolicy: guardPolicies[id],
    buildTools(bridge, registry) {
      const tools: AgentTool<any>[] = [];
      for (const name of PI_RUNTIME.tools[id]) {
        const tool = factories[name](bridge, registry, id);
        if (tool) tools.push(tool);
      }
      return tools;
    },
  };
}
