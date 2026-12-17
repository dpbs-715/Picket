import type {
  ActionActivity,
  ActionOutcome,
  ActionPhase,
  ActionApprovalMode,
  ActionCommandReply,
  ActionProfileKind,
  ActionProgressEvent,
  ActionSessionSnapshot,
  ActionSessionStatus,
  CPushLandedCommit,
  CPushQaItem,
  CustomActionDraft,
  DismissSessionDoneRequest,
  GenerateCustomActionProgressEvent,
  GenerateCustomActionReply,
  GenerateCustomActionRequest,
  OpenActionLinkRequest,
  PersistedCustomAction as CustomActionConfig,
  ReconcileSessionRequest,
  RespondActionQuestionRequest,
  SessionRecoveryAction,
  SessionRecoveryRequest,
  StartActionRequest,
  TrustedActionUpdate,
} from './generated';
import {
  decodeMessageUserCard,
  type MessageUserRequest,
} from './message-user-protocol';
import { decodeGitReadReply, GIT_READ_PROTOCOL_VERSION } from './git-read-protocol';
import { isModelThinkingLevel } from './model-protocol';
import { sha256Hex } from './sha256';
import type { GitReadTarget, GitRepositorySnapshot } from './git-read-protocol';
import {
  decodeWorkflowCommits,
  decodeWorkflowLinks,
  decodeWorkflowTimeline,
  decodeWorkflowUiMessage,
  type WorkflowLandedCommit,
  type WorkflowLink,
  type WorkflowMessageKind,
  type WorkflowTimelineItem,
  type WorkflowUiMessage,
} from './workflow-message-protocol';

export const ACTION_PROTOCOL_VERSION = 2;
export const CUSTOM_ACTION_PROTOCOL_VERSION = 1;
export const BUILTIN_CPUSH_ACTION_ID = 'builtin:cpush';
export const BUILTIN_PULL_REBASE_ACTION_ID = 'builtin:pull-rebase';

export const ACTION_APPROVAL_MODES: readonly ActionApprovalMode[] = ['ask', 'auto', 'allowAll'];
export const DEFAULT_ACTION_APPROVAL_MODE: ActionApprovalMode = 'auto';

export function isActionApprovalMode(value: unknown): value is ActionApprovalMode {
  return value === 'ask' || value === 'auto' || value === 'allowAll';
}

export const CUSTOM_ACTION_LIMITS = {
  maxPerRepo: 30,
  maxIdChars: 64,
  maxLabelChars: 48,
  maxPromptChars: 4000,
  maxGenerateRequestChars: 2000,
} as const;

export type CustomActionLink = WorkflowLink;
export type CustomActionTimelineItem = WorkflowTimelineItem;
export type CustomActionUiMessage = WorkflowUiMessage;
export type ActionLandedCommit = WorkflowLandedCommit;
export type ActionMessageKind = WorkflowMessageKind;

export type {
  ActionActivity,
  ActionApprovalMode,
  ActionCommandReply,
  ActionProfileKind,
  ActionProgressEvent,
  ActionSessionSnapshot,
  ActionSessionStatus,
  CPushLandedCommit,
  CPushQaItem,
  CustomActionConfig,
  CustomActionDraft,
  DismissSessionDoneRequest,
  GenerateCustomActionProgressEvent,
  GenerateCustomActionReply,
  GenerateCustomActionRequest,
  OpenActionLinkRequest,
  ReconcileSessionRequest,
  RespondActionQuestionRequest,
  SessionRecoveryAction,
  SessionRecoveryRequest,
  StartActionRequest,
  TrustedActionUpdate,
  WorkflowLink,
  WorkflowTimelineItem,
  WorkflowUiMessage,
};

export interface CustomActionSyncResult {
  added: number;
  updated: number;
  skipped: number;
}

const VALID_PROFILES: readonly ActionProfileKind[] = [
  'cpush',
  'customAction',
  'resolveConflict',
  'pullRebase',
];

const VALID_SESSION_STATUSES: readonly ActionSessionStatus[] = [
  'idle',
  'running',
  'needsDecision',
  'conflict',
  'waitingManual',
  'pushFailed',
  'interrupted',
  'done',
  'cancelled',
  'failed',
];

export function normalizeCustomActionPrompt(prompt: string): string {
  return prompt.replace(/\r\n/g, '\n').trim();
}

export function computeCustomActionPromptHash(prompt: string): string {
  return sha256Hex(normalizeCustomActionPrompt(prompt));
}

