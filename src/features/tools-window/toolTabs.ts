import type { GitHistoryContext } from '../../../shared/git-history-protocol';
import type { RunProcessSnapshot } from '../../../shared/run-protocol';
import type { Messages } from '../../i18n';
import type { ToolsWindowTab } from './ToolsWindowTabs';

export const runTabId = (processId: string) => `run:${processId}`;
export const historyTabId = (repositoryId: string) => `history:${repositoryId}`;

export function describeRunTabs(processes: RunProcessSnapshot[], t: Messages['run']): ToolsWindowTab[] {
  const byLabel = new Map<string, RunProcessSnapshot[]>();
  for (const process of processes) {
    const matches = byLabel.get(process.label);
    if (matches) matches.push(process);
    else byLabel.set(process.label, [process]);
  }
  return processes.map((process) => {
    const matches = byLabel.get(process.label) ?? [];
    const sameRepositoryName = matches.some((other) => other !== process && other.repositoryName === process.repositoryName);
    const location = sameRepositoryName ? `${process.repositoryName} / ${process.worktreeLabel}` : process.repositoryName;
    return {
      id: runTabId(process.processId), label: process.label,
      context: matches.length > 1 ? (sameRepositoryName ? process.worktreeLabel : process.repositoryName) : undefined,
      title: `${process.label} · ${location}`,
      closeLabel: t.logsCloseTab(process.label, location),
      marker: { kind: 'status', status: process.status },
    };
  });
}

export function describeHistoryTabs(histories: GitHistoryContext[], t: Messages['gitHistory']): ToolsWindowTab[] {
  return histories.map(({ repositoryName, target }) => ({
    id: historyTabId(target.repositoryId), label: t.title,
    context: histories.length > 1 ? repositoryName : undefined,
    title: `${t.title} · ${repositoryName}`,
    closeLabel: t.closeTab(repositoryName),
    marker: { kind: 'icon', icon: 'commit' },
  }));
}
