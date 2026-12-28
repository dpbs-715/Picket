import type { ModelConfiguration, ProviderConnection } from '../../settings/modelProviders';
import type {
  ActionActivity,
  ActionCommandReply,
  ActionProfileKind,
  ActionProgressEvent,
  CPushLandedCommit,
  CPushQaItem,
  CustomActionConfig,
  WorkflowLink,
  WorkflowTimelineItem,
} from '../../../../shared/custom-action-protocol';
import type { GitBranchReply } from '../../../../shared/git-branch-protocol';
import type { LocalGitReply, PendingLocalMerge } from '../../../../shared/local-git-protocol';
import type { Branch, WorkflowMessageOption } from '../../../../shared/generated';
import type { GitLocalKeepReply, GitReadReply, GitReadTarget, GitRemoteBranch, GitRepositorySnapshot } from '../../../../shared/git-read-protocol';
import type { AppLocale, CommitLanguage } from '../../../../shared/language-protocol';
import type { RunCommandConfig, RunEnvEntry } from '../../../../shared/run-protocol';
import type { AppTheme } from '../../../../shared/theme-protocol';
import type { MessageUserCard, MessageUserRequest } from '../../../../shared/message-user-protocol';
import type {
  PersistedRepositoryUsage,
  PersistedWindowPreferences,
  PersistedWorktreeState,
  WorkbenchRepositoryBatch,
  WindowPosition,
  WindowSize,
  WorkbenchRestoreReply,
} from '../../../../shared/workbench-persistence-protocol';

export type Target = GitReadTarget;

export interface Change {
  id: string;
  path: string;
  previousPath?: string;
  status: 'A' | 'M' | 'D' | 'R' | 'U' | 'T' | 'C';
  gitStatus?: string;
  range: { kind: 'partial' | 'staged' | 'unstaged'; added: number; removed: number };
  ignoredForReview?: boolean;
  localKeep?: boolean;
  submodule?: boolean;
  binary?: boolean;
  contentVersion?: string;
  commitToken?: string;
}

export interface Message {
  id: string;
  /** Local problem context, not a host-issued recovery permission. */
  assistance?: { operation: string; branch: string; upstream?: string };
  kind: 'progress' | 'question' | 'conflict' | 'waitingManual' | 'resolved' | 'pushFailed' | 'done' | 'error' | 'stopped';
  title: string;
  description: string;
  scope?: string;
  files?: { id: string; label: string; badge?: string }[];
  commits?: { hash: string; title: string }[];
  links?: { label: string; url: string }[];
  options?: (WorkflowMessageOption & { description?: string; preview?: string })[];
  questionnaire?: MessageUserRequest;
  card?: MessageUserCard;
  progress?: { completed: number; total: number; label: string };
}

export interface ActiveActionRun {
  profile: ActionProfileKind;
  activity?: ActionActivity;
  runId: string;
  actionId: string;
  actionLabel: string;
  frozenTarget: Target;
  frozenFileIds: string[];
  /** Only present until the host acknowledges a new run using the footer draft. */
  promptRevisionAtStart?: number;
  extraPrompt?: string;
  modelId: string;
  pendingCallId?: string;
  timeline: WorkflowTimelineItem[];
  qaLog: CPushQaItem[];
  commits: CPushLandedCommit[];
  links: WorkflowLink[];
  canRetryRemaining: boolean;
  firstPushBranch?: string;
}

export type ActiveWorkflowRun = ActiveActionRun;

export type WorktreeReadIssue =
  | { kind: 'notInitialized' }
  | { kind: 'readFailed'; detail: string };

export interface Worktree extends Target {
  label: string;
  path: string;
  branch: string;
  head?: string | null;
  detached?: boolean;
  statusVersion?: string;
  branchToken?: string | null;
  canRemove?: boolean;
  mergeInProgress?: boolean;
  pendingMerge?: PendingLocalMerge;
  gitMetadataId?: string;
  readError?: WorktreeReadIssue | null;
  readIssueSequence?: number;
  remote: { kind: 'tracked'; branch: string; ahead: number; behind: number; localOnly?: boolean } | { kind: 'missing' | 'error'; reason: string };
  files: Change[];
  submoduleChanges?: string[];
  selectedIds: string[];
  unselectedIds?: string[];
  runDiscovery?: PersistedWorktreeState['runDiscovery'];
  prompt: { text: string; revision: number };
  sessionStatus: 'idle' | 'running' | 'needsDecision' | 'conflict' | 'waitingManual' | 'pushFailed' | 'done';
  messages: Message[];
  activeRun?: ActiveWorkflowRun;
  closedRunId?: string;
  dockExpanded: boolean;
  replies: Record<string, string>;
}

