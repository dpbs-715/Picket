import { useCallback, useEffect, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { getMessages } from '../../../i18n';
import type { WorkspaceService } from '../services';
import { resolvePersistenceKeys, serializeWorkbenchPersistence, type PersistenceKeySnapshot } from '../state/persistence';
import type { WorkbenchState } from '../state/workbench';
import type { WorkbenchSaves } from '../state/workbenchSaves';
import type { NoticeFeedback } from '../types';

const DRAFT_SAVE_DELAY_MS = 80;

export function useWorkbenchAutosave({ state, latestState, hydrated, backend, writer, setFeedback }: {
  state: WorkbenchState;
  latestState: MutableRefObject<WorkbenchState>;
  hydrated: boolean;
  backend: Pick<WorkspaceService, 'saveWorkbenchState'>;
  writer: MutableRefObject<WorkbenchSaves | null>;
  setFeedback: Dispatch<SetStateAction<NoticeFeedback>>;
}) {
  const previous = useRef<PersistenceKeySnapshot | null>(null);
  const lastStructuralKey = useRef<string | null>(null);
  const keys = resolvePersistenceKeys(state, previous.current);
  previous.current = keys;
  const { persistenceKey, structuralKey } = keys;
  const flush = useCallback(() => {
    const current = writer.current;
    if (!current || !backend.saveWorkbenchState) return;
    const snapshot = serializeWorkbenchPersistence(latestState.current, 0);
    void current.flush(snapshot, (request) => backend.saveWorkbenchState!(request)).catch((error: unknown) => {
      if (writer.current !== current) return;
      const message = error instanceof Error ? error.message : getMessages(latestState.current.locale).workbench.saveStateFailedFallback;
      setFeedback((previous) => ({ ...previous, [snapshot.activeWorktreeId ?? 'empty']: { text: message } }));
    });
  }, [backend, latestState, setFeedback, writer]);

  useEffect(() => {
    if (!hydrated || !backend.saveWorkbenchState || !writer.current) return;
    const first = lastStructuralKey.current === null;
    const immediate = !first && structuralKey !== lastStructuralKey.current;
    lastStructuralKey.current = structuralKey;
    if (first && !state.settingsModified && state.navigationRevision === 0 && !state.emptyPrompt) {
      const key = JSON.stringify(serializeWorkbenchPersistence(state, 0));
      writer.current.seed(key);
      if (!writer.current.needsSave(key)) return;
    }
    if (immediate) {
      flush();
      return;
    }
    const timer = setTimeout(flush, DRAFT_SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [backend, flush, hydrated, persistenceKey, state.emptyPrompt, state.navigationRevision, state.settingsModified, structuralKey, writer]);

  useEffect(() => {
    if (!hydrated || !backend.saveWorkbenchState) return;
    window.addEventListener('focus', flush);
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('focus', flush);
      window.removeEventListener('pagehide', flush);
    };
  }, [backend, flush, hydrated]);
}
