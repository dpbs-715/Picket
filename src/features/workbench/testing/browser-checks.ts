import type { Root } from 'react-dom/client';
import { runActionLinkChecks } from './checks/actionLinkChecks';
import { runCompactModeChecks } from './checks/compactModeChecks';
import { runCoreWorkbenchChecks } from './checks/coreWorkbenchChecks';
import { runCustomActionsChecks } from './checks/customActionsChecks';
import { runGlassOverlayChecks } from './checks/glassOverlayChecks';
import { createBrowserCheckHarness } from './checks/harness';
import { runLocalKeepChecks } from './checks/localKeepChecks';
import { runMessageDockTransitionChecks } from './checks/messageDockTransitionChecks';
import { runRepositoryAndWorkflowChecks } from './checks/repositoryAndWorkflowChecks';
import { runRepositoryMenuChecks } from './checks/repositoryMenuChecks';
import { runRunCommandsChecks } from './checks/runCommandsChecks';
import { runRunCommandGroupChecks } from './checks/runCommandGroupChecks';
import { runGitHistoryEntryChecks } from './checks/gitHistoryEntryChecks';
import { runSettingsUpdaterMotionChecks } from './checks/settingsUpdaterMotionChecks';
import { runSkillsAndSyncChecks } from './checks/skillsAndSyncChecks';
import { runSubmitCleanupChecks } from './checks/submitCleanupChecks';
import { runTrayThemeTransitionsChecks } from './checks/trayThemeTransitionsChecks';

export async function verifyWorkbench(root: Root) {
  const harness = createBrowserCheckHarness(root);
  harness.setInstantMotion(true);
  try {
    await runActionLinkChecks(harness);
    await runSubmitCleanupChecks(harness);
    await runMessageDockTransitionChecks(harness);
    await runCoreWorkbenchChecks(harness);
    await runRepositoryAndWorkflowChecks(harness);
    await runRepositoryMenuChecks(harness);
    await runLocalKeepChecks(harness);
    await runCompactModeChecks(harness);
    await runSettingsUpdaterMotionChecks(harness);
    await runCustomActionsChecks(harness);
    await runSkillsAndSyncChecks(harness);
    await runTrayThemeTransitionsChecks(harness);
    await runGlassOverlayChecks(harness);
    await runRunCommandsChecks(harness);
    await runRunCommandGroupChecks(harness);
    await runGitHistoryEntryChecks(harness);

    return {
      environment: 'Chrome headless · development fixtures only (not real Git or live model acceptance)',
      viewport: { width: innerWidth, height: innerHeight },
      checks: harness.checks,
    };
  } finally {
    harness.setInstantMotion(false);
  }
}
