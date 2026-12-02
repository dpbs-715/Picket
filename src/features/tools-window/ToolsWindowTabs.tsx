import { useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import type { RunProcessStatus } from '../../../shared/run-protocol';
import { useI18n } from '../../i18n';
import { Icon, IconButton, type IconName } from '../../ui/controls';

export interface ToolsWindowTab {
  id: string;
  label: string;
  context?: string;
  title: string;
  closeLabel: string;
  marker: { kind: 'status'; status: RunProcessStatus } | { kind: 'icon'; icon: IconName };
}

interface ToolsWindowTabsProps {
  tabs: ToolsWindowTab[];
  activeId: string | null;
  activeTabId: string;
  panelId: string;
  onSelect(id: string): void;
  onClose(id: string, nextId: string | null): void;
}

export function ToolsWindowTabs({ tabs, activeId, activeTabId, panelId, onSelect, onClose }: ToolsWindowTabsProps) {
  const { t } = useI18n();
  const tabListRef = useRef<HTMLDivElement>(null);
  const activeIndex = tabs.findIndex((tab) => tab.id === activeId);

  useLayoutEffect(() => {
    tabListRef.current?.querySelector('.run-logs-tab.is-active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeId, activeIndex, tabs.length]);

  function navigateTabs(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    let nextIndex: number;
    switch (event.key) {
      case 'ArrowLeft': nextIndex = (index - 1 + tabs.length) % tabs.length; break;
      case 'ArrowRight': nextIndex = (index + 1) % tabs.length; break;
      case 'Home': nextIndex = 0; break;
      case 'End': nextIndex = tabs.length - 1; break;
      default: return;
    }
    event.preventDefault();
    tabListRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[nextIndex]?.focus({ preventScroll: true });
    onSelect(tabs[nextIndex].id);
  }

  function closeTab(index: number, closeButton: HTMLButtonElement) {
    const nextIndex = index === activeIndex ? (index + 1 < tabs.length ? index + 1 : index - 1) : activeIndex;
    if (document.activeElement === closeButton) {
      const tabList = tabListRef.current;
      const nextTab = tabList?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[nextIndex];
      (nextTab ?? tabList)?.focus({ preventScroll: true });
    }
    onClose(tabs[index].id, tabs[nextIndex]?.id ?? null);
  }

  return (
    <header className="run-logs-titlebar" data-tauri-drag-region>
      <div ref={tabListRef} className="run-logs-tabs" role={tabs.length > 0 ? 'tablist' : undefined}
        aria-label={tabs.length > 0 ? t.gitHistory.toolsWindow : undefined} tabIndex={-1} data-tauri-drag-region>
        {tabs.length === 0 && <span className="run-logs-window-title" data-tauri-drag-region>{t.run.logsWindowTitle}</span>}
        {tabs.map((tab, index) => {
          const isActive = index === activeIndex;
          return (
            <div key={tab.id} className={`run-logs-tab ${isActive ? 'is-active' : ''}`} role="presentation">
              <button id={isActive ? activeTabId : undefined} type="button" role="tab" aria-selected={isActive}
                aria-controls={isActive ? panelId : undefined} aria-label={tab.title} title={tab.title}
                tabIndex={isActive ? 0 : -1} className="run-logs-tab-select" onClick={() => onSelect(tab.id)}
                onKeyDown={(event) => navigateTabs(event, index)}>
                {tab.marker.kind === 'status' ? <span className={`run-logs-dot is-${tab.marker.status}`} aria-hidden="true" />
                  : <Icon name={tab.marker.icon} className="tools-window-tab-icon" />}
                <span className="truncate">{tab.label}</span>
                {tab.context && <span className="run-logs-tab-context truncate">{tab.context}</span>}
              </button>
              <IconButton icon="close" label={tab.closeLabel} tabIndex={isActive ? 0 : -1}
                className="run-logs-tab-close" onClick={(event) => closeTab(index, event.currentTarget)} />
            </div>
          );
        })}
      </div>
      <div className="run-logs-drag-spacer" data-tauri-drag-region />
    </header>
  );
}
