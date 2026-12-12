import type { ActionProgressEvent } from '../../shared/custom-action-protocol';
import type { ActionService } from '../features/workbench/services';
import type { WorkbenchEvent } from '../features/workbench/state/workbench';
import { getMessages } from '../i18n/messages';
import {
  cancelDesktopAction, dismissDesktopSessionDone, generateDesktopCustomAction, openDesktopActionLink,
  reconcileDesktopActionSession, respondDesktopActionQuestion, runDesktopSessionRecovery, startDesktopAction,
} from './actions';

export function createDesktopActions(): Required<ActionService> {
  const subscribers = new Set<(event: WorkbenchEvent) => void>();
  const publish = (progress: ActionProgressEvent, expectedRunId?: string) => {
    if (expectedRunId && progress.session.runId !== expectedRunId) return;
    for (const receive of subscribers) receive({ type: 'actionProgress', progress, ...(expectedRunId ? { expectedRunId } : {}) });
  };
  return {
    respondActionQuestion: respondDesktopActionQuestion,
    generateCustomAction: generateDesktopCustomAction,
    cancelAction: cancelDesktopAction,
    openActionLink: openDesktopActionLink,
    subscribe(receive) {
      subscribers.add(receive);
      return () => { subscribers.delete(receive); };
    },
    async reconcileSession(target, locale, expectedRunId) {
      const progress = await reconcileDesktopActionSession({ requestId: crypto.randomUUID(), target, ...(locale ? { locale } : {}) });
      if (progress) publish(progress, expectedRunId);
    },
    async dismissSessionDone(target, runId, messageId, locale) {
      await dismissDesktopSessionDone({ requestId: crypto.randomUUID(), target, ...(runId ? { runId } : {}), messageId, ...(locale ? { locale } : {}) });
    },
    async execute(command) {
      const t = getMessages(command.locale).desktop;
      if (command.kind === 'runRecovery') {
        if (command.action.kind !== 'pullRebase' && !command.runId) throw new Error(t.missingCPushRunId);
        return runDesktopSessionRecovery({
          requestId: command.requestId, target: command.target,
          ...(command.runId ? { runId: command.runId } : {}),
          ...(command.messageId ? { messageId: command.messageId } : {}),
          action: command.action,
          ...(command.modelId !== undefined ? { modelId: command.modelId } : {}),
          ...(command.locale ? { locale: command.locale } : {}),
        }, publish);
      }
      if (command.profile === 'cpush' && (!command.selections?.length || command.selections.length !== command.fileIds.length
        || command.selections.some((item, index) => item.fileId !== command.fileIds[index] || !item.commitToken))) {
        throw new Error(t.missingCPushScopeTokens);
      }
      return startDesktopAction({
        requestId: command.requestId, target: command.target, modelId: command.modelId, profile: command.profile,
        ...(command.action ? { action: command.action } : {}),
        selections: command.selections ?? [], extraPrompt: command.extraPrompt,
        ...(command.push !== undefined ? { push: command.push } : {}),
        ...(command.followUpPrompt ? { followUpPrompt: command.followUpPrompt } : {}),
        ...(command.resumeFromRunId ? { resumeFromRunId: command.resumeFromRunId } : {}),
        ...(command.locale ? { locale: command.locale } : {}),
        ...(command.commitLanguage ? { commitLanguage: command.commitLanguage } : {}),
        ...(command.approvalMode ? { approvalMode: command.approvalMode } : {}),
      }, publish);
    },
  };
}
