import { useId, useLayoutEffect } from 'react';
import type { AppLocale } from '../../../shared/language-protocol';
import type { RunProcessSnapshot } from '../../../shared/run-protocol';
import type { AppTheme } from '../../../shared/theme-protocol';
import { I18nProvider } from '../../i18n';
import { useResolvedTheme } from '../../ui/theme';
import { RunLogsPanel, type RunLogsPanelProps } from './RunLogsPanel';
import { RunLogsTabs } from './RunLogsTabs';

export interface RunLogsWindowProps extends Omit<RunLogsPanelProps, 'process' | 'id' | 'labelledBy'> {
  locale: AppLocale;
  theme: AppTheme;
  processes: RunProcessSnapshot[];
  selectedProcessId: string | null;
  onSelectProcess: (processId: string) => void;
  onCloseProcess: (processId: string, nextSelectedProcessId: string | null) => void;
}

export function RunLogsWindow({
  locale,
  theme,
  processes,
  selectedProcessId,
  onSelectProcess,
  onCloseProcess,
  ...panelProps
}: RunLogsWindowProps) {
  useResolvedTheme(theme);
  const panelId = useId();
  const activeTabId = useId();
  const activeProcess = processes.find((process) => process.processId === selectedProcessId) ?? processes[0];

  useLayoutEffect(() => {
    document.documentElement.lang = locale === 'zh' ? 'zh-CN' : 'en';
  }, [locale]);

  return (
    <I18nProvider locale={locale}>
      <div className="run-logs-shell">
        <RunLogsTabs
          processes={processes}
          activeProcessId={activeProcess?.processId ?? null}
          activeTabId={activeTabId}
          panelId={panelId}
          onSelect={onSelectProcess}
          onClose={onCloseProcess}
        />
        <RunLogsPanel {...panelProps} process={activeProcess} id={panelId} labelledBy={activeTabId} />
      </div>
    </I18nProvider>
  );
}