export function isCustomActionWriteTrusted(action: CustomActionConfig): boolean {
  return Boolean(
    action.skipWriteConfirm
    && action.trustedPromptHash
    && action.trustedPromptHash === computeCustomActionPromptHash(action.prompt),
  );
}

// Only the definition may be copied across repositories, never the local write trust.
export function sanitizeCustomActionDefinition(raw: CustomActionConfig): CustomActionConfig {
  const id = raw.id.trim().slice(0, CUSTOM_ACTION_LIMITS.maxIdChars);
  const label = raw.label.trim().slice(0, CUSTOM_ACTION_LIMITS.maxLabelChars);
  const prompt = normalizeCustomActionPrompt(raw.prompt).slice(0, CUSTOM_ACTION_LIMITS.maxPromptChars);
  const templateKey = raw.templateKey?.trim()
    ? raw.templateKey.trim().slice(0, CUSTOM_ACTION_LIMITS.maxIdChars)
    : undefined;
  return {
    id,
    ...(templateKey ? { templateKey } : {}),
    label,
    prompt,
    ...(isModelThinkingLevel(raw.thinkingLevel) ? { thinkingLevel: raw.thinkingLevel } : {}),
  };
}

export function sanitizeCustomActionConfig(raw: CustomActionConfig): CustomActionConfig {
  const definition = sanitizeCustomActionDefinition(raw);
  if (!raw.skipWriteConfirm || raw.trustedPromptHash !== computeCustomActionPromptHash(definition.prompt)) {
    return definition;
  }
  return { ...definition, skipWriteConfirm: true, trustedPromptHash: raw.trustedPromptHash };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

export function decodeCustomActionConfig(value: unknown): CustomActionConfig {
  if (!isRecord(value)
    || typeof value.id !== 'string' || !value.id.trim() || value.id.trim().length > CUSTOM_ACTION_LIMITS.maxIdChars
    || typeof value.label !== 'string' || !value.label.trim() || value.label.trim().length > CUSTOM_ACTION_LIMITS.maxLabelChars
    || typeof value.prompt !== 'string' || !value.prompt.trim() || value.prompt.trim().length > CUSTOM_ACTION_LIMITS.maxPromptChars
    || !(value.templateKey === undefined || value.templateKey === null || (typeof value.templateKey === 'string' && value.templateKey.trim().length <= CUSTOM_ACTION_LIMITS.maxIdChars))
    || !(value.thinkingLevel === undefined || value.thinkingLevel === null || isModelThinkingLevel(value.thinkingLevel))
    || !(value.skipWriteConfirm === undefined || value.skipWriteConfirm === null || typeof value.skipWriteConfirm === 'boolean')
    || !(value.trustedPromptHash === undefined || value.trustedPromptHash === null || typeof value.trustedPromptHash === 'string')) {
    throw new Error('Invalid custom action configuration.');
  }
  return sanitizeCustomActionConfig({
    id: value.id,
    ...(typeof value.templateKey === 'string' && value.templateKey.trim() ? { templateKey: value.templateKey } : {}),
    label: value.label,
    prompt: value.prompt,
    ...(value.thinkingLevel != null ? { thinkingLevel: value.thinkingLevel } : {}),
    ...(typeof value.skipWriteConfirm === 'boolean' ? { skipWriteConfirm: value.skipWriteConfirm } : {}),
    ...(typeof value.trustedPromptHash === 'string' && value.trustedPromptHash ? { trustedPromptHash: value.trustedPromptHash } : {}),
  });
}

function decodeOptionalSnapshot(raw: unknown): GitRepositorySnapshot | undefined {
  if (raw === undefined || raw === null) return undefined;
  const decoded = decodeGitReadReply({
    protocolVersion: GIT_READ_PROTOCOL_VERSION,
    requestId: 'action-snapshot',
    snapshot: raw,
  });
  if (!decoded.snapshot) throw new Error('Invalid action repository snapshot.');
  return decoded.snapshot;
}

function decodeTrustedActionUpdate(raw: unknown): TrustedActionUpdate | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw)
    || typeof raw.repositoryId !== 'string' || !raw.repositoryId
    || typeof raw.actionId !== 'string' || !raw.actionId
    || typeof raw.trustedPromptHash !== 'string' || !raw.trustedPromptHash) {
    throw new Error('Invalid trustedActionUpdate field.');
  }
  return {
    repositoryId: raw.repositoryId,
    actionId: raw.actionId,
    trustedPromptHash: raw.trustedPromptHash,
  };
}

