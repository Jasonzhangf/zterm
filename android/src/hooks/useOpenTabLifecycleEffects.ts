// @policy-table
import { useCallback, useEffect, useRef, type MutableRefObject } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { Network } from '@capacitor/network';
import { shouldResumeForeground } from '@zterm/shared/terminal/foreground-resume';
import { subscribeSessionStatusSignal } from '../contexts/SessionContext';
import { createForegroundRefreshRuntime, markForegroundRuntimeHidden } from '../lib/app-foreground-refresh';
import { runtimeDebug } from '../lib/runtime-debug';
import { subscribeNativeForegroundResume, subscribeNativeNetworkChange } from '../lib/native-lifecycle-channel';
import type { Session } from '../lib/types';
import { projectNetworkIdentitySnapshotError, type NetworkIdentityRuntime } from '../lib/network-identity';
import type {
  SessionTargetNetworkProbeFailure,
  SessionTargetNetworkSignal,
} from '../contexts/session-context-target-network-probe-runtime';

export type OpenTabAuditReason =
  | 'visibilitychange'
  | 'resume'
  | 'network-status-change'
  | 'appStateChange'
  | 'online'
  | 'connect'
  | 'session-picker-refresh'
  | 'drawer-open'
  | 'connections-page-open'
  | 'session-status-closed';

type ForegroundResumeReason = Extract<OpenTabAuditReason, 'visibilitychange' | 'resume' | 'appStateChange' | 'online'>;
type ForegroundResumeSignalReason = Exclude<ForegroundResumeReason, 'online'>;

interface UseOpenTabLifecycleEffectsOptions {
  sessionsRef: MutableRefObject<Session[]>;
  openTabStateRef: MutableRefObject<{
    tabs: any[];
    activeSessionId: string | null;
  }>;
  foregroundRefreshRuntimeRef: MutableRefObject<ReturnType<typeof createForegroundRefreshRuntime>>;
  onForegroundActiveChange?: (active: boolean) => void;
  onForegroundResume?: (reason: ForegroundResumeSignalReason) => void;
  auditOpenTabsAgainstRemoteSessions: (reason: OpenTabAuditReason) => Promise<void>;
  notifyTargetNetworkSignal: (
    signal: SessionTargetNetworkSignal,
  ) => void;
  reportTargetNetworkProbeError: (failure: SessionTargetNetworkProbeFailure) => void;
  bumpFollowResetEpoch: () => void;
  /** Client network-generation owner. When present, platform network events and
   *  foreground resume are stamped with generation/fingerprint changes so the
   *  transport owner can retire stale physical transports immediately. */
  networkIdentity?: NetworkIdentityRuntime;
  /** AndroidConnectionService owns ConnectivityManager-driven replacement on
   *  Android; WebView foreground lifecycle must not emit a transport network
   *  signal or duplicate the service-owned resample decision. */
  foregroundResamplesNetworkIdentity?: boolean;
}

export function useBackgroundLiveSessionHandoff(options: {
  appForegroundActive: boolean;
  liveSessionIds?: string[];
  setActiveBodySubscriptionSuppressed: (suppressed: boolean) => void;
  setLiveSessionIds: (sessionIds: string[]) => void;
}) {
  const {
    appForegroundActive,
    liveSessionIds,
    setActiveBodySubscriptionSuppressed,
    setLiveSessionIds,
  } = options;
  const latestLiveSessionIdsRef = useRef<string[]>([]);
  const clearedLiveSessionIdsRef = useRef<string[] | null>(null);

  useEffect(() => {
    latestLiveSessionIdsRef.current = (liveSessionIds || []).filter(Boolean);
  }, [liveSessionIds]);

  useEffect(() => {
return (appForegroundActive === false) ? (() => {
      setActiveBodySubscriptionSuppressed(true);
      clearedLiveSessionIdsRef.current = latestLiveSessionIdsRef.current;
      setLiveSessionIds([]);
      return;
    })() : (() => {
setActiveBodySubscriptionSuppressed(false);
((clearedLiveSessionIdsRef.current && clearedLiveSessionIdsRef.current.length > 0) ? (() => {
      setLiveSessionIds(clearedLiveSessionIdsRef.current);
    })() : undefined);
clearedLiveSessionIdsRef.current = null;
})();
}, [appForegroundActive, setActiveBodySubscriptionSuppressed, setLiveSessionIds]);
}

