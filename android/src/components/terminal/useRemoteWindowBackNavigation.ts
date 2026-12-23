// @policy-table
import { createStorageSchemaTable, formatRemoteWindowAppName, recordRemoteStreamHistory } from '@zterm/shared';
import { useCallback, useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { isDesktopDisplayTarget } from './remote-window-overlay-helpers';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import type { RemoteWindowCorner } from './remote-window-overlay-constants';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import { readRemoteWindowHostApp, writeRemoteWindowHostApp, resolveRemoteWindowRestoreApp } from './remote-window-overlay-storage';

export interface UseRemoteWindowBackNavigationOptions {
  workspaceCorner?: [RemoteWindowCorner | null, Dispatch<SetStateAction<RemoteWindowCorner | null>>];
  active: boolean;
  lockedToolbarRef: RefObject<HTMLDivElement | null>;
  fullscreen: boolean;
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
  '[data-testid="remote-window-corner-panel-layout"]',
  '[data-testid="remote-window-corner-panel-tools"]',
  '[data-testid="remote-window-input-fav-dock"]',
  '[data-testid="remote-window-corner-layout"]',
  '[data-testid="remote-window-active-app-switch-button"]',
  '[data-testid="remote-window-quickbar-toggle-pill"]',
  '[data-testid="remote-window-input-fav-toggle-pill"]',
].join(',');

function focusLockedToolbarControl(
  lockedToolbarRef: RefObject<HTMLDivElement | null>,
  testId: string,
) {
const activeElement = document.activeElement as HTMLElement | null;
return (activeElement?.dataset.testid === testId) ? (() => {
    activeElement.focus();
    return;
  })() : (() => {
const control = lockedToolbarRef.current?.querySelector<HTMLElement>(`[data-testid="${testId}"]`)
    ?? document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
control?.focus?.();
})();
}

export function useRemoteWindowBackNavigation({
  workspaceCorner,
  active,
  lockedToolbarRef,
  fullscreen,
  shrinkFullscreen,
  exitLocalStream,
}: UseRemoteWindowBackNavigationOptions): {
  openCorner: RemoteWindowCorner | null;
  streamStatusOpen: boolean;
  appSwitchOpen: boolean;
  toggleCorner: (corner: RemoteWindowCorner) => void;
  setInputExpanded: (expanded: boolean) => void;
  openCornerPanel: (corner: RemoteWindowCorner) => void;
  closeCorner: () => void;
  closeStreamStatus: () => void;
  toggleStreamStatus: () => void;
  handleBack: () => boolean;
} {
  const localCorner = useState<RemoteWindowCorner | null>(null);
  const [openCorner, setOpenCorner] = workspaceCorner ?? localCorner;
  const [streamStatusOpen, setStreamStatusOpen] = useState(false);
  const appSwitchOpen = openCorner === 'target';
  const closeStreamStatus = useCallback(() => setStreamStatusOpen(false), []);
  const closeCorner = useCallback(() => {
    setStreamStatusOpen(false);
    setOpenCorner(null);
  }, [setOpenCorner]);
  const toggleStreamStatus = useCallback(() => {
    setOpenCorner('tools');
    setStreamStatusOpen((current) => !current);
  }, [setOpenCorner]);
  const openCornerPanel = useCallback((corner: RemoteWindowCorner) => {
    setStreamStatusOpen(false);
    setOpenCorner(corner);
  }, [setOpenCorner]);
  const toggleCorner = useCallback((corner: RemoteWindowCorner) => {
    setStreamStatusOpen(false);
    setOpenCorner((current) => current === corner ? null : corner);
  }, [setOpenCorner]);
  const setInputExpanded = useCallback((expanded: boolean) => {
    ((expanded) ? (() => { openCornerPanel('input'); })() : (() => { setOpenCorner(current => current === 'input' ? null : current); })());
  }, [openCornerPanel, setOpenCorner]);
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
          closeCorner();
          focusLockedToolbarControl(lockedToolbarRef, 'remote-window-active-app-switch-button');
        },
      },
      {
        // Tools contains the More sheet. Closing More returns focus to its
        // trigger and leaves the container open, so Back proceeds to the
        // fullscreen mode action instead of requiring a redundant extra step.
        when: openCorner !== null && (openCorner !== 'tools' || !fullscreen),
        run: closeCorner,
      },
      { when: fullscreen, run: shrinkFullscreen },
      { when: true, run: exitLocalStream },
    ];
    backSteps.find((step) => step.when)?.run();
    return true;
  }, [
    appSwitchOpen,
    closeCorner,
    closeStreamStatus,
    exitLocalStream,
    fullscreen,
    openCorner,
    lockedToolbarRef,
    shrinkFullscreen,
    streamStatusOpen,
  ]);

  useEffect(() => {
return (!active) ? (() => { return; })() : (() => {
const onKeyDown = (event: KeyboardEvent) => {
      ((event.key === 'Escape' && !event.defaultPrevented && handleBack()) ? (() => {
        event.preventDefault();
        event.stopPropagation();
      })() : undefined);
    };
window.addEventListener('keydown', onKeyDown);
return () => window.removeEventListener('keydown', onKeyDown);
})();
}, [active, handleBack]);

  useEffect(() => {
return (!active) ? (() => { return; })() : (() => {
let disposed = false;
let listenerHandle: { remove: () => Promise<void> | void } | null = null;
void Promise.resolve(CapacitorApp.addListener('backButton', handleBack))
      .then((handle) => {
return (disposed) ? (() => {
          void handle.remove();
          return;
        })() : (() => {
listenerHandle = handle;
})();
})
      .catch((error) => {
        ((!disposed) ? (() => { console.error('[RemoteWindowOverlay] backButton listener failed:', error); })() : undefined);
      });
return () => {
      disposed = true;
      ((listenerHandle) ? (() => { void listenerHandle.remove(); })() : undefined);
    };
})();
}, [active, handleBack]);

  useEffect(() => {
return (!active || (!streamStatusOpen && !appSwitchOpen && openCorner === null)) ? (() => { return undefined; })() : (() => {
const onPointerDownOutside = (event: PointerEvent) => {
const target = event.target as HTMLElement | null;
return (workspaceCorner && openCorner === 'input' && target?.closest?.('.workspace-preview, .workspace-tabs, [data-workspace-pane][data-preview]')) ? (() => { return; })() : (!target || lockedToolbarRef.current?.contains(target) || target.closest?.(POPOVER_OUTSIDE_IGNORE_SELECTOR)) ? (() => {
        return;
      })() : (() => {
closeCorner();
})();
};
window.addEventListener('pointerdown', onPointerDownOutside, true);
return () => window.removeEventListener('pointerdown', onPointerDownOutside, true);
})();
}, [active, appSwitchOpen, closeCorner, closeStreamStatus, lockedToolbarRef, openCorner, streamStatusOpen, workspaceCorner]);

  return { openCorner, streamStatusOpen, appSwitchOpen, toggleCorner, setInputExpanded, openCornerPanel, closeCorner, closeStreamStatus, toggleStreamStatus, handleBack };
}

