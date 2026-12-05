import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import desktopCanvas from '../../shared/desktop-canvas.json';
import { resolveAppTheme, type AppTheme, type ResolvedTheme } from '../../shared/theme-protocol';
import './theme/desktop-palette.css';
import './theme/desktop-glass.css';

function systemColorScheme(): MediaQueryList | undefined {
  return typeof window === 'undefined' ? undefined : window.matchMedia?.('(prefers-color-scheme: dark)');
}

export function readSystemPrefersDark(): boolean {
  return systemColorScheme()?.matches ?? true;
}

export function applyDocumentTheme(resolved: ResolvedTheme): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.style.setProperty('--picket-canvas-dark', `rgb(${desktopCanvas.dark.join(' ')})`);
  root.style.setProperty('--picket-canvas-light', `rgb(${desktopCanvas.light.join(' ')})`);
  root.style.setProperty('--picket-tray-glass-radius', `${desktopCanvas.trayGlassRadius}px`);
  root.dataset.picketTheme = '';
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;
}

export function useResolvedTheme(
  theme: AppTheme,
  syncNativeWindow?: (theme: AppTheme) => Promise<ResolvedTheme | void>,
): ResolvedTheme {
  const [systemDark, setSystemDark] = useState<boolean>(() => readSystemPrefersDark());
  const [nativeOverride, setNativeOverride] = useState<ResolvedTheme | null>(null);
  const nativeSync = useRef(Promise.resolve());

  useEffect(() => {
    const query = systemColorScheme();
    let generation = 0;
    const sync = () => {
      const request = ++generation;
      setSystemDark(query?.matches ?? true);
      setNativeOverride(null);
      if (!syncNativeWindow) return;
      // Serialize native writes too: ignoring an old reply cannot undo an old AppKit update.
      nativeSync.current = nativeSync.current.then(async () => {
        if (request !== generation) return;
        const reported = await syncNativeWindow(theme);
        if (request === generation && theme === 'system' && (reported === 'dark' || reported === 'light')) {
          setNativeOverride(reported);
        }
      }).catch(() => {});
    };
    sync();
    if (theme === 'system') query?.addEventListener('change', sync);
    return () => {
      generation++;
      if (theme === 'system') query?.removeEventListener('change', sync);
    };
  }, [theme, syncNativeWindow]);

  const resolved: ResolvedTheme = theme === 'system'
    ? (nativeOverride ?? resolveAppTheme('system', systemDark))
    : theme;

  useLayoutEffect(() => {
    applyDocumentTheme(resolved);
  }, [resolved]);

  return resolved;
}
