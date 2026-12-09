import { useState } from 'react';
import { useI18n } from '../../../i18n';
import { Icon } from '../../../ui/controls';
import { Button } from '../../../ui/shadcn/button';
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '../../../ui/shadcn/empty';
import { Popover } from '../../../ui/shadcn/popover';
import { Spinner } from '../../../ui/shadcn/spinner';
import type { WorktreeReadIssue } from '../state/types';
import type { RepositoryPickerControls } from '../types';
import './worktree-read-state.css';

export function WorktreeReadState({ issue, repositoryPicker, repositoryReadsAvailable, refreshing, onRefresh }: {
  issue: WorktreeReadIssue;
  repositoryPicker: RepositoryPickerControls;
  repositoryReadsAvailable: boolean;
  refreshing?: boolean;
  onRefresh(): void;
}) {
  const { t: { changes: copy } } = useI18n();
  const [detailsOpen, setDetailsOpen] = useState(false);
  const notInitialized = issue.kind === 'notInitialized';
  const opening = repositoryPicker.pending === 'openRepository';
  return (
    <Empty className="empty-state worktree-read-state" data-read-issue={issue.kind}>
      <EmptyMedia className={`empty-badge${notInitialized ? '' : ' warning'}`}>
        <Icon name={notInitialized ? 'folder' : 'alert'} />
      </EmptyMedia>
      <EmptyHeader className="empty-copy" role="status">
        <EmptyTitle className="empty-title">{notInitialized ? copy.gitNotInitializedTitle : copy.worktreeUnavailableTitle}</EmptyTitle>
        <EmptyDescription className="worktree-read-help">
          {notInitialized
            ? (repositoryReadsAvailable ? copy.gitNotInitializedHelp : copy.browserPreviewHint)
            : copy.worktreeReadHelp}
        </EmptyDescription>
      </EmptyHeader>
      {issue.kind === 'notInitialized' ? (
        repositoryReadsAvailable && (
          <Button className="primary worktree-read-action" disabled={!!repositoryPicker.pending || repositoryPicker.locked}
            aria-busy={opening} onClick={() => repositoryPicker.pick('openRepository')}>
            {opening && <Spinner />}{opening ? copy.openingRepo : copy.chooseFolder}
          </Button>
        )
      ) : (
        <div className="worktree-read-actions">
          <Button className="secondary worktree-read-action" disabled={refreshing} aria-busy={refreshing} onClick={onRefresh}>
            {refreshing && <Spinner />}{refreshing ? copy.readingStatus : copy.retryRead}
          </Button>
          {issue.detail && (
            <Popover open={detailsOpen} onOpenChange={setDetailsOpen}
              title={copy.worktreeReadDetails} className="worktree-read-details"
              trigger={<Button className="worktree-read-detail-trigger">{copy.worktreeReadDetails}</Button>}>
              <div className="worktree-read-detail-text scroll-area" tabIndex={0}>{issue.detail}</div>
            </Popover>
          )}
        </div>
      )}
    </Empty>
  );
}
