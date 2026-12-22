// @policy-table
import { createStorageSchemaTable } from '@zterm/shared';
import { STORAGE_KEYS } from './types';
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
  | { kind: 'connections'; entryMode?: 'stream' }
  | { kind: 'connection-properties'; hostId?: string; draft?: HostDraft }
  | { kind: 'settings'; entryMode?: 'stream' }
  | { kind: 'terminal' }
  | { kind: 'stream'; streamSessionId?: string };

export const openConnectionsPage = (entryMode?: 'stream'): AppPageState => (
  entryMode === 'stream' ? { kind: 'connections', entryMode } : { kind: 'connections' }
);

export const openConnectionPropertiesPage = (options?: { hostId?: string; draft?: HostDraft }): AppPageState => ({
  kind: 'connection-properties',
  hostId: options?.hostId,
  draft: options?.draft,
});

export const openSettingsPage = (): AppPageState => ({ kind: 'settings' });
export const openTerminalPage = (): AppPageState => ({ kind: 'terminal' });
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

interface PageNavDeriveContext {
  readonly base: AppPageNavMemory;
  readonly seed: AppPageNavMemory;
  readonly activeTuiSessionId: string | null;
  readonly nowMs: number;
}

const PAGE_KIND_TO_NAV_MEMORY_TABLE: {
  readonly [K in AppPageState['kind']]: (
    pageState: Extract<AppPageState, { kind: K }>,
    ctx: PageNavDeriveContext,
  ) => AppPageNavMemory;
} = {
  connections: (_pageState, { seed, nowMs }) => (
    seed.state === 'CONNECTIONS'
      ? seed
      : applyAppPageNavEvent(seed, { type: 'BACK_TO_HOME' }, nowMs).memory
  ),
  terminal: (_pageState, { base, seed, activeTuiSessionId, nowMs }) => (
    seed.state === 'TERMINAL'
      ? seed
      : applyAppPageNavEvent(base, { type: 'OPEN_TUI_SESSION', sessionId: activeTuiSessionId || 'tui-shell' }, nowMs).memory
  ),
  stream: (pageState, { seed, nowMs }) => (
    applyAppPageNavEvent(
      seed,
      { type: 'OPEN_STREAM', streamSessionId: pageState.streamSessionId || 'stream-shell' },
      nowMs,
    ).memory
  ),
  settings: (_pageState, { seed, nowMs }) => (
    applyAppPageNavEvent(seed, { type: 'OPEN_SETTINGS' }, nowMs).memory
  ),
  'connection-properties': (pageState, { seed, nowMs }) => {
    const home = seed.state === 'CONNECTIONS'
      ? seed
      : applyAppPageNavEvent(seed, { type: 'BACK_TO_HOME' }, nowMs).memory;
    return applyAppPageNavEvent(home, { type: 'OPEN_HOST_PROPS', hostId: pageState.hostId ?? null }, nowMs).memory;
  },
};

export function deriveAppPageNavMemory(
  pageState: AppPageState,
  activeTuiSessionId: string | null = null,
  nowMs = 0,
): AppPageNavMemory {
  const base = createInitialAppPageNavMemory(nowMs);
  const seed = activeTuiSessionId
    ? applyAppPageNavEvent(base, { type: 'OPEN_TUI_SESSION', sessionId: activeTuiSessionId }, nowMs).memory
    : base;
  const projector = PAGE_KIND_TO_NAV_MEMORY_TABLE[pageState.kind] as (
    ps: AppPageState,
    ctx: PageNavDeriveContext,
  ) => AppPageNavMemory;
  return projector(pageState, { base, seed, activeTuiSessionId, nowMs });
}

const FSM_STATE_TO_PAGE_STATE_TABLE: Readonly<
  Record<AppPageNavState, (memory: AppPageNavMemory, draft?: HostDraft) => AppPageState>
> = {
  CONNECTIONS: () => openConnectionsPage(),
  TERMINAL: () => openTerminalPage(),
  STREAM: (memory) => openStreamPage(memory.activeStreamSessionId ?? undefined),
  SETTINGS: () => openSettingsPage(),
  CONNECTION_PROPERTIES: (memory, draft) => openConnectionPropertiesPage({
    hostId: memory.editingHostId ?? undefined,
    draft,
  }),
};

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
return (refusedReason) ? (() => {
    return { pageState: currentPageState, memory, refusedReason };
  })() : (() => {
const pageState = FSM_STATE_TO_PAGE_STATE_TABLE[memory.state](memory, options?.draft);
const fromStream = currentPageState.kind === 'stream'
    || ('entryMode' in currentPageState && currentPageState.entryMode === 'stream');
return {
    pageState: fromStream && (pageState.kind === 'connections' || pageState.kind === 'settings')
      ? { ...pageState, entryMode: 'stream' } : pageState,
    memory,
  };
})();
}

export function isAppPageNavOpEnabled(pageState: AppPageState, op: AppPageNavOp): boolean {
  return isFsmOpEnabled(enabledAppPageNavOperations(deriveAppPageNavMemory(pageState)), op);
}

export const resolvePersistedPageStateTruth = (pageState: AppPageState): AppPageState => {
return (pageState.kind === 'stream' || pageState.kind === 'settings') ? (() => {
    return openConnectionsPage(pageState.kind === 'stream' ? 'stream' : pageState.entryMode);
  })() : (() => {
return pageState.kind === 'terminal' ? openTerminalPage() : pageState;
})();
};

export const APP_PAGE_STATE_STORAGE_TABLE = createStorageSchemaTable({
  activePage: {
    kind: 'custom',
    key: STORAGE_KEYS.ACTIVE_PAGE,
    fallback: null as Partial<AppPageState> | null,
    parse: (raw): Partial<AppPageState> | null => {
return (!raw) ? (() => { return null; })() : (() => {
const parsed = JSON.parse(raw) as Partial<AppPageState> | null;
return (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) ? (() => {
        throw new TypeError('corrupt persisted page state');
      })() : (() => {
return parsed;
})();
})();
},
    serialize: (state: Partial<AppPageState> | null) => (state ? JSON.stringify(state) : null),
  },
});
