import { useMemo, type RefObject } from 'react';
import type { GitHistoryCommit, GitHistoryPage } from '../../../shared/git-history-protocol';
import { useI18n } from '../../i18n';
import { buildHistoryGraph, type HistoryGraphRow } from './historyGraph';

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
  reading: boolean;
  error: string | undefined;
  onChoose(commit: GitHistoryCommit, showDetails: boolean): void;
  onLoadMore(): void;
}

export function GitHistoryCommitList({ listRef, page, query, selected, reading, error, onChoose, onLoadMore }: CommitListProps) {
  const { locale, t: { gitHistory: t } } = useI18n();
  const dateFormat = useMemo(() => new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }), [locale]);
  const graph = useMemo(() => query || !page ? undefined : buildHistoryGraph(page.commits), [query, page]);
  const refsByOid = useMemo(() => {
    const byOid = new Map<string, string[]>();
    for (const ref of page?.refs ?? []) {
      const labels = byOid.get(ref.oid);
      if (labels) labels.push(ref.name);
      else byOid.set(ref.oid, [ref.name]);
    }
    return byOid;
  }, [page?.refs]);
  return (
    <section className="git-history-commits" aria-label={t.commits}>
      <h2 className="git-history-heading">{t.commits}</h2>
      <div className="git-history-scroll git-history-commit-scroll" ref={listRef} aria-busy={reading || undefined}>
        {!page?.commits.length && !error && <p className="git-history-note">{reading ? t.loading : query ? t.noMatches : t.noCommits}</p>}
        {page && page.commits.length > 0 && (
          <ul className="git-history-commit-list">
            {page.commits.map((commit, index) => {
              const labels = refsByOid.get(commit.oid) ?? [];
              const head = page.headOid === commit.oid;
              return (
                <li key={commit.oid}>
                  <button type="button" className="git-history-commit" data-oid={commit.oid}
                    aria-pressed={selected?.oid === commit.oid} tabIndex={selected?.oid === commit.oid ? 0 : -1}
                    onClick={() => onChoose(commit, true)} onKeyDown={(event) => {
                      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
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
                        {head && <span className="git-history-head-marker">HEAD</span>}
                        {labels.length > 0 && (
                          <span className="git-history-ref-label truncate" title={labels.join(' · ')}>
                            {labels[0]}{labels.length > 1 ? ` +${labels.length - 1}` : ''}
                          </span>
                        )}
                      </span>
                      <span className="git-history-commit-meta">
                        <span className="truncate">{commit.author} · {formatHistoryDate(commit.authoredAt, dateFormat)}</span>
                        <code>{shortHistoryOid(commit.oid)}</code>
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {error && <p className="git-history-note is-error" role="alert">{error}</p>}
        {page?.nextOffset != null && (
          <button type="button" className="git-history-more" disabled={reading} onClick={onLoadMore}>{reading ? t.loading : t.loadMore}</button>
        )}
      </div>
    </section>
  );
}
