import type { Dispatch, SetStateAction } from 'react';
import { isRunProcessActive } from '../../../../shared/run-protocol';
import { getMessages } from '../../../i18n';
import { MotionPresence } from '../../../ui/motion';
import { DiscoverRunCommandsModal } from '../../runner/DiscoverRunCommandsModal';
import { RunCommandModal } from '../../runner/RunCommandModal';
import { RunSharedEnvModal } from '../../runner/RunSharedEnvModal';
import type { RunProcessesController } from '../hooks/useRunProcesses';
import type { RunService } from '../services';
import { additionalRunCommands } from '../state/reducerRunCommands';
import { runCommandsFor, runSharedEnvFor, targetOf, type Repository, type WorkbenchState, type Worktree } from '../state/workbench';
import type { ModelOverlayState, NotifyFn, RunOverlayState, WorkbenchDispatch } from '../types';

interface Props {
  state: WorkbenchState;
  worktree?: Worktree;
  repository?: Repository;
  runner: Pick<RunProcessesController, 'processes' | 'stopAllForCommand'>;
  backend: RunService;
  runOverlay: RunOverlayState;
  setRunOverlay: Dispatch<SetStateAction<RunOverlayState>>;
  modelOverlayOpen: boolean;
  setModelOverlay: Dispatch<SetStateAction<ModelOverlayState>>;
  dispatch: WorkbenchDispatch;
  notify: NotifyFn;
}

export function RunConfigurationOverlays({ state, worktree, repository, runner, backend, runOverlay,
  setRunOverlay, modelOverlayOpen, setModelOverlay, dispatch, notify }: Props) {
  const t = getMessages(state.locale);
  const model = state.models.find((m) => m.id === state.activeModelId);
  const activeRepoRunCommands = runCommandsFor(state, repository?.id);
  const viewKey = worktree?.worktreeId;
  return (
      <MotionPresence>
        {worktree && repository && (runOverlay.kind === 'create' || runOverlay.kind === 'edit') && (
          <RunCommandModal
            key={runOverlay.kind === 'edit' ? `edit-run:${runOverlay.command.id}` : `new-run:${repository.id}`}
            repositoryName={repository.name}
            existingCommands={activeRepoRunCommands}
            initialCommand={runOverlay.kind === 'edit' ? runOverlay.command : undefined}
            runningCount={
              runOverlay.kind === 'edit'
                ? runner.processes.filter(
                    (proc) => proc.repositoryId === repository.id
                      && proc.commandId === runOverlay.command.id
                      && isRunProcessActive(proc.status),
                  ).length
                : 0
            }
            covered={modelOverlayOpen}
            onClose={() => setRunOverlay({ kind: 'closed' })}
            onSave={(command) => {
              dispatch({ type: 'saveRunCommand', repositoryId: worktree.repositoryId, command });
              setRunOverlay({ kind: 'closed' });
              notify(t.run.savedNotice(command.label), viewKey, { tone: 'success' });
            }}
            onDelete={async (commandId) => {
              const target = activeRepoRunCommands.find((c) => c.id === commandId);
              const stopped = await runner.stopAllForCommand(worktree.repositoryId, commandId);
              if (!stopped) return;
              dispatch({ type: 'deleteRunCommand', repositoryId: worktree.repositoryId, commandId });
              setRunOverlay({ kind: 'closed' });
              if (target) notify(t.run.deletedNotice(target.label), viewKey, { tone: 'info' });
            }}
          />
        )}
        {worktree && repository && runOverlay.kind === 'discover' && (
          <DiscoverRunCommandsModal
            key={`discover-run:${repository.id}:${worktree.worktreeId}:${worktree.sessionId}`}
            repositoryName={repository.name}
            cachedCommands={worktree.runDiscovery?.commands}
            onDiscovered={(commands) => dispatch({ type: 'cacheRunDiscovery', target: targetOf(worktree), commands })}
            existingCommands={activeRepoRunCommands}
            hasModel={!!model}
            canDiscover={Boolean(backend.discoverRunCommands && model)}
            covered={modelOverlayOpen}
            onClose={() => setRunOverlay({ kind: 'closed' })}
            onConfigureModel={() => setModelOverlay({ kind: 'createProvider', keepActiveModel: state.models.length > 0 })}
            onAddManual={() => setRunOverlay({ kind: 'create' })}
            onDiscover={(requestId, onProgress) => backend.discoverRunCommands!(
              {
                requestId,
                target: targetOf(worktree),
                modelId: model!.id,
                existingCommands: activeRepoRunCommands.map((c) => c.command),
                locale: state.locale,
              },
              onProgress,
            )}
            onCancelDiscover={(requestId) => {
              void backend.cancelDiscoverRunCommands?.(requestId).catch(() => {});
            }}
            onAddCommands={(commands) => {
              const addedCount = additionalRunCommands(activeRepoRunCommands, commands).length;
              dispatch({ type: 'addRunCommands', repositoryId: worktree.repositoryId, commands });
              if (addedCount > 0) {
                notify(t.run.discoverAddedNotice(addedCount), viewKey, { tone: 'success' });
              }
            }}
          />
        )}
        {worktree && repository && runOverlay.kind === 'sharedEnv' && (
          <RunSharedEnvModal
            key={`shared-env:${repository.id}`}
            repositoryName={repository.name}
            initialEnv={runSharedEnvFor(state, repository.id)}
            covered={modelOverlayOpen}
            onClose={() => setRunOverlay({ kind: 'closed' })}
            onSave={(env) => {
              dispatch({ type: 'setRunSharedEnv', repositoryId: worktree.repositoryId, env });
              setRunOverlay({ kind: 'closed' });
              notify(t.run.sharedEnvSavedNotice(env.length), viewKey, { tone: 'success' });
            }}
          />
        )}
      </MotionPresence>
  );
}
