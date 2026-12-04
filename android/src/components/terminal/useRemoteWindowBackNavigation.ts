import { useCallback, useEffect, useRef, type RefObject } from 'react';
import { App as CapacitorApp } from '@capacitor/app';

export interface UseRemoteWindowBackNavigationOptions {
  active: boolean;
  lockedToolbarRef: RefObject<HTMLDivElement | null>;
  streamStatusOpen: boolean;
  appSwitchOpen: boolean;
  fullscreen: boolean;
  closeStreamStatus: () => void;
  closeAppSwitch: () => void;
  shrinkFullscreen: () => void;
  exitLocalStream: () => void;
}

function focusLockedToolbarControl(
  lockedToolbarRef: RefObject<HTMLDivElement | null>,
  testId: string,
) {
  const node = lockedToolbarRef.current?.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  node?.focus?.();
}

export function useRemoteWindowBackNavigation({
  active,
  lockedToolbarRef,
  streamStatusOpen,
  appSwitchOpen,
  fullscreen,
  closeStreamStatus,
  closeAppSwitch,
  shrinkFullscreen,
  exitLocalStream,
}: UseRemoteWindowBackNavigationOptions): () => boolean {
  const handleBack = useCallback((): boolean => {
    if (streamStatusOpen) {
      closeStreamStatus();
      focusLockedToolbarControl(lockedToolbarRef, 'remote-window-more-toggle');
      return true;
    }
    if (appSwitchOpen) {
      closeAppSwitch();
      focusLockedToolbarControl(lockedToolbarRef, 'remote-window-active-app-switch-button');
      return true;
    }
    if (fullscreen) {
      shrinkFullscreen();
      return true;
    }
    exitLocalStream();
    return true;
  }, [
    appSwitchOpen,
    closeAppSwitch,
    closeStreamStatus,
    exitLocalStream,
    fullscreen,
    lockedToolbarRef,
    shrinkFullscreen,
    streamStatusOpen,
  ]);

  useEffect(() => {
    if (!active) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) {
        return;
      }
      if (handleBack()) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, handleBack]);

  useEffect(() => {
    if (!active) {
      return;
    }
    let disposed = false;
    let listenerHandle: { remove: () => Promise<void> | void } | null = null;
    void Promise.resolve(CapacitorApp.addListener('backButton', handleBack))
      .then((handle) => {
        if (disposed) {
          void handle.remove();
          return;
        }
        listenerHandle = handle;
      })
      .catch((error) => {
        if (!disposed) {
          console.error('[RemoteWindowOverlay] backButton listener failed:', error);
        }
      });
    return () => {
      disposed = true;
      if (listenerHandle) {
        void listenerHandle.remove();
      }
    };
  }, [active, handleBack]);

  useEffect(() => {
    if (!active || (!streamStatusOpen && !appSwitchOpen)) return undefined;
    const onPointerDownOutside = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (lockedToolbarRef.current?.contains(target)) return;
      if (target.closest?.('[data-testid="remote-window-stream-status-popover"],[data-testid="remote-window-stream-status-panel"],[data-testid="remote-window-more-portal"],[data-testid="remote-window-app-switch-popover"],[data-testid="remote-window-app-switch-portal"],[data-testid="remote-window-active-app-switch-list"],[data-testid="remote-window-toolbar-dropdown"],[data-testid="remote-window-settings-menu"],[data-testid="remote-window-target-picker"]')) {
        return;
      }
      if (streamStatusOpen) closeStreamStatus();
      if (appSwitchOpen) closeAppSwitch();
    };
    window.addEventListener('pointerdown', onPointerDownOutside, true);
    return () => window.removeEventListener('pointerdown', onPointerDownOutside, true);
  }, [active, appSwitchOpen, closeAppSwitch, closeStreamStatus, lockedToolbarRef, streamStatusOpen]);

  return handleBack;
}

const LAST_ACTIVE_STREAM_KEY = 'zterm:android:rw-last-active-session:v1';
const AUTO_RESTORE_ENABLED_KEY = 'zterm:android:rw-auto-restore:v1';

interface LastActiveStreamRecord {
  active: boolean;
  sessionId: string;
  updatedAt: number;
}

export function readAndroidAutoRestoreStreamEnabled(): boolean {
  try {
    const raw = window.localStorage?.getItem(AUTO_RESTORE_ENABLED_KEY);
    return raw === null ? true : raw === 'true';
  } catch {
    return true;
  }
}

export function writeLastActiveRemoteStream(sessionId: string | null | undefined, active: boolean): void {
  if (!sessionId) return;
  try {
    const payload: LastActiveStreamRecord = { active, sessionId, updatedAt: Date.now() };
    window.localStorage?.setItem(LAST_ACTIVE_STREAM_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage failures
  }
}

export function useRemoteWindowAutoRestore(options: {
  activeSessionId?: string | null;
  phase: string;
  streamStarted: boolean;
  embedded: boolean;
  onAutoRestore: () => void;
}) {
  const { activeSessionId, phase, streamStarted, embedded, onAutoRestore } = options;
  const restoredForSessionRef = useRef<string | null>(null);

  useEffect(() => {
    if (phase === 'targetLocked' && streamStarted && activeSessionId) {
      writeLastActiveRemoteStream(activeSessionId, true);
    }
  }, [activeSessionId, phase, streamStarted]);

  useEffect(() => {
    if (embedded || !activeSessionId || phase !== 'idle') return;
    if (restoredForSessionRef.current === activeSessionId) return;
    restoredForSessionRef.current = activeSessionId;
    if (!readAndroidAutoRestoreStreamEnabled()) return;
    try {
      const raw = window.localStorage?.getItem(LAST_ACTIVE_STREAM_KEY);
      if (!raw) return;
      const last = JSON.parse(raw) as Partial<LastActiveStreamRecord>;
      if (!last?.active || last.sessionId !== activeSessionId) return;
      if (Date.now() - Number(last.updatedAt || 0) > 24 * 60 * 60 * 1000) return;
      onAutoRestore();
    } catch {
      // ignore storage failures
    }
  }, [activeSessionId, embedded, onAutoRestore, phase]);
}
