import { isRunProcessTarget } from './run-process-protocol';
import type {
  TrayMainWindowAction,
  TrayRepositorySummary,
  TrayRunningServiceSummary,
  TraySessionStatus,
  TrayStateSnapshot,
  TrayUiContextUpdate,
} from './generated';

export type {
  TrayMainWindowAction,
  TrayRepositorySummary,
  TrayRunningServiceSummary,
  TraySessionStatus,
  TrayStateSnapshot,
  TrayUiContextUpdate,
};

export function hasValidRunTargets(snapshot: TrayStateSnapshot): boolean {
  return snapshot != null && (snapshot.runningServices === undefined
    || (Array.isArray(snapshot.runningServices) && snapshot.runningServices.every(isRunProcessTarget)));
}

export const TRAY_STATE_EVENT = 'picket:tray-state';
export const TRAY_SNAPSHOTS_SYNCED_EVENT = 'picket:tray-snapshots-synced';
export const TRAY_MAIN_ACTION_EVENT = 'picket:tray-main-action';
export const TRAY_POPOVER_SHOWN_EVENT = 'picket:tray-popover-shown';
