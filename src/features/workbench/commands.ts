import type { ActionApprovalMode, ActionCommandReply, CustomActionConfig, SessionRecoveryAction } from '../../../shared/custom-action-protocol';
import type { GitBranchReply } from '../../../shared/git-branch-protocol';
import type { LocalGitReply, LocalGitRequest } from '../../../shared/local-git-protocol';
import type { GitOpenFileReply } from '../../../shared/ide-protocol';
import type { AppLocale, CommitLanguage } from '../../../shared/language-protocol';
import type { ModelFileSelection, ModelMutateReply } from '../../../shared/model-protocol';
import type { GitLocalKeepReply, GitReadReply } from '../../../shared/git-read-protocol';
import type { EditorId, Target } from './state/workbench';

export type RepositoryPickerKind = 'openRepository' | 'createLocalRepository';
type RepositoryPickerCommand = { kind: RepositoryPickerKind; requestId: string; locale?: AppLocale };

export type RepositoryCommand =
  | RepositoryPickerCommand
  | { kind: 'refresh'; target: Target; requestId: string; locale?: AppLocale }
  | { kind: 'bindRepositoryRemote'; target: Target; requestId: string; gitMetadataId: string; url: string; locale?: AppLocale }
  | { kind: 'setLocalKeep'; target: Target; requestId: string; paths: string[]; keep: boolean; locale?: AppLocale }
  | { kind: 'switchBranch' | 'checkoutRemoteBranch'; target: Target; requestId: string; branch: string; branchToken: string; locale?: AppLocale }
  | ({ kind: 'localGit' } & LocalGitRequest)
  | { kind: 'openFile'; target: Target; requestId: string; fileId?: string; path?: string; editor: EditorId; line?: number; locale?: AppLocale };

export type ActionCommand =
  | {
      kind: 'startAction';
      profile: 'cpush' | 'customAction';
      target: Target;
      requestId: string;
      action?: CustomActionConfig;
      fileIds: string[];
      selections?: ModelFileSelection[];
      modelId: string;
      extraPrompt: string;
      push?: boolean;
      followUpPrompt?: string;
      resumeFromRunId?: string;
      locale?: AppLocale;
      commitLanguage?: CommitLanguage;
      approvalMode?: ActionApprovalMode;
    }
  | {
      kind: 'runRecovery';
      target: Target;
      requestId: string;
      runId?: string;
      messageId?: string;
      action: SessionRecoveryAction;
      modelId?: string;
      locale?: AppLocale;
    };

export type ModelCommand =
  | { kind: 'selectModel' | 'deleteModel'; modelId: string; locale?: AppLocale }
  | { kind: 'deleteProviderConnection'; connectionId: string; locale?: AppLocale };

export type WorkbenchCommand = RepositoryCommand | ActionCommand | ModelCommand;
export type RepositoryCommandReply = GitReadReply | GitLocalKeepReply | GitBranchReply | LocalGitReply | GitOpenFileReply;
export type WorkbenchCommandReply = RepositoryCommandReply | ModelMutateReply | ActionCommandReply | void;

export function isRepositoryPickerCommand(command: WorkbenchCommand): command is RepositoryPickerCommand {
  return command.kind === 'openRepository' || command.kind === 'createLocalRepository';
}
