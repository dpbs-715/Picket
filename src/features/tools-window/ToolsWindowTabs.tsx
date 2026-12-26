import { useLayoutEffect, useRef } from 'react';
import type { RunProcessStatus } from '../../../shared/run-protocol';
import { useI18n } from '../../i18n';
import { Icon, IconButton, type IconName } from '../../ui/controls';
import { TabsIndicator, TabsList, TabsTrigger } from '../../ui/shadcn/tabs';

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
  onClose(id: string, nextId: string | null): void;
}

export function ToolsWindowTabs({ tabs, activeId, onClose }: ToolsWindowTabsProps) {
  const { t } = useI18n();
  const tabListRef = useRef<HTMLDivElement>(null);
  const activeIndex = tabs.findIndex((tab) => tab.id === activeId);

  useLayoutEffect(() => {
    tabListRef.current?.querySelector('.run-logs-tab.is-active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeId, activeIndex, tabs.length]);

  useLayoutEffect(() => {
    const list = tabListRef.current;
    if (!list) return;

    const updateOverflow = () => {
      list.toggleAttribute('data-overflow-left', list.scrollLeft > 1);
      list.toggleAttribute('data-overflow-right', list.scrollLeft + list.clientWidth < list.scrollWidth - 1);
    };
    const scrollTabs = (event: WheelEvent) => {
      if (event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)
        || list.scrollWidth <= list.clientWidth) return;
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? list.clientHeight
        : event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? list.clientWidth : 1;
      event.preventDefault();
      list.scrollLeft += event.deltaY * unit;
    };
    updateOverflow();
    const observer = new ResizeObserver(updateOverflow);
    observer.observe(list);
    for (const tab of list.querySelectorAll('.run-logs-tab')) observer.observe(tab);
    list.addEventListener('scroll', updateOverflow);
    list.addEventListener('wheel', scrollTabs, { passive: false });
    return () => {
      observer.disconnect();
      list.removeEventListener('scroll', updateOverflow);
      list.removeEventListener('wheel', scrollTabs);
    };
  }, [tabs.length]);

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
      {tabs.length === 0 ? (
        <div className="run-logs-tabs" data-tauri-drag-region>
          <span className="run-logs-window-title" data-tauri-drag-region>{t.run.logsWindowTitle}</span>
        </div>
      ) : (
        <TabsList ref={tabListRef} className="run-logs-tabs" activateOnFocus aria-label={t.gitHistory.toolsWindow}
          tabIndex={-1} data-tauri-drag-region>
          {/* On open/close, snap to the new strip instead of chasing a removed tab. */}
          <TabsIndicator key={tabs.length} value={activeId} target=".run-logs-tab.is-active" />
          {tabs.map((tab, index) => {
            const isActive = index === activeIndex;
            return (
              <div key={tab.id} className={`run-logs-tab ${isActive ? 'is-active' : ''}`} role="presentation">
                <TabsTrigger value={tab.id} aria-label={tab.title} title={tab.title} className="run-logs-tab-select">
                  {tab.marker.kind === 'status' ? <span className={`run-logs-dot is-${tab.marker.status}`} aria-hidden="true" />
                    : <Icon name={tab.marker.icon} className="tools-window-tab-icon" />}
                  <span className="truncate">{tab.label}</span>
                  {tab.context && <span className="run-logs-tab-context truncate">{tab.context}</span>}
                </TabsTrigger>
                <IconButton icon="close" label={tab.closeLabel} tabIndex={isActive ? 0 : -1}
                  className="run-logs-tab-close" onClick={(event) => closeTab(index, event.currentTarget)} />
              </div>
            );
          })}
        </TabsList>
      )}
      <div className="run-logs-drag-spacer" data-tauri-drag-region />
    </header>
  );
}
