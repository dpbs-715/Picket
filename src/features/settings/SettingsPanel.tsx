import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ActionApprovalMode } from '../../../shared/custom-action-protocol';
import type { AppLocale, CommitLanguage } from '../../../shared/language-protocol';
import type { SkillsStateSnapshot } from '../../../shared/skills-protocol';
import type { AppTheme } from '../../../shared/theme-protocol';
import type { UpdateStateSnapshot } from '../../../shared/update-protocol';
import { useI18n } from '../../i18n';
import { IconButton } from '../../ui/controls';
import { Overlay, type OverlayVariant } from '../../ui/Overlay';
import { useInstantMotion } from '../../ui/motion';
import { Alert } from '../../ui/shadcn/alert';
import { Tabs, TabsContent, TabsIndicator, TabsList, TabsTrigger } from '../../ui/shadcn/tabs';
import type { EditorId } from '../workbench/state/workbench';
import { GeneralSection } from './GeneralSection';
import type { ModelConfiguration, ProviderConnection } from './modelProviders';
import { ModelsSection } from './ModelsSection';
import { SkillsSection } from './SkillsSection';
import type { LiquidGlassSetting } from './useLiquidGlass';

export type SettingsTabId = 'general' | 'models' | 'skills';

interface Props {
  locale: AppLocale;
  theme: AppTheme;
  liquidGlass: LiquidGlassSetting;
  actionApprovalMode: ActionApprovalMode;
  repositoryName?: string;
  editor: EditorId;
  unavailableEditor?: EditorId;
  commitLanguage: CommitLanguage;
  installedEditors?: EditorId[];
  connections: ProviderConnection[];
  models: ModelConfiguration[];
  activeModelId: string | null;
  covered: boolean;
  onLocale(locale: AppLocale): void;
  onTheme(theme: AppTheme): void;
  onActionApprovalMode(mode: ActionApprovalMode): void;
  onEditor(editor: EditorId): void;
  onCommitLanguage(commitLanguage: CommitLanguage): void;
  onSelectModel(id: string): void;
  onAddProvider(): void;
  onEditProvider(connection: ProviderConnection): void;
  onDeleteProvider(connectionId: string): Promise<void>;
  onAddModel(connection: ProviderConnection): void;
  onEditModel(connection: ProviderConnection, model: ModelConfiguration): void;
  onDeleteModel(id: string): Promise<void>;
  skillsState?: SkillsStateSnapshot;
  skillsBusy?: 'sync' | 'toggle' | 'reset' | null;
  skillsError?: string;
  skillsNotice?: string;
  onSyncSkills?(sourceRepo?: string): Promise<boolean> | void;
  onToggleSkill?(name: string, enabled: boolean): void;
  onResetSkills?(): Promise<void>;
  updateState?: UpdateStateSnapshot;
  gitBusyForUpdate?: boolean;
  onCheckUpdate?(): void;
  onInstallUpdate?(version: string): void;
  onCancelUpdate?(): void;
  onOpenReleasePage?(): void;
  onClose(): void;
  closeDisabled?: boolean;
  overlayVariant?: OverlayVariant;
  notice?: { text: string; tone: 'error' | 'warning' };
  onDismissNotice(): void;
  focusModels?: boolean;
}

