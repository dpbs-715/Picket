import type { Dispatch } from 'react';
import type { CustomActionConfig, CustomActionSyncResult } from '../../../shared/custom-action-protocol';
import type { GitBranchAction } from '../../../shared/git-branch-protocol';
import type { RunCommandConfig } from '../../../shared/run-protocol';
import type { WindowPosition, WindowSize } from '../../../shared/workbench-persistence-protocol';
import type { ModelConfiguration, ProviderConnection } from '../settings/modelProviders';
import type { RepositoryPickerKind } from './commands';
import type { CompactExpandTarget, SettingsReturnTarget, Worktree, workbenchReducer } from './state/workbench';

export type WorkbenchDispatch = Dispatch<Parameters<typeof workbenchReducer>[1]>;

export interface WorkbenchGitControls {
  repoWorktrees: Worktree[];
  branchDisabled: boolean;
  pullBusy: boolean;
  onPull?(): void;
  onFetchRemote?(remote: string): void;
  onBranchMenuOpen?(): void;
  branchListLocalOnly?: boolean;
  onBranch(kind: GitBranchAction, branch: string): Promise<boolean>;
  onSwitchWorktree(worktreeId: string): void;
}

export interface RepositoryPickerControls {
  pending: RepositoryPickerKind | undefined;
  locked?: boolean;
  clone?: { label: string; compactLabel?: string; open(): void };
  pick(kind: RepositoryPickerKind): void;
}

export type NoticeTone = 'info' | 'success' | 'warning' | 'error';

export interface NoticeItem {
  text: string;
  title?: string;
  shortLabel?: string;
  tone?: NoticeTone;
  showModelSettings?: boolean;
  showOverWorkspaceStatus?: boolean;
  seq?: number;
}

export const WORKBENCH_NOTICE_KEY = Symbol('workbenchNotice');
export type NoticeKey = string | typeof WORKBENCH_NOTICE_KEY;
export type NoticeFeedback = Partial<Record<NoticeKey, NoticeItem>>;
export type NotifyOptions = boolean | Pick<NoticeItem, 'title' | 'shortLabel' | 'showModelSettings' | 'showOverWorkspaceStatus' | 'tone'>;
export type NotifyFn = (text: string, key?: NoticeKey, options?: NotifyOptions) => void;

export type PendingModeFocus = { kind: CompactExpandTarget | 'addModel' };

export interface CompactReturnSnapshot {
  position: WindowPosition;
  size: WindowSize;
}

export interface SettingsSession {
  returnTo: SettingsReturnTarget;
  focusModels: boolean;
  /** Captured immediately before expanding from compact mode so closing Settings restores exact compact size & position. */
  compactSnapshot?: CompactReturnSnapshot;
}

export type ModelOverlayState =
  | { kind: 'closed' }
  | { kind: 'createProvider'; keepActiveModel?: boolean }
  | { kind: 'editProvider'; connection: ProviderConnection }
  | { kind: 'addModel'; connection: ProviderConnection }
  | { kind: 'editModel'; connection: ProviderConnection; model: ModelConfiguration };

export type ActionManagerNotice =
  | { kind: 'deleted'; label: string }
  | { kind: 'synced'; action: CustomActionConfig; result: CustomActionSyncResult };

export type ActionOverlayItem =
  | { kind: 'manage'; notice?: ActionManagerNotice }
  | { kind: 'create'; mode: 'manual' | 'create' }
  | { kind: 'edit'; action: CustomActionConfig };

export type RunOverlayState =
  | { kind: 'closed' }
  | { kind: 'create' }
  | { kind: 'edit'; command: RunCommandConfig }
  | { kind: 'discover' }
  | { kind: 'sharedEnv' };
