import { createRoot } from 'react-dom/client';
import { Workbench } from '../Workbench';
import { fixture, scenarios } from './fixtures';
import type { Scenario } from './fixtures';

// This is a separate Vite development entry, never imported by src/main.tsx.
const parameters = new URLSearchParams(window.location.search);
const scenario = parameters.get('scenario');
const rootElement = document.getElementById('root')!;
const root = createRoot(rootElement);
if (parameters.has('verify')) {
  const showResult = (status: 'passed' | 'failed', text: string) => {
    const output = document.createElement('pre');
    output.dataset.workbenchResult = status;
    output.textContent = text;
    document.body.append(output);
  };
  void import('./browser-checks')
    .then(({ verifyWorkbench }) => verifyWorkbench(root, (name) => { rootElement.dataset.workbenchCheck = name; }))
    .then((report) => showResult('passed', JSON.stringify(report)))
    .catch((error: unknown) => showResult('failed', error instanceof Error ? (error.stack ?? error.message) : String(error)));
} else if (scenario === 'foundation') {
  void import('../../foundation/Foundation').then(({ Foundation }) => root.render(<Foundation />));
} else if (scenario === 'splash') {
  void import('./SplashPreview').then(({ SplashPreview }) => root.render(<SplashPreview />));
} else if (scenario === 'worktree-feedback') {
  void import('./WorktreeFeedbackPreview').then(({ WorktreeFeedbackPreview }) => root.render(
    <WorktreeFeedbackPreview missingGit={parameters.get('issue') === 'not-initialized'} light={parameters.has('light')} />,
  ));
} else {
  const selected: Scenario = scenarios.includes(scenario as Scenario) ? scenario as Scenario : 'question';
  const initial = fixture(selected);
  if (parameters.has('liquid-glass')) initial.liquidGlass = true;
  if (parameters.get('compact') === '1') {
    initial.windowPrefs = { ...initial.windowPrefs, pinned: true, compactMode: true };
  }
  root.render(<Workbench initialState={initial} />);
}