export interface Repository {
  id: string;
  gitMetadataId?: string;
  name: string;
  hasRemotes?: boolean;
  remotes?: string[];
  branches: Branch[];
  remoteBranches?: GitRemoteBranch[];
  localKeepPaths?: string[];
  readSequence?: number;
}

export interface RepositorySettings {
  editor: EditorId;
  commitLanguage: CommitLanguage;
  localKeepPaths?: string[];
  customActions?: CustomActionConfig[];
  activeActionId?: string | null;
  runCommands?: RunCommandConfig[];
  runSharedEnv?: RunEnvEntry[];
}

export interface WorkbenchState {
  repositories: Repository[];
  worktrees: Worktree[];
  activeWorktreeId: string | null;
  emptyPrompt: string;
  unopenedPrompts?: Record<string, string>;
  deferredRestore?: { writerId: number; order: string[]; drafts: ReadonlyMap<string, PersistedWorktreeState> };
  connections: ProviderConnection[];
  models: ModelConfiguration[];
  activeModelId: string | null;
  locale: AppLocale;
  theme: AppTheme;
  liquidGlass?: boolean;
  editor: EditorId;
  defaultCommitLanguage: CommitLanguage;
  repositorySettings: Record<string, RepositorySettings>;
  windowPrefs: PersistedWindowPreferences;
  installedEditors?: EditorId[];
  /** Original preferences replaced by installed editors on restore. Null denotes the project default. */
  unavailableEditors?: ReadonlyMap<string | null, EditorId>;
  settingsModified?: boolean;
  navigationUsage: PersistedRepositoryUsage[];
  navigationRevision: number;
  repositoryBranches: Record<string, { requestId: string; navigationRevision?: number; fetching: boolean }>;
  repositoryReads: Record<string, { requestId: string; navigationRevision: number; previousReadSequence?: number }>;
}

export const editors = [
  { id: 'idea', name: 'IntelliJ IDEA', cli: 'idea', short: 'IDEA' },
  { id: 'rustrover', name: 'RustRover', cli: 'rustrover', short: 'RustRover' },
  { id: 'webstorm', name: 'WebStorm', cli: 'webstorm', short: 'WebStorm' },
  { id: 'vscode', name: 'VS Code', cli: 'code', short: 'VS Code' },
  { id: 'cursor', name: 'Cursor', cli: 'cursor', short: 'Cursor' },
] as const;
export type EditorId = typeof editors[number]['id'];

export type SettingsReturnTarget = 'compact' | 'workbench';
export type WorkbenchSurface = 'compact' | 'workbench' | 'standaloneSettings';
export type WindowSizeMode = 'compact' | 'full';

export interface WorkbenchPresentation {
  /** Which primary UI surface should be rendered inside the desktop window. */
  surface: WorkbenchSurface;
  /** Target native window frame size category ('compact' vs 'full'). */
  windowSizeMode: WindowSizeMode;
  /** Whether the full workbench content (file list, tabs, footer) should be mounted in the DOM. */
  mountWorkbenchContent: boolean;
  /** Whether SettingsPanel should be rendered (standalone or overlaid on the workbench). */
  showSettings: boolean;
}

export type CompactExpandTarget = 'changes' | 'dock' | 'repo';
export type CompactStatusTone = 'muted' | 'ready' | 'running' | 'warning' | 'danger' | 'success';

export interface CompactStatusSummary {
  tone: CompactStatusTone;
  label: string;
  expandTarget?: CompactExpandTarget | 'mergeStatus';
}

export type WorkbenchEvent =
  | { type: 'message'; target: Target; message: Message; sessionStatus?: Worktree['sessionStatus'] }
  | { type: 'files'; target: Target; nextScopeVersion: string; files: Change[]; changedPaths: string[] }
  | { type: 'actionProgress'; progress: ActionProgressEvent; expectedRunId?: string };

