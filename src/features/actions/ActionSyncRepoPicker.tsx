import { CUSTOM_ACTION_LIMITS } from '../../../shared/custom-action-protocol';
import { useI18n } from '../../i18n';
import { Icon } from '../../ui/controls';
import { Badge } from '../../ui/shadcn/badge';
import { Checkbox } from '../../ui/shadcn/checkbox';
import { FieldLabel } from '../../ui/shadcn/field';
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/shadcn/tooltip';
import type {
  classifyCustomActionSyncTarget,
  CustomActionSyncRepoTarget,
} from '../workbench/state/workbench';

export interface ClassifiedSyncTarget extends CustomActionSyncRepoTarget {
  status: ReturnType<typeof classifyCustomActionSyncTarget>;
}

interface ActionSyncRepoPickerProps {
  syncTargets: ClassifiedSyncTarget[];
  selectableSyncIds: string[];
  effectiveSelectedSyncIds: string[];
  onToggleSelectAll(): void;
  onToggleRepo(repoId: string): void;
}

export function ActionSyncRepoPicker({
  syncTargets,
  selectableSyncIds,
  effectiveSelectedSyncIds,
  onToggleSelectAll,
  onToggleRepo,
}: ActionSyncRepoPickerProps) {
  const { t } = useI18n();
  const allSyncSelected = selectableSyncIds.length > 0
    && effectiveSelectedSyncIds.length === selectableSyncIds.length;
  const someSyncSelected = effectiveSelectedSyncIds.length > 0 && !allSyncSelected;

  if (syncTargets.length === 0) return null;

  return (
    <div className="action-sync-section" data-sync-picker>
      <div className="action-sync-section-head">
        <span className="action-sync-section-title">{t.actions.syncReposSectionTitle}</span>
        <span className={`action-sync-count mono ${effectiveSelectedSyncIds.length > 0 ? 'is-active' : ''}`}>
          {t.actions.syncSelectedCount(effectiveSelectedSyncIds.length, syncTargets.length)}
        </span>
      </div>
      <div className="action-sync-card is-picker">
        <FieldLabel className={`action-sync-select-all ${selectableSyncIds.length === 0 ? 'is-disabled' : ''}`}>
          <Checkbox
            data-sync-select-all
            checked={allSyncSelected}
            indeterminate={someSyncSelected}
            disabled={selectableSyncIds.length === 0}
            aria-label={t.actions.syncSelectAllLabel}
            onCheckedChange={onToggleSelectAll}
          />
          <span className="action-sync-select-all-label">{t.actions.syncSelectAllLabel}</span>
          <span className="action-sync-on-save-hint">{t.actions.syncOnSaveHint}</span>
        </FieldLabel>
        <div className="action-sync-repo-list scroll-area" role="group" aria-label={t.actions.syncReposSectionTitle}>
          {syncTargets.map((repo) => {
            const disabled = repo.status === 'full';
            const checked = !disabled && effectiveSelectedSyncIds.includes(repo.id);
            const badge = repo.status === 'synced'
              ? (checked
                  ? { text: t.actions.syncStatusWillUpdate, tone: 'indigo' }
                  : { text: t.actions.syncStatusSynced, tone: 'muted' })
              : repo.status === 'sameLabel'
                ? (checked
                    ? { text: t.actions.syncStatusWillOverwrite, tone: 'amber' }
                    : { text: t.actions.syncStatusSameName, tone: 'amber' })
                : repo.status === 'full'
                  ? { text: t.actions.syncStatusFull, tone: 'muted' }
                  : null;
            const row = (
              <FieldLabel
                key={repo.id}
                data-sync-repo-id={repo.id}
                className={`action-sync-repo-row ${checked ? 'is-checked' : ''} ${disabled ? 'is-disabled' : ''}`}
              >
                <Checkbox
                  checked={checked}
                  disabled={disabled}
                  onCheckedChange={() => onToggleRepo(repo.id)}
                />
                <Icon name="folder" />
                <span className="mono truncate action-sync-repo-name" title={disabled ? undefined : repo.name}>{repo.name}</span>
                {badge && (
                  <Badge className={`action-sync-badge is-${badge.tone}`}>{badge.text}</Badge>
                )}
              </FieldLabel>
            );
            if (!disabled) return row;
            return (
              <Tooltip key={repo.id}>
                <TooltipTrigger render={row} tabIndex={0} />
                <TooltipContent>{t.actions.syncLimitHint(CUSTOM_ACTION_LIMITS.maxPerRepo)}</TooltipContent>
              </Tooltip>
            );
          })}
        </div>
      </div>
    </div>
  );
}