const LAST_ACTIVE_STREAM_KEY = 'zterm:android:rw-last-active-session:v1';
const AUTO_RESTORE_ENABLED_KEY = 'zterm:android:rw-auto-restore:v1';

interface LastActiveStreamRecord {
  active: boolean;
  sessionId: string;
  hostId?: string;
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
return (!raw) ? (() => { return null; })() : (() => {
const parsed = JSON.parse(raw) as Partial<LastActiveStreamRecord>;
return typeof parsed?.active === 'boolean' && typeof parsed?.sessionId === 'string'
        ? { active: parsed.active, sessionId: parsed.sessionId, hostId: typeof parsed.hostId === 'string' ? parsed.hostId : undefined, updatedAt: Number(parsed.updatedAt || 0) }
        : null;
})();
},
    serialize: (val) => (val ? JSON.stringify(val) : null),
  },
});

export const readAndroidAutoRestoreStreamEnabled = (): boolean =>
  REMOTE_WINDOW_BACK_NAV_STORAGE_TABLE.autoRestoreEnabled.read();

export function writeLastActiveRemoteStream(sessionId: string | null | undefined, active: boolean, hostId?: string | null): void {
return (!sessionId) ? (() => { return; })() : (() => {
((hostId && !active) ? (() => {
    const last = readRemoteWindowHostApp(hostId);
    ((last) ? (() => { writeRemoteWindowHostApp({ ...last, active: false }); })() : undefined);
  })() : undefined);
REMOTE_WINDOW_BACK_NAV_STORAGE_TABLE.lastActiveStream.write({
    active,
    sessionId,
    ...(hostId ? { hostId } : {}),
    updatedAt: Date.now(),
  });
})();
}

