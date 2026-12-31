// Capabilities consumed by the workbench, independent of the desktop and browser adapters.
import type {
  ActionCommandReply, ActionProgressEvent, GenerateCustomActionProgressEvent, GenerateCustomActionReply,
  GenerateCustomActionRequest, OpenActionLinkRequest, RespondActionQuestionRequest,
} from '../../../shared/custom-action-protocol';
import type { WorktreeParent } from '../../../shared/local-git-protocol';
import type { OpenGitHistoryRequest } from '../../../shared/git-history-protocol';
import type { AppLocale } from '../../../shared/language-protocol';
import type {
  CreateProviderConnectionInput, ListModelsInput, ModelMutateReply, ModelSaveReply, ProviderRevealKeyReply,
  ProviderSaveReply, ProviderUpdateReply, RemoteModelOption, SaveModelInput, TestConnectionInput, UpdateProviderConnectionInput,
} from '../../../shared/model-protocol';
import type {
  CleanupPreview, CleanupReport, CleanupSelection, CloneDestination, CloneOutcome, CloneProgress, CloneRepositoryRequest,
  OpenRepositoryInFinderRequest, PickRepositoryRequest, RefreshRequest, RemoveRepositoryRequest,
} from '../../../shared/generated';
import type {
  DiscoverRunCommandsProgressEvent, DiscoverRunCommandsReply, DiscoverRunCommandsRequest, OpenRunLocalUrlRequest,
  OpenRunLogsWindowRequest, RestartRunCommandRequest, RunProcessSnapshot, StartRunCommandRequest,
  StopRunCommandRequest, UserEnvSummary,
} from '../../../shared/run-protocol';
import type { UpdateStateSnapshot } from '../../../shared/update-protocol';
import type { SkillsStateSnapshot } from '../../../shared/skills-protocol';
import type { WorkbenchRestoreReply, WorkbenchSaveRequest, WorkbenchRepositoryBatch } from '../../../shared/workbench-persistence-protocol';
import type { ActionCommand, ModelCommand, RepositoryCommand, RepositoryCommandReply, WorkbenchCommand, WorkbenchCommandReply } from './commands';
import type { Target, WorkbenchEvent } from './state/workbench';

export interface RepositoryCloneBackend {
  pickDestination(request: PickRepositoryRequest): Promise<CloneDestination | null>;
  start(request: CloneRepositoryRequest, receive: (progress: CloneProgress) => void): Promise<CloneOutcome>;
  cancel(request: PickRepositoryRequest): Promise<boolean>;
  reopen(request: PickRepositoryRequest): Promise<CloneOutcome>;
}

export interface RepositoryService {
  execute(command: RepositoryCommand): Promise<RepositoryCommandReply | void>;
  repositoryReadsAvailable?: boolean;
  repositoryClone?: RepositoryCloneBackend;
  pickWorktreeParent?(request: RefreshRequest): Promise<WorktreeParent | null>;
  openGitHistoryWindow?(request: OpenGitHistoryRequest): Promise<void>;
  openRepositoryInFinder?(request: OpenRepositoryInFinderRequest): Promise<void>;
  removeRepository?(request: RemoveRepositoryRequest): Promise<void>;
}

export interface ActionService {
  execute(command: ActionCommand): Promise<ActionCommandReply | void>;
  openActionLink?(request: OpenActionLinkRequest): Promise<void>;
  respondActionQuestion?(request: RespondActionQuestionRequest): Promise<boolean>;
  generateCustomAction?(request: GenerateCustomActionRequest, onProgress?: (event: GenerateCustomActionProgressEvent) => void): Promise<GenerateCustomActionReply>;
  cancelAction?(requestId: string): Promise<void>;
  reconcileSession?(target: Target, locale?: AppLocale, expectedRunId?: string): Promise<void>;
  dismissSessionDone?(target: Target, runId: string | undefined, messageId: string, locale?: AppLocale): Promise<void>;
  subscribe?(receive: (event: WorkbenchEvent) => void): () => void;
}

export interface LocalCleanupService {
  preview(): Promise<CleanupPreview>;
  clean(request: CleanupSelection): Promise<CleanupReport>;
}

