import {
  applyAppPageNavEvent,
  createInitialAppPageNavMemory,
  enabledAppPageNavOperations,
  isFsmOpEnabled,
  type AppPageNavEvent,
  type AppPageNavMemory,
  type AppPageNavOp,
  type AppPageNavState,
} from '@zterm/shared';
import type { Host } from './types';

export type HostDraft = Partial<Omit<Host, 'id' | 'createdAt'>>;

export type AppPageState =
  | { kind: 'connections' }
  | { kind: 'connection-properties'; hostId?: string; draft?: HostDraft }
  | { kind: 'settings' }
  | { kind: 'terminal' }
  | { kind: 'stream'; streamSessionId?: string };

export const openConnectionsPage = (): AppPageState => ({ kind: 'connections' });

export const openConnectionPropertiesPage = (options?: { hostId?: string; draft?: HostDraft }): AppPageState => ({
  kind: 'connection-properties',
  hostId: options?.hostId,
  draft: options?.draft,
});

export const openSettingsPage = (): AppPageState => ({
  kind: 'settings',
});

export const openTerminalPage = (): AppPageState => ({
  kind: 'terminal',
});

export const openStreamPage = (streamSessionId?: string): AppPageState => ({
  kind: 'stream',
  ...(streamSessionId ? { streamSessionId } : {}),
});

const PAGE_KIND_TO_FSM_STATE: Readonly<Record<AppPageState['kind'], AppPageNavState>> = {
  connections: 'CONNECTIONS',
  'connection-properties': 'CONNECTION_PROPERTIES',
  settings: 'SETTINGS',
  terminal: 'TERMINAL',
  stream: 'STREAM',
};

export function toAppPageNavState(pageState: AppPageState): AppPageNavState {
  return PAGE_KIND_TO_FSM_STATE[pageState.kind];
}

export function deriveAppPageNavMemory(
  pageState: AppPageState,
  activeTuiSessionId: string | null = null,
  nowMs = 0,
): AppPageNavMemory {
  const base = createInitialAppPageNavMemory(nowMs);
  const seed = activeTuiSessionId
    ? applyAppPageNavEvent(base, { type: 'OPEN_TUI_SESSION', sessionId: activeTuiSessionId }, nowMs).memory
    : base;
  switch (pageState.kind) {
    case 'connections':
      return seed.state === 'CONNECTIONS'
        ? seed
        : applyAppPageNavEvent(seed, { type: 'BACK_TO_HOME' }, nowMs).memory;
    case 'terminal':
      return seed.state === 'TERMINAL'
        ? seed
        : applyAppPageNavEvent(base, { type: 'OPEN_TUI_SESSION', sessionId: activeTuiSessionId || 'tui-shell' }, nowMs).memory;
    case 'stream':
      return applyAppPageNavEvent(
        seed,
        { type: 'OPEN_STREAM', streamSessionId: pageState.streamSessionId || 'stream-shell' },
        nowMs,
      ).memory;
    case 'settings':
      return applyAppPageNavEvent(seed, { type: 'OPEN_SETTINGS' }, nowMs).memory;
    case 'connection-properties': {
      const home = seed.state === 'CONNECTIONS'
        ? seed
        : applyAppPageNavEvent(seed, { type: 'BACK_TO_HOME' }, nowMs).memory;
      return applyAppPageNavEvent(home, { type: 'OPEN_HOST_PROPS', hostId: pageState.hostId ?? null }, nowMs).memory;
    }
  }
}

export function transitionAppPageState(
  currentPageState: AppPageState,
  currentMemory: AppPageNavMemory,
  event: AppPageNavEvent,
  options?: { draft?: HostDraft; nowMs?: number },
): { pageState: AppPageState; memory: AppPageNavMemory; refusedReason?: string } {
  const syncedMemory = currentMemory.state === toAppPageNavState(currentPageState)
    ? currentMemory
    : deriveAppPageNavMemory(currentPageState, currentMemory.activeTuiSessionId, options?.nowMs ?? 0);
  const { memory, refusedReason } = applyAppPageNavEvent(syncedMemory, event, options?.nowMs ?? Date.now());
  if (refusedReason) {
    return { pageState: currentPageState, memory, refusedReason };
  }
  switch (memory.state) {
    case 'CONNECTIONS':
      return { pageState: openConnectionsPage(), memory };
    case 'TERMINAL':
      return { pageState: openTerminalPage(), memory };
    case 'STREAM':
      return { pageState: openStreamPage(memory.activeStreamSessionId ?? undefined), memory };
    case 'SETTINGS':
      return { pageState: openSettingsPage(), memory };
    case 'CONNECTION_PROPERTIES':
      return {
        pageState: openConnectionPropertiesPage({
          hostId: memory.editingHostId ?? undefined,
          draft: options?.draft,
        }),
        memory,
      };
  }
}

export function isAppPageNavOpEnabled(pageState: AppPageState, op: AppPageNavOp): boolean {
  const memory = deriveAppPageNavMemory(pageState);
  return isFsmOpEnabled(enabledAppPageNavOperations(memory), op);
}

export const resolvePersistedPageStateTruth = (pageState: AppPageState): AppPageState => {
  if (pageState.kind === 'stream') {
    return openConnectionsPage();
  }
  if (pageState.kind !== 'terminal') {
    return pageState;
  }
  return openTerminalPage();
};
