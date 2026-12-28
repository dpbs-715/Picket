import type { Root } from 'react-dom/client';
import { runActionLinkChecks } from './checks/actionLinkChecks';
import { runActivationFetchChecks } from './checks/activationFetchChecks';
import { runNavigationFetchChecks } from './checks/navigationFetchChecks';
import { runChangesEmptyChecks } from './checks/changesEmptyChecks';
import { runCompactModeChecks } from './checks/compactModeChecks';
import { runCoreWorkbenchChecks } from './checks/coreWorkbenchChecks';
import { runCustomActionsChecks } from './checks/customActionsChecks';
import { runFormFocusChecks } from './checks/formFocusChecks';
import { runGlassOverlayChecks } from './checks/glassOverlayChecks';
import { createBrowserCheckHarness } from './checks/harness';
import { runLocalCleanupChecks } from './checks/localCleanupChecks';
import { runLocalKeepChecks } from './checks/localKeepChecks';
import { runLocalGitManagementChecks } from './checks/localGitManagementChecks';
import { runMessageDockTransitionChecks } from './checks/messageDockTransitionChecks';
import { runModeCommandChecks } from './checks/modeCommandChecks';
import { runRemoteBindingChecks } from './checks/remoteBindingChecks';
import { runRepositoryAndWorkflowChecks } from './checks/repositoryAndWorkflowChecks';
import { runRepositoryCloneChecks } from './checks/repositoryCloneChecks';
import { runRepositoryCreationChecks } from './checks/repositoryCreationChecks';
import { runRepositoryMenuChecks } from './checks/repositoryMenuChecks';
import { runRunCommandsChecks } from './checks/runCommandsChecks';
import { runRunCommandGroupChecks } from './checks/runCommandGroupChecks';
import { runGitHistoryEntryChecks } from './checks/gitHistoryEntryChecks';
import { runSettingsUpdaterMotionChecks } from './checks/settingsUpdaterMotionChecks';
import { runSkillsAndSyncChecks } from './checks/skillsAndSyncChecks';
import { runSubmitCleanupChecks } from './checks/submitCleanupChecks';
import { runTrayThemeTransitionsChecks } from './checks/trayThemeTransitionsChecks';
import { runWorktreeReadFeedbackChecks } from './checks/worktreeReadFeedbackChecks';

const checkGroups = [
  runActionLinkChecks,
  runSubmitCleanupChecks,
  runMessageDockTransitionChecks,
  runFormFocusChecks,
  runCoreWorkbenchChecks,
  runChangesEmptyChecks,
  runRepositoryAndWorkflowChecks,
  runModeCommandChecks,
  runWorktreeReadFeedbackChecks,
  runRepositoryCreationChecks,
  runRepositoryCloneChecks,
  runRemoteBindingChecks,
  runRepositoryMenuChecks,
  runLocalGitManagementChecks,
  runActivationFetchChecks,
  runNavigationFetchChecks,
  runLocalKeepChecks,
  runCompactModeChecks,
  runSettingsUpdaterMotionChecks,
  runLocalCleanupChecks,
  runCustomActionsChecks,
  runSkillsAndSyncChecks,
  runTrayThemeTransitionsChecks,
  runGlassOverlayChecks,
  runRunCommandsChecks,
  runRunCommandGroupChecks,
  runGitHistoryEntryChecks,
];

export async function verifyWorkbench(root: Root, onGroupStart: (name: string) => void) {
  const harness = createBrowserCheckHarness(root);
  harness.setInstantMotion(true);
  try {
    for (const check of checkGroups) {
      onGroupStart(check.name);
      await check(harness);
    }

    return {
      environment: 'Chrome headless · development fixtures only (not real Git or live model acceptance)',
      viewport: { width: innerWidth, height: innerHeight },
      checks: harness.checks,
    };
  } finally {
    harness.setInstantMotion(false);
  }
}
