import { useRef, useState } from 'react';
import type { OpenRepositoryInFinderRequest } from '../../../../shared/generated';
import type { AppLocale } from '../../../../shared/language-protocol';
import { getMessages } from '../../../i18n';
import type { RepositoryService } from '../services';
import type { Repository } from '../state/workbench';
import { WORKBENCH_NOTICE_KEY, type NotifyFn, type WorkbenchDispatch } from '../types';

type RepositoryRemoval =
  | { kind: 'removing'; repositoryId: string }
  | { kind: 'failed'; repositoryId: string; message: string };

export interface RepositoryMenuActions {
  openInFinder?(request: OpenRepositoryInFinderRequest): Promise<void>;
  remove?(repository: Pick<Repository, 'id' | 'name'>, locale: AppLocale): void;
  removal?: RepositoryRemoval;
  notify: NotifyFn;
}

export function useRepositoryMenuActions(
  backend: Pick<RepositoryService, 'openRepositoryInFinder' | 'removeRepository'>,
  dispatch: WorkbenchDispatch,
  notify: NotifyFn,
): RepositoryMenuActions | undefined {
  const removing = useRef(false);
  const [removal, setRemoval] = useState<RepositoryRemoval>();
  if (!backend.openRepositoryInFinder && !backend.removeRepository) return undefined;

  async function remove({ id: repositoryId, name }: Pick<Repository, 'id' | 'name'>, locale: AppLocale) {
    if (removing.current || !backend.removeRepository) return;
    const copy = getMessages(locale).repositoryMenu;
    removing.current = true;
    setRemoval({ kind: 'removing', repositoryId });
    try {
      await backend.removeRepository({ repositoryId, locale });
      dispatch({ type: 'repositoryRemoved', repositoryId });
      setRemoval(undefined);
      notify(copy.removed(name), WORKBENCH_NOTICE_KEY, {
        tone: 'success', shortLabel: copy.removedReceipt, showOverWorkspaceStatus: true,
      });
    } catch (error) {
      const message = error instanceof Error && error.message
        ? error.message
        : copy.removeFailed;
      setRemoval({ kind: 'failed', repositoryId, message });
      notify(copy.removeRejected(name, message), WORKBENCH_NOTICE_KEY, { tone: 'warning', showOverWorkspaceStatus: true });
    } finally {
      removing.current = false;
    }
  }

  return {
    openInFinder: backend.openRepositoryInFinder,
    remove: backend.removeRepository ? (repository, locale) => void remove(repository, locale) : undefined,
    removal,
    notify,
  };
}
