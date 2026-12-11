import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { createStorageSchemaTable, type AppPageNavEvent, type AppPageNavMemory } from '@zterm/shared';
import {
  deriveAppPageNavMemory,
  openConnectionsPage,
  openTerminalPage,
  resolvePersistedPageStateTruth,
  transitionAppPageState,
  type AppPageState,
} from '../lib/page-state';
import { STORAGE_KEYS, type Host, type Session } from '../lib/types';

export const APP_PAGE_STATE_STORAGE_TABLE = createStorageSchemaTable({
  activePage: {
    kind: 'custom',
    key: STORAGE_KEYS.ACTIVE_PAGE,
    fallback: null as Partial<AppPageState> | null,
    parse: (raw): Partial<AppPageState> | null => {
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<AppPageState> | null;
      return parsed && typeof parsed === 'object' ? parsed : null;
    },
    serialize: (state: Partial<AppPageState> | null) => (state ? JSON.stringify(state) : null),
  },
});

function readPersistedPageState(options?: { allowTerminal?: boolean }): AppPageState {
  const parsed = APP_PAGE_STATE_STORAGE_TABLE.activePage.read();
  return parsed?.kind === 'terminal' && options?.allowTerminal
    ? openTerminalPage()
    : openConnectionsPage();
}

export const BACK_BUTTON_ACTION_BY_PAGE_KIND_TABLE: Readonly<
  Record<AppPageState['kind'], 'back-to-home' | 'ignore' | 'exit-app'>
> = Object.freeze({
  settings: 'back-to-home',
  'connection-properties': 'back-to-home',
  terminal: 'ignore',
  stream: 'exit-app',
  connections: 'exit-app',
});

interface UseAppPageStateOptions {
  hosts: Host[];
  sessions: Session[];
  runtimeActiveSessionId: string | null;
  addHost: (host: Omit<Host, 'id' | 'createdAt'>) => Host;
  updateHost: (id: string, updates: Omit<Host, 'id' | 'createdAt'>) => void;
  deleteHost: (id: string) => void;
  ensureTerminalPageVisible: () => void;
  syncSavedHostToServerPreset?: (host: Omit<Host, 'id' | 'createdAt'>) => void;
}

export interface AppPageStateResult {
  pageState: AppPageState;
  hadPersistedTerminalPage: boolean;
  setPageState: Dispatch<SetStateAction<AppPageState>>;
  editingHost: Host | undefined;
  editingDraft: Partial<Omit<Host, 'id' | 'createdAt'>> | undefined;
  handleEdit: (host: Host) => void;
  handleSaveHost: (hostData: Omit<Host, 'id' | 'createdAt'>) => void;
  handleCancelHostForm: () => void;
  handleDelete: (host: Host) => void;
  handleOpenConnectionsPage: () => void;
  handleOpenSettingsPage: () => void;
}

