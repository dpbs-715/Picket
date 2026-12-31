import type { AppLocale, CommitLanguage } from '../../../shared/language-protocol';
import { APP_THEMES, type AppTheme } from '../../../shared/theme-protocol';
import type { UpdateStateSnapshot } from '../../../shared/update-protocol';
import { LANGUAGE_OPTIONS, useI18n } from '../../i18n';
import { Alert } from '../../ui/shadcn/alert';
import { Badge } from '../../ui/shadcn/badge';
import { EmptyDescription } from '../../ui/shadcn/empty';
import { Switch } from '../../ui/shadcn/switch';
import { ToggleGroup, ToggleGroupItem } from '../../ui/shadcn/toggle-group';
import { Icon } from '../../ui/controls';
import { editors, type EditorId } from '../workbench/state/workbench';
import type { LocalCleanupService } from '../workbench/services';
import { CleanupSection } from './CleanupSection';
import { UpdatesSection } from './UpdatesSection';
import type { LiquidGlassSetting } from './useLiquidGlass';

interface GeneralSectionProps {
  locale: AppLocale;
  theme: AppTheme;
  liquidGlass: LiquidGlassSetting;
  cleanup?: LocalCleanupService;
  repositoryName?: string;
  editor: EditorId;
  unavailableEditor?: EditorId;
  commitLanguage: CommitLanguage;
  installedEditors?: EditorId[];
  onLocale(locale: AppLocale): void;
  onTheme(theme: AppTheme): void;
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
      <section className="settings-general-group">
        <div className="row">
          <h2>{props.repositoryName ? t.settings.currentProject : t.settings.projectDefaults}</h2>
          <Badge className="model-count project-badge mono truncate" title={badgeText}>{badgeText}</Badge>
        </div>

        <div>
          <div className="settings-subheading">
            <span className="settings-row-label">{t.settings.editorIntegration}</span>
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
          <ToggleGroup sliding className="segmented-control" data-setting-group="commit-language" aria-label={t.settings.commitLanguage}
            value={props.commitLanguage} onValueChange={props.onCommitLanguage}>
            {LANGUAGE_OPTIONS.map((option) => <ToggleGroupItem key={option.id} value={option.id}>{option.label}</ToggleGroupItem>)}
          </ToggleGroup>
        </div>
      </section>

      <section className="settings-general-group">
        <h2>{t.settings.appSectionHeading}</h2>

        <div className="settings-row-item">
          <span className="settings-row-label">{t.settings.appLanguage}</span>
          <ToggleGroup sliding className="segmented-control" data-setting-group="app-language" aria-label={t.settings.appLanguage}
            value={props.locale} onValueChange={props.onLocale}>
            {LANGUAGE_OPTIONS.map((option) => <ToggleGroupItem key={option.id} value={option.id}>{option.label}</ToggleGroupItem>)}
          </ToggleGroup>
        </div>

        <div className="settings-row-item">
          <span className="settings-row-label">{t.settings.appTheme}</span>
          <ToggleGroup sliding className="segmented-control" data-setting-group="app-theme" aria-label={t.settings.appTheme}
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
      </section>

      {(props.updateState || props.cleanup) && (
        <div className="settings-general-group">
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
          {props.cleanup && <CleanupSection service={props.cleanup} />}
        </div>
      )}
    </>
  );
}
