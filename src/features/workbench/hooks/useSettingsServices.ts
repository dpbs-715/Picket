import { useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { SkillsStateSnapshot } from '../../../../shared/skills-protocol';
import type { UpdateStateSnapshot } from '../../../../shared/update-protocol';
import { initialBrowserSkillsSnapshot, initialBrowserUpdateSnapshot } from '../../../settingsDefaults';
import { getMessages } from '../../../i18n';
import type { SkillsService, UpdateService } from '../services';
import type { WorkbenchState } from '../state/workbench';

interface UseSettingsServicesParams {
  updates: UpdateService;
  skills: SkillsService;
  desktop: boolean;
  hydrated: boolean;
  initialState: WorkbenchState | undefined;
  settingsOpen: boolean;
  latestState: MutableRefObject<WorkbenchState>;
}

export function useSettingsServices({
  updates,
  skills,
  desktop,
  hydrated,
  initialState,
  settingsOpen,
  latestState,
}: UseSettingsServicesParams) {
  const [updateState, setUpdateState] = useState<UpdateStateSnapshot>(() => initialBrowserUpdateSnapshot());
  const manualCheckSequence = useRef(0);
  const [skillsState, setSkillsState] = useState<SkillsStateSnapshot>(() => initialBrowserSkillsSnapshot());
  const [skillsBusy, setSkillsBusy] = useState<'sync' | 'toggle' | 'reset' | null>(null);
  const skillsWrite = useRef({ pending: false, revision: 0 });
  const [skillsError, setSkillsError] = useState('');
  const [skillsNotice, setSkillsNotice] = useState('');

  const hasUpdate = updateState.phase === 'available'
    || updateState.phase === 'downloading'
    || updateState.phase === 'installing';

  useEffect(() => {
    let mounted = true;
    let receivedLiveState = false;
    const initialSequence = manualCheckSequence.current;
    const unsubscribe = updates.subscribeUpdateState?.((snapshot) => {
      receivedLiveState = true;
      if (mounted) setUpdateState(snapshot);
    });
    void updates.getUpdateStatus().then((snapshot) => {
      if (mounted && !receivedLiveState && initialSequence === manualCheckSequence.current) {
        setUpdateState(snapshot);
      }
    }).catch(() => {});
    return () => {
      mounted = false;
      unsubscribe?.();
    };
  }, [updates]);

  useEffect(() => {
    if (!settingsOpen || skillsWrite.current.pending) return;
    let mounted = true;
    const revision = skillsWrite.current.revision;
    void skills.getSkillsState(latestState.current.locale).then((snapshot) => {
      if (mounted && revision === skillsWrite.current.revision) setSkillsState(snapshot);
    }).catch(() => {});
    return () => {
      mounted = false;
    };
  }, [skills, latestState, settingsOpen]);

  useEffect(() => {
    const isSmoke = import.meta.env.VITE_PICKET_SMOKE === '1'
      && Boolean((globalThis as { __PICKET_UI_SMOKE__?: boolean }).__PICKET_UI_SMOKE__);
    if (!hydrated || initialState || !desktop || isSmoke) {
      return;
    }
    const timer = window.setTimeout(() => {
      if (manualCheckSequence.current !== 0) return;
      // Apply background results only through live events, so a late reply cannot overwrite a manual check.
      void updates.checkForUpdate(false, latestState.current.locale).catch(() => {});
    }, 4_000);
    return () => window.clearTimeout(timer);
  }, [desktop, updates, hydrated, initialState, latestState]);

  async function handleCheckUpdate() {
    const sequence = ++manualCheckSequence.current;
    setUpdateState((previous) => ({ ...previous, phase: 'checking', error: undefined }));
    try {
      const next = await updates.checkForUpdate(true, latestState.current.locale);
      if (sequence === manualCheckSequence.current) setUpdateState(next);
    } catch (error) {
      if (sequence !== manualCheckSequence.current) return;
      const message = error instanceof Error ? error.message : String(error);
      setUpdateState((previous) => ({ ...previous, phase: 'error', error: message, canInstall: false }));
    }
  }

  async function handleInstallUpdate(version: string) {
    try {
      const next = await updates.installUpdate(version, latestState.current.locale);
      setUpdateState(next);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setUpdateState((previous) => ({ ...previous, phase: 'error', error: message, canInstall: false }));
    }
  }

  async function handleCancelUpdate() {
    try {
      const next = await updates.cancelUpdate(latestState.current.locale);
      setUpdateState(next);
    } catch {
      // Keep current snapshot if cancel failed.
    }
  }

  function handleOpenReleasePage() {
    void updates.openReleasePage(latestState.current.locale).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      setUpdateState((previous) => ({ ...previous, phase: 'error', error: message }));
    });
  }

  function beginSkillsWrite(kind: NonNullable<typeof skillsBusy>) {
    if (skillsWrite.current.pending) return false;
    skillsWrite.current.pending = true;
    skillsWrite.current.revision += 1;
    setSkillsBusy(kind);
    setSkillsError('');
    setSkillsNotice('');
    return true;
  }

  function finishSkillsWrite() {
    skillsWrite.current.pending = false;
    setSkillsBusy(null);
  }

  async function handleSyncSkills(sourceRepo?: string): Promise<boolean> {
    if (!beginSkillsWrite('sync')) return false;
    try {
      const next = await skills.syncSkills(sourceRepo, latestState.current.locale);
      setSkillsState(next);
      const unavailable = next.skills.filter((item) => item.unavailableReason).length;
      const shortSha = (next.sourceCommit ?? '').slice(0, 7) || 'HEAD';
      setSkillsNotice(getMessages(latestState.current.locale).settings.skills.syncSuccessNotice(unavailable, shortSha));
      return true;
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : getMessages(latestState.current.locale).settings.skills.syncErrorFallback;
      setSkillsError(message);
      return false;
    } finally {
      finishSkillsWrite();
    }
  }

  async function handleToggleSkill(name: string, enabled: boolean) {
    if (!beginSkillsWrite('toggle')) return;
    const currentEnabled = new Set(skillsState.skills.filter((item) => item.enabled).map((item) => item.name));
    if (enabled) currentEnabled.add(name);
    else currentEnabled.delete(name);
    try {
      const next = await skills.setEnabledSkills([...currentEnabled], latestState.current.locale);
      setSkillsState(next);
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : getMessages(latestState.current.locale).settings.skills.toggleErrorFallback;
      setSkillsError(message);
    } finally {
      finishSkillsWrite();
    }
  }

  async function handleResetSkills() {
    if (!beginSkillsWrite('reset')) return;
    try {
      const next = await skills.resetSkills(latestState.current.locale);
      setSkillsState(next);
      setSkillsNotice(getMessages(latestState.current.locale).settings.skills.resetSuccessNotice);
    } catch (error) {
      const message = error instanceof Error
        ? error.message
        : getMessages(latestState.current.locale).settings.skills.resetErrorFallback;
      setSkillsError(message);
    } finally {
      finishSkillsWrite();
    }
  }

  return {
    updateState,
    hasUpdate,
    handleCheckUpdate,
    handleInstallUpdate,
    handleCancelUpdate,
    handleOpenReleasePage,
    skillsState,
    skillsBusy,
    skillsError,
    skillsNotice,
    handleSyncSkills,
    handleToggleSkill,
    handleResetSkills,
  };
}