export function useRemoteWindowAutoRestore(options: {
  activeSessionId?: string | null;
  hostId?: string | null;
  state: RemoteWindowOverlayState;
  explicitSelection?: boolean;
  phase: string;
  embedded: boolean;
  onAutoRestore: () => void;
  onRestoreTarget: (target: RemoteWindowStreamTargetManifest) => void;
}) {
  const { activeSessionId, hostId, state, explicitSelection, phase, embedded, onAutoRestore, onRestoreTarget } = options;
  const restoredForSessionRef = useRef<string | null>(null);
  const pendingHostRef = useRef<string | null>(null);
  const pickerHandled = useRef(false);
  const lastSuccess = useRef<string | null>(null);

  useEffect(() => {
    for (let __policyOnce2 = (state.phase === 'targetLocked' && state.streamStatus === 'streaming' && !state.streamHandoff && activeSessionId) ? 1 : 0; __policyOnce2-- > 0;) {
      const liveState = state as Extract<typeof state, { phase: 'targetLocked' }>;
      const liveActiveSessionId = activeSessionId!;
      const success = JSON.stringify([liveActiveSessionId, hostId, liveState.streamId, liveState.target.streamTargetId]);
      for (let __policyOnce6 = (lastSuccess.current === success) ? 1 : 0; __policyOnce6-- > 0;) { return; }
      lastSuccess.current = success;
      restoredForSessionRef.current = liveActiveSessionId;
      pendingHostRef.current = null;
      writeLastActiveRemoteStream(liveActiveSessionId, true, hostId);
      const appBundleId = liveState.target.videoTarget.appBundleId?.trim();
      ((hostId && liveState.target.videoTarget.kind === 'app-window' && appBundleId) ? (() => {
        writeRemoteWindowHostApp({ hostId, appBundleId, streamTargetId: liveState.target.streamTargetId, active: true });
        recordRemoteStreamHistory({
          hostKey: hostId, hostLabel: hostId, appBundleId,
          targetId: liveState.target.streamTargetId, targetTitle: formatRemoteWindowAppName(liveState.target),
          targetKind: liveState.target.videoTarget.windowId.startsWith('display:') ? 'desktop' : 'app-window',
        });
      })() : undefined);
    }
  }, [activeSessionId, hostId, state]);

  useEffect(() => {
((state.phase !== 'pickerOpen') ? (() => { pickerHandled.current = false; })() : undefined);
return (explicitSelection) ? (() => {
      pickerHandled.current = true;
      pendingHostRef.current = null;
      restoredForSessionRef.current = activeSessionId ?? null;
      return;
    })() : (embedded || !activeSessionId || !hostId) ? (() => { return; })() : (state.phase === 'pickerOpen' && !pickerHandled.current && !state.errorMessage && state.targets.length) ? (() => {
      pickerHandled.current = true;
      const restoring = pendingHostRef.current === hostId;
      pendingHostRef.current = null;
      const saved = readRemoteWindowHostApp(hostId);
      const target = saved || restoring
        ? resolveRemoteWindowRestoreApp(state.targets, saved)
        : state.targets.find(isDesktopDisplayTarget);
      ((target) ? (() => { onRestoreTarget(target); })() : undefined);
      return;
    })() : (phase !== 'closed') ? (() => { return; })() : (restoredForSessionRef.current === activeSessionId) ? (() => { return; })() : (() => {
restoredForSessionRef.current = activeSessionId;
return (!readAndroidAutoRestoreStreamEnabled()) ? (() => { return; })() : (() => {
const remembered = readRemoteWindowHostApp(hostId);
const last = REMOTE_WINDOW_BACK_NAV_STORAGE_TABLE.lastActiveStream.read();
const legacyActive = last?.active && (!last.hostId || last.hostId === hostId) && last.sessionId === activeSessionId
      && Date.now() - last.updatedAt <= 24 * 60 * 60 * 1000;
return (!(remembered ? remembered.active : legacyActive)) ? (() => { return; })() : (() => {
pendingHostRef.current = hostId;
onAutoRestore();
})();
})();
})();
}, [activeSessionId, hostId, embedded, explicitSelection, onAutoRestore, onRestoreTarget, phase, state]);
}
