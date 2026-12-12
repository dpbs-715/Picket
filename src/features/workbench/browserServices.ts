import { PICKET_RELEASES_URL } from '../../../shared/update-protocol';
import { initialBrowserSkillsSnapshot, initialBrowserUpdateSnapshot } from '../../settingsDefaults';
import { getMessages } from '../../i18n/messages';
import type { WorkbenchServices } from './services';

// A preview never fabricates a successful write, connection or Git operation.
export const browserServices: WorkbenchServices = {
  workspace: {},
  runner: {},
  repositories: {
    async execute(command) { throw new Error(getMessages(command.locale).desktop.disconnectedGit); },
  },
  actions: {
    async execute(command) {
      const t = getMessages(command.locale).desktop;
      throw new Error(command.kind === 'runRecovery' && command.action.kind === 'pullRebase' ? t.disconnectedGit : t.disconnectedModelOrCPush);
    },
  },
  models: {
    async execute(command) { throw new Error(getMessages(command.locale).desktop.disconnectedModelOrCPush); },
    async testModel(input) { throw new Error(getMessages(input.locale).desktop.disconnectedTestModel); },
    async listProviderModels(input) { throw new Error(getMessages(input.locale).desktop.disconnectedTestModel); },
    async createProviderConnection(input) { throw new Error(getMessages(input.locale).desktop.disconnectedSaveModel); },
    async updateProviderConnection(input) { throw new Error(getMessages(input.locale).desktop.disconnectedSaveModel); },
    async saveModel(input) { throw new Error(getMessages(input.locale).desktop.disconnectedSaveModel); },
    async revealProviderApiKey(_connectionId, locale) { throw new Error(getMessages(locale).desktop.disconnectedRevealModelKey); },
  },
  updates: {
    async getUpdateStatus() { return initialBrowserUpdateSnapshot(); },
    async checkForUpdate(_manual, locale) { throw new Error(getMessages(locale).desktop.disconnectedUpdater); },
    async installUpdate(_version, locale) { throw new Error(getMessages(locale).desktop.disconnectedUpdater); },
    async cancelUpdate() { return initialBrowserUpdateSnapshot(); },
    async openReleasePage() {
      if (typeof window !== 'undefined') window.open(PICKET_RELEASES_URL, '_blank', 'noopener,noreferrer');
    },
  },
  skills: {
    async getSkillsState() { return initialBrowserSkillsSnapshot(); },
    async syncSkills(_sourceRepo, locale) { throw new Error(getMessages(locale).desktop.disconnectedSkills); },
    async setEnabledSkills(_enabledSkills, locale) { throw new Error(getMessages(locale).desktop.disconnectedSkills); },
    async resetSkills(locale) { throw new Error(getMessages(locale).desktop.disconnectedSkills); },
  },
};
