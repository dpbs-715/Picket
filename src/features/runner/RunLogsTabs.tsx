import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import type { RunProcessSnapshot } from '../../../shared/run-protocol';
import { useI18n } from '../../i18n';
import { IconButton } from '../../ui/controls';

interface RunLogsTabsProps {
  processes: RunProcessSnapshot[];
  activeProcessId: string | null;
  activeTabId: string;
  panelId: string;
  onSelect(processId: string): void;
  onClose(processId: string, nextSelectedProcessId: string | null): void;
}

export function RunLogsTabs({ processes, activeProcessId, activeTabId, panelId, onSelect, onClose }: RunLogsTabsProps) {
  const { t } = useI18n();
  const tabListRef = useRef<HTMLDivElement>(null);
  const activeIndex = processes.findIndex(({ processId }) => processId === activeProcessId);
  const tabsByLabel = new Map<string, RunProcessSnapshot[]>();
  for (const process of processes) {
    const matches = tabsByLabel.get(process.label);
    if (matches) matches.push(process);
    else tabsByLabel.set(process.label, [process]);
  }

  useLayoutEffect(() => {
    tabListRef.current?.querySelector('.run-logs-tab.is-active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeProcessId, activeIndex, processes.length]);

  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const count = processes.length;
    let nextIndex: number;
    switch (event.key) {
      case 'ArrowLeft': nextIndex = (index - 1 + count) % count; break;
      case 'ArrowRight': nextIndex = (index + 1) % count; break;
      case 'Home': nextIndex = 0; break;
      case 'End': nextIndex = count - 1; break;
      default: return;
    }
    event.preventDefault();
    tabListRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[nextIndex]?.focus({ preventScroll: true });
    onSelect(processes[nextIndex].processId);
  }

  function closeTab(index: number, closeButton: HTMLButtonElement) {
    let nextIndex = activeIndex;
    if (index === activeIndex) {
      nextIndex = index + 1 < processes.length ? index + 1 : index - 1;
    }
    if (document.activeElement === closeButton) {
      const tabList = tabListRef.current;
      const nextTab = tabList?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[nextIndex];
      (nextTab ?? tabList)?.focus({ preventScroll: true });
    }
    onClose(processes[index].processId, processes[nextIndex]?.processId ?? null);
  }

  return (
    <header className="run-logs-titlebar" data-tauri-drag-region>
      <div
        ref={tabListRef}
        className="run-logs-tabs"
        role={processes.length > 0 ? 'tablist' : undefined}
        aria-label={processes.length > 0 ? t.run.logsWindowTitle : undefined}
        tabIndex={-1}
        data-tauri-drag-region
      >
        {processes.length === 0 && <span className="run-logs-window-title" data-tauri-drag-region>{t.run.logsWindowTitle}</span>}
        {processes.map((process, index) => {
          const isActive = index === activeIndex;
          const matches = tabsByLabel.get(process.label) ?? [];
          const sameRepositoryName = matches.some((other) => other !== process && other.repositoryName === process.repositoryName);
          const context = sameRepositoryName ? process.worktreeLabel : process.repositoryName;
          const location = sameRepositoryName ? `${process.repositoryName} / ${process.worktreeLabel}` : process.repositoryName;
          const title = `${process.label} · ${location}`;
          return (
            <div key={process.processId} className={`run-logs-tab ${isActive ? 'is-active' : ''}`} role="presentation">
              <button
                id={isActive ? activeTabId : undefined}
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-controls={isActive ? panelId : undefined}
                aria-label={title}
                tabIndex={isActive ? 0 : -1}
                className="run-logs-tab-select"
                title={title}
                onClick={() => onSelect(process.processId)}
                onKeyDown={(event) => navigateTabs(event, index)}
              >
                <span className={`run-logs-dot is-${process.status}`} aria-hidden="true" />
                <span className="truncate">{process.label}</span>
                {matches.length > 1 && <span className="run-logs-tab-context truncate">{context}</span>}
              </button>
              <IconButton
                icon="close"
                label={t.run.logsCloseTab(process.label, location)}
                tabIndex={isActive ? 0 : -1}
                className="run-logs-tab-close"
                onClick={(event) => closeTab(index, event.currentTarget)}
              />
            </div>
          );
        })}
      </div>
      <div className="run-logs-drag-spacer" data-tauri-drag-region />
    </header>
  );
}
