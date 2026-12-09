import {
  enabledAppPageNavOperations,
  isFsmOpEnabled,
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

export function isAppPageNavOpEnabled(pageState: AppPageState, op: AppPageNavOp): boolean {
  const memory: AppPageNavMemory = {
    state: toAppPageNavState(pageState),
    activeTuiSessionId: null,
    activeStreamSessionId: pageState.kind === 'stream' ? (pageState.streamSessionId ?? null) : null,
    editingHostId: pageState.kind === 'connection-properties' ? (pageState.hostId ?? null) : null,
    previousState: 'CONNECTIONS',
    enteredStateAtMs: 0,
  };
  return isFsmOpEnabled(enabledAppPageNavOperations(memory), op);
}

// Persisted ACTIVE_PAGE may only express the current page kind
// (2026-04-28 terminal transport/session lifecycle truth). Restore eligibility
// is decided by the read guard in useAppPageState, not by rewriting the live
// kind here; that keeps the empty TerminalPage state durable.
export const resolvePersistedPageStateTruth = (pageState: AppPageState): AppPageState => {
  if (pageState.kind === 'stream') {
    return openConnectionsPage();
  }
  if (pageState.kind !== 'terminal') {
    return pageState;
  }
  return openTerminalPage();
};
