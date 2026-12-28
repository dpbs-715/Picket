import { Channel } from '@tauri-apps/api/core';
import { decodeCleanupReport, decodeCleanupSelection } from '../../shared/cleanup-protocol';
import { decodeActionProgressEvent } from '../../shared/custom-action-protocol';
import type { FinishWorkbenchRestoreRequest } from '../../shared/generated';
import { decodeWorkbenchRepositoryBatch, decodeWorkbenchRestoreReply } from '../../shared/workbench-persistence-protocol';
import type { WorkbenchServices } from '../features/workbench/services';
import { getMessages } from '../i18n/messages';
import { invokeDesktop } from './errors';
import { desktopRepositories } from './repositories';
import { createDesktopActions } from './workbenchActions';
import {
  cancelDesktopModelRequest, createDesktopProviderConnection, deleteDesktopModel, deleteDesktopProviderConnection,
  listDesktopProviderModels, revealDesktopProviderApiKey, saveDesktopModel, selectDesktopModel,
  testDesktopModelConnection, updateDesktopProviderConnection,
} from './models';
import {
  cancelDesktopDiscoverRunCommands, discoverDesktopRunCommands, listDesktopRunProcesses,
  openDesktopRunLocalUrl, openDesktopRunLogsWindow, refreshDesktopUserShellEnv, restartDesktopRunCommand,
  startDesktopRunCommand, stopDesktopRunCommand, subscribeDesktopRunState,
} from './runner';
import { getDesktopSkillsState, resetDesktopSkills, setDesktopEnabledSkills, syncDesktopSkills } from './skills';
import { cancelUpdate, checkForUpdate, getUpdateStatus, installUpdate, openReleasePage, subscribeUpdateState } from './updater';

// The native adapter must implement all capabilities; it never inherits browser fallbacks.
export const desktopServices: { [K in keyof WorkbenchServices]: Required<WorkbenchServices[K]> } = {
  repositories: desktopRepositories,
  actions: createDesktopActions(),
  models: {
    execute(command) {
      switch (command.kind) {
        case 'selectModel': return selectDesktopModel(command.modelId, command.locale);
        case 'deleteModel': return deleteDesktopModel(command.modelId, command.locale);
        case 'deleteProviderConnection': return deleteDesktopProviderConnection(command.connectionId, command.locale);
      }
    },
    cancelRequest: cancelDesktopModelRequest,
    testModel: testDesktopModelConnection,
    listProviderModels: listDesktopProviderModels,
    createProviderConnection: createDesktopProviderConnection,
    updateProviderConnection: updateDesktopProviderConnection,
    saveModel: saveDesktopModel,
    revealProviderApiKey: revealDesktopProviderApiKey,
  },
  updates: { getUpdateStatus, checkForUpdate, installUpdate, cancelUpdate, openReleasePage, subscribeUpdateState },
  skills: {
    getSkillsState: getDesktopSkillsState,
    syncSkills: syncDesktopSkills,
    setEnabledSkills: setDesktopEnabledSkills,
    resetSkills: resetDesktopSkills,
  },
  runner: {
    listRunProcesses: listDesktopRunProcesses,
    startRunCommand: startDesktopRunCommand,
    stopRunCommand: stopDesktopRunCommand,
    restartRunCommand: restartDesktopRunCommand,
    openRunLogsWindow: openDesktopRunLogsWindow,
    openRunLocalUrl: openDesktopRunLocalUrl,
    refreshUserShellEnv: refreshDesktopUserShellEnv,
    subscribeRunState: subscribeDesktopRunState,
    discoverRunCommands: discoverDesktopRunCommands,
    cancelDiscoverRunCommands: cancelDesktopDiscoverRunCommands,
  },
  workspace: {
    cleanup: {
      preview: async () => decodeCleanupSelection(await invokeDesktop('preview_local_cleanup')),
      clean: async (request) => decodeCleanupReport(await invokeDesktop('clean_local_data', { request }), request),
    },
    setLiquidGlass: (enabled) => invokeDesktop<boolean>('set_liquid_glass', { enabled }),
    async loadWorkbenchState(onResume) {
      const onEvent = new Channel<unknown>();
      onEvent.onmessage = (raw) => onResume?.(decodeActionProgressEvent(raw));
      const restored = decodeWorkbenchRestoreReply(await invokeDesktop('load_workbench_state', { onEvent }));
      if (restored.writerId === undefined) throw new Error(getMessages(restored.locale).workbench.loadStateFailedFallback);
      return restored;
    },
    async finishWorkbenchRestore(writerId, locale) {
      const request: FinishWorkbenchRestoreRequest = { writerId, locale };
      return decodeWorkbenchRepositoryBatch(await invokeDesktop('finish_workbench_restore', { request }), writerId);
    },
    async saveWorkbenchState(request) {
      const applied = await invokeDesktop<unknown>('save_workbench_state', { request });
      if (applied !== true) throw new Error(getMessages(request.locale).workbench.saveStateFailedFallback);
    },
  },
};
