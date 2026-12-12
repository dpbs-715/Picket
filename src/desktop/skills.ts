import { isTauri } from '@tauri-apps/api/core';
import { invokeDesktop } from './errors';
import type { AppLocale } from '../../shared/language-protocol';
import {
  decodeSkillsStateSnapshot,
  type SkillsStateSnapshot,
} from '../../shared/skills-protocol';
import { getMessages } from '../i18n/messages';

import { initialBrowserSkillsSnapshot } from '../settingsDefaults';

export async function getDesktopSkillsState(locale?: AppLocale): Promise<SkillsStateSnapshot> {
  if (!isTauri()) {
    return initialBrowserSkillsSnapshot();
  }
  const reply = await invokeDesktop<unknown>('get_skills_state', {
    request: {
      ...(locale ? { locale } : {}),
    },
  });
  return decodeSkillsStateSnapshot(reply);
}

export async function syncDesktopSkills(
  sourceRepo: string | undefined,
  locale?: AppLocale,
): Promise<SkillsStateSnapshot> {
  if (!isTauri()) {
    throw new Error(getMessages(locale).desktop.disconnectedSkills);
  }
  const trimmed = sourceRepo?.trim();
  const reply = await invokeDesktop<unknown>('sync_skills', {
    request: {
      ...(trimmed ? { sourceRepo: trimmed } : {}),
      ...(locale ? { locale } : {}),
    },
  });
  return decodeSkillsStateSnapshot(reply);
}

export async function setDesktopEnabledSkills(
  enabledSkills: string[],
  locale?: AppLocale,
): Promise<SkillsStateSnapshot> {
  if (!isTauri()) {
    throw new Error(getMessages(locale).desktop.disconnectedSkills);
  }
  const reply = await invokeDesktop<unknown>('set_enabled_skills', {
    request: {
      enabledSkills,
      ...(locale ? { locale } : {}),
    },
  });
  return decodeSkillsStateSnapshot(reply);
}

export async function resetDesktopSkills(locale?: AppLocale): Promise<SkillsStateSnapshot> {
  if (!isTauri()) {
    throw new Error(getMessages(locale).desktop.disconnectedSkills);
  }
  const reply = await invokeDesktop<unknown>('reset_skills_to_bundled', {
    request: {
      ...(locale ? { locale } : {}),
    },
  });
  return decodeSkillsStateSnapshot(reply);
}
