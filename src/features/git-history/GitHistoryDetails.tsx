import { useMemo, useRef, useState, type RefObject } from 'react';
import type { GitHistoryContext, GitHistoryDetail, GitHistoryFile } from '../../../shared/git-history-protocol';
import { openDesktopGitHistoryDiff } from '../../desktop/gitHistory';
import { useI18n } from '../../i18n';
import { Icon, IconButton } from '../../ui/controls';
import { formatHistoryDate, shortHistoryOid } from './GitHistoryCommitList';

interface Props {
  context: GitHistoryContext;
  oid: string | undefined;
  detail: GitHistoryDetail | undefined;
  error: string | undefined;
  backRef: RefObject<HTMLButtonElement | null>;
  onBack(): void;
  onRetry(): void;
}

export function GitHistoryDetails({ context, oid, detail, error, backRef, onBack, onRetry }: Props) {
  const { t: { gitHistory: t } } = useI18n();
  return (
    <section className="git-history-details" aria-label={t.commitDetails}>
      <header className="git-history-heading git-history-details-heading">
        <button type="button" className="icon-button git-history-back" aria-label={t.commits} ref={backRef} onClick={onBack}>
          <Icon name="left" />
        </button>
        <h2>{detail ? t.changedFiles(detail.files.length) : t.commitDetails}</h2>
      </header>
      {detail ? <CommitDetails key={detail.commit.oid} context={context} detail={detail} /> : (
        <div className="git-history-scroll">
          <p className={`git-history-note${error ? ' is-error' : ''}`} role={error ? 'alert' : undefined}>
            {error || (oid ? t.loadingDetails : t.noSelection)}
          </p>
          {error && <button type="button" className="git-history-more" onClick={onRetry}>{t.retry}</button>}
        </div>
      )}
    </section>
  );
}

function CommitDetails({ context, detail }: { context: GitHistoryContext; detail: GitHistoryDetail }) {
  const { locale, t: { gitHistory: t } } = useI18n();
  const { commit } = detail;
  const dateFormat = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }), [locale]);
  const opening = useRef(false);
  const [pendingPath, setPendingPath] = useState<string>();
  const [notice, setNotice] = useState<{ text: string; error?: boolean }>();
  const [showFullHash, setShowFullHash] = useState(false);

  async function openDiff(file: GitHistoryFile) {
    if (opening.current) return;
    opening.current = true;
    setPendingPath(file.path);
    setNotice(undefined);
    try {
      await openDesktopGitHistoryDiff({ requestId: crypto.randomUUID(), target: context.target, oid: commit.oid, path: file.path, editor: context.editor, locale });
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : t.diffFailed, error: true });
    } finally {
      opening.current = false;
      setPendingPath(undefined);
    }
  }

  async function copyHash() {
    try {
      await navigator.clipboard.writeText(commit.oid);
      setShowFullHash(false);
      setNotice({ text: t.copied });
    } catch {
      setShowFullHash(true);
      setNotice({ text: t.copyFailed, error: true });
    }
  }

  return (
    <>
      {detail.comparisonParent && commit.parents.length > 1 && (
        <p className="git-history-parent-note" title={detail.comparisonParent}>{t.firstParent(shortHistoryOid(detail.comparisonParent))}</p>
      )}
      <div className="git-history-scroll git-history-file-scroll">
        {detail.files.length === 0 ? <p className="git-history-note">{t.noFiles}</p> : (
          <ul className="git-history-file-list">
            {detail.files.map((file) => {
              const slash = file.path.lastIndexOf('/');
              const location = file.previousPath ? `${file.previousPath} → ${file.path}` : file.path;
              return (
                <li key={file.path} className="git-history-file" title={location} onDoubleClick={() => void openDiff(file)}>
                  <span className={`git-history-file-status status-${file.status}`}>{file.status}</span>
                  <span className="git-history-file-path">
                    <span className="truncate">{file.path.slice(slash + 1)}</span>
                    {(slash >= 0 || file.previousPath) && <small className="truncate">{file.previousPath ? location : file.path.slice(0, slash)}</small>}
                  </span>
                  <IconButton icon={pendingPath === file.path ? 'loader' : 'arrowUpRight'} label={t.openDiff(file.path)}
                    aria-busy={pendingPath === file.path || undefined} disabled={pendingPath !== undefined}
                    onClick={() => void openDiff(file)} onDoubleClick={(event) => event.stopPropagation()} />
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {notice && <p className={`git-history-notice${notice.error ? ' is-error' : ''}`} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
      <div className="git-history-scroll git-history-details-copy">
        <div className="git-history-details-meta">
          <code title={commit.oid}>{showFullHash ? commit.oid : shortHistoryOid(commit.oid)}</code>
          <IconButton icon="copy" label={t.copyHash} onClick={() => void copyHash()} />
        </div>
        <p className="git-history-details-author">{commit.author} · {formatHistoryDate(commit.authoredAt, dateFormat)}</p>
        <p className="git-history-message">{detail.message.trim() || commit.subject || t.noSubject}</p>
      </div>
    </>
  );
}
