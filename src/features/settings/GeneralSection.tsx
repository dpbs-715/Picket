import {
  ACTION_APPROVAL_MODES,
  type ActionApprovalMode,
} from '../../../shared/custom-action-protocol';
import type { AppLocale, CommitLanguage } from '../../../shared/language-protocol';
import { APP_THEMES, type AppTheme } from '../../../shared/theme-protocol';
import type { UpdateStateSnapshot } from '../../../shared/update-protocol';
import { LANGUAGE_OPTIONS, useI18n } from '../../i18n';
import { Alert } from '../../ui/shadcn/alert';
import { Badge } from '../../ui/shadcn/badge';
import { EmptyDescription } from '../../ui/shadcn/empty';
import { Switch } from '../../ui/shadcn/switch';
import { ToggleGroup, ToggleGroupItem } from '../../ui/shadcn/toggle-group';
import { HelpTip, Icon } from '../../ui/controls';
import { editors, type EditorId } from '../workbench/state/workbench';
import { UpdatesSection } from './UpdatesSection';
import type { LiquidGlassSetting } from './useLiquidGlass';

interface GeneralSectionProps {
  locale: AppLocale;
  theme: AppTheme;
  liquidGlass: LiquidGlassSetting;
  actionApprovalMode: ActionApprovalMode;
  repositoryName?: string;
  editor: EditorId;
  unavailableEditor?: EditorId;
  commitLanguage: CommitLanguage;
  installedEditors?: EditorId[];
  onLocale(locale: AppLocale): void;
  onTheme(theme: AppTheme): void;
  onActionApprovalMode(mode: ActionApprovalMode): void;
  onEditor(editor: EditorId): void;
  onCommitLanguage(commitLanguage: CommitLanguage): void;
  updateState?: UpdateStateSnapshot;
  gitBusyForUpdate?: boolean;
  onCheckUpdate?(): void;
  onInstallUpdate?(version: string): void;
  onCancelUpdate?(): void;
  onOpenReleasePage?(): void;
}

export function GeneralSection(props: GeneralSectionProps) {
  const { t } = useI18n();
  const { liquidGlass } = props;
  const { installedEditors } = props;
  const visibleEditors = installedEditors ? editors.filter((item) => installedEditors.includes(item.id)) : editors;
  const unavailableEditor = editors.find((item) => item.id === props.unavailableEditor);
  const badgeText = props.repositoryName ?? t.settings.noProjectBadge;

  return (
    <>
      <section>
        <div className="section-heading">
          <div className="row min-width-zero">
            <h2>{props.repositoryName ? t.settings.currentProject : t.settings.projectDefaults}</h2>
            <Badge className="model-count project-badge mono truncate" title={badgeText}>{badgeText}</Badge>
          </div>
        </div>

        <div className="settings-subgroup">
          <div className="settings-subheading">
            <span>{t.settings.editorIntegration}</span>
            {unavailableEditor && (
              <span className="warning truncate" role="status">{t.settings.unavailableEditor(unavailableEditor.name)}</span>
            )}
          </div>
          {visibleEditors.length === 0 ? (
            <div className="settings-empty-inline">
              <EmptyDescription className="muted help">{t.settings.noEditorsDetected}</EmptyDescription>
            </div>
          ) : (
            <ToggleGroup className="editor-grid" data-setting-group="editor" aria-label={t.settings.preferredEditor} value={props.editor} onValueChange={props.onEditor}>
              {visibleEditors.map((item) => (
                <ToggleGroupItem key={item.id} value={item.id}>
                  {item.name}{item.id === props.editor && <Icon name="check" />}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          )}
        </div>

        <div className="settings-row-item">
          <span className="settings-row-label">{t.settings.commitLanguage}</span>
          <ToggleGroup className="segmented-control" data-setting-group="commit-language" aria-label={t.settings.commitLanguage}
            value={props.commitLanguage} onValueChange={props.onCommitLanguage}>
            {LANGUAGE_OPTIONS.map((option) => <ToggleGroupItem key={option.id} value={option.id}>{option.label}</ToggleGroupItem>)}
          </ToggleGroup>
        </div>
      </section>

      <section>
        <div className="row section-title-row">
          <h2>{t.settings.appSectionHeading}</h2>
        </div>

        <div className="settings-row-item">
          <span className="settings-row-label">{t.settings.appLanguage}</span>
          <ToggleGroup className="segmented-control" data-setting-group="app-language" aria-label={t.settings.appLanguage}
            value={props.locale} onValueChange={props.onLocale}>
            {LANGUAGE_OPTIONS.map((option) => <ToggleGroupItem key={option.id} value={option.id}>{option.label}</ToggleGroupItem>)}
          </ToggleGroup>
        </div>

        <div className="settings-row-item">
          <span className="settings-row-label">{t.settings.appTheme}</span>
          <ToggleGroup className="segmented-control" data-setting-group="app-theme" aria-label={t.settings.appTheme}
            value={props.theme} onValueChange={props.onTheme}>
            {APP_THEMES.map((option) => (
              <ToggleGroupItem key={option} value={option} data-theme-option={option}>
                {t.settings.themeOptions[option]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>

        {liquidGlass.enabled !== undefined && (
          <>
            <div className="settings-row-item">
              <span className="settings-row-label">{t.settings.liquidGlass}</span>
              <Switch
                checked={liquidGlass.enabled}
                onCheckedChange={liquidGlass.setEnabled}
                readOnly={liquidGlass.saving}
                aria-label={t.settings.liquidGlass}
                aria-busy={liquidGlass.saving}
                data-setting-liquid-glass
              />
            </div>
            {liquidGlass.saveFailed && (
              <Alert render={<p />} className="form-result danger">{t.settings.liquidGlassSaveFailed}</Alert>
            )}
          </>
        )}

        <div className="settings-row-item">
          <span className="settings-row-label">
            <span>{t.settings.actionApproval}</span>
            <HelpTip
              align="start"
              label={t.settings.actionApprovalTipLabel}
              text={t.settings.actionApprovalHelp}
            />
          </span>
          <ToggleGroup className="segmented-control" data-setting-group="action-approval" aria-label={t.settings.actionApproval}
            value={props.actionApprovalMode} onValueChange={props.onActionApprovalMode}>
            {ACTION_APPROVAL_MODES.map((option) => (
              <ToggleGroupItem key={option} value={option} data-approval-option={option}>
                {t.settings.actionApprovalOptions[option]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>

        {props.updateState && (
          <UpdatesSection
            updateState={props.updateState}
            gitBusyForUpdate={props.gitBusyForUpdate}
            onCheckUpdate={props.onCheckUpdate}
            onInstallUpdate={props.onInstallUpdate}
            onCancelUpdate={props.onCancelUpdate}
            onOpenReleasePage={props.onOpenReleasePage}
          />
        )}
      </section>
    </>
  );
}
