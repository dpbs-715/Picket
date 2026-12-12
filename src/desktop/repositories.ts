import { invokeDesktop } from './errors';
import { decodeGitBranchReply } from '../../shared/git-branch-protocol';
import { decodeLocalGitReply, decodeWorktreeParentReply } from '../../shared/local-git-protocol';
import { decodeGitOpenFileReply } from '../../shared/ide-protocol';
import {
  decodeGitLocalKeepReply, decodeGitReadReply, decodeGitRepositoryPickerReply,
  type BindRepositoryRemoteRequest, type GitRepositoryPickerRequest, type GitReadTarget,
} from '../../shared/git-read-protocol';
import { isRepositoryPickerCommand } from '../features/workbench/commands';
import type { RepositoryService } from '../features/workbench/services';
import { getMessages } from '../i18n/messages';
import { openDesktopGitHistoryWindow } from './gitHistory';
import { desktopRepositoryClone } from './repositoryClone';

function sameTarget(actual: GitReadTarget | undefined, expected: GitReadTarget) {
  return actual && actual.repositoryId === expected.repositoryId && actual.worktreeId === expected.worktreeId
    && actual.sessionId === expected.sessionId && actual.scopeVersion === expected.scopeVersion;
}

export const desktopRepositories: Required<RepositoryService> = {
  repositoryReadsAvailable: true,
  repositoryClone: desktopRepositoryClone,
  async pickWorktreeParent(request) {
    return decodeWorktreeParentReply(await invokeDesktop('pick_worktree_parent', { request }), request).parent;
  },
  openGitHistoryWindow: openDesktopGitHistoryWindow,
  openRepositoryInFinder: (request) => invokeDesktop<void>('open_repository_in_finder', { request }),
  removeRepository: (request) => invokeDesktop<void>('remove_repository', { request }),
  async execute(command) {
    const t = getMessages(command.locale).desktop;
    if (isRepositoryPickerCommand(command)) {
      const request: GitRepositoryPickerRequest = { requestId: command.requestId, ...(command.locale ? { locale: command.locale } : {}) };
      const ipc = command.kind === 'createLocalRepository' ? 'create_local_repository' : 'open_repository';
      const reply = decodeGitRepositoryPickerReply(await invokeDesktop(ipc, { request }));
      if (reply.requestId !== command.requestId) throw new Error(t.gitReadReplyMismatch);
      return reply;
    }
    if (command.kind === 'localGit') {
      const { kind: _kind, ...request } = command;
      return decodeLocalGitReply(await invokeDesktop('manage_local_git', { request }), request);
    }
    const { requestId, target, locale } = command;
    const readRequest = { requestId, target, ...(locale ? { locale } : {}) };
    if (command.kind === 'openFile') {
      if (!command.fileId && !command.path) throw new Error(t.editorReplyMismatch);
      if (command.line !== undefined && (!Number.isSafeInteger(command.line) || command.line < 1)) throw new Error(t.invalidLineNumber);
      const request = {
        ...readRequest, ...(command.fileId ? { fileId: command.fileId } : {}), ...(command.path ? { path: command.path } : {}),
        editor: command.editor, ...(command.line !== undefined ? { line: command.line } : {}),
      };
      const reply = decodeGitOpenFileReply(await invokeDesktop('open_in_editor', { request }));
      if (reply.requestId !== requestId || reply.editor !== command.editor || !sameTarget(reply.target, target)
        || reply.line !== command.line) throw new Error(t.editorReplyMismatch);
      return reply;
    }
    if (command.kind === 'switchBranch' || command.kind === 'checkoutRemoteBranch') {
      const request = { ...readRequest, action: command.kind, branch: command.branch, branchToken: command.branchToken };
      const reply = decodeGitBranchReply(await invokeDesktop('change_repository_branch', { request }));
      const activeBranch = reply.snapshot.worktrees.find((tree) => tree.worktreeId === reply.snapshot.activeWorktreeId)?.branch;
      const expectedMatches = command.kind === 'switchBranch'
        ? activeBranch === command.branch
        : !!activeBranch && (command.branch === activeBranch || command.branch.endsWith(`/${activeBranch}`));
      if (reply.requestId !== requestId || reply.action !== command.kind || !sameTarget(reply.target, target)
        || reply.snapshot.repository.id !== target.repositoryId || !expectedMatches) throw new Error(t.branchReplyMismatch);
      return reply;
    }
    if (command.kind === 'setLocalKeep') {
      const request = { ...readRequest, paths: command.paths, keep: command.keep };
      const reply = decodeGitLocalKeepReply(await invokeDesktop('set_repository_local_keep', { request }));
      if (reply.requestId !== requestId || !sameTarget(reply.target, target) || reply.snapshot.repository.id !== target.repositoryId
        || reply.snapshot.activeWorktreeId !== target.worktreeId) throw new Error(t.localKeepReplyMismatch);
      return reply;
    }
    const binding: BindRepositoryRemoteRequest | undefined = command.kind === 'bindRepositoryRemote'
      ? { ...readRequest, gitMetadataId: command.gitMetadataId, url: command.url } : undefined;
    const reply = decodeGitReadReply(await invokeDesktop(binding ? 'bind_repository_remote' : 'refresh_repository', { request: binding ?? readRequest }));
    const snapshot = reply.snapshot;
    if (reply.requestId !== requestId || !sameTarget(reply.target, target) || (!snapshot && !binding)
      || (snapshot && (snapshot.repository.id !== target.repositoryId || snapshot.activeWorktreeId !== target.worktreeId
        || (binding && (snapshot.repository.hasRemotes !== true || !snapshot.worktrees.some((tree) =>
          tree.worktreeId === target.worktreeId && tree.gitMetadataId === binding.gitMetadataId)))))) {
      throw new Error(t.gitReadReplyMismatch);
    }
    return reply;
  },
};
