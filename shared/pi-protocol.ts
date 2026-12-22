import pkg from '../package.json';
import type {
  PiCommand, PiConflictFileSummary, PiEvent, PiPlanFileEntry, PiProviderSpec, RequestContext,
  RuntimeSkillOverrideCatalog, RuntimeSkillOverrideEntry,
} from './generated';
import { PI_RUNTIME } from './generated/PiRuntime';
import { isAppLocale } from './language-protocol';
import { isModelTemperature } from './model-defaults';
import {
  isModelApiFormat,
  isModelProviderId,
  isModelThinkingLevel,
  normalizeModelThinkingLevel,
} from './model-protocol';

export type {
  PiActionLink, PiCommand, PiConflictFileSummary, PiCustomActionDraft, PiDiscoveredRunCommand,
  PiErrorCode, PiEvent, PiPlanFileEntry, PiProviderSpec, PiToolName, RequestContext,
  RuntimeSkillOverrideCatalog, RuntimeSkillOverrideEntry,
} from './generated';

export const PI_PROTOCOL_VERSION = PI_RUNTIME.version;
export const PI_CORE_VERSION: string = pkg.dependencies['@earendil-works/pi-agent-core'];
export const FOUNDATION_SCOPE_VERSION = 'foundation-v1';
export const MAX_PROTOCOL_LINE_BYTES = PI_RUNTIME.maxLineBytes;
export const MAX_COMMAND_LINE_BYTES = PI_RUNTIME.maxLineBytes;

type CommandOf<K extends PiCommand['type']> = Extract<PiCommand, { type: K }>;
export type ProbeRequest = CommandOf<'probe'>;
export type TestConnectionRequest = CommandOf<'testConnection'>;
export type ReviewIgnoredOutputCommand = CommandOf<'reviewIgnoredOutput'>;
export type RunCustomActionCommand = CommandOf<'runCustomAction'>;
export type GenerateCustomActionCommand = CommandOf<'generateCustomAction'>;
export type DiscoverRunCommandsCommand = CommandOf<'discoverRunCommands'>;
export type PiToolResultCommand = CommandOf<'toolResult'>;
export type PiTaskRequest = Extract<PiCommand, { context: RequestContext }>;
export type ProbeEvent = Extract<PiEvent, { context: RequestContext }>;
// The v1 host omits mode for ordinary actions. Accept the explicit legacy spelling too.
export type CustomActionRunMode = NonNullable<RunCustomActionCommand['mode']> | 'customAction';

function decodeRequestContext(value: unknown): RequestContext {
  if (!isRecord(value)
    || typeof value.repositoryId !== 'string' || !value.repositoryId
    || typeof value.worktreeId !== 'string' || !value.worktreeId
    || typeof value.sessionId !== 'string' || !value.sessionId
    || typeof value.scopeVersion !== 'string' || !value.scopeVersion) {
    throw new Error('Invalid request context');
  }
  return {
    repositoryId: value.repositoryId,
    worktreeId: value.worktreeId,
    sessionId: value.sessionId,
    scopeVersion: value.scopeVersion,
  };
}

function decodeProviderSpec(value: unknown): PiProviderSpec {
  if (!isRecord(value)
    || !isModelProviderId(value.provider)
    || !(value.apiFormat === undefined || value.apiFormat === null || isModelApiFormat(value.apiFormat))
    || typeof value.modelId !== 'string' || !value.modelId.trim()
    || typeof value.baseUrl !== 'string'
    || typeof value.apiKey !== 'string'
    || !(value.contextWindow === undefined || value.contextWindow === null || (typeof value.contextWindow === 'number' && Number.isSafeInteger(value.contextWindow) && value.contextWindow > 0))
    || !(value.maxOutputTokens === undefined || value.maxOutputTokens === null || (typeof value.maxOutputTokens === 'number' && Number.isSafeInteger(value.maxOutputTokens) && value.maxOutputTokens > 0))
    || !(value.temperature == null || isModelTemperature(value.temperature))
    || !(value.thinkingLevel === undefined || value.thinkingLevel === null || isModelThinkingLevel(value.thinkingLevel))) {
    throw new Error('Invalid model specification');
  }
  const thinkingLevel = isModelThinkingLevel(value.thinkingLevel)
    ? normalizeModelThinkingLevel(value.thinkingLevel)
    : undefined;
  return {
    provider: value.provider,
    ...(isModelApiFormat(value.apiFormat) ? { apiFormat: value.apiFormat } : {}),
    modelId: value.modelId.trim(),
    baseUrl: value.baseUrl.trim(),
    apiKey: value.apiKey,
    ...(typeof value.contextWindow === 'number' ? { contextWindow: value.contextWindow } : {}),
    ...(typeof value.maxOutputTokens === 'number' ? { maxOutputTokens: value.maxOutputTokens } : {}),
    ...(thinkingLevel ? { thinkingLevel } : {}),
    ...(value.temperature != null ? { temperature: value.temperature } : {}),
  };
}

