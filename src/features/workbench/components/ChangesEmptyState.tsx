import { useI18n } from '../../../i18n';
import { Icon } from '../../../ui/controls';
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '../../../ui/shadcn/empty';
import './changes-empty-state.css';

export function ChangesEmptyState({ kind, inline, pendingPush }: {
  kind: 'clean' | 'local-keep-only';
  inline?: boolean;
  pendingPush?: string;
}) {
  const { t: { changes } } = useI18n();
  const clean = kind === 'clean';
  return (
    <Empty className={`changes-empty-state ${inline ? 'changes-empty-state-inline' : 'empty-state'}`} data-changes-empty={kind}>
      <EmptyMedia className={`empty-badge ${clean ? 'success' : 'accent'}`}>
        <Icon name={clean ? 'check' : 'shield'} />
      </EmptyMedia>
      <EmptyHeader className="empty-copy" role="status">
        <EmptyTitle className="empty-title">{clean ? changes.workingTreeClean : changes.noNormalChanges}</EmptyTitle>
        {pendingPush && <span className="changes-pending-push muted small">{pendingPush}</span>}
      </EmptyHeader>
    </Empty>
  );
}
