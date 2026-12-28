import type { Dispatch, SetStateAction } from 'react';
import type { CustomActionConfig, CustomActionSyncResult } from '../../../../shared/custom-action-protocol';
import type { CommitLanguage } from '../../../../shared/language-protocol';
import type { useSettingsServices } from '../hooks/useSettingsServices';
import type { RunProcessesController } from '../hooks/useRunProcesses';
import { getMessages } from '../../../i18n';
import { MotionPresence } from '../../../ui/motion';
import { ActionOverlays } from './ActionOverlays';
import { RunConfigurationOverlays } from './RunConfigurationOverlays';
import { ModelEntryForm } from '../../settings/ModelEntryForm';
import { ProviderConnectionForm } from '../../settings/ProviderConnectionForm';
import { SettingsPanel } from '../../settings/SettingsPanel';
import { useLiquidGlass } from '../../settings/useLiquidGlass';
import type { WorkbenchServices } from '../services';
import {
  type EditorId,
  type Repository,
  type WorkbenchPresentation,
  type WorkbenchState,
  type Worktree,
} from '../state/workbench';
import type {
  ActionOverlayItem,
  ModelOverlayState,
  NoticeItem,
  NotifyFn,
  RunOverlayState,
  SettingsSession,
  WorkbenchDispatch,
} from '../types';

interface Props {
  state: WorkbenchState;
  backend: Pick<WorkbenchServices, 'workspace' | 'actions' | 'runner' | 'models'>;
  presentation: WorkbenchPresentation;
  settingsSession: SettingsSession | null;
  settingsOpen: boolean;
  pinBusy: boolean;
  modelOverlay: ModelOverlayState;
  setModelOverlay: Dispatch<SetStateAction<ModelOverlayState>>;
  actionStack: ActionOverlayItem[];
  setActionStack: Dispatch<SetStateAction<ActionOverlayItem[]>>;
  runOverlay: RunOverlayState;
  setRunOverlay: Dispatch<SetStateAction<RunOverlayState>>;
  runner: Pick<RunProcessesController, 'processes' | 'stopAllForCommand'>;
  worktree: Worktree | undefined;
  repository: Repository | undefined;
  activeEditor: EditorId;
  activeCommitLanguage: CommitLanguage;
  activeNotice: NoticeItem | undefined;
  onDismissNotice(): void;
  settings: ReturnType<typeof useSettingsServices>;
  gitBusyForUpdate: boolean;
  onSelectModel: (id: string) => Promise<void>;
  onDeleteModel: (id: string) => Promise<void>;
  onDeleteProviderConnection: (connectionId: string) => Promise<void>;
  onSelectAction(actionId: string | null): void;
  onSyncActionToAllRepos: (action: CustomActionConfig, overwrite: boolean) => CustomActionSyncResult;
  onCloseSettings: () => Promise<void>;
  dispatch: WorkbenchDispatch;
  notify: NotifyFn;
}

