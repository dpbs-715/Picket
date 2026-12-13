import { AnimatePresence, useIsPresent } from 'motion/react';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { GitHistoryContext, GitHistoryDetail, GitHistoryFile } from '../../../shared/git-history-protocol';
import { openDesktopGitHistoryDiff } from '../../desktop/gitHistory';
import { useI18n } from '../../i18n';
import { Icon, IconButton } from '../../ui/controls';
import { m } from '../../ui/motion';
import { Alert } from '../../ui/shadcn/alert';
import { Badge } from '../../ui/shadcn/badge';
import { Button } from '../../ui/shadcn/button';
import { Empty } from '../../ui/shadcn/empty';
import { formatHistoryDate, shortHistoryOid } from './GitHistoryCommitList';
import { historyPendingMotion, historySwapMotion } from './historyMotion';

interface Props {
  context: GitHistoryContext;
  oid: string | undefined;
  detail: GitHistoryDetail | undefined;
  error: string | undefined;
  animated: boolean;
  readingCommits: boolean;
  backRef: RefObject<HTMLButtonElement | null>;
  onBack(): void;
  onRetry(): void;
}

export function GitHistoryDetails({ context, oid, detail, error, animated, readingCommits, backRef, onBack, onRetry }: Props) {
  const { t: { gitHistory: t } } = useI18n();
  const pendingDetail = Boolean(oid && !detail && !error);
  return (
    <section className="git-history-details" aria-label={t.commitDetails} aria-busy={readingCommits || pendingDetail || undefined}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || !backRef.current?.getClientRects().length) return;
        event.preventDefault();
        event.stopPropagation();
        onBack();
      }}>
      <header className="git-history-heading git-history-details-heading">
        <Button className="icon-button git-history-back" aria-label={t.commits} ref={backRef} onClick={onBack}>
          <Icon name="left" />
        </Button>
        <h2>{detail ? t.changedFiles(detail.files.length) : t.commitDetails}</h2>
      </header>
      <AnimatePresence mode={animated ? 'wait' : 'sync'}>
        {detail ? <CommitDetails key={detail.commit.oid} context={context} detail={detail} animated={animated} /> : (
          <div key="placeholder" className="git-history-scroll">
            {error ? (
              <>
                <Alert render={<p />} className="git-history-note is-error">{error}</Alert>
                <Button className="git-history-more" onClick={onRetry}>{t.retry}</Button>
              </>
            ) : pendingDetail ? (
              <m.p key={oid} className="git-history-note" role="status" {...historyPendingMotion(animated)}>{t.loadingDetails}</m.p>
            ) : !readingCommits && <Empty className="git-history-note">{t.noSelection}</Empty>}
          </div>
        )}
      </AnimatePresence>
    </section>
  );
}

const COPY_FEEDBACK_MS = 1_500;

function CommitHash({ oid }: { oid: string }) {
  const { t: { gitHistory: t } } = useI18n();
  const present = useIsPresent();
  const copying = useRef(false);
  const [status, setStatus] = useState<'pending' | 'copied' | 'failed'>();
  useEffect(() => {
    if (status !== 'copied') return;
    const timer = window.setTimeout(() => setStatus(undefined), COPY_FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [status]);

  async function copyHash() {
    if (!present || copying.current) return;
    copying.current = true;
    setStatus('pending');
    try {
      await navigator.clipboard.writeText(oid);
      setStatus('copied');
    } catch {
      setStatus('failed');
    } finally {
      copying.current = false;
    }
  }

  return (
    <>
      {status === 'failed' && <Alert render={<p />} className="git-history-notice is-error">{t.copyFailed}</Alert>}
      <div className="git-history-details-meta">
        <code title={oid}>{status === 'failed' ? oid : shortHistoryOid(oid)}</code>
        <IconButton icon={status === 'copied' ? 'check' : status === 'pending' ? 'loader' : 'copy'} label={t.copyHash}
          busy={status === 'pending'} aria-disabled={status === 'pending' || undefined} onClick={() => void copyHash()} />
        <span className="git-history-copy-status" role="status" aria-live="polite">{status === 'copied' ? t.copied : ''}</span>
      </div>
    </>
  );
}

function CommitDetails({ context, detail, animated }: { context: GitHistoryContext; detail: GitHistoryDetail; animated: boolean }) {
  const { locale, t: { gitHistory: t } } = useI18n();
  const { commit } = detail;
  const present = useIsPresent();
  const dateFormat = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }), [locale]);
  const opening = useRef(false);
  const [pendingPath, setPendingPath] = useState<string>();
  const [diffError, setDiffError] = useState<string>();

  async function openDiff(file: GitHistoryFile) {
    if (!present || opening.current) return;
    opening.current = true;
    setPendingPath(file.path);
    setDiffError(undefined);
    try {
      await openDesktopGitHistoryDiff({ requestId: crypto.randomUUID(), target: context.target, oid: commit.oid, path: file.path, editor: context.editor, locale });
    } catch (error) {
      setDiffError(error instanceof Error ? error.message : t.diffFailed);
    } finally {
      opening.current = false;
      setPendingPath(undefined);
    }
  }

  return (
    <m.div className="git-history-detail-content" data-short-list={detail.files.length <= 2 || undefined}
      inert={!present} {...historySwapMotion(animated)}>
      {detail.comparisonParent && commit.parents.length > 1 && (
        <p className="git-history-parent-note" title={detail.comparisonParent}>{t.firstParent(shortHistoryOid(detail.comparisonParent))}</p>
      )}
      <div className="git-history-scroll git-history-file-scroll">
        {detail.files.length === 0 ? <Empty className="git-history-note">{t.noFiles}</Empty> : (
          <ul className="git-history-file-list">
            {detail.files.map((file) => {
              const slash = file.path.lastIndexOf('/');
              const location = file.previousPath ? `${file.previousPath} → ${file.path}` : file.path;
              return (
                <li key={file.path} className="git-history-file" title={location} onDoubleClick={() => void openDiff(file)}>
                  <Badge className={`git-history-file-status status-${file.status}`}>{file.status}</Badge>
                  <span className="git-history-file-path">
                    <span className="truncate">{file.path.slice(slash + 1)}</span>
                    {(slash >= 0 || file.previousPath) && <small className="truncate">{file.previousPath ? location : file.path.slice(0, slash)}</small>}
                  </span>
                  <IconButton icon={pendingPath === file.path ? 'loader' : 'arrowUpRight'} label={t.openDiff(file.path)}
                    busy={pendingPath === file.path} disabled={pendingPath !== undefined}
                    onClick={() => void openDiff(file)} onDoubleClick={(event) => event.stopPropagation()} />
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {diffError && <Alert render={<p />} className="git-history-notice is-error">{diffError}</Alert>}
      <div className="git-history-scroll git-history-details-copy">
        <CommitHash oid={commit.oid} />
        <p className="git-history-details-author">{commit.author} · {formatHistoryDate(commit.authoredAt, dateFormat)}</p>
        <p className="git-history-message">{detail.message.trim() || commit.subject || t.noSubject}</p>
      </div>
    </m.div>
  );
}
