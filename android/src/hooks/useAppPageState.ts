import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { dispatchWorkspaceEditorBack } from './useWorkspaceEditorBack';
import type { AppPageNavEvent, AppPageNavMemory } from '@zterm/shared';
import {
  APP_PAGE_STATE_STORAGE_TABLE,
  deriveAppPageNavMemory,
  openConnectionsPage,
  openTerminalPage,
  resolvePersistedPageStateTruth,
  transitionAppPageState,
  type AppPageState,
} from '../lib/page-state';
import type { Host, Session } from '../lib/types';

export { APP_PAGE_STATE_STORAGE_TABLE };

function readPersistedPageState(options?: { allowTerminal?: boolean }): AppPageState {
const parsed = APP_PAGE_STATE_STORAGE_TABLE.activePage.read();
return (parsed?.kind === 'stream' || (parsed?.kind === 'connections' && parsed.entryMode === 'stream')) ? (openConnectionsPage('stream')) : (parsed?.kind === 'terminal' && options?.allowTerminal
    ? openTerminalPage()
    : openConnectionsPage());
}

export const BACK_BUTTON_ACTION_BY_PAGE_KIND_TABLE: Readonly<
  Record<AppPageState['kind'], 'back-to-home' | 'ignore' | 'exit-app'>
> = Object.freeze({
  settings: 'back-to-home',
  'connection-properties': 'back-to-home',
  terminal: 'ignore',
  stream: 'ignore', // The mounted remote overlay owns Back, including fullscreen shrink.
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
  restoreWorkspaceOnLaunch?: boolean;
  allowPersistedTerminalAutoJump?: boolean;
}

export interface AppPageStateResult {
  pageState: AppPageState;
  hadPersistedTerminalPage: boolean;
  setPageState: Dispatch<SetStateAction<AppPageState>>;
  editingHost: Host | undefined;
  editingDraft: Partial<Omit<Host, 'id' | 'createdAt'>> | undefined;
  handleAddConnection: () => void;
  handleEdit: (host: Host) => void;
  handleSaveHost: (hostData: Omit<Host, 'id' | 'createdAt'>) => void;
  handleCancelHostForm: () => void;
  handleDelete: (host: Host) => void;
  handleOpenConnectionsPage: (entryMode?: 'stream') => void;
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
    restoreWorkspaceOnLaunch,
    allowPersistedTerminalAutoJump = true,
  } = options;

  const initialPersistedTerminalPageRef = useRef<boolean | null>(null);
    if ((initialPersistedTerminalPageRef.current === null)) initialPersistedTerminalPageRef.current = restoreWorkspaceOnLaunch !== false &&
      allowPersistedTerminalAutoJump !== false &&
      APP_PAGE_STATE_STORAGE_TABLE.activePage.read()?.kind === 'terminal';
  const activeSession = useMemo(
    () => sessions.find((session) => session.id === runtimeActiveSessionId
      && session.sessionName !== '__zterm_stream_control__') || null,
    [runtimeActiveSessionId, sessions],
  );
  const initialActiveSessionOwnsTerminal = Boolean(activeSession);
  const [pageState, setPageState] = useState<AppPageState>(() =>
    restoreWorkspaceOnLaunch
      ? openTerminalPage()
      : readPersistedPageState({
          allowTerminal:
            restoreWorkspaceOnLaunch !== false
            && allowPersistedTerminalAutoJump !== false
            && initialActiveSessionOwnsTerminal,
        }),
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
if ((dispatchWorkspaceEditorBack())) return undefined;
const action = BACK_BUTTON_ACTION_BY_PAGE_KIND_TABLE[pageStateRef.current.kind] ?? 'exit-app';
if ((action === 'back-to-home')) dispatchNavEvent({ type: 'BACK_TO_HOME' });
else if ((action === 'exit-app')) void CapacitorApp.exitApp();
return undefined;
}),
    ).then((registered) => {
if ((removed)) {
void registered.remove();
return;
}
listener = registered;
return undefined;
});
    return () => {
      removed = true;
            if ((listener)) void listener.remove();
    };
  }, [dispatchNavEvent]);

  useEffect(() => {
if ((restoredRouteHandledRef.current || !initialPersistedTerminalPageRef.current)) return undefined;
if ((pageState.kind !== 'terminal' && (pageState.kind !== 'connections' || pageState.entryMode))) {
restoredRouteHandledRef.current = true;
return;
}
if ((!activeSession)) return undefined;
restoredRouteHandledRef.current = true;
dispatchNavEvent({ type: 'OPEN_TUI_SESSION', sessionId: activeSession.id });
ensureTerminalPageVisible();
return undefined;
}, [activeSession, dispatchNavEvent, ensureTerminalPageVisible, pageState]);

  useEffect(() => {
    APP_PAGE_STATE_STORAGE_TABLE.activePage.write(resolvePersistedPageStateTruth(pageState));
  }, [activeSession, pageState, runtimeActiveSessionId]);
  useEffect(() => {
    const flushPageState = () => {
      APP_PAGE_STATE_STORAGE_TABLE.activePage.write(resolvePersistedPageStateTruth(pageStateRef.current));
    };
    const onVisibilityChange = () => {
      ((document.visibilityState === 'hidden') ? flushPageState() : undefined);
    };
    window.addEventListener('beforeunload', flushPageState);
    window.addEventListener('pagehide', flushPageState);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', flushPageState);
      window.removeEventListener('pagehide', flushPageState);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  const editingHost = useMemo(() => (pageState.kind !== 'connection-properties' || !pageState.hostId) ? (undefined) : (hosts.find((host) => host.id === pageState.hostId)), [hosts, pageState]);

  const editingDraft = useMemo(
    () => (pageState.kind === 'connection-properties' ? pageState.draft : undefined),
    [pageState],
  );

  const handleEdit = useCallback((host?: Host) => {
    setPageState((current) => {
      const home =
        current.kind === 'connections'
          ? { pageState: current, memory: navMemoryRef.current }
          : transitionAppPageState(current, navMemoryRef.current, { type: 'BACK_TO_HOME' });
      const next = transitionAppPageState(home.pageState, home.memory, {
        type: 'OPEN_HOST_PROPS',
        hostId: host?.id ?? null,
      });
      navMemoryRef.current = next.memory;
      return next.pageState;
    });
  }, []);

  const handleAddConnection = useCallback(() => handleEdit(), [handleEdit]);

  const handleSaveHost = useCallback(
    (hostData: Omit<Host, 'id' | 'createdAt'>) => {
            if ((editingHost)) updateHost(editingHost.id, hostData);
      else addHost(hostData);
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

  const handleOpenConnectionsPage = useCallback((entryMode?: 'stream') => {
if ((entryMode === 'stream')) {
setPageState(openConnectionsPage(entryMode));
return;
}
dispatchNavEvent({ type: 'BACK_TO_HOME' });
return undefined;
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
    handleAddConnection,
    handleEdit,
    handleSaveHost,
    handleCancelHostForm,
    handleDelete,
    handleOpenConnectionsPage,
    handleOpenSettingsPage,
  };
}
