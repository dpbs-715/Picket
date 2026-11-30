import { useRef } from 'react';
import type { RunProcessSnapshot } from '../../../shared/run-protocol';
import { useI18n } from '../../i18n';
import { IconButton } from '../../ui/controls';

interface RunLogsTabsProps {
  processes: RunProcessSnapshot[];
  activeProcessId: string | null;
  onSelect(processId: string): void;
  onClose(processId: string, nextSelectedProcessId: string | null): void;
}

export function RunLogsTabs({ processes, activeProcessId, onSelect, onClose }: RunLogsTabsProps) {
  const { t } = useI18n();
  const tabListRef = useRef<HTMLDivElement>(null);
  const activeIndex = processes.findIndex(({ processId }) => processId === activeProcessId);

  function closeTab(index: number, closeButton: HTMLButtonElement) {
    let nextIndex = activeIndex;
    if (index === activeIndex) {
      nextIndex = index + 1 < processes.length ? index + 1 : index - 1;
    }
    if (document.activeElement === closeButton) {
      const tabList = tabListRef.current;
      const nextTab = tabList?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[nextIndex];
      (nextTab ?? tabList)?.focus();
    }
    onClose(processes[index].processId, processes[nextIndex]?.processId ?? null);
  }

  return (
    <header className="run-logs-titlebar" data-tauri-drag-region>
      <div
        ref={tabListRef}
        className="run-logs-tabs"
        role="tablist"
        aria-label={t.run.logsWindowTitle}
        tabIndex={-1}
        data-tauri-drag-region
      >
        {processes.map((process, index) => (
          <div
            key={process.processId}
            className={`run-logs-tab ${index === activeIndex ? 'is-active' : ''}`}
            role="presentation"
          >
            <button
              type="button"
              role="tab"
              aria-selected={index === activeIndex}
              className="run-logs-tab-select"
              title={`${process.repositoryName} · ${process.label}`}
              onClick={() => onSelect(process.processId)}
            >
              <span className={`run-logs-dot is-${process.status}`} aria-hidden="true" />
              <span className="truncate">{process.label}</span>
              <span className="run-logs-tab-repo truncate">{process.repositoryName}</span>
            </button>
            <IconButton
              icon="close"
              label={t.run.logsCloseTab(process.label, process.repositoryName)}
              className="run-logs-tab-close"
              onClick={(event) => closeTab(index, event.currentTarget)}
            />
          </div>
        ))}
      </div>
      <div className="run-logs-drag-spacer" data-tauri-drag-region />
    </header>
  );
}
