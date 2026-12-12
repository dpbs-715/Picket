import desktopCanvas from '../../../shared/desktop-canvas.json';
import type { ResolvedTheme } from '../../../shared/theme-protocol';
import './desktop-palette.css';
import './desktop-glass.css';

export function systemColorScheme(): MediaQueryList | undefined {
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
