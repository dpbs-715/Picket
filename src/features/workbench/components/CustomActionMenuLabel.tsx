import type { CustomActionConfig } from '../../../../shared/custom-action-protocol';
import { useI18n } from '../../../i18n';

export function CustomActionMenuLabel({ action }: { action: CustomActionConfig }) {
  const { t } = useI18n();
  return (
    <>
      <span className="model-menu-label">
        <span className="model-menu-name truncate" title={action.label}>{action.label}</span>
        <span className="muted small mono truncate">{action.prompt}</span>
      </span>
      {action.thinkingLevel && (
        <span className="muted small">{t.modelForm.thinkingMeta(t.modelForm.thinkingLevels[action.thinkingLevel])}</span>
      )}
    </>
  );
}