function decodeOptionalUiMessage(raw: unknown): WorkflowUiMessage | null {
  if (raw === undefined || raw === null) return null;
  return decodeWorkflowUiMessage(raw, 'action session');
}

const actionPhases: readonly ActionPhase[] = ['planning', 'executing', 'committing', 'pushing', 'resolvingConflict', 'submitCleanup'];
const actionOutcomes: readonly ActionOutcome[] = ['pushed', 'committedOnly', 'skipped', 'keptLocal', 'rebased', 'completed'];

function decodeActivity(raw: unknown, status: unknown): ActionActivity | undefined {
  if (raw === undefined) return undefined;
  if (isRecord(raw) && raw.kind === status) {
    if (raw.kind === 'needsDecision' && (raw.decision === 'submitCleanup' || raw.decision === 'chooseUpstream'
      || raw.decision === 'remainingCommits' || raw.decision === 'keepLocal' || raw.decision === 'continuePush')) {
      return { kind: raw.kind, decision: raw.decision };
    }
    if (raw.kind === 'running' && actionPhases.includes(raw.phase as ActionPhase) && typeof raw.canCancel === 'boolean') {
      return { kind: raw.kind, phase: raw.phase as ActionPhase, canCancel: raw.canCancel };
    }
    if (raw.kind === 'done' && actionOutcomes.includes(raw.outcome as ActionOutcome) && typeof raw.clearPrompt === 'boolean') {
      return { kind: raw.kind, outcome: raw.outcome as ActionOutcome, clearPrompt: raw.clearPrompt };
    }
  }
  throw new Error('Invalid action activity.');
}

function validateDecisionOptions(activity: ActionActivity | undefined, message: WorkflowUiMessage | null, session: Record<string, unknown>) {
  const options = message?.options ?? [];
  const decision = activity?.kind === 'needsDecision' ? activity.decision : undefined;
  const actions = options.map((option) => option.recoveryAction);
  if (session.canRetryRemaining !== (decision === 'remainingCommits')) throw new Error('Inconsistent commit retry decision.');
  if (!decision && !session.firstPushBranch && !actions.some(Boolean)) return;
  if (!message || session.pendingCallId || message.questionnaire || actions.includes(undefined)
    || new Set(options.map((option) => option.id)).size !== options.length) throw new Error('Invalid host decision.');
  const kinds = new Set(actions.map((action) => action?.kind));
  const exactly = (...expected: SessionRecoveryAction['kind'][]) => actions.length === expected.length
    && expected.every((kind) => kinds.has(kind));
  const pushProfile = session.profile === 'cpush' || session.profile === 'customAction';
  if (decision === 'chooseUpstream') {
    const names = actions.filter((a) => a?.kind !== 'dismissSession').map((a) => a?.kind === 'retryPush' ? a.setUpstreamRemote : undefined);
    if (!session.firstPushBranch && pushProfile && message.kind === 'question' && names.length > 0
      && names.length === actions.length - 1 && !names.includes(undefined) && new Set(names).size === names.length) return;
    throw new Error('Invalid upstream decision.');
  }
  if (actions.some((a) => a?.kind === 'retryPush' && a.setUpstreamRemote !== undefined)) throw new Error('Unexpected upstream.');
  if (session.firstPushBranch) {
    if (!activity && exactly('dismissSession')) return;
  } else if (decision === 'submitCleanup') {
    if (session.profile === 'customAction' && message.kind === 'question' && exactly('continueSubmitCleanup', 'dismissSession')) return;
  } else if (decision === 'remainingCommits') {
    if (session.profile === 'cpush' && message.kind === 'error' && exactly('retryRemainingCommits', 'dismissSession')) return;
  } else if (decision === 'keepLocal') {
    if (message.kind === 'error' && exactly('dismissSession')) return;
  } else if (decision === 'continuePush') {
    if (pushProfile && message.kind === 'resolved' && exactly('retryPush', 'dismissSession')) return;
  } else if (session.status === 'pushFailed' && message.kind === 'pushFailed') {
    if (exactly('dismissSession') || (pushProfile && exactly('retryPush', 'dismissSession'))) return;
  } else if (session.status === 'conflict' && message.kind === 'conflict') {
    if (exactly('manualMerge', 'abortRebase') || exactly('agentConflictMerge', 'manualMerge', 'abortRebase')) return;
  } else if (session.status === 'waitingManual' && message.kind === 'waitingManual' && exactly('abortRebase')) return;
  throw new Error('Invalid recovery actions for the current session.');
}

