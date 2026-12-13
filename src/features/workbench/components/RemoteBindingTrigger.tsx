import { useI18n } from '../../../i18n';
import { Icon } from '../../../ui/controls';
import { Button } from '../../../ui/shadcn/button';
import './remote-binding-trigger.css';

export function RemoteBindingTrigger({ compact = false, expanded = false, awaitingStatus = false, disabled, onClick }: {
  compact?: boolean;
  expanded?: boolean;
  awaitingStatus?: boolean;
  disabled?: boolean;
  onClick(): void;
}) {
  const { t } = useI18n();
  const label = awaitingStatus ? t.remoteBinding.refreshStatus : t.remoteBinding.open;
  const shortLabel = awaitingStatus ? t.remoteBinding.refreshShort : t.remoteBinding.bind;
  return (
    <Button
      className={`bind-remote-trigger ${compact ? 'compact-remote-button' : 'context-button remote-button'}`}
      data-bind-remote
      aria-label={label}
      aria-expanded={expanded}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      <Icon name={awaitingStatus ? 'refresh' : 'link'} />
      <span className="truncate">{compact ? shortLabel : label}</span>
    </Button>
  );
}
