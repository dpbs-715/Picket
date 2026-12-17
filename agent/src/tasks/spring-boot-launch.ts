import type { PiDiscoveredRunCommand } from '../../../shared/pi-protocol';

const BUILD_TOOL = /^(?:env\s+)?(?:[A-Za-z_]\w*=\S+\s+)*(?:[\w./-]+\/)?(?:mvnw?|gradlew?)\s/;
const BOOT_TASK = /\s(?:spring-boot:run|(?:[\w.:-]*:)?bootRun)(?=\s|$)/;
const PROFILE_SETTING = /(?:-Dspring-boot\.run\.profiles|(?:-D|--)spring\.profiles\.active|SPRING_PROFILES_ACTIVE)=/;
const ARGUMENT_WRAPPER = /^(?:--args|-Dspring-boot\.run\.(?:arguments|jvmArguments))=/;

/** Only adjust model proposals, never saved commands or edits made in the scan preview. */
export function normalizeSpringBootLaunch(item: PiDiscoveredRunCommand): PiDiscoveredRunCommand | null {
  const { command, cwd } = item;
  if (!BUILD_TOOL.test(command) || !BOOT_TASK.test(command) || !PROFILE_SETTING.test(command)) return item;

  // Remove only complete, literal arguments. Don't reconstruct shell expressions or
  // partially edit a quoted argument that may carry other application settings.
  if (/[\r\n;&|<>`$()\\#]/.test(command)) return null;
  const kept: string[] = [];
  for (const word of command.split(/[ \t]+/)) {
    if (!/^[^'"]*(?:'[^']*'|"[^"]*")?$/.test(word)) return null;
    if (!PROFILE_SETTING.test(word)) {
      kept.push(word);
      continue;
    }
    const argument = word.replace(/['"]/g, '').replace(ARGUMENT_WRAPPER, '');
    const setting = PROFILE_SETTING.exec(argument);
    if (!setting || setting.index !== 0 || !/^[\w.,+-]+$/.test(argument.slice(setting[0].length))) return null;
    if (kept.at(-1) === '--args') kept.pop();
  }

  // Keep the service name from "Orders (dev)" or "Orders (local:9503)".
  // Otherwise use the build target instead of repeating an unverified profile.
  const launch = kept.join(' ');
  const name = /^(.+?)[(（][\w.,+-]+(?::\d+)?[)）]$/.exec(item.label)?.[1].trim();
  const project = /\s(?:-pl|--projects)[ =](\S+)|\s(\S+):bootRun\b/.exec(launch);
  const target = project?.[1] ?? project?.[2] ?? cwd;
  const label = name || target?.replace(/['"]/g, '').split(/[/:]/).at(-1) || 'Spring Boot';
  return { ...item, command: launch, label, description: '' };
}