export function SettingsPanel(props: Props) {
  const { t } = useI18n();
  const instantMotion = useInstantMotion();
  const [activeTab, setActiveTab] = useState<SettingsTabId>(() => (props.focusModels ? 'models' : 'general'));
  const content = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    if (content.current) content.current.scrollTop = 0;
  }, [activeTab]);

  useEffect(() => {
    if (props.focusModels) {
      setActiveTab('models');
    }
  }, [props.focusModels]);

  const skills = props.skillsState;
  const availableSkills = skills?.skills.filter((item) => !item.unavailableReason) ?? [];
  const enabledSkillsCount = availableSkills.filter((item) => item.enabled).length;
  const hasUpdate = props.updateState?.phase === 'available'
    || props.updateState?.phase === 'downloading'
    || props.updateState?.phase === 'installing';

  return (
    <Overlay
      title={t.settings.title}
      onClose={props.onClose}
      covered={props.covered}
      closeDisabled={props.closeDisabled}
      variant={props.overlayVariant}
    >
      <Tabs className="settings-tabs-shell" value={activeTab} onValueChange={(tab) => {
        if (tab === 'general' || tab === 'models' || tab === 'skills') setActiveTab(tab);
      }}>
        <div className="settings-tabs-bar">
          <TabsList
            className="tab-list settings-tab-list"
            activateOnFocus
            aria-label={t.settings.tabsLabel}
          >
            <TabsIndicator className={`tab-active-indicator ${instantMotion ? 'is-instant' : ''}`} aria-hidden="true" />
            <TabsTrigger
              id="settings-tab-general"
              value="general"
              data-settings-tab="general"
            >
              <span>{t.settings.tabs.general}</span>
              {hasUpdate && (
                <>
                  <span className="settings-tab-dot" aria-hidden="true" />
                  <span className="settings-sr-only">{t.settings.updates.availableLabel}</span>
                </>
              )}
            </TabsTrigger>
            <TabsTrigger
              id="settings-tab-models"
              value="models"
              data-settings-tab="models"
            >
              <span>{t.settings.tabs.models}</span>
              <span className="settings-tab-count mono">{props.models.length}</span>
            </TabsTrigger>
            {skills && (
              <TabsTrigger
                id="settings-tab-skills"
                value="skills"
                data-settings-tab="skills"
              >
                <span>{t.settings.tabs.skills}</span>
                <span className="settings-tab-count mono">{enabledSkillsCount}/{availableSkills.length}</span>
              </TabsTrigger>
            )}
          </TabsList>
        </div>

        <TabsContent ref={content} className="settings-content scroll-area" value={activeTab} tabIndex={-1}>
          {props.notice && (
            <div className="settings-global-error">
              <Alert className={`form-result ${props.notice.tone === 'error' ? 'danger' : 'warning'}`}>
                <span>{props.notice.text}</span>
                <IconButton icon="close" label={t.common.dismissNotice} onClick={props.onDismissNotice} />
              </Alert>
            </div>
          )}

          {activeTab === 'general' && (
            <GeneralSection
              locale={props.locale}
              theme={props.theme}
              liquidGlass={props.liquidGlass}
              actionApprovalMode={props.actionApprovalMode}
              repositoryName={props.repositoryName}
              editor={props.editor}
              unavailableEditor={props.unavailableEditor}
              commitLanguage={props.commitLanguage}
              installedEditors={props.installedEditors}
              onLocale={props.onLocale}
              onTheme={props.onTheme}
              onActionApprovalMode={props.onActionApprovalMode}
              onEditor={props.onEditor}
              onCommitLanguage={props.onCommitLanguage}
              updateState={props.updateState}
              gitBusyForUpdate={props.gitBusyForUpdate}
              onCheckUpdate={props.onCheckUpdate}
              onInstallUpdate={props.onInstallUpdate}
              onCancelUpdate={props.onCancelUpdate}
              onOpenReleasePage={props.onOpenReleasePage}
            />
          )}

          {activeTab === 'models' && (
            <ModelsSection
              connections={props.connections}
              models={props.models}
              activeModelId={props.activeModelId}
              onSelectModel={props.onSelectModel}
              onAddProvider={props.onAddProvider}
              onEditProvider={props.onEditProvider}
              onDeleteProvider={props.onDeleteProvider}
              onAddModel={props.onAddModel}
              onEditModel={props.onEditModel}
              onDeleteModel={props.onDeleteModel}
            />
          )}

          {activeTab === 'skills' && skills && (
            <SkillsSection
              skills={skills}
              skillsBusy={props.skillsBusy}
              skillsError={props.skillsError}
              skillsNotice={props.skillsNotice}
              onSyncSkills={props.onSyncSkills}
              onToggleSkill={props.onToggleSkill}
              onResetSkills={props.onResetSkills}
            />
          )}
        </TabsContent>
      </Tabs>
    </Overlay>
  );
}
