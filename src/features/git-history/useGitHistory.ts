import { useCallback, useEffect, useRef, useState } from 'react';
import type { GitHistoryDetail, GitHistoryPage, GitHistoryScope } from '../../../shared/git-history-protocol';
import type { GitReadTarget } from '../../../shared/git-read-protocol';
import type { AppLocale } from '../../../shared/language-protocol';
import { getDesktopGitHistoryDetail, listDesktopGitHistory } from '../../desktop/gitHistory';
import { getMessages } from '../../i18n';

const SEARCH_DELAY_MS = 250;

export function useGitHistory(target: GitReadTarget, locale: AppLocale) {
  const [scope, setScope] = useState<GitHistoryScope>({ kind: 'head' });
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [revision, setRevision] = useState(0);
  const [stored, setStored] = useState<{ key: string; page: GitHistoryPage }>();
  const [listError, setListError] = useState<{ key: string; message: string }>();
  const [reading, setReading] = useState(true);
  const [selectedOid, selectCommit] = useState<string>();
  const listOperation = useRef<symbol | null>(null);
  const key = JSON.stringify([scope, query]);
  const page = stored?.key === key ? stored.page : undefined;
  const error = listError?.key === key ? listError.message : undefined;

  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(search.trim()), SEARCH_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [search]);

  const read = useCallback(async (appendTo?: GitHistoryPage) => {
    if (appendTo && (listOperation.current || appendTo.nextOffset === null)) return;
    const operation = Symbol();
    listOperation.current = operation;
    setReading(true);
    setListError(undefined);
    try {
      const next = await listDesktopGitHistory({
        target, locale, scope, query, requestId: crypto.randomUUID(),
        offset: appendTo?.nextOffset ?? 0,
        ...(appendTo ? { snapshotId: appendTo.snapshotId } : {}),
      });
      if (listOperation.current !== operation) return;
      setStored({ key, page: appendTo ? { ...next, commits: [...appendTo.commits, ...next.commits] } : next });
    } catch (error) {
      if (listOperation.current !== operation) return;
      setListError({ key, message: error instanceof Error ? error.message : getMessages(locale).gitHistory.readFailed });
    } finally {
      if (listOperation.current === operation) {
        listOperation.current = null;
        setReading(false);
      }
    }
  }, [key, locale, query, scope, target]);

  useEffect(() => {
    void read();
    return () => { listOperation.current = null; };
  }, [read, revision]);

  const selected = page?.commits.find((commit) => commit.oid === selectedOid) ?? page?.commits[0];
  const oid = selected?.oid;
  const [detailRead, setDetailRead] = useState<{ oid: string; detail?: GitHistoryDetail; error?: string }>();
  const [detailRevision, retryDetail] = useState(0);
  useEffect(() => {
    if (!oid) return;
    let live = true;
    void getDesktopGitHistoryDetail({ target, locale, oid, requestId: crypto.randomUUID() }).then((detail) => {
      if (live) setDetailRead({ oid, detail });
    }).catch((error) => {
      if (live) setDetailRead({ oid, error: error instanceof Error ? error.message : getMessages(locale).gitHistory.readFailed });
    });
    return () => { live = false; };
  }, [oid, locale, target, detailRevision]);

  return {
    key, page, error, reading: reading || (!page && !error), scope, query, search, setSearch,
    refs: stored?.page.refs ?? [], headRef: stored?.page.headRef ?? null,
    chooseScope(next: GitHistoryScope) {
      if (JSON.stringify(next) === JSON.stringify(scope)) return;
      setScope(next);
      selectCommit(undefined);
    },
    refresh() { if (!listOperation.current) setRevision((previous) => previous + 1); },
    loadMore() { if (page) void read(page); },
    selected, selectCommit,
    detail: detailRead?.oid === oid ? detailRead?.detail : undefined,
    detailError: detailRead?.oid === oid ? detailRead?.error : undefined,
    retryDetail() { setDetailRead(undefined); retryDetail((previous) => previous + 1); },
  };
}
