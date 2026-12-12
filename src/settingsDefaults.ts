import { version as PACKAGE_VERSION } from '../package.json';
import { DEFAULT_GIT_SKILLS, DEFAULT_SKILLS_SOURCE_REPO, SKILLS_PROTOCOL_VERSION, type SkillsStateSnapshot } from '../shared/skills-protocol';
import { PICKET_RELEASES_URL, UPDATE_PROTOCOL_VERSION, type UpdateStateSnapshot } from '../shared/update-protocol';

export function initialBrowserSkillsSnapshot(): SkillsStateSnapshot {
  return {
    protocolVersion: SKILLS_PROTOCOL_VERSION,
    mode: 'bundled',
    sourceRepo: DEFAULT_SKILLS_SOURCE_REPO,
    defaultSourceRepo: DEFAULT_SKILLS_SOURCE_REPO,
    skills: DEFAULT_GIT_SKILLS.map((name) => ({
      name, description: '', enabled: true, builtIn: true, source: 'bundled',
      fileCount: name === 'submit' ? 6 : name === 'review-pr' ? 2 : 1,
      referenceCount: name === 'submit' ? 5 : name === 'review-pr' ? 1 : 0,
    })),
  };
}

export function initialBrowserUpdateSnapshot(currentVersion = PACKAGE_VERSION): UpdateStateSnapshot {
  return {
    protocolVersion: UPDATE_PROTOCOL_VERSION,
    currentVersion,
    phase: 'idle',
    releasePageUrl: PICKET_RELEASES_URL,
    installBlocker: 'devBuild',
    canInstall: false,
  };
}
