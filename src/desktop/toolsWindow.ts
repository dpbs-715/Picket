import { isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { decodeToolsWindowSelection, type ToolsWindowSelection } from '../../shared/git-history-protocol';
import { invokeDesktop } from './errors';

const TOOLS_WINDOW_LABEL = 'run-logs';
const TOOLS_WINDOW_SELECT_EVENT = 'picket:tools-window-select';

export function subscribeToolsWindowSelection(receive: (selection: ToolsWindowSelection) => void): () => void {
  if (!isTauri()) return () => {};
  let disposed = false;
  let sawLiveSelection = false;
  let unlisten: (() => void) | undefined;
  const accept = (payload: unknown) => {
    try { receive(decodeToolsWindowSelection(payload)); } catch { /* Ignore stale or incompatible events. */ }
  };
  void listen<unknown>(TOOLS_WINDOW_SELECT_EVENT, (event) => {
    if (disposed) return;
    sawLiveSelection = true;
    accept(event.payload);
  }, { target: TOOLS_WINDOW_LABEL }).then(async (stop) => {
    if (disposed) { stop(); return; }
    unlisten = stop;
    // Subscribe before asking for the cold-open target, so a later open always wins.
    const initial = await invokeDesktop<unknown>('get_tools_window_selection');
    if (!disposed && !sawLiveSelection && initial !== null) accept(initial);
  }).catch(() => {});
  return () => { disposed = true; unlisten?.(); };
}
