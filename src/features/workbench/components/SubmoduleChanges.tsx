import { useI18n } from '../../../i18n';
import { HelpTip } from '../../../ui/controls';

export function SubmoduleChanges({ paths }: { paths?: string[] }) {
  const { t } = useI18n();
  if (!paths?.length) return null;

  return (
    <details className="submodule-changes">
      <summary>
        {t.changes.submoduleChangesTitle} <span className="muted mono">{paths.length}</span>
        <HelpTip text={t.changes.submoduleChangesHint} placement="bottom" />
      </summary>
      <ul className="mono">
        {paths.map((path) => <li key={path} title={path} className="truncate">{path}</li>)}
      </ul>
    </details>
  );
}
