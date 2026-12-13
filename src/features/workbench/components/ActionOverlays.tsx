import type { Dispatch, SetStateAction } from 'react';
import type { CustomActionConfig, CustomActionSyncResult } from '../../../../shared/custom-action-protocol';
import { getMessages } from '../../../i18n';
import { MotionPresence } from '../../../ui/motion';
import { CustomActionModal } from '../../actions/CustomActionModal';
import { CustomActionsManagerModal } from '../../actions/CustomActionsManagerModal';
import type { ActionService } from '../services';
import { activeCustomActionFor, computeSyncCustomActionAcrossRepos, customActionsFor, targetOf,
  type Repository, type WorkbenchState, type Worktree } from '../state/workbench';
import type { ActionOverlayItem, ModelOverlayState, NotifyFn, WorkbenchDispatch } from '../types';

interface Props {
  state: WorkbenchState;
  worktree?: Worktree;
  repository?: Repository;
  actions: ActionService;
  actionStack: ActionOverlayItem[];
  setActionStack: Dispatch<SetStateAction<ActionOverlayItem[]>>;
  modelOverlayOpen: boolean;
  setModelOverlay: Dispatch<SetStateAction<ModelOverlayState>>;
  onSyncActionToAllRepos: (action: CustomActionConfig, overwrite: boolean) => CustomActionSyncResult;
  dispatch: WorkbenchDispatch;
  notify: NotifyFn;
}

export function ActionOverlays({ state, worktree, repository, actions, actionStack, setActionStack,
  modelOverlayOpen, setModelOverlay, onSyncActionToAllRepos, dispatch, notify }: Props) {
  const t = getMessages(state.locale);
  const viewKey = worktree?.worktreeId;
  const model = state.models.find((m) => m.id === state.activeModelId);
  const activeRepoCustomActions = customActionsFor(state, repository?.id);
  const activeCustomAction = activeCustomActionFor(state, repository?.id);
  const otherRepositories = actionStack.length && repository
    ? state.repositories.filter((item) => item.id !== repository.id).map((item) => ({
        id: item.id, name: item.name, existingActions: customActionsFor(state, item.id),
      }))
    : [];

  function deleteAction(actionId: string) {
    const target = activeRepoCustomActions.find((action) => action.id === actionId);
    if (!worktree || !target) return;
    dispatch({ type: 'deleteCustomAction', repositoryId: worktree.repositoryId, actionId });
    if (actionStack[0]?.kind === 'manage') {
      setActionStack([{ kind: 'manage', notice: { kind: 'deleted', label: target.label } }]);
    } else {
      setActionStack([]);
      notify(t.actions.actionDeletedNotice(target.label), viewKey, { tone: 'info' });
    }
  }

  return (
      <MotionPresence>
        {worktree && repository && actionStack.map((item, idx) => {
          const isCovered = idx < actionStack.length - 1 || modelOverlayOpen;
          const hasParent = idx > 0;
          if (item.kind === 'manage') {
            return (
              <CustomActionsManagerModal
                key={`manage-actions:${repository.id}`}
                depth={idx}
                covered={isCovered}
                repositoryName={repository.name}
                actions={activeRepoCustomActions}
                activeActionId={activeCustomAction?.id ?? null}
                otherRepoCount={otherRepositories.length}
                onClose={() => setActionStack([])}
                onSelectActive={(actionId) => {
                  dispatch({ type: 'selectActiveAction', repositoryId: worktree.repositoryId, actionId });
                }}
                onNewAction={(mode) => setActionStack((prev) => [...prev, { kind: 'create', mode }])}
                onEditAction={(action) => setActionStack((prev) => [...prev, { kind: 'edit', action }])}
                onDeleteAction={deleteAction}
                notice={item.notice}
                onDismissNotice={() => setActionStack([{ kind: 'manage' }])}
                onSyncToAllRepos={(action, overwrite) => {
                  const result = onSyncActionToAllRepos(action, overwrite);
                  setActionStack([{ kind: 'manage', notice: { kind: 'synced', action, result } }]);
                }}
              />
            );
          }
          return (
            <CustomActionModal
              key={item.kind === 'edit' ? `edit-action:${item.action.id}` : `new-action:${item.mode}`}
              depth={idx}
              covered={isCovered}
              repositoryName={repository.name}
              existingActions={activeRepoCustomActions}
              initialAction={item.kind === 'edit' ? item.action : undefined}
              initialMode={item.kind === 'create' ? item.mode : 'manual'}
              otherRepositories={otherRepositories}
              hasModel={!!model}
              canGenerateWithPi={Boolean(model && actions.generateCustomAction)}
              onBack={hasParent ? () => setActionStack((prev) => prev.slice(0, -1)) : undefined}
              backLabel={hasParent ? t.actions.manageModalTitle : undefined}
              onClose={() => setActionStack([])}
              onConfigureModel={() => setModelOverlay({ kind: 'createProvider', keepActiveModel: false })}
              onSave={(savedAction, selectAsActive, syncTargetRepositoryIds) => {
                const syncResult = syncTargetRepositoryIds.length > 0
                  ? computeSyncCustomActionAcrossRepos(
                      state,
                      worktree.repositoryId,
                      savedAction,
                      true,
                      syncTargetRepositoryIds,
                    ).result
                  : null;
                dispatch({
                  type: 'saveCustomAction',
                  repositoryId: worktree.repositoryId,
                  action: savedAction,
                  selectAsActive,
                  ...(syncTargetRepositoryIds.length > 0
                    ? { syncTargetRepositoryIds, syncOverwrite: true }
                    : {}),
                });
                setActionStack(hasParent && !selectAsActive ? [{ kind: 'manage' }] : []);
                notify(
                  syncResult
                    ? t.actions.actionSavedWithSyncNotice(
                        savedAction.label,
                        syncResult.added,
                        syncResult.updated,
                        syncResult.skipped,
                      )
                    : t.actions.actionSavedNotice(savedAction.label),
                  viewKey,
                  { tone: 'success' },
                );
              }}
              onDelete={deleteAction}
              onResetWriteTrust={(actionId) => {
                dispatch({ type: 'resetCustomActionWriteTrust', repositoryId: worktree.repositoryId, actionId });
              }}
              onGenerateWithPi={actions.generateCustomAction && model
                ? (requestId, userRequest, onProgress) => actions.generateCustomAction!(
                    {
                      requestId,
                      target: targetOf(worktree),
                      modelId: model.id,
                      userRequest,
                      existingLabels: activeRepoCustomActions.map((a) => a.label),
                      locale: state.locale,
                    },
                    onProgress,
                  )
                : undefined}
              onRespondGenerateQuestion={actions.respondActionQuestion
                ? (runId, callId, response) => actions.respondActionQuestion!({
                    requestId: crypto.randomUUID(),
                    runId,
                    callId,
                    response,
                    locale: state.locale,
                  })
                : undefined}
              onCancelGenerate={actions.cancelAction}
            />
          );
        })}
      </MotionPresence>
  );
}
