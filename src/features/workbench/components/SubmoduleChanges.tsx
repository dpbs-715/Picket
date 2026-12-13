import { useI18n } from '../../../i18n';
import { HelpTip, Icon } from '../../../ui/controls';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../../ui/shadcn/collapsible';

export function SubmoduleChanges({ paths }: { paths?: string[] }) {
  const { t } = useI18n();
  if (!paths?.length) return null;

  return (
    <Collapsible className="submodule-changes">
      <div className="submodule-changes-heading">
        <CollapsibleTrigger className="submodule-changes-toggle">
          <Icon name="right" />
          {t.changes.submoduleChangesTitle} <span className="muted mono">{paths.length}</span>
        </CollapsibleTrigger>
        <HelpTip text={t.changes.submoduleChangesHint} placement="bottom" />
      </div>
      <CollapsibleContent>
        <ul className="mono">
          {paths.map((path) => <li key={path} title={path}><span className="truncate">{path}</span></li>)}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}