function decodeStringList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
    throw new Error(`Invalid ${field}`);
  }
  return value as string[];
}

function decodePlanFiles(value: unknown, allowEmpty = false): PiPlanFileEntry[] {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0)) {
    throw new Error(allowEmpty ? 'Expected plan files array' : 'Expected non-empty plan files array');
  }
  return value.map((item) => {
    if (!isRecord(item)
      || typeof item.fileId !== 'string' || !item.fileId
      || typeof item.path !== 'string' || !item.path
      || !(item.previousPath === undefined || item.previousPath === null || typeof item.previousPath === 'string')
      || typeof item.status !== 'string' || !item.status
      || (item.rangeKind !== 'partial' && item.rangeKind !== 'staged' && item.rangeKind !== 'unstaged')
      || typeof item.added !== 'number' || typeof item.removed !== 'number'
      || !(item.ignoredForReview === undefined || typeof item.ignoredForReview === 'boolean')
      || !(item.binary === undefined || typeof item.binary === 'boolean')
      || !(item.patch === undefined || item.patch === null || typeof item.patch === 'string')
      || !(item.skipReason === undefined || item.skipReason === null || typeof item.skipReason === 'string')) {
      throw new Error('Invalid plan file entry');
    }
    return {
      fileId: item.fileId,
      path: item.path,
      ...(typeof item.previousPath === 'string' && item.previousPath ? { previousPath: item.previousPath } : {}),
      status: item.status,
      rangeKind: item.rangeKind,
      added: item.added,
      removed: item.removed,
      ...(typeof item.ignoredForReview === 'boolean' ? { ignoredForReview: item.ignoredForReview } : {}),
      ...(typeof item.binary === 'boolean' ? { binary: item.binary } : {}),
      ...(typeof item.patch === 'string' ? { patch: item.patch } : {}),
      ...(typeof item.skipReason === 'string' && item.skipReason ? { skipReason: item.skipReason } : {}),
    };
  });
}

function decodeConflictFileSummaries(value: unknown): PiConflictFileSummary[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error('Expected non-empty conflictFiles array');
  }
  return value.map((item) => {
    if (!isRecord(item)
      || typeof item.fileId !== 'string' || !item.fileId
      || typeof item.path !== 'string' || !item.path
      || typeof item.lineCount !== 'number' || !Number.isSafeInteger(item.lineCount) || item.lineCount < 0
      || !(item.hasBase === undefined || item.hasBase === null || typeof item.hasBase === 'boolean')) {
      throw new Error('Invalid conflictFiles entry');
    }
    return {
      fileId: item.fileId,
      path: item.path,
      lineCount: item.lineCount,
      ...(typeof item.hasBase === 'boolean' ? { hasBase: item.hasBase } : {}),
    };
  });
}

function decodeRunMode(value: unknown): CustomActionRunMode {
  if (value === undefined || value === null || value === 'customAction') return 'customAction';
  if (value === 'cpush' || value === 'resolveConflict') return value;
  throw new Error('Invalid runCustomAction mode');
}

function decodeSkillOverrides(value: unknown): RuntimeSkillOverrideCatalog | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value) || !Array.isArray(value.skills)) {
    throw new Error('Invalid skillOverrides catalog');
  }
  const skills: RuntimeSkillOverrideEntry[] = value.skills.map((entry) => {
    if (!isRecord(entry)
      || typeof entry.name !== 'string' || !entry.name.trim()
      || typeof entry.description !== 'string'
      || !Array.isArray(entry.files) || !entry.files.every((file) => typeof file === 'string')) {
      throw new Error('Invalid skillOverrides entry');
    }
    return {
      name: entry.name.trim(),
      description: entry.description,
      files: entry.files as string[],
    };
  });
  const disabledSkills = value.disabledSkills === undefined || value.disabledSkills === null
    ? undefined
    : decodeStringList(value.disabledSkills, 'disabledSkills');
  return {
    ...(typeof value.sourceRepo === 'string' && value.sourceRepo ? { sourceRepo: value.sourceRepo } : {}),
    ...(typeof value.sourceCommit === 'string' && value.sourceCommit ? { sourceCommit: value.sourceCommit } : {}),
    skills,
    ...(disabledSkills && disabledSkills.length > 0 ? { disabledSkills } : {}),
  };
}

