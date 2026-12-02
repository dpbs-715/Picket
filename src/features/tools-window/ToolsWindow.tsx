import { useId, useLayoutEffect, type ReactNode } from 'react';
import type { AppLocale } from '../../../shared/language-protocol';
import type { AppTheme } from '../../../shared/theme-protocol';
import { I18nProvider } from '../../i18n';
import { MotionRoot } from '../../ui/motion';
import { useResolvedTheme } from '../../ui/theme';
import { ToolsWindowTabs, type ToolsWindowTab } from './ToolsWindowTabs';

interface ToolsWindowProps {
  locale: AppLocale;
  theme: AppTheme;
  tabs: ToolsWindowTab[];
  activeId: string | null;
  onSelect(id: string): void;
  onClose(id: string, nextId: string | null): void;
  children: ReactNode;
}

export function ToolsWindow({ locale, theme, tabs, activeId, onSelect, onClose, children }: ToolsWindowProps) {
  useResolvedTheme(theme);
  const panelId = useId();
  const activeTabId = useId();
  useLayoutEffect(() => { document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en'; }, [locale]);
  return (
    <I18nProvider locale={locale}>
      <div className="run-logs-shell">
        <ToolsWindowTabs tabs={tabs} activeId={activeId} activeTabId={activeTabId} panelId={panelId} onSelect={onSelect} onClose={onClose} />
        <div className="tools-window-contents" id={activeId ? panelId : undefined} role={activeId ? 'tabpanel' : undefined}
          aria-labelledby={activeId ? activeTabId : undefined}>
          <MotionRoot>{children}</MotionRoot>
        </div>
      </div>
    </I18nProvider>
  );
}