export function useAppPageState(options: UseAppPageStateOptions): AppPageStateResult {
  const {
    hosts,
    sessions,
    runtimeActiveSessionId,
    addHost,
    updateHost,
    deleteHost,
    ensureTerminalPageVisible,
    syncSavedHostToServerPreset,
  } = options;

  const initialPersistedTerminalPageRef = useRef<boolean | null>(null);
  if (initialPersistedTerminalPageRef.current === null) {
    initialPersistedTerminalPageRef.current =
      APP_PAGE_STATE_STORAGE_TABLE.activePage.read()?.kind === 'terminal';
  }
  const initialActiveSessionOwnsTerminal = sessions.some((session) => session.id === runtimeActiveSessionId);
  const [pageState, setPageState] = useState<AppPageState>(() =>
    readPersistedPageState({ allowTerminal: initialActiveSessionOwnsTerminal }),
  );
  const navMemoryRef = useRef<AppPageNavMemory>(
    deriveAppPageNavMemory(pageState, initialActiveSessionOwnsTerminal ? runtimeActiveSessionId : null),
  );
  const restoredRouteHandledRef = useRef(false);
  const pageStateRef = useRef(pageState);

  const dispatchNavEvent = useCallback((event: AppPageNavEvent) => {
    setPageState((current) => {
      const next = transitionAppPageState(current, navMemoryRef.current, event);
      navMemoryRef.current = next.memory;
      return next.pageState;
    });
  }, []);

  useEffect(() => {
    pageStateRef.current = pageState;
    navMemoryRef.current = deriveAppPageNavMemory(pageState, navMemoryRef.current.activeTuiSessionId);
  }, [pageState]);

  useEffect(() => {
    let removed = false;
    let listener: { remove: () => Promise<void> } | null = null;
    void Promise.resolve(
      CapacitorApp.addListener('backButton', () => {
        const action = BACK_BUTTON_ACTION_BY_PAGE_KIND_TABLE[pageStateRef.current.kind] ?? 'exit-app';
        if (action === 'back-to-home') {
          dispatchNavEvent({ type: 'BACK_TO_HOME' });
        } else if (action === 'exit-app') {
          void CapacitorApp.exitApp();
        }
      }),
    ).then((registered) => {
      if (removed) {
        void registered.remove();
        return;
      }
      listener = registered;
    });
    return () => {
      removed = true;
      if (listener) {
        void listener.remove();
      }
    };
  }, [dispatchNavEvent]);

  const activeSession = useMemo(
    () => sessions.find((session) => session.id === runtimeActiveSessionId) || null,
    [runtimeActiveSessionId, sessions],
  );

  useEffect(() => {
    if (restoredRouteHandledRef.current || !activeSession) {
      return;
    }
    restoredRouteHandledRef.current = true;
    const persistedPage = readPersistedPageState({ allowTerminal: true });
    if (persistedPage.kind === 'terminal' || initialPersistedTerminalPageRef.current) {
      dispatchNavEvent({ type: 'OPEN_TUI_SESSION', sessionId: activeSession.id });
      ensureTerminalPageVisible();
      return;
    }
    setPageState(persistedPage);
  }, [activeSession, dispatchNavEvent, ensureTerminalPageVisible, runtimeActiveSessionId, sessions]);

  useEffect(() => {
    APP_PAGE_STATE_STORAGE_TABLE.activePage.write(resolvePersistedPageStateTruth(pageState));
  }, [activeSession, pageState, runtimeActiveSessionId]);

  const editingHost = useMemo(() => {
    if (pageState.kind !== 'connection-properties' || !pageState.hostId) {
      return undefined;
    }
    return hosts.find((host) => host.id === pageState.hostId);
  }, [hosts, pageState]);

  const editingDraft = useMemo(
    () => (pageState.kind === 'connection-properties' ? pageState.draft : undefined),
    [pageState],
  );

  const handleEdit = useCallback((host: Host) => {
    setPageState((current) => {
      const home =
        current.kind === 'connections'
          ? { pageState: current, memory: navMemoryRef.current }
          : transitionAppPageState(current, navMemoryRef.current, { type: 'BACK_TO_HOME' });
      const next = transitionAppPageState(home.pageState, home.memory, {
        type: 'OPEN_HOST_PROPS',
        hostId: host.id,
      });
      navMemoryRef.current = next.memory;
      return next.pageState;
    });
  }, []);

  const handleSaveHost = useCallback(
    (hostData: Omit<Host, 'id' | 'createdAt'>) => {
      if (editingHost) {
        updateHost(editingHost.id, hostData);
      } else {
        addHost(hostData);
      }
      syncSavedHostToServerPreset?.(hostData);
      dispatchNavEvent({ type: 'BACK_TO_HOME' });
    },
    [addHost, dispatchNavEvent, editingHost, syncSavedHostToServerPreset, updateHost],
  );

  const handleCancelHostForm = useCallback(() => {
    dispatchNavEvent({ type: 'BACK_TO_HOME' });
  }, [dispatchNavEvent]);

  const handleDelete = useCallback(
    (host: Host) => {
      deleteHost(host.id);
    },
    [deleteHost],
  );

  const handleOpenConnectionsPage = useCallback(() => {
    dispatchNavEvent({ type: 'BACK_TO_HOME' });
  }, [dispatchNavEvent]);

  const handleOpenSettingsPage = useCallback(() => {
    dispatchNavEvent({ type: 'OPEN_SETTINGS' });
  }, [dispatchNavEvent]);

  return {
    pageState,
    hadPersistedTerminalPage: initialPersistedTerminalPageRef.current,
    setPageState,
    editingHost,
    editingDraft,
    handleEdit,
    handleSaveHost,
    handleCancelHostForm,
    handleDelete,
    handleOpenConnectionsPage,
    handleOpenSettingsPage,
  };
}
