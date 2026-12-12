import { createStorageSchemaTable } from '@zterm/shared';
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

const POPOVER_OUTSIDE_IGNORE_SELECTOR = [
  '[data-testid="remote-window-stream-status-popover"]',
  '[data-testid="remote-window-stream-status-panel"]',
  '[data-testid="remote-window-more-portal"]',
  '[data-testid="remote-window-app-switch-popover"]',
  '[data-testid="remote-window-app-switch-portal"]',
  '[data-testid="remote-window-active-app-switch-list"]',
  '[data-testid="remote-window-toolbar-dropdown"]',
  '[data-testid="remote-window-settings-menu"]',
  '[data-testid="remote-window-target-picker"]',
].join(',');

function focusLockedToolbarControl(
  lockedToolbarRef: RefObject<HTMLDivElement | null>,
  testId: string,
) {
  lockedToolbarRef.current?.querySelector<HTMLElement>(`[data-testid="${testId}"]`)?.focus?.();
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
    const backSteps: ReadonlyArray<{ readonly when: boolean; readonly run: () => void }> = [
      {
        when: streamStatusOpen,
        run: () => {
          closeStreamStatus();
          focusLockedToolbarControl(lockedToolbarRef, 'remote-window-more-toggle');
        },
      },
      {
        when: appSwitchOpen,
        run: () => {
          closeAppSwitch();
          focusLockedToolbarControl(lockedToolbarRef, 'remote-window-active-app-switch-button');
        },
      },
      { when: fullscreen, run: shrinkFullscreen },
      { when: true, run: exitLocalStream },
    ];
    backSteps.find((step) => step.when)?.run();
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
    if (!active) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && handleBack()) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active, handleBack]);

  useEffect(() => {
    if (!active) return;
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
        if (!disposed) console.error('[RemoteWindowOverlay] backButton listener failed:', error);
      });
    return () => {
      disposed = true;
      if (listenerHandle) void listenerHandle.remove();
    };
  }, [active, handleBack]);

  useEffect(() => {
    if (!active || (!streamStatusOpen && !appSwitchOpen)) return undefined;
    const onPointerDownOutside = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target || lockedToolbarRef.current?.contains(target) || target.closest?.(POPOVER_OUTSIDE_IGNORE_SELECTOR)) {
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

export const REMOTE_WINDOW_BACK_NAV_STORAGE_TABLE = createStorageSchemaTable({
  autoRestoreEnabled: {
    kind: 'boolean',
    key: AUTO_RESTORE_ENABLED_KEY,
    fallback: true,
  },
  lastActiveStream: {
    kind: 'custom',
    key: LAST_ACTIVE_STREAM_KEY,
    fallback: null as LastActiveStreamRecord | null,
    parse(raw) {
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<LastActiveStreamRecord>;
      return typeof parsed?.active === 'boolean' && typeof parsed?.sessionId === 'string'
        ? { active: parsed.active, sessionId: parsed.sessionId, updatedAt: Number(parsed.updatedAt || 0) }
        : null;
    },
    serialize: (val) => (val ? JSON.stringify(val) : null),
  },
});

export const readAndroidAutoRestoreStreamEnabled = (): boolean =>
  REMOTE_WINDOW_BACK_NAV_STORAGE_TABLE.autoRestoreEnabled.read();

export function writeLastActiveRemoteStream(sessionId: string | null | undefined, active: boolean): void {
  if (!sessionId) return;
  REMOTE_WINDOW_BACK_NAV_STORAGE_TABLE.lastActiveStream.write({
    active,
    sessionId,
    updatedAt: Date.now(),
  });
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
    const last = REMOTE_WINDOW_BACK_NAV_STORAGE_TABLE.lastActiveStream.read();
    if (!last?.active || last.sessionId !== activeSessionId) return;
    if (Date.now() - last.updatedAt > 24 * 60 * 60 * 1000) return;
    onAutoRestore();
  }, [activeSessionId, embedded, onAutoRestore, phase]);
}