export function WorkbenchOverlays({
  state,
  backend,
  presentation,
  settingsSession,
  settingsOpen,
  pinBusy,
  modelOverlay,
  setModelOverlay,
  actionStack,
  setActionStack,
  runOverlay,
  setRunOverlay,
  runner,
  worktree,
  repository,
  activeEditor,
  activeCommitLanguage,
  activeNotice,
  onDismissNotice,
  settings,
  gitBusyForUpdate,
  onSelectModel,
  onDeleteModel,
  onDeleteProviderConnection,
  onSelectAction,
  onSyncActionToAllRepos,
  onCloseSettings,
  dispatch,
  notify,
}: Props) {
  const t = getMessages(state.locale);
  const liquidGlass = useLiquidGlass(state.liquidGlass, backend.workspace.setLiquidGlass, (enabled) => {
    dispatch({ type: 'liquidGlass', enabled });
  });
  const cleanup = !state.deferredRestore ? backend.workspace.cleanup : undefined;
  const savedEditor = state.unavailableEditors?.get(worktree?.repositoryId ?? null)
    ?? (worktree && state.repositorySettings[worktree.repositoryId]?.editor)
    ?? state.editor;
  const modelOverlayOpen = modelOverlay.kind !== 'closed';
  const actionOverlayOpen = actionStack.length > 0;
  const runOverlayOpen = runOverlay.kind !== 'closed';

  return (
    <>
      <MotionPresence>
        {presentation.showSettings && (
          <SettingsPanel
            key={presentation.surface === 'standaloneSettings' ? 'settings-standalone' : 'settings-sheet'}
            overlayVariant={presentation.surface === 'standaloneSettings' ? 'standalone' : 'sheet'}
            locale={state.locale}
            theme={state.theme}
            liquidGlass={liquidGlass}
            cleanup={cleanup && {
              preview: cleanup.preview,
              async clean(request) {
                const report = await cleanup.clean(request);
                if (report.removedRunIds.length) dispatch({ type: 'completedHistoryRemoved', runIds: report.removedRunIds });
                return report;
              },
            }}
            repositoryName={repository?.name}
            editor={activeEditor}
            unavailableEditor={state.installedEditors && !state.installedEditors.includes(savedEditor) ? savedEditor : undefined}
            commitLanguage={activeCommitLanguage}
            installedEditors={state.installedEditors}
            connections={state.connections}
            models={state.models}
            activeModelId={state.activeModelId}
            onLocale={(locale) => dispatch({ type: 'locale', locale })}
            onTheme={(theme) => dispatch({ type: 'theme', theme })}
            onEditor={(nextEditor) => dispatch({ type: 'editor', editor: nextEditor, repositoryId: worktree?.repositoryId ?? null })}
            onCommitLanguage={(commitLanguage) => dispatch({ type: 'commitLanguage', commitLanguage, repositoryId: worktree?.repositoryId ?? null })}
            onSelectModel={(id) => void onSelectModel(id)}
            onAddProvider={() => setModelOverlay({ kind: 'createProvider', keepActiveModel: state.models.length > 0 })}
            onEditProvider={(connection) => setModelOverlay({ kind: 'editProvider', connection })}
            onDeleteProvider={onDeleteProviderConnection}
            onAddModel={(connection) => setModelOverlay({ kind: 'addModel', connection })}
            onEditModel={(connection, target) => setModelOverlay({ kind: 'editModel', connection, model: target })}
            onDeleteModel={onDeleteModel}
            skillsState={settings.skillsState}
            skillsBusy={settings.skillsBusy}
            skillsError={settings.skillsError}
            skillsNotice={settings.skillsNotice}
            onSyncSkills={settings.handleSyncSkills}
            onToggleSkill={(name, enabled) => void settings.handleToggleSkill(name, enabled)}
            onResetSkills={settings.handleResetSkills}
            updateState={settings.updateState}
            gitBusyForUpdate={gitBusyForUpdate}
            onCheckUpdate={() => void settings.handleCheckUpdate()}
            onInstallUpdate={(version) => void settings.handleInstallUpdate(version)}
            onCancelUpdate={() => void settings.handleCancelUpdate()}
            onOpenReleasePage={settings.handleOpenReleasePage}
            covered={modelOverlayOpen}
            closeDisabled={pinBusy && settingsSession?.returnTo === 'compact'}
            notice={activeNotice?.tone === 'error' || activeNotice?.tone === 'warning'
              ? { text: activeNotice.text, tone: activeNotice.tone } : undefined}
            onDismissNotice={onDismissNotice}
            focusModels={settingsSession?.focusModels ?? false}
            onClose={() => void onCloseSettings()}
          />
        )}
      </MotionPresence>
      <ActionOverlays
        state={state} worktree={presentation.surface === 'compact' ? undefined : worktree} repository={repository}
        actions={backend.actions} actionStack={actionStack} setActionStack={setActionStack}
        modelOverlayOpen={modelOverlayOpen} setModelOverlay={setModelOverlay}
        onSelectAction={onSelectAction} onSyncActionToAllRepos={onSyncActionToAllRepos} dispatch={dispatch} notify={notify}
      />
      <RunConfigurationOverlays
        state={state} worktree={presentation.surface === 'compact' ? undefined : worktree} repository={repository}
        runner={runner} backend={backend.runner} runOverlay={runOverlay} setRunOverlay={setRunOverlay}
        modelOverlayOpen={modelOverlayOpen} setModelOverlay={setModelOverlay} dispatch={dispatch} notify={notify}
      />
      <MotionPresence>
        {presentation.surface !== 'compact' && modelOverlay.kind === 'createProvider' && (
          <ProviderConnectionForm
            key="create-provider"
            depth={settingsOpen ? 1 : actionOverlayOpen ? actionStack.length : runOverlayOpen ? 1 : 0}
            overlayVariant={settingsOpen || actionOverlayOpen || runOverlayOpen ? 'drill' : 'sheet'}
            mode="create"
            keepActiveModel={modelOverlay.keepActiveModel}
            onBack={settingsOpen || actionOverlayOpen || runOverlayOpen ? () => setModelOverlay({ kind: 'closed' }) : undefined}
            backLabel={
              settingsOpen
                ? t.settings.tabs.models
                : actionOverlayOpen
                  ? t.actions.newModalTitle
                  : runOverlayOpen
                    ? t.run.discoverModalTitle
                    : undefined
            }
            closeDisabled={settingsOpen && pinBusy && settingsSession?.returnTo === 'compact'}
            onClose={() => {
              setModelOverlay({ kind: 'closed' });
              if (settingsOpen) void onCloseSettings();
              else if (actionOverlayOpen) setActionStack([]);
              else if (runOverlayOpen) setRunOverlay({ kind: 'closed' });
            }}
            test={(input) => backend.models.testModel({ ...input, locale: state.locale })}
            listModels={backend.models.listProviderModels
              ? (input) => backend.models.listProviderModels!({ ...input, locale: state.locale })
              : undefined}
            create={(input) => backend.models.createProviderConnection({ ...input, locale: state.locale })}
            onCreated={(reply) => {
              const closeSettingsAfter = !modelOverlay.keepActiveModel;
              dispatch({
                type: 'catalogSynced',
                connections: reply.connections,
                models: reply.models,
                activeModelId: reply.activeModelId,
              });
              setModelOverlay({ kind: 'closed' });
              if (settingsOpen && closeSettingsAfter) {
                void onCloseSettings();
              }
            }}
          />
        )}
        {presentation.surface !== 'compact' && modelOverlay.kind === 'editProvider' && (
          <ProviderConnectionForm
            key={`edit-provider:${modelOverlay.connection.id}`}
            depth={settingsOpen ? 1 : 0}
            overlayVariant={settingsOpen ? 'drill' : 'sheet'}
            mode="edit"
            connection={
              state.connections.find((c) => c.id === modelOverlay.connection.id)
              ?? modelOverlay.connection
            }
            childModels={state.models.filter((m) => m.connectionId === modelOverlay.connection.id)}
            onBack={settingsOpen ? () => setModelOverlay({ kind: 'closed' }) : undefined}
            backLabel={settingsOpen ? t.settings.tabs.models : undefined}
            closeDisabled={settingsOpen && pinBusy && settingsSession?.returnTo === 'compact'}
            onClose={() => {
              setModelOverlay({ kind: 'closed' });
              if (settingsOpen) void onCloseSettings();
            }}
            test={(input) => backend.models.testModel({ ...input, locale: state.locale })}
            update={(input) => backend.models.updateProviderConnection({ ...input, locale: state.locale })}
            revealApiKey={
              backend.models.revealProviderApiKey
                ? (connectionId) => backend.models.revealProviderApiKey!(connectionId, state.locale)
                : undefined
            }
            onKeyHintResolved={(connectionId, keyHint) =>
              dispatch({ type: 'providerKeyHintSynced', connectionId, keyHint })}
            onUpdated={(reply) => {
              dispatch({
                type: 'catalogSynced',
                connections: reply.connections,
                models: reply.models,
                activeModelId: reply.activeModelId,
              });
              setModelOverlay({ kind: 'closed' });
            }}
          />
        )}
        {presentation.surface !== 'compact' && (modelOverlay.kind === 'addModel' || modelOverlay.kind === 'editModel') && (
          <ModelEntryForm
            key={
              modelOverlay.kind === 'editModel'
                ? `edit-model:${modelOverlay.model.id}`
                : `add-model:${modelOverlay.connection.id}`
            }
            depth={settingsOpen ? 1 : 0}
            overlayVariant={settingsOpen ? 'drill' : 'sheet'}
            connection={
              state.connections.find((c) => c.id === modelOverlay.connection.id)
              ?? modelOverlay.connection
            }
            initialModel={modelOverlay.kind === 'editModel' ? modelOverlay.model : undefined}
            onBack={settingsOpen ? () => setModelOverlay({ kind: 'closed' }) : undefined}
            backLabel={settingsOpen ? t.settings.tabs.models : undefined}
            closeDisabled={settingsOpen && pinBusy && settingsSession?.returnTo === 'compact'}
            onClose={() => {
              setModelOverlay({ kind: 'closed' });
              if (settingsOpen) void onCloseSettings();
            }}
            test={(input) => backend.models.testModel({ ...input, locale: state.locale })}
            listModels={backend.models.listProviderModels
              ? (input) => backend.models.listProviderModels!({ ...input, locale: state.locale })
              : undefined}
            save={(input) => backend.models.saveModel({ ...input, locale: state.locale })}
            onSaved={(reply) => {
              dispatch({
                type: 'catalogSynced',
                connections: reply.connections,
                models: reply.models,
                activeModelId: reply.activeModelId,
              });
              setModelOverlay({ kind: 'closed' });
            }}
          />
        )}
      </MotionPresence>
    </>
  );
}
