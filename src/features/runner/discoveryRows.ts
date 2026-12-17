import {
  RUN_COMMAND_LIMITS,
  normalizeRunIcon,
  sanitizeRunCommandConfig,
  type DiscoveredRunCommand,
  type RunCommandConfig,
} from '../../../shared/run-protocol';

export interface CandidateRow extends Omit<DiscoveredRunCommand, 'springProfiles'> {
  key: string;
  serviceKey: string;
  profile?: string;
  selected: boolean;
  alreadyAdded: boolean;
}

export interface DiscoveryService {
  key: string;
  group?: string;
  choices: CandidateRow[];
}

function commandKey(item: { cwd?: string; command: string }) {
  return `${item.cwd ?? '.'}::${item.command.trim()}`;
}

function withSuffix(label: string, suffix: string) {
  return `${label.slice(0, Math.max(1, RUN_COMMAND_LIMITS.maxLabelChars - suffix.length))}${suffix}`
    .slice(0, RUN_COMMAND_LIMITS.maxLabelChars);
}

// Keep only the inventory in the cache. Selection, edits and duplicate detection
// belong to the current preview, including when a previously added command was deleted.
export function discoveryRows(items: DiscoveredRunCommand[], existing: RunCommandConfig[]): CandidateRow[] {
  const saved = new Set(existing.map(commandKey));
  const seen = new Set<string>();
  const rows: CandidateRow[] = [];
  for (const { springProfiles, ...item } of items) {
    const serviceKey = commandKey(item);
    if (seen.has(serviceKey)) continue;
    for (const option of [{ profile: '', command: item.command }, ...(springProfiles ?? [])]) {
      const key = commandKey({ cwd: item.cwd, command: option.command });
      if (seen.has(key)) continue;
      seen.add(key);
      const alreadyAdded = saved.has(key);
      rows.push({
        ...item, serviceKey, key, alreadyAdded,
        icon: normalizeRunIcon(item.icon),
        command: option.command,
        label: option.profile ? withSuffix(item.label, ` (${option.profile})`) : item.label,
        profile: option.profile || undefined,
        selected: !option.profile && !alreadyAdded,
      });
    }
  }
  return rows;
}

export function discoveryServices(rows: CandidateRow[]): DiscoveryService[] {
  const services = new Map<string, DiscoveryService>();
  for (const row of rows) {
    let service = services.get(row.serviceKey);
    if (!service) {
      service = { key: row.serviceKey, group: row.group, choices: [] };
      services.set(row.serviceKey, service);
    }
    service.choices.push(row);
  }
  return [...services.values()];
}

export function serviceSelected(service: DiscoveryService) {
  return service.choices.some((choice) => choice.selected);
}

// A bulk selection may enable project defaults but must never opt into a
// specific environment. Preserve an explicit selection on a partially selected group.
export function serviceSelectable(service: DiscoveryService) {
  return !service.choices[0].alreadyAdded || serviceSelected(service);
}

export function toggleServices(rows: CandidateRow[], services: DiscoveryService[]): CandidateRow[] {
  const selectable = services.filter(serviceSelectable);
  const clear = selectable.every(serviceSelected);
  const keys = new Set(selectable.filter((s) => clear || !serviceSelected(s)).map((s) => s.key));
  return rows.map((row) => {
    if (!keys.has(row.serviceKey) || row.alreadyAdded) return row;
    return { ...row, selected: !clear && !row.profile };
  });
}

export function commandsToAdd(selected: CandidateRow[], existing: RunCommandConfig[]): RunCommandConfig[] {
  const seenKeys = new Set(existing.map(commandKey));
  const seenLabels = new Set(existing.map((c) => c.label.trim().toLowerCase()));
  const chosen: RunCommandConfig[] = [];
  for (const row of selected) {
    const baseLabel = row.label.replace(/\0/g, '').trim();
    const command = row.command.replace(/\0/g, '').trim();
    if (!baseLabel || !command) continue;
    let label = baseLabel.slice(0, RUN_COMMAND_LIMITS.maxLabelChars);
    for (let suffix = 2; seenLabels.has(label.toLowerCase()); suffix += 1) {
      label = withSuffix(baseLabel, ` (${suffix})`);
    }
    const sanitized = sanitizeRunCommandConfig({
      id: `run-${crypto.randomUUID().slice(0, 12)}`, label, command,
      cwd: row.cwd, group: row.group, icon: row.icon,
    });
    const key = commandKey(sanitized);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    seenLabels.add(label.toLowerCase());
    chosen.push(sanitized);
  }
  return chosen;
}
