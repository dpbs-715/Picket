import type { GitHistoryDetail, GitHistoryPage, ReadTarget, ToolsWindowSelection } from './generated';
import { isValidRepoRelativePath } from './git-read-protocol';

export type {
  GitHistoryCommit, GitHistoryContext, GitHistoryDetail, GitHistoryDetailRequest, GitHistoryFile,
  GitHistoryListRequest, GitHistoryPage, GitHistoryRef, GitHistoryScope, OpenGitHistoryDiffRequest,
  OpenGitHistoryRequest, ToolsWindowSelection,
} from './generated';

const targetKeys = ['repositoryId', 'worktreeId', 'sessionId', 'scopeVersion'] as const;
const editorKinds = ['idea', 'rustrover', 'webstorm', 'vscode', 'cursor'];
const refPrefixes: Readonly<Record<string, string>> = { local: 'refs/heads/', remote: 'refs/remotes/', tag: 'refs/tags/' };
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const string = (value: unknown): value is string => typeof value === 'string';
const oid = (value: unknown): value is string => string(value) && /^(?:[\da-f]{40}|[\da-f]{64})$/.test(value);
const target = (value: unknown): value is ReadTarget => record(value) && targetKeys.every((key) => string(value[key]) && !!value[key]);
const commit = (value: unknown) => record(value) && oid(value.oid) && Array.isArray(value.parents) && value.parents.every(oid)
  && string(value.subject) && string(value.author) && Number.isSafeInteger(value.authoredAt);

function protocolError(): never {
  throw new Error('Desktop Git history protocol mismatch. Reopen the history window and try again.');
}

export function sameHistoryTarget(left: ReadTarget, right: ReadTarget): boolean {
  return targetKeys.every((key) => left[key] === right[key]);
}

export function decodeToolsWindowSelection(value: unknown): ToolsWindowSelection {
  if (!record(value)) return protocolError();
  if (value.kind === 'runLogs' && string(value.processId) && value.processId.trim()) {
    return { kind: 'runLogs', processId: value.processId };
  }
  if (value.kind !== 'gitHistory') return protocolError();
  const { context } = value;
  if (!record(context) || !target(context.target) || !string(context.repositoryName)
    || !string(context.worktreeLabel) || !editorKinds.includes(context.editor as string)) return protocolError();
  return value as ToolsWindowSelection;
}

export function decodeGitHistoryPage(value: unknown): GitHistoryPage {
  if (!record(value) || !string(value.requestId) || !target(value.target)
    || !string(value.snapshotId) || !/^[\da-f]{64}$/.test(value.snapshotId)
    || !(value.headOid === null || oid(value.headOid)) || !(value.headRef === null || string(value.headRef))
    || !(value.nextOffset === null || (Number.isSafeInteger(value.nextOffset) && (value.nextOffset as number) > 0))
    || !Array.isArray(value.commits) || !value.commits.every(commit) || !Array.isArray(value.refs)) return protocolError();
  if (!value.refs.every((ref: unknown) => record(ref) && typeof ref.kind === 'string' && Object.hasOwn(refPrefixes, ref.kind)
    && string(ref.name) && ref.fullName === `${refPrefixes[ref.kind]}${ref.name}` && oid(ref.oid))) return protocolError();
  return value as unknown as GitHistoryPage;
}

export function decodeGitHistoryDetail(value: unknown): GitHistoryDetail {
  if (!record(value) || !string(value.requestId) || !target(value.target) || !commit(value.commit)
    || !string(value.message) || !Array.isArray(value.files)) return protocolError();
  const summary = value.commit as GitHistoryDetail['commit'];
  if (value.comparisonParent !== (summary.parents[0] ?? null) || !value.files.every((file: unknown) =>
    record(file) && isValidRepoRelativePath(file.path) && (file.previousPath === null || isValidRepoRelativePath(file.previousPath))
    && ['A', 'C', 'D', 'M', 'R', 'T'].includes(file.status as string))) return protocolError();
  return value as unknown as GitHistoryDetail;
}