export function decodeActionSessionSnapshot(value: unknown): ActionSessionSnapshot {
  if (!isRecord(value)
    || 'apiKey' in value || 'credentialRef' in value
    || typeof value.runId !== 'string' || !value.runId
    || typeof value.repositoryId !== 'string' || !value.repositoryId
    || typeof value.worktreeId !== 'string' || !value.worktreeId
    || typeof value.sessionId !== 'string'
    || (value.gitMetadataId !== undefined && (typeof value.gitMetadataId !== 'string' || !value.gitMetadataId))
    || typeof value.actionId !== 'string' || !value.actionId
    || typeof value.actionLabel !== 'string'
    || !VALID_PROFILES.includes(value.profile as ActionProfileKind)
    || typeof value.frozenScopeVersion !== 'string'
    || typeof value.modelId !== 'string'
    || !isStringArray(value.frozenFileIds)
    || !isStringArray(value.committedFileIds)
    || !isStringArray(value.skippedFileIds)
    || !VALID_SESSION_STATUSES.includes(value.status as ActionSessionStatus)
    || !(value.pendingCallId === undefined || value.pendingCallId === null || typeof value.pendingCallId === 'string')
    || typeof value.summary !== 'string'
    || typeof value.canRetryRemaining !== 'boolean'
    || (value.firstPushBranch !== undefined && (
      typeof value.firstPushBranch !== 'string' || !value.firstPushBranch
      || value.profile !== 'cpush' || value.status !== 'needsDecision' || Boolean(value.pendingCallId)
      || !isRecord(value.message) || value.message.kind !== 'question'
    ))
    || !(value.autoCollapse === undefined || value.autoCollapse === null || typeof value.autoCollapse === 'boolean')
    || !Array.isArray(value.timeline)
    || !Array.isArray(value.qaLog)
    || !Array.isArray(value.commits)
    || !Array.isArray(value.links)) {
    throw new Error('Desktop returned an invalid or unexpected action session snapshot.');
  }
  const qaLog: CPushQaItem[] = value.qaLog.map((entry) => {
    if (!isRecord(entry)
      || typeof entry.questionId !== 'string'
      || typeof entry.question !== 'string'
      || typeof entry.answer !== 'string') {
      throw new Error('Invalid action Q&A log entry.');
    }
    return {
      questionId: entry.questionId,
      question: entry.question,
      answer: entry.answer,
      ...(typeof entry.optionId === 'string' && entry.optionId ? { optionId: entry.optionId } : {}),
    };
  });
  const activity = decodeActivity(value.activity, value.status);
  const message = decodeOptionalUiMessage(value.message);
  validateDecisionOptions(activity, message, value);
  const commits = decodeWorkflowCommits(value.commits, 'action');
  if (value.firstPushBranch !== undefined && commits.at(-1)?.branch !== value.firstPushBranch) {
    throw new Error('Invalid branch for the first push decision.');
  }
  return {
    runId: value.runId,
    repositoryId: value.repositoryId,
    worktreeId: value.worktreeId,
    sessionId: value.sessionId,
    ...(typeof value.gitMetadataId === 'string' ? { gitMetadataId: value.gitMetadataId } : {}),
    actionId: value.actionId,
    actionLabel: value.actionLabel,
    profile: value.profile as ActionProfileKind,
    frozenScopeVersion: value.frozenScopeVersion,
    modelId: value.modelId,
    frozenFileIds: value.frozenFileIds,
    committedFileIds: value.committedFileIds,
    skippedFileIds: value.skippedFileIds,
    status: value.status as ActionSessionStatus,
    ...(activity ? { activity } : {}),
    ...(typeof value.pendingCallId === 'string' && value.pendingCallId ? { pendingCallId: value.pendingCallId } : {}),
    summary: value.summary,
    message,
    timeline: decodeWorkflowTimeline(value.timeline, 'action'),
    qaLog,
    commits,
    links: decodeWorkflowLinks(value.links),
    canRetryRemaining: value.canRetryRemaining,
    ...(typeof value.firstPushBranch === 'string' ? { firstPushBranch: value.firstPushBranch } : {}),
    ...(typeof value.autoCollapse === 'boolean' ? { autoCollapse: value.autoCollapse } : {}),
  };
}

