import {
  decodeGitHistoryDetail,
  decodeGitHistoryPage,
  sameHistoryTarget,
  type GitHistoryDetailRequest,
  type GitHistoryListRequest,
  type OpenGitHistoryDiffRequest,
  type OpenGitHistoryRequest,
} from '../../shared/git-history-protocol';
import { getMessages } from '../i18n';
import { invokeDesktop } from './errors';

export async function openDesktopGitHistoryWindow(request: OpenGitHistoryRequest) {
  await invokeDesktop('open_git_history_window', { request });
}

export async function listDesktopGitHistory(request: GitHistoryListRequest) {
  const page = decodeGitHistoryPage(await invokeDesktop('list_git_history', { request }));
  if (page.requestId !== request.requestId || !sameHistoryTarget(page.target, request.target)
    || (request.offset > 0 && page.snapshotId !== request.snapshotId)
    || (page.nextOffset !== null && page.nextOffset !== request.offset + page.commits.length)) {
    throw new Error(getMessages(request.locale).gitHistory.replyMismatch);
  }
  return page;
}

export async function getDesktopGitHistoryDetail(request: GitHistoryDetailRequest) {
  const detail = decodeGitHistoryDetail(await invokeDesktop('get_git_history_detail', { request }));
  if (detail.requestId !== request.requestId || !sameHistoryTarget(detail.target, request.target) || detail.commit.oid !== request.oid) {
    throw new Error(getMessages(request.locale).gitHistory.replyMismatch);
  }
  return detail;
}

export async function openDesktopGitHistoryDiff(request: OpenGitHistoryDiffRequest) {
  await invokeDesktop('open_git_history_diff', { request });
}