export function useOpenTabLifecycleEffects(options: UseOpenTabLifecycleEffectsOptions) {
  const {
    sessionsRef,
    openTabStateRef,
    foregroundRefreshRuntimeRef,
    onForegroundActiveChange,
    onForegroundResume,
    auditOpenTabsAgainstRemoteSessions,
    notifyTargetNetworkSignal,
    reportTargetNetworkProbeError,
    bumpFollowResetEpoch,
    networkIdentity,
    foregroundResamplesNetworkIdentity = true,
  } = options;

  const callbacksRef = useRef({
    onForegroundActiveChange,
    onForegroundResume,
    auditOpenTabsAgainstRemoteSessions,
    notifyTargetNetworkSignal,
    reportTargetNetworkProbeError,
    bumpFollowResetEpoch,
    networkIdentity,
    foregroundResamplesNetworkIdentity,
  });
  callbacksRef.current = {
    onForegroundActiveChange,
    onForegroundResume,
    auditOpenTabsAgainstRemoteSessions,
    notifyTargetNetworkSignal,
    reportTargetNetworkProbeError,
    bumpFollowResetEpoch,
    networkIdentity,
    foregroundResamplesNetworkIdentity,
  };
  const foregroundProjectionActiveRef = useRef(true);
  const nativeNetworkGenerationRef = useRef(0);
  const dispatchingNativeNetworkChangeRef = useRef(false);
  const projectForegroundActive = useCallback((active: boolean) => {
return (foregroundProjectionActiveRef.current === active) ? (() => { return; })() : (() => {
foregroundProjectionActiveRef.current = active;
callbacksRef.current.onForegroundActiveChange?.(active);
})();
}, []);
  // Foreground-resume path: re-read the platform status + local interfaces so a
  // network change that happened while hidden (and whose event was dropped) is
  // recovered as a generation change. The immediate same-generation signal is
  // sent first so the existing conservative probe still runs; if the resample
  // observes a real fingerprint change, a follow-up cross-generation signal
  // retires every stale physical transport right away.
  const refreshNetworkIdentityForForeground = useCallback(async () => {
const runtime = callbacksRef.current.networkIdentity;
return (!runtime || callbacksRef.current.foregroundResamplesNetworkIdentity === false) ? (() => {
      return;
    })() : (async () => {
let connected = true;
let connectionType = 'unknown';
try {
      const status = await Network.getStatus();
      connected = status.connected;
      connectionType = status.connectionType;
    } catch {
      // Web/unit environments may not expose getStatus(); fall back to the
      // cached fingerprint and let resample still compare interface truth.
    }
let sample;
try {
      sample = await runtime.resampleWithStatus({ connected, connectionType });
    } catch (error: unknown) {
      const snapshotError = projectNetworkIdentitySnapshotError(error);
      const reportTargetNetworkProbeError = callbacksRef.current.reportTargetNetworkProbeError;
      for (let __policyOnce2 = (Boolean(reportTargetNetworkProbeError)) ? 1 : 0; __policyOnce2-- > 0;) {
        reportTargetNetworkProbeError({
          type: 'TargetNetworkProbeError04NativeSnapshot',
          message: snapshotError.message,
        });
        return;
      }
      runtimeDebug('app.network.identity.native-snapshot-error-owner-missing', {
        message: snapshotError.message,
      });
      return;
    }
((sample.fingerprintChanged) ? (() => {
      callbacksRef.current.notifyTargetNetworkSignal({
        source: 'foreground-resume',
        networkGeneration: sample.generation,
        fingerprintChanged: true,
      });
      runtimeDebug('app.network.identity.generation-changed', {
        source: 'foreground-resume',
        networkGeneration: sample.generation,
      });
    })() : undefined);
})();
}, []);
  const maybeProjectForegroundResume = useCallback((reason: ForegroundResumeSignalReason) => {
const now = Date.now();
((callbacksRef.current.foregroundResamplesNetworkIdentity !== false) ? (() => {
      const runtime = callbacksRef.current.networkIdentity;
      callbacksRef.current.notifyTargetNetworkSignal({
        source: 'foreground-resume',
        ...(runtime ? {
          networkGeneration: runtime.readGeneration(),
          fingerprintChanged: false,
        } : {}),
      });
      void refreshNetworkIdentityForForeground();
    })() : undefined);
const hasSessions = sessionsRef.current.length > 0;
const hasActiveSession = Boolean(openTabStateRef.current.activeSessionId);
const wasHiddenForDecision = (
      foregroundRefreshRuntimeRef.current.wasHidden
      || reason === 'resume'
      || reason === 'appStateChange'
    );
const decision = shouldResumeForeground(
      now,
      foregroundRefreshRuntimeRef.current.lastResumeAt,
      800,
      wasHiddenForDecision,
      hasSessions,
      hasActiveSession,
    );
return (!decision.shouldResume) ? (() => {
      runtimeDebug('app.foreground.resume.skip', {
        reason,
        skipReason: decision.skipReason || null,
        lastResumeAt: foregroundRefreshRuntimeRef.current.lastResumeAt,
        wasHidden: foregroundRefreshRuntimeRef.current.wasHidden,
        hasSessions,
        hasActiveSession,
      });
      return;
    })() : (() => {
foregroundRefreshRuntimeRef.current.wasHidden = false;
foregroundRefreshRuntimeRef.current.lastResumeAt = now;
callbacksRef.current.onForegroundResume?.(reason);
callbacksRef.current.bumpFollowResetEpoch();
void callbacksRef.current.auditOpenTabsAgainstRemoteSessions(reason).catch((error) => {
      console.error('[App] Failed to audit remote session truth on foreground resume:', error);
    });
})();
}, [foregroundRefreshRuntimeRef, openTabStateRef, sessionsRef, refreshNetworkIdentityForForeground]);

  const onNativeForegroundResume = useCallback(() => {
    projectForegroundActive(true);
    maybeProjectForegroundResume('resume');
  }, [maybeProjectForegroundResume, projectForegroundActive]);

  useEffect(() => {
    return subscribeNativeForegroundResume(onNativeForegroundResume);
  }, [onNativeForegroundResume]);

  useEffect(() => {
    return subscribeNativeNetworkChange(() => {
return (dispatchingNativeNetworkChangeRef.current) ? (() => { return; })() : (typeof document !== 'undefined' && document.visibilityState === 'hidden') ? (() => { return; })() : (() => {
const runtime = callbacksRef.current.networkIdentity;
((runtime) ? (() => {
        const sample = runtime.ingestNetworkStatus({ connected: true, connectionType: 'unknown' });
        callbacksRef.current.notifyTargetNetworkSignal({
          source: 'window-online',
          connected: true,
          connectionType: 'unknown',
          networkGeneration: sample.generation,
          fingerprintChanged: true,
        });
      })() : (() => {
        callbacksRef.current.notifyTargetNetworkSignal({
          source: 'window-online',
          connected: true,
          connectionType: 'unknown',
          networkGeneration: ++nativeNetworkGenerationRef.current,
          fingerprintChanged: true,
        });
      })());
runtimeDebug('app.native.network-change', {});
void callbacksRef.current.auditOpenTabsAgainstRemoteSessions('network-status-change').catch(() => undefined);
})();
});
  }, []);

  useEffect(() => {
    const markHidden = () => {
      markForegroundRuntimeHidden(foregroundRefreshRuntimeRef.current, document.visibilityState);
      projectForegroundActive(false);
    };

    const onVisibilityChange = () => {
runtimeDebug('app.visibility.change', {
        visibilityState: document.visibilityState,
        wasHidden: foregroundRefreshRuntimeRef.current.wasHidden,
      });
return (document.visibilityState === 'hidden') ? (() => {
        markHidden();
        return;
      })() : (() => {
((document.visibilityState === 'visible' && foregroundRefreshRuntimeRef.current.wasHidden) ? (() => {
        projectForegroundActive(true);
        maybeProjectForegroundResume('visibilitychange');
      })() : undefined);
})();
};

    const onDocumentResume = () => {
      projectForegroundActive(true);
      runtimeDebug('app.document.resume', {});
      maybeProjectForegroundResume('resume');
    };

    const onNetworkOnline = () => {
return (document.visibilityState === 'hidden') ? (() => {
        runtimeDebug('app.network.online.hidden', {});
        return;
      })() : (() => {
runtimeDebug('app.network.online', {});
const runtime = callbacksRef.current.networkIdentity;
const sample = runtime
        ? runtime.ingestNetworkStatus({ connected: true, connectionType: 'unknown' })
        : null;
callbacksRef.current.notifyTargetNetworkSignal({
        connected: true,
        connectionType: 'unknown',
        source: 'window-online',
        ...(sample ? { networkGeneration: sample.generation, fingerprintChanged: sample.fingerprintChanged } : {}),
      });
})();
};

    const capacitorNetworkListenerHandle = Network.addListener('networkStatusChange', (status) => {
runtimeDebug('app.capacitor.networkStatusChange', {
        connected: status.connected,
        connectionType: status.connectionType,
      });
return (document.visibilityState === 'hidden') ? (() => {
        runtimeDebug('app.capacitor.networkStatusChange.hidden', {
          connected: status.connected,
          connectionType: status.connectionType,
        });
        return;
      })() : (() => {
const runtime = callbacksRef.current.networkIdentity;
const sample = runtime
        ? runtime.ingestNetworkStatus({ connected: status.connected, connectionType: status.connectionType })
        : null;
callbacksRef.current.notifyTargetNetworkSignal({
        connected: status.connected,
        connectionType: status.connectionType,
        source: 'capacitor',
        ...(sample ? { networkGeneration: sample.generation, fingerprintChanged: sample.fingerprintChanged } : {}),
      });
((status.connected && sample?.fingerprintChanged) ? (() => {
        try {
          dispatchingNativeNetworkChangeRef.current = true;
          window.ZTermNativeLifecycle?.notifyNetworkChange?.();
        } finally {
          dispatchingNativeNetworkChangeRef.current = false;
        }
      })() : undefined);
})();
});

    const appStateListenerHandle = CapacitorApp.addListener('appStateChange', ({ isActive }) => {
runtimeDebug('app.capacitor.appStateChange', {
        isActive,
        wasHidden: foregroundRefreshRuntimeRef.current.wasHidden,
      });
return (!isActive) ? (() => {
        markHidden();
        return;
      })() : (() => {
projectForegroundActive(true);
maybeProjectForegroundResume('appStateChange');
})();
});

    document.addEventListener('visibilitychange', onVisibilityChange);
    document.addEventListener('resume', onDocumentResume as EventListener);
    document.addEventListener('pause', markHidden as EventListener);
    window.addEventListener('online', onNetworkOnline);

    return () => {
      void Promise.resolve(appStateListenerHandle)
        .then((listener) => listener?.remove?.())
        .catch((error) => {
          console.warn('[App] Failed to remove app state listener:', error);
        });
      document.removeEventListener('visibilitychange', onVisibilityChange);
      document.removeEventListener('resume', onDocumentResume as EventListener);
      document.removeEventListener('pause', markHidden as EventListener);
      window.removeEventListener('online', onNetworkOnline);
      void Promise.resolve(capacitorNetworkListenerHandle)
        .then((listener) => listener?.remove?.())
        .catch((error) => {
          console.warn('[App] Failed to remove capacitor network listener:', error);
        });
    };
  }, [
    foregroundRefreshRuntimeRef,
    maybeProjectForegroundResume,
    openTabStateRef,
    projectForegroundActive,
  ]);

  useEffect(() => {
    return subscribeSessionStatusSignal((detail) => {
const sessionId = typeof detail?.sessionId === 'string' ? detail.sessionId.trim() : '';
return (!sessionId) ? (() => {
        return;
      })() : (() => {
runtimeDebug('app.session.status', {
        sessionId,
        type: detail?.type || 'unknown',
        message: detail?.message || null,
        activeSessionId: openTabStateRef.current.activeSessionId,
        sessions: sessionsRef.current.map((session) => ({
          id: session.id,
          state: session.state,
          title: session.title,
        })),
      });
((detail?.type === 'closed') ? (() => {
        void callbacksRef.current.auditOpenTabsAgainstRemoteSessions('session-status-closed').catch((error) => {
          console.error('[App] Failed to audit remote session truth after session-status closed:', error);
        });
      })() : undefined);
})();
});
  }, [sessionsRef]);
}
