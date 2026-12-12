import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { getMessages } from '../../i18n';
import { describeHistoryTabs, describeRunTabs, historyTabId } from './toolTabs';
import { ToolsWindow } from './ToolsWindow';

it('keeps the original native drag regions when Git Log and run tabs share the window', () => {
  const t = getMessages('en');
  const runTabs = describeRunTabs([{
    processId: 'dev', generation: 1, revision: 1, repositoryId: 'repo', repositoryName: 'Picket', worktreeId: 'main',
    worktreeLabel: 'Picket', commandId: 'dev', label: 'Desktop Dev', command: 'pnpm dev', cwd: '.',
    status: 'running', startedAtMs: 1, detectedUrls: [], logLineCount: 0,
  }], t.run);
  const historyTabs = describeHistoryTabs([{
    repositoryName: 'Picket', worktreeLabel: 'Picket', editor: 'idea',
    target: { repositoryId: 'repo', worktreeId: 'main', sessionId: 'session', scopeVersion: 'v1' },
  }], t.gitHistory);
  const html = renderToStaticMarkup(
    createElement(ToolsWindow, {
      locale: 'en', theme: 'dark', tabs: [...runTabs, ...historyTabs], activeId: historyTabId('repo'),
      onSelect: () => {}, onClose: () => {}, children: createElement('p', null, 'Git History'),
    }),
  );
  expect(html).toMatch(/class="run-logs-titlebar" data-tauri-drag-region="true"/);
  expect(html).toMatch(/<div(?=[^>]*class="run-logs-tabs")(?=[^>]*data-tauri-drag-region="true")[^>]*>/);
  expect(html).toMatch(/class="run-logs-drag-spacer" data-tauri-drag-region="true"/);
  expect(html).toMatch(/<button[^>]*aria-label="Close log tab for Desktop Dev in Picket"/);
  expect(html).toMatch(/<button[^>]*aria-label="Close Git Log for Picket"/);
  expect(html).not.toMatch(/<button[^>]*data-tauri-drag-region/);
});
