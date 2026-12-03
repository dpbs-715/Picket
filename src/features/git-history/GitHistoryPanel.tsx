import { useLayoutEffect, useRef, useState } from 'react';
import type { GitHistoryContext, GitHistoryScope } from '../../../shared/git-history-protocol';
import { useI18n } from '../../i18n';
import { Icon, IconButton } from '../../ui/controls';
import { useInstantMotion } from '../../ui/motion';
import { Input } from '../../ui/shadcn/input';
import { GitHistoryBranches, GitHistoryBranchSelect } from './GitHistoryBranches';
import { GitHistoryCommitList } from './GitHistoryCommitList';
import { GitHistoryDetails } from './GitHistoryDetails';
import { useGitHistory } from './useGitHistory';
import './git-history.css';

export function GitHistoryPanel({ context, active }: { context: GitHistoryContext; active: boolean }) {
  const { locale, t: { gitHistory: t } } = useI18n();
  // Keep the stationary fades, but skip them for hidden views.
  const instantMotion = useInstantMotion({ respectReducedMotion: false });
  const animated = active && !instantMotion;
  const history = useGitHistory(context.target, locale);
  const [showNarrowDetails, setShowNarrowDetails] = useState(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const returnScroll = useRef<number | null>(null);
  const repositoryLocation = context.worktreeLabel === context.repositoryName
    ? context.repositoryName : `${context.repositoryName} / ${context.worktreeLabel}`;

  useLayoutEffect(() => {
    if (showNarrowDetails) {
      if (backRef.current?.getClientRects().length) backRef.current.focus({ preventScroll: true });
    } else if (returnScroll.current !== null && listRef.current) {
      listRef.current.scrollTop = returnScroll.current;
      listRef.current.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
      returnScroll.current = null;
    }
  }, [showNarrowDetails]);

  function chooseScope(scope: GitHistoryScope) {
    returnScroll.current = null;
    setShowNarrowDetails(false);
    history.chooseScope(scope);
  }
  function changeSearch(query: string) {
    returnScroll.current = null;
    setShowNarrowDetails(false);
    history.setSearch(query);
  }

  const branches = { refs: history.refs, headRef: history.headRef, scope: history.scope, onSelect: chooseScope };
  return (
    <div ref={panelRef} className="git-history-panel" data-motion-mode={animated ? 'animated' : 'instant'}>
      <div className="git-history-toolbar">
        <div className="git-history-location" title={repositoryLocation}>
          <Icon name="folder" /><strong className="truncate">{context.repositoryName}</strong>
          {context.worktreeLabel !== context.repositoryName && <span className="truncate">/ {context.worktreeLabel}</span>}
        </div>
        <GitHistoryBranchSelect {...branches} container={panelRef} />
        <div className="git-history-search">
          <Icon name="search" />
          <Input aria-label={t.search} type="search" placeholder={t.search} value={history.search} maxLength={160}
            onChange={(event) => changeSearch(event.currentTarget.value)} />
          {history.search && <IconButton icon="close" label={t.clearSearch} onClick={() => changeSearch('')} />}
        </div>
        <IconButton icon={history.reading ? 'loader' : 'refresh'} label={t.refresh} disabled={history.reading}
          aria-busy={history.reading || undefined} onClick={history.refresh} />
      </div>
      <div className="git-history-workspace" data-show-details={showNarrowDetails && !!history.selected}>
        <GitHistoryBranches {...branches} />
        <GitHistoryCommitList listRef={listRef} page={history.page} query={history.query} selected={history.selected}
          resultKey={history.key} animated={animated} reading={history.reading} error={history.error}
          onLoadMore={history.loadMore} onChoose={(commit, showDetails) => {
            history.selectCommit(commit.oid);
            if (showDetails) {
              returnScroll.current = listRef.current?.scrollTop ?? 0;
              setShowNarrowDetails(true);
            }
          }} />
        <GitHistoryDetails context={context} oid={history.selected?.oid} detail={history.detail} error={history.detailError}
          animated={animated} readingCommits={!history.page && history.reading}
          backRef={backRef} onBack={() => setShowNarrowDetails(false)} onRetry={history.retryDetail} />
      </div>
    </div>
  );
}