export function decodeActionProgressEvent(value: unknown): ActionProgressEvent {
  if (!isRecord(value) || value.protocolVersion !== ACTION_PROTOCOL_VERSION) {
    throw new Error('Action progress event protocol version mismatch.');
  }
  const repositorySnapshot = decodeOptionalSnapshot(value.repositorySnapshot);
  const trustedActionUpdate = decodeTrustedActionUpdate(value.trustedActionUpdate);
  return {
    protocolVersion: ACTION_PROTOCOL_VERSION,
    session: decodeActionSessionSnapshot(value.session),
    ...(trustedActionUpdate ? { trustedActionUpdate } : {}),
    ...(repositorySnapshot ? { repositorySnapshot } : {}),
  };
}

export function decodeActionCommandReply(value: unknown): ActionCommandReply {
  if (!isRecord(value)
    || value.protocolVersion !== ACTION_PROTOCOL_VERSION
    || value.kind !== 'action'
    || typeof value.requestId !== 'string' || !value.requestId) {
    throw new Error('Action command reply protocol mismatch.');
  }
  const repositorySnapshot = decodeOptionalSnapshot(value.repositorySnapshot);
  const trustedActionUpdate = decodeTrustedActionUpdate(value.trustedActionUpdate);
  return {
    protocolVersion: ACTION_PROTOCOL_VERSION,
    kind: 'action',
    requestId: value.requestId,
    session: decodeActionSessionSnapshot(value.session),
    ...(trustedActionUpdate ? { trustedActionUpdate } : {}),
    ...(repositorySnapshot ? { repositorySnapshot } : {}),
  };
}

export function isMatchingActionTarget(session: ActionSessionSnapshot, target: GitReadTarget): boolean {
  return !!target.repositoryId
    && !!target.worktreeId
    && !!target.sessionId
    && session.repositoryId === target.repositoryId
    && session.worktreeId === target.worktreeId
    && session.sessionId === target.sessionId
    && session.frozenScopeVersion === target.scopeVersion;
}

export function decodeGenerateCustomActionProgressEvent(value: unknown): GenerateCustomActionProgressEvent {
  if (!isRecord(value)
    || value.protocolVersion !== CUSTOM_ACTION_PROTOCOL_VERSION
    || typeof value.runId !== 'string' || !value.runId
    || typeof value.statusLabel !== 'string'
    || !['running', 'needsDecision', 'done', 'cancelled', 'failed'].includes(String(value.status))) {
    throw new Error('Generate custom action progress event mismatch.');
  }
  const card = decodeMessageUserCard(value.card);
  return {
    protocolVersion: CUSTOM_ACTION_PROTOCOL_VERSION,
    runId: value.runId,
    status: value.status as GenerateCustomActionProgressEvent['status'],
    statusLabel: value.statusLabel,
    ...(typeof value.pendingCallId === 'string' && value.pendingCallId ? { pendingCallId: value.pendingCallId } : {}),
    ...(card ? { card } : {}),
    ...(value.questionnaire !== undefined && value.questionnaire !== null
      ? { questionnaire: value.questionnaire as MessageUserRequest }
      : {}),
  };
}

export function decodeGenerateCustomActionReply(value: unknown): GenerateCustomActionReply {
  if (!isRecord(value)
    || value.protocolVersion !== CUSTOM_ACTION_PROTOCOL_VERSION
    || value.kind !== 'generateCustomAction'
    || typeof value.requestId !== 'string' || !value.requestId
    || (value.status !== 'done' && value.status !== 'cancelled')) {
    throw new Error('Generate custom action reply protocol mismatch.');
  }
  let draft: CustomActionDraft | undefined;
  if (value.draft !== undefined && value.draft !== null) {
    if (!isRecord(value.draft)
      || typeof value.draft.label !== 'string' || !value.draft.label.trim()
      || typeof value.draft.prompt !== 'string' || !value.draft.prompt.trim()
      || typeof value.draft.summary !== 'string') {
      throw new Error('Invalid generated custom action draft.');
    }
    draft = {
      label: value.draft.label.trim().slice(0, CUSTOM_ACTION_LIMITS.maxLabelChars),
      prompt: normalizeCustomActionPrompt(value.draft.prompt).slice(0, CUSTOM_ACTION_LIMITS.maxPromptChars),
      summary: value.draft.summary.trim(),
    };
  }
  return {
    protocolVersion: CUSTOM_ACTION_PROTOCOL_VERSION,
    kind: 'generateCustomAction',
    requestId: value.requestId,
    status: value.status,
    ...(draft ? { draft } : {}),
  };
}