export type WorkbenchAction =
  | { type: 'workbenchHydrated'; restored: WorkbenchRestoreReply }
  | { type: 'workbenchRepositoriesRestored'; batch: WorkbenchRepositoryBatch }
  | {
      type: 'actionStarted';
      followUp?: boolean;
      worktreeId: string;
      profile: ActionProfileKind;
      runId: string;
      actionId: string;
      actionLabel: string;
      frozenTarget: Target;
      frozenFileIds: string[];
      modelId: string;
      expandDock: boolean;
    }
  | { type: 'actionSettled'; reply: ActionCommandReply; expandDock?: boolean; suppressExpand?: boolean }
  | { type: 'operationFailed'; target: Target; requestId: string; operation: string; title: string; message: string; expandDock: boolean }
  | { type: 'actionStartFailed'; worktreeId: string; runId: string; message?: string }
  | { type: 'selectActiveAction'; repositoryId: string; actionId: string | null }
  | {
      type: 'saveCustomAction';
      repositoryId: string;
      action: CustomActionConfig;
      selectAsActive?: boolean;
      syncTargetRepositoryIds?: string[];
      syncOverwrite?: boolean;
    }
  | { type: 'deleteCustomAction'; repositoryId: string; actionId: string }
  | {
      type: 'syncCustomActionToAllRepos';
      sourceRepositoryId: string;
      action: CustomActionConfig;
      overwrite?: boolean;
      targetRepositoryIds?: string[];
    }
  | { type: 'saveRunCommand'; repositoryId: string; command: RunCommandConfig }
  | { type: 'addRunCommands'; repositoryId: string; commands: RunCommandConfig[] }
  | { type: 'runCommandStarted'; target: Target; commandId: string }
  | { type: 'cacheRunDiscovery'; target: Target; commands: NonNullable<Worktree['runDiscovery']>['commands'] }
  | { type: 'deleteRunCommand'; repositoryId: string; commandId: string }
  | { type: 'setRunSharedEnv'; repositoryId: string; env: RunEnvEntry[] }
  | { type: 'repositoryBranchStarted'; repositoryId: string; requestId: string; fetching?: boolean; background?: boolean }
  | { type: 'repositoryBranchFinished'; repositoryId: string; reply: GitBranchReply | LocalGitReply }
  | { type: 'repositoryBranchFailed'; repositoryId: string; requestId: string }
  | { type: 'repositoryReadStarted'; key: string; requestId: string }
  | { type: 'repositoryReadFinished'; key: string; reply: GitReadReply }
  | { type: 'repositorySnapshotsSynced'; snapshots: GitRepositorySnapshot[] }
  | { type: 'repositoryCloneOpened'; snapshot: GitRepositorySnapshot; focusAtRevision?: number }
  | { type: 'repositoryRemoved'; repositoryId: string }
  | { type: 'repositoryReadFailed'; key: string; requestId: string; failure?: { target: Target; issue: WorktreeReadIssue; readSequence?: number } }
  | { type: 'localKeepUpdated'; repositoryId: string; paths: string[]; keep: boolean }
  | { type: 'repositoryLocalKeepFinished'; repositoryId: string; reply: GitLocalKeepReply }
  | { type: 'switch'; worktreeId: string; expand?: boolean }
  | { type: 'select'; worktreeId: string; fileId: string }
  | { type: 'selectAll'; worktreeId: string }
  | { type: 'selectFiles'; worktreeId: string; fileIds: string[] }
  | { type: 'prompt'; worktreeId: string | null; text: string }
  | { type: 'clearPrompt'; worktreeId: string | null }
  | { type: 'reusePrompt'; worktreeId: string; runId: string }
  | { type: 'dock'; worktreeId: string; expanded: boolean }
  | { type: 'dismissMessage'; worktreeId: string; messageId: string }
  | { type: 'completedHistoryRemoved'; runIds: string[] }
  | { type: 'reply'; worktreeId: string; messageId: string; text: string }
  | { type: 'locale'; locale: AppLocale }
  | { type: 'theme'; theme: AppTheme }
  | { type: 'liquidGlass'; enabled: boolean }
  | { type: 'editor'; editor: EditorId; repositoryId?: string | null }
  | { type: 'commitLanguage'; commitLanguage: CommitLanguage; repositoryId?: string | null }
  | { type: 'windowPreferencesUpdated'; preferences: PersistedWindowPreferences }
  | { type: 'windowSnapshotSynced'; pinned: boolean; position: WindowPosition; size: WindowSize }
  | { type: 'windowGeometryObserved'; position: WindowPosition; size: WindowSize }
  | { type: 'catalogSynced'; connections: ProviderConnection[]; models: ModelConfiguration[]; activeModelId: string | null }
  | { type: 'providerKeyHintSynced'; connectionId: string; keyHint: string }
  | { type: 'modelSelected'; modelId: string }
  | { type: 'modelDeleted'; modelId: string }
  | { type: 'providerDeleted'; connectionId: string }
  | { type: 'event'; event: WorkbenchEvent; suppressExpand?: boolean };
