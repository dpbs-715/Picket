import { AnimatePresence, useIsPresent } from 'motion/react';
import { useLayoutEffect, useMemo, type RefObject } from 'react';
import type { GitHistoryCommit, GitHistoryPage } from '../../../shared/git-history-protocol';
import { useI18n } from '../../i18n';
import { m } from '../../ui/motion';
import { Alert } from '../../ui/shadcn/alert';
import { Badge } from '../../ui/shadcn/badge';
import { Button } from '../../ui/shadcn/button';
import { Empty } from '../../ui/shadcn/empty';
import { buildHistoryGraph, type HistoryGraphRow } from './historyGraph';
import { historyPendingMotion, historySwapMotion } from './historyMotion';

const ROW_HEIGHT = 44;
const LANE_STEP_PX = 11;
const MAX_GRAPH_WIDTH_PX = 104;
const GRAPH_COLORS = 5;

export function shortHistoryOid(oid: string) { return oid.slice(0, 8); }

export function formatHistoryDate(instant: number, format: Intl.DateTimeFormat) {
  const date = new Date(instant * 1000);
  return Number.isFinite(date.getTime()) ? format.format(date) : '—';
}

function GraphRow({ row, laneCount }: { row: HistoryGraphRow; laneCount: number }) {
  const width = Math.min(MAX_GRAPH_WIDTH_PX, 20 + (laneCount - 1) * LANE_STEP_PX);
  const x = (column: number) => 10 + column * ((width - 20) / Math.max(1, laneCount - 1));
  const middle = ROW_HEIGHT / 2;
  return (
    <svg className="git-history-graph" width={width} height={ROW_HEIGHT} viewBox={`0 0 ${width} ${ROW_HEIGHT}`} aria-hidden="true">
      {row.edges.map(({ part, from, to, color }, index) => {
        const y0 = part === 'parent' ? middle : 0;
        const y1 = part === 'incoming' ? middle : ROW_HEIGHT;
        const bend = (y0 + y1) / 2;
        return <path key={index} className={`graph-color-${color % GRAPH_COLORS}`} d={`M ${x(from)} ${y0} C ${x(from)} ${bend}, ${x(to)} ${bend}, ${x(to)} ${y1}`} />;
      })}
      <circle className={`graph-color-${row.color % GRAPH_COLORS}`} cx={x(row.column)} cy={middle} r={3.4} />
    </svg>
  );
}

interface CommitListProps {
  listRef: RefObject<HTMLDivElement | null>;
  page: GitHistoryPage | undefined;
  query: string;
  selected: GitHistoryCommit | undefined;
  resultKey: string;
  animated: boolean;
  reading: boolean;
  error: string | undefined;
  onChoose(commit: GitHistoryCommit, showDetails: boolean): void;
  onLoadMore(): void;
}

export function GitHistoryCommitList({ page, resultKey, ...rows }: CommitListProps) {
  const { t: { gitHistory: t } } = useI18n();
  const { listRef, query, animated, reading, error } = rows;
  return (
    <section className="git-history-commits" aria-label={t.commits}>
      <h2 className="git-history-heading">{t.commits}</h2>
      <div className="git-history-scroll git-history-commit-scroll" ref={listRef} aria-busy={reading || undefined}>
        <AnimatePresence mode={animated ? 'wait' : 'sync'}>
          {page && page.commits.length > 0 ? (
            <CommitRows key={resultKey} page={page} {...rows} />
          ) : error ? (
            <Alert key="error" render={<p />} className="git-history-note is-error">{error}</Alert>
          ) : reading ? (
            <m.p key="pending" className="git-history-note" role="status" {...historyPendingMotion(animated)}>{t.loading}</m.p>
          ) : (
            <Empty key="empty" className="git-history-note">{query ? t.noMatches : t.noCommits}</Empty>
          )}
        </AnimatePresence>
      </div>
    </section>
  );
}

type CommitRowsProps = Omit<CommitListProps, 'page' | 'resultKey'> & { page: GitHistoryPage };

function CommitRows({ page, query, selected, listRef, animated, reading, error, onChoose, onLoadMore }: CommitRowsProps) {
  const { locale, t: { gitHistory: t } } = useI18n();
  const present = useIsPresent();
  useLayoutEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [listRef]);
  const dateFormat = useMemo(() => new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }), [locale]);
  const graph = useMemo(() => query ? undefined : buildHistoryGraph(page.commits), [query, page.commits]);
  const refsByOid = useMemo(() => {
    const byOid = new Map<string, string[]>();
    for (const ref of page.refs) {
      const labels = byOid.get(ref.oid);
      if (labels) labels.push(ref.name);
      else byOid.set(ref.oid, [ref.name]);
    }
    return byOid;
  }, [page.refs]);
  return (
    <m.ul className="git-history-commit-list" inert={!present} {...historySwapMotion(animated)}>
      {page.commits.map((commit, index) => {
        const labels = refsByOid.get(commit.oid) ?? [];
        const head = page.headOid === commit.oid;
        return (
          <li key={commit.oid}>
            <Button className="git-history-commit" data-oid={commit.oid}
              aria-pressed={selected?.oid === commit.oid} tabIndex={selected?.oid === commit.oid ? 0 : -1}
              onClick={() => { if (present) onChoose(commit, true); }} onKeyDown={(event) => {
                if (!present || (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')) return;
                const next = page.commits[index + (event.key === 'ArrowDown' ? 1 : -1)];
                if (!next) return;
                event.preventDefault();
                listRef.current?.querySelector<HTMLButtonElement>(`[data-oid="${next.oid}"]`)?.focus();
                onChoose(next, false);
              }}>
              {graph && <GraphRow row={graph.rows[index]} laneCount={graph.laneCount} />}
              <span className="git-history-commit-copy">
                <span className="git-history-subject-line">
                  <span className="git-history-subject truncate" title={commit.subject}>{commit.subject || t.noSubject}</span>
                  {head && <Badge className="git-history-head-marker">HEAD</Badge>}
                  {labels.length > 0 && (
                    <Badge className="git-history-ref-label truncate" title={labels.join(' · ')}>
                      {labels[0]}{labels.length > 1 ? ` +${labels.length - 1}` : ''}
                    </Badge>
                  )}
                </span>
                <span className="git-history-commit-meta">
                  <span className="truncate">{commit.author} · {formatHistoryDate(commit.authoredAt, dateFormat)}</span>
                  <code>{shortHistoryOid(commit.oid)}</code>
                </span>
              </span>
            </Button>
          </li>
        );
      })}
      {error && <Alert render={<li />} className="git-history-note is-error">{error}</Alert>}
      {page.nextOffset !== null && (
        <li><Button className="git-history-more" disabled={reading || !present} onClick={onLoadMore}>
          {reading ? t.loading : t.loadMore}
        </Button></li>
      )}
    </m.ul>
  );
}
