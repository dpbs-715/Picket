import { isTauri } from '@tauri-apps/api/core';
import { StrictMode, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { GitHistoryContext } from '../../../shared/git-history-protocol';
import type { RunProcessSnapshot } from '../../../shared/run-protocol';
import { DEFAULT_APP_THEME } from '../../../shared/theme-protocol';
import type { TrayStateSnapshot } from '../../../shared/tray-protocol';
import {
  clearDesktopRunProcessLogs, getDesktopRunProcessLogs, listDesktopRunProcesses, openDesktopRunLocalUrl,
  stopDesktopRunCommand, subscribeDesktopRunLogBatch, subscribeDesktopRunState,
} from '../../desktop/runner';
import { subscribeToolsWindowSelection } from '../../desktop/toolsWindow';
import { readTrayState, subscribeTrayState } from '../../desktop/tray';
import { getMessages } from '../../i18n';
import { GitHistoryPanel } from '../git-history/GitHistoryPanel';
import { RunLogsPanel } from '../runner/RunLogsPanel';
import '../runner/logs.css';
import { describeHistoryTabs, describeRunTabs, historyTabId, runTabId } from './toolTabs';
import { ToolsWindow } from './ToolsWindow';

function ToolsWindowApp() {
  const [{ locale, theme, liquidGlass }, setAppearance] = useState<Pick<TrayStateSnapshot, 'locale' | 'theme' | 'liquidGlass'>>({
    locale: 'en',
    theme: DEFAULT_APP_THEME,
  });
  const [processes, setProcesses] = useState<RunProcessSnapshot[]>([]);
  const [histories, setHistories] = useState<GitHistoryContext[]>([]);
  const [selectedId, selectTab] = useState<string | null>(null);
  const [closedRunTabs, setClosedRunTabs] = useState<ReadonlySet<string>>(() => new Set());

  useEffect(() => {
    if (!isTauri()) return;
    let mounted = true;
    let receivedLiveTray = false;
    let receivedLiveState = false;
    const applyAppearance = ({ locale, theme, liquidGlass }: TrayStateSnapshot) => {
      setAppearance({ locale, theme, liquidGlass });
    };
    const unsubTray = subscribeTrayState((tray) => {
      if (!mounted) return;
      receivedLiveTray = true;
      applyAppearance(tray);
    });
    const unsubState = subscribeDesktopRunState((snapshots) => {
      if (!mounted) return;
      receivedLiveState = true;
      setProcesses(snapshots);
    });
    const unsubSelect = subscribeToolsWindowSelection((selection) => {
      if (!mounted) return;
      if (selection.kind === 'runLogs') {
        const id = runTabId(selection.processId);
        setClosedRunTabs((previous) => {
          if (!previous.has(id)) return previous;
          const next = new Set(previous);
          next.delete(id);
          return next;
        });
        selectTab(id);
      } else {
        const { context } = selection;
        setHistories((previous) => {
          const index = previous.findIndex(({ target }) => target.repositoryId === context.target.repositoryId);
          if (index < 0) return [...previous, context];
          const existing = previous[index];
          // Reopening the same worktree keeps its browsing state. An explicit open
          // from another worktree of that repo reuses the tab with a new history view.
          const next = existing.target.worktreeId === context.target.worktreeId ? { ...context, target: existing.target } : context;
          return previous.with(index, next);
        });
        selectTab(historyTabId(context.target.repositoryId));
      }
    });

    void readTrayState().then((tray) => {
      if (mounted && !receivedLiveTray) applyAppearance(tray);
    }).catch(() => {});
    void listDesktopRunProcesses().then((snapshots) => {
      if (mounted && !receivedLiveState) setProcesses(snapshots);
    }).catch(() => {});
    return () => { mounted = false; unsubTray(); unsubState(); unsubSelect(); };
  }, []);

  const loadLogs = useCallback(async (processId: string) => (await getDesktopRunProcessLogs({ processId })).lines, []);
  const stop = useCallback(async (processId: string) => { await stopDesktopRunCommand({ processId, locale }); }, [locale]);
  const clear = useCallback((processId: string) => clearDesktopRunProcessLogs({ processId }), []);
  const openUrl = useCallback((url: string) => openDesktopRunLocalUrl({ url, locale }), [locale]);

  const visibleProcesses = processes.filter((process) => !closedRunTabs.has(runTabId(process.processId)));
  const t = getMessages(locale);
  const tabs = [...describeRunTabs(visibleProcesses, t.run), ...describeHistoryTabs(histories, t.gitHistory)];
  const activeId = (tabs.some((tab) => tab.id === selectedId) ? selectedId : tabs[0]?.id) ?? null;
  const process = visibleProcesses.find((item) => runTabId(item.processId) === activeId);

  return (
    <ToolsWindow locale={locale} theme={theme} liquidGlass={liquidGlass === true}
      tabs={tabs} activeId={activeId} onSelect={selectTab}
      onClose={(id, nextId) => {
        if (id.startsWith('history:')) setHistories((previous) => previous.filter(({ target }) => historyTabId(target.repositoryId) !== id));
        else setClosedRunTabs((previous) => new Set(previous).add(id));
        selectTab(nextId);
      }}>
      <div className="tools-window-pane" hidden={activeId !== null && !process}>
        <RunLogsPanel process={process} loadLogs={loadLogs} subscribeLogs={subscribeDesktopRunLogBatch} onStop={stop} onClear={clear} onOpenUrl={openUrl} />
      </div>
      {histories.map((history) => {
        const id = historyTabId(history.target.repositoryId);
        return (
          <div className="tools-window-pane" key={`${id}:${history.target.worktreeId}`} hidden={activeId !== id}>
            <GitHistoryPanel context={history} active={activeId === id} />
          </div>
        );
      })}
    </ToolsWindow>
  );
}

const root = document.getElementById('run-logs-root');
if (!root) throw new Error('Missing tools window root');
createRoot(root).render(<StrictMode><ToolsWindowApp /></StrictMode>);