export interface WorkspaceService {
  cleanup?: LocalCleanupService;
  setLiquidGlass?(enabled: boolean): Promise<boolean>;
  loadWorkbenchState?(onResume?: (event: ActionProgressEvent) => void): Promise<WorkbenchRestoreReply>;
  saveWorkbenchState?(request: WorkbenchSaveRequest): Promise<void>;
  finishWorkbenchRestore?(writerId: number, locale: AppLocale): Promise<WorkbenchRepositoryBatch>;
}

export interface ModelService {
  execute(command: ModelCommand): Promise<ModelMutateReply | void>;
  cancelRequest?(requestId: string): Promise<void>;
  testModel(input: TestConnectionInput): Promise<string>;
  listProviderModels?(input: ListModelsInput): Promise<RemoteModelOption[]>;
  createProviderConnection(input: CreateProviderConnectionInput): Promise<ProviderSaveReply>;
  updateProviderConnection(input: UpdateProviderConnectionInput): Promise<ProviderUpdateReply>;
  saveModel(input: SaveModelInput): Promise<ModelSaveReply>;
  revealProviderApiKey?(connectionId: string, locale?: AppLocale): Promise<ProviderRevealKeyReply>;
}

export interface UpdateService {
  getUpdateStatus(): Promise<UpdateStateSnapshot>;
  checkForUpdate(manual: boolean, locale?: AppLocale): Promise<UpdateStateSnapshot>;
  installUpdate(version: string, locale?: AppLocale): Promise<UpdateStateSnapshot>;
  cancelUpdate(locale?: AppLocale): Promise<UpdateStateSnapshot>;
  openReleasePage(locale?: AppLocale): Promise<void>;
  subscribeUpdateState?(receive: (snapshot: UpdateStateSnapshot) => void): () => void;
}

export interface SkillsService {
  getSkillsState(locale?: AppLocale): Promise<SkillsStateSnapshot>;
  syncSkills(sourceRepo: string | undefined, locale?: AppLocale): Promise<SkillsStateSnapshot>;
  setEnabledSkills(enabledSkills: string[], locale?: AppLocale): Promise<SkillsStateSnapshot>;
  resetSkills(locale?: AppLocale): Promise<SkillsStateSnapshot>;
}

export interface RunService {
  listRunProcesses?(): Promise<RunProcessSnapshot[]>;
  startRunCommand?(request: StartRunCommandRequest): Promise<RunProcessSnapshot>;
  stopRunCommand?(request: StopRunCommandRequest): Promise<RunProcessSnapshot>;
  restartRunCommand?(request: RestartRunCommandRequest): Promise<RunProcessSnapshot>;
  openRunLogsWindow?(request?: OpenRunLogsWindowRequest): Promise<void>;
  openRunLocalUrl?(request: OpenRunLocalUrlRequest): Promise<void>;
  refreshUserShellEnv?(locale?: AppLocale): Promise<UserEnvSummary>;
  subscribeRunState?(receive: (snapshots: RunProcessSnapshot[]) => void): (() => void) | Promise<() => void>;
  discoverRunCommands?(request: DiscoverRunCommandsRequest, onProgress?: (event: DiscoverRunCommandsProgressEvent) => void): Promise<DiscoverRunCommandsReply>;
  cancelDiscoverRunCommands?(requestId: string): Promise<void>;
}

export interface WorkbenchServices {
  repositories: RepositoryService;
  actions: ActionService;
  models: ModelService;
  workspace: WorkspaceService;
  updates: UpdateService;
  skills: SkillsService;
  runner: RunService;
}

export type CommandServices = Pick<WorkbenchServices, 'repositories' | 'actions' | 'models'>;

export function executeCommand(services: CommandServices, command: WorkbenchCommand): Promise<WorkbenchCommandReply> {
  switch (command.kind) {
    case 'startAction': case 'runRecovery': return services.actions.execute(command);
    case 'deleteProviderConnection': case 'selectModel': case 'deleteModel': return services.models.execute(command);
    default: return services.repositories.execute(command);
  }
}
