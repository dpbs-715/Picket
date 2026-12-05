import { useLayoutEffect, type ReactNode } from 'react';
import type { AppLocale } from '../../../shared/language-protocol';
import type { AppTheme } from '../../../shared/theme-protocol';
import { I18nProvider } from '../../i18n';
import { MotionRoot } from '../../ui/motion';
import { useResolvedTheme } from '../../ui/theme';
import { Tabs, TabsContent } from '../../ui/shadcn/tabs';
import '../../ui/shadcn/shared/floating-glass.css';
import { ToolsWindowTabs, type ToolsWindowTab } from './ToolsWindowTabs';
import './tools-window-glass.css';

interface ToolsWindowProps {
  locale: AppLocale;
  theme: AppTheme;
  liquidGlass?: boolean;
  tabs: ToolsWindowTab[];
  activeId: string | null;
  onSelect(id: string): void;
  onClose(id: string, nextId: string | null): void;
  children: ReactNode;
}

export function ToolsWindow({ locale, theme, liquidGlass, tabs, activeId, onSelect, onClose, children }: ToolsWindowProps) {
  useResolvedTheme(theme);
  useLayoutEffect(() => { document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en'; }, [locale]);
  return (
    <I18nProvider locale={locale}>
      <Tabs className="run-logs-shell" data-liquid-glass={liquidGlass ? 'window' : undefined}
        value={activeId} onValueChange={(id) => { if (typeof id === 'string') onSelect(id); }}>
        <ToolsWindowTabs tabs={tabs} activeId={activeId} onClose={onClose} />
        <TabsContent
          className="tools-window-contents"
          value={activeId}
          role={activeId ? 'tabpanel' : undefined}
          tabIndex={-1}
        >
          <MotionRoot>{children}</MotionRoot>
        </TabsContent>
      </Tabs>
    </I18nProvider>
  );
}