export function decodeCommand(line: string): PiCommand {
  if (Buffer.byteLength(line) > MAX_COMMAND_LINE_BYTES) throw new Error('Protocol line is too large');
  const command: unknown = JSON.parse(line);
  if (!isRecord(command)) throw new Error('Expected a command object');
  if (command.type === 'shutdown') return { type: 'shutdown' };
  if (typeof command.requestId !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(command.requestId)) {
    throw new Error('Invalid requestId');
  }
  if (command.type === 'cancel') return { type: 'cancel', requestId: command.requestId };
  if (command.type === 'toolResult') {
    if (typeof command.callId !== 'string' || !command.callId.trim()
      || typeof command.ok !== 'boolean'
      || typeof command.content !== 'string'
      || !(command.isError === undefined || typeof command.isError === 'boolean')) {
      throw new Error('Invalid toolResult fields');
    }
    return {
      type: 'toolResult',
      requestId: command.requestId,
      callId: command.callId.trim(),
      ok: command.ok,
      content: command.content,
      ...(command.details !== undefined ? { details: command.details } : {}),
      ...(typeof command.isError === 'boolean' ? { isError: command.isError } : {}),
    };
  }
  if (command.type === 'probe') {
    if (!isRecord(command.context)) throw new Error('Unknown command');
    const context = command.context;
    if (context.repositoryId !== 'foundation' || context.worktreeId !== 'temporary'
      || context.sessionId !== command.requestId || context.scopeVersion !== FOUNDATION_SCOPE_VERSION) {
      throw new Error('M0 accepts only the isolated foundation context');
    }
    return {
      type: 'probe',
      requestId: command.requestId,
      context: {
        repositoryId: 'foundation',
        worktreeId: 'temporary',
        sessionId: command.requestId,
        scopeVersion: FOUNDATION_SCOPE_VERSION,
      },
    };
  }
  if (command.type === 'testConnection') {
    if (!(command.locale === undefined || command.locale === null || isAppLocale(command.locale))) {
      throw new Error('Invalid locale');
    }
    return {
      type: 'testConnection',
      requestId: command.requestId,
      context: decodeRequestContext(command.context),
      model: decodeProviderSpec(command.model),
      ...(isAppLocale(command.locale) ? { locale: command.locale } : {}),
    };
  }
  if (command.type === 'reviewIgnoredOutput') {
    const intent = command.intent;
    if (typeof command.path !== 'string' || !command.path || !isRecord(intent)
      || typeof intent.actionPrompt !== 'string' || !intent.actionPrompt.trim()
      || typeof intent.extraPrompt !== 'string'
      || !(intent.followUpPrompt === undefined || typeof intent.followUpPrompt === 'string')
      || !(command.locale === undefined || isAppLocale(command.locale))) {
      throw new Error('Invalid reviewIgnoredOutput fields');
    }
    return {
      type: 'reviewIgnoredOutput',
      requestId: command.requestId,
      context: decodeRequestContext(command.context),
      model: decodeProviderSpec(command.model),
      path: command.path,
      intent: {
        actionPrompt: intent.actionPrompt,
        extraPrompt: intent.extraPrompt,
        ...(typeof intent.followUpPrompt === 'string' ? { followUpPrompt: intent.followUpPrompt } : {}),
      },
      ...(isAppLocale(command.locale) ? { locale: command.locale } : {}),
    };
  }
  if (command.type === 'runCustomAction') {
    const mode = decodeRunMode(command.mode);
    const requiresActionPrompt = mode === 'customAction';
    if (typeof command.branch !== 'string'
      || typeof command.detached !== 'boolean'
      || typeof command.actionLabel !== 'string' || !command.actionLabel.trim()
      || typeof command.actionPrompt !== 'string' || (requiresActionPrompt && !command.actionPrompt.trim())
      || typeof command.extraPrompt !== 'string'
      || !(command.followUpPrompt === undefined || command.followUpPrompt === null || typeof command.followUpPrompt === 'string')
      || !(command.pushAuthorized === undefined || command.pushAuthorized === null || typeof command.pushAuthorized === 'boolean')
      || !(command.upstream === undefined || command.upstream === null || typeof command.upstream === 'string')
      || !(command.locale === undefined || command.locale === null || isAppLocale(command.locale))
      || !(command.commitLanguage === undefined || command.commitLanguage === null || isAppLocale(command.commitLanguage))
      || !(command.approvalMode === undefined || command.approvalMode === null || command.approvalMode === 'ask' || command.approvalMode === 'auto' || command.approvalMode === 'allowAll')
      || !(command.previousCheckpoint === undefined || command.previousCheckpoint === null || typeof command.previousCheckpoint === 'string')) {
      throw new Error('Invalid runCustomAction fields');
    }
    const skillOverrides = decodeSkillOverrides(command.skillOverrides);
    const recentCommits = command.recentCommits === undefined || command.recentCommits === null
      ? undefined
      : decodeStringList(command.recentCommits, 'recentCommits');
    const commits = command.commits === undefined || command.commits === null
      ? undefined
      : decodeStringList(command.commits, 'commits');
    const conflictFiles = mode === 'resolveConflict'
      ? decodeConflictFileSummaries(command.conflictFiles)
      : command.conflictFiles === undefined || command.conflictFiles === null
        ? undefined
        : decodeConflictFileSummaries(command.conflictFiles);
    return {
      type: 'runCustomAction',
      ...(mode !== 'customAction' ? { mode } : {}),
      requestId: command.requestId,
      context: decodeRequestContext(command.context),
      model: decodeProviderSpec(command.model),
      branch: command.branch,
      detached: command.detached,
      remoteBranches: decodeStringList(command.remoteBranches, 'remoteBranches'),
      actionLabel: command.actionLabel.trim(),
      actionPrompt: command.actionPrompt.trim(),
      extraPrompt: command.extraPrompt,
      ...(typeof command.followUpPrompt === 'string' && command.followUpPrompt.trim()
        ? { followUpPrompt: command.followUpPrompt.trim() }
        : {}),
      selectedFiles: decodePlanFiles(command.selectedFiles, mode !== 'cpush'),
      unselectedPaths: decodeStringList(command.unselectedPaths, 'unselectedPaths'),
      localKeepPaths: decodeStringList(command.localKeepPaths, 'localKeepPaths'),
      ...(recentCommits ? { recentCommits } : {}),
      ...(typeof command.pushAuthorized === 'boolean' ? { pushAuthorized: command.pushAuthorized } : {}),
      ...(typeof command.upstream === 'string' && command.upstream.trim() ? { upstream: command.upstream.trim() } : {}),
      ...(commits ? { commits } : {}),
      ...(conflictFiles ? { conflictFiles } : {}),
      ...(isAppLocale(command.locale) ? { locale: command.locale } : {}),
      ...(isAppLocale(command.commitLanguage) ? { commitLanguage: command.commitLanguage } : {}),
      ...(command.approvalMode === 'ask' || command.approvalMode === 'auto' || command.approvalMode === 'allowAll'
        ? { approvalMode: command.approvalMode }
        : {}),
      ...(skillOverrides ? { skillOverrides } : {}),
      ...(typeof command.previousCheckpoint === 'string' && command.previousCheckpoint.trim()
        ? { previousCheckpoint: command.previousCheckpoint }
        : {}),
    };
  }
  if (command.type === 'generateCustomAction') {
    if (typeof command.branch !== 'string'
      || typeof command.userRequest !== 'string' || !command.userRequest.trim()
      || !(command.locale === undefined || command.locale === null || isAppLocale(command.locale))) {
      throw new Error('Invalid generateCustomAction fields');
    }
    const skillOverrides = decodeSkillOverrides(command.skillOverrides);
    return {
      type: 'generateCustomAction',
      requestId: command.requestId,
      context: decodeRequestContext(command.context),
      model: decodeProviderSpec(command.model),
      branch: command.branch,
      existingLabels: decodeStringList(command.existingLabels, 'existingLabels'),
      userRequest: command.userRequest.trim(),
      ...(isAppLocale(command.locale) ? { locale: command.locale } : {}),
      ...(skillOverrides ? { skillOverrides } : {}),
    };
  }
  if (command.type === 'discoverRunCommands') {
    if (typeof command.repositoryName !== 'string' || !command.repositoryName.trim()
      || !(command.locale === undefined || command.locale === null || isAppLocale(command.locale))) {
      throw new Error('Invalid discoverRunCommands fields');
    }
    const workspaceModules = command.workspaceModules === undefined || command.workspaceModules === null
      ? undefined
      : decodeStringList(command.workspaceModules, 'workspaceModules');
    return {
      type: 'discoverRunCommands',
      requestId: command.requestId,
      context: decodeRequestContext(command.context),
      model: decodeProviderSpec(command.model),
      repositoryName: command.repositoryName.trim(),
      projectFiles: decodeStringList(command.projectFiles, 'projectFiles'),
      ...(workspaceModules && workspaceModules.length > 0 ? { workspaceModules } : {}),
      existingCommands: decodeStringList(command.existingCommands, 'existingCommands'),
      ...(isAppLocale(command.locale) ? { locale: command.locale } : {}),
    };
  }
  throw new Error('Unknown command');
}

function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}
