import { isTauri } from '@tauri-apps/api/core';
import { invokeDesktop } from './errors';
import { listen } from '@tauri-apps/api/event';
import { initialBrowserUpdateSnapshot } from '../settingsDefaults';
import type { AppLocale } from '../../shared/language-protocol';
import {
  decodeUpdateStateSnapshot,
  PICKET_RELEASES_URL,
  type UpdateStateSnapshot,
} from '../../shared/update-protocol';
import { getMessages } from '../i18n/messages';

export const UPDATE_STATE_EVENT = 'picket:update-state';

export async function getUpdateStatus(): Promise<UpdateStateSnapshot> {
  if (!isTauri()) {
    return initialBrowserUpdateSnapshot();
  }
  const reply = await invokeDesktop<unknown>('get_update_status');
  return decodeUpdateStateSnapshot(reply);
}

export async function checkForUpdate(manual: boolean, locale?: AppLocale): Promise<UpdateStateSnapshot> {
  if (!isTauri()) {
    throw new Error(getMessages(locale).desktop.disconnectedUpdater);
  }
  const reply = await invokeDesktop<unknown>('check_for_update', {
    request: {
      manual,
      ...(locale ? { locale } : {}),
    },
  });
  return decodeUpdateStateSnapshot(reply);
}

export async function installUpdate(version: string, locale?: AppLocale): Promise<UpdateStateSnapshot> {
  if (!isTauri()) {
    throw new Error(getMessages(locale).desktop.disconnectedUpdater);
  }
  const reply = await invokeDesktop<unknown>('install_update', {
    request: {
      version,
      ...(locale ? { locale } : {}),
    },
  });
  return decodeUpdateStateSnapshot(reply);
}

export async function cancelUpdate(locale?: AppLocale): Promise<UpdateStateSnapshot> {
  if (!isTauri()) {
    return initialBrowserUpdateSnapshot();
  }
  const reply = await invokeDesktop<unknown>('cancel_update', {
    request: {
      ...(locale ? { locale } : {}),
    },
  });
  return decodeUpdateStateSnapshot(reply);
}

export async function openReleasePage(locale?: AppLocale): Promise<void> {
  if (!isTauri()) {
    if (typeof window !== 'undefined') {
      window.open(PICKET_RELEASES_URL, '_blank', 'noopener,noreferrer');
    }
    return;
  }
  await invokeDesktop<void>('open_release_page', {
    request: {
      ...(locale ? { locale } : {}),
    },
  });
}

export function subscribeUpdateState(receive: (snapshot: UpdateStateSnapshot) => void): () => void {
  if (!isTauri()) return () => {};
  let disposed = false;
  let unlisten: (() => void) | undefined;
  void listen<unknown>(UPDATE_STATE_EVENT, (event) => {
    if (disposed) return;
    try {
      receive(decodeUpdateStateSnapshot(event.payload));
    } catch {
      // Ignore malformed update events.
    }
  }).then((fn) => {
    if (disposed) fn();
    else unlisten = fn;
  }).catch(() => {});
  return () => {
    disposed = true;
    unlisten?.();
  };
}
