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
import type { NativeLocalAddressesSnapshot } from '@zterm/shared';
import {
  invalidateHarmonyLocalAddressesCache,
  readNativeLocalNetworkAddresses,
} from '../plugins/NetworkIdentityPlugin';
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
if ((appForegroundActive === false)) {
setActiveBodySubscriptionSuppressed(true);
clearedLiveSessionIdsRef.current = latestLiveSessionIdsRef.current;
setLiveSessionIds([]);
return;
}
setActiveBodySubscriptionSuppressed(false);
if ((clearedLiveSessionIdsRef.current && clearedLiveSessionIdsRef.current.length > 0)) setLiveSessionIds(clearedLiveSessionIdsRef.current);
clearedLiveSessionIdsRef.current = null;
return undefined;
}, [appForegroundActive, setActiveBodySubscriptionSuppressed, setLiveSessionIds]);
}

const VOLATILE_ADDRESS_PREFIXES = ['fe80:', '169.254.', '127.'] as const;

export function buildLocalAddressesFingerprint(
  snapshot: NativeLocalAddressesSnapshot | null | undefined,
): string | null {
  if (!snapshot || !Array.isArray(snapshot.addresses) || snapshot.addresses.length === 0) {
    return null;
  }
  const stable = snapshot.addresses
    .map((entry) => (typeof entry?.address === 'string' ? entry.address.trim().toLowerCase() : ''))
    .filter((addr) => addr.length > 0 && addr !== '::1' && !VOLATILE_ADDRESS_PREFIXES.some((prefix) => addr.startsWith(prefix)))
    .sort();
  if (stable.length === 0) return null;
  return `${snapshot.connected ? '1' : '0'}|${snapshot.connectionType || 'unknown'}|${Array.from(new Set(stable)).join(',')}`;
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
  const lastNativeNetworkFingerprintRef = useRef<string | null>(null);
  const dispatchingNativeNetworkChangeRef = useRef(false);
  const projectForegroundActive = useCallback((active: boolean) => {
if ((foregroundProjectionActiveRef.current === active)) return undefined;
foregroundProjectionActiveRef.current = active;
callbacksRef.current.onForegroundActiveChange?.(active);
return undefined;
}, []);
  // Foreground-resume path: re-read the platform status + local interfaces so a
  // network change that happened while hidden (and whose event was dropped) is
  // recovered as a generation change. The immediate same-generation signal is
  // sent first so the existing conservative probe still runs; if the resample
  // observes a real fingerprint change, a follow-up cross-generation signal
  // retires every stale physical transport right away.
  const refreshNetworkIdentityForForeground = useCallback(async () => {
const runtime = callbacksRef.current.networkIdentity;
return (!runtime || callbacksRef.current.foregroundResamplesNetworkIdentity === false) ? undefined : (async () => {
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
      if ((Boolean(reportTargetNetworkProbeError))) {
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
if ((sample.fingerprintChanged)) {
  callbacksRef.current.notifyTargetNetworkSignal({
    source: 'foreground-resume',
    networkGeneration: sample.generation,
    fingerprintChanged: true,
  });
  runtimeDebug('app.network.identity.generation-changed', {
    source: 'foreground-resume',
    networkGeneration: sample.generation,
  });
}
})();
}, []);
  const maybeProjectForegroundResume = useCallback((reason: ForegroundResumeSignalReason) => {
const now = Date.now();
if ((callbacksRef.current.foregroundResamplesNetworkIdentity !== false)) {
  const runtime = callbacksRef.current.networkIdentity;
  callbacksRef.current.notifyTargetNetworkSignal({
    source: 'foreground-resume',
    ...(runtime ? {
      networkGeneration: runtime.readGeneration(),
      fingerprintChanged: false,
    } : {}),
  });
  void refreshNetworkIdentityForForeground();
}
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
if ((!decision.shouldResume)) {
runtimeDebug('app.foreground.resume.skip', {
  reason,
  skipReason: decision.skipReason || null,
  lastResumeAt: foregroundRefreshRuntimeRef.current.lastResumeAt,
  wasHidden: foregroundRefreshRuntimeRef.current.wasHidden,
  hasSessions,
  hasActiveSession,
});
return;
}
foregroundRefreshRuntimeRef.current.wasHidden = false;
foregroundRefreshRuntimeRef.current.lastResumeAt = now;
callbacksRef.current.onForegroundResume?.(reason);
callbacksRef.current.bumpFollowResetEpoch();
void callbacksRef.current.auditOpenTabsAgainstRemoteSessions(reason).catch((error) => {
      console.error('[App] Failed to audit remote session truth on foreground resume:', error);
    });
return undefined;
}, [foregroundRefreshRuntimeRef, openTabStateRef, sessionsRef, refreshNetworkIdentityForForeground]);

  const onNativeForegroundResume = useCallback(() => {
    projectForegroundActive(true);
    maybeProjectForegroundResume('resume');
  }, [maybeProjectForegroundResume, projectForegroundActive]);

  useEffect(() => subscribeNativeForegroundResume(onNativeForegroundResume), [onNativeForegroundResume]);

  useEffect(() => subscribeNativeNetworkChange(() => {
    invalidateHarmonyLocalAddressesCache();
    if (dispatchingNativeNetworkChangeRef.current) return undefined;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return undefined;
    void (async () => {
      let snapshot: NativeLocalAddressesSnapshot = {
        connected: true,
        connectionType: 'unknown',
        addresses: [],
      };
      try {
        snapshot = await readNativeLocalNetworkAddresses();
      } catch {
        // Fall through with empty addresses so we probe conservatively instead of killing.
      }
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (snapshot.connected === false) {
        runtimeDebug('app.native.network-change.offline', {
          connectionType: snapshot.connectionType || 'unknown',
        });
        return;
      }
      const fp = buildLocalAddressesFingerprint(snapshot);
      const runtime = callbacksRef.current.networkIdentity;
      let reallyChanged = false;
      if (fp !== null) {
        if (lastNativeNetworkFingerprintRef.current === null) {
          lastNativeNetworkFingerprintRef.current = fp;
          reallyChanged = false;
        } else if (lastNativeNetworkFingerprintRef.current === fp) {
          reallyChanged = false;
        } else {
          lastNativeNetworkFingerprintRef.current = fp;
          reallyChanged = true;
        }
      }
      const connectionType = snapshot.connectionType || 'unknown';
      if (runtime) {
        const sample = runtime.ingestNetworkStatus({ connected: true, connectionType });
        const fingerprintChanged = fp !== null ? reallyChanged : sample.fingerprintChanged;
        const networkGeneration = fingerprintChanged
          ? Math.max(sample.generation, ++nativeNetworkGenerationRef.current)
          : sample.generation;
        callbacksRef.current.notifyTargetNetworkSignal({
          source: 'capacitor',
          connected: true,
          connectionType,
          networkGeneration,
          fingerprintChanged,
        });
        runtimeDebug('app.native.network-change', { fingerprintChanged, connectionType });
        if (fingerprintChanged) {
          void callbacksRef.current.auditOpenTabsAgainstRemoteSessions('network-status-change').catch(() => undefined);
        }
        return;
      }
      const networkGeneration = reallyChanged
        ? ++nativeNetworkGenerationRef.current
        : nativeNetworkGenerationRef.current;
      callbacksRef.current.notifyTargetNetworkSignal({
        source: 'capacitor',
        connected: true,
        connectionType,
        networkGeneration,
        fingerprintChanged: reallyChanged,
      });
      runtimeDebug('app.native.network-change', { fingerprintChanged: reallyChanged, connectionType });
      if (reallyChanged) {
        void callbacksRef.current.auditOpenTabsAgainstRemoteSessions('network-status-change').catch(() => undefined);
      }
    })();
    return undefined;
  }), []);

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
if ((document.visibilityState === 'hidden')) {
markHidden();
return;
}
if ((document.visibilityState === 'visible' && foregroundRefreshRuntimeRef.current.wasHidden)) {
  projectForegroundActive(true);
  maybeProjectForegroundResume('visibilitychange');
}
return undefined;
};

    const onDocumentResume = () => {
      projectForegroundActive(true);
      runtimeDebug('app.document.resume', {});
      maybeProjectForegroundResume('resume');
    };

    const onNetworkOnline = () => {
if ((document.visibilityState === 'hidden')) {
runtimeDebug('app.network.online.hidden', {});
return;
}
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
return undefined;
};

    const capacitorNetworkListenerHandle = Network.addListener('networkStatusChange', (status) => {
runtimeDebug('app.capacitor.networkStatusChange', {
        connected: status.connected,
        connectionType: status.connectionType,
      });
if ((document.visibilityState === 'hidden')) {
runtimeDebug('app.capacitor.networkStatusChange.hidden', {
  connected: status.connected,
  connectionType: status.connectionType,
});
return;
}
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
if ((status.connected && sample?.fingerprintChanged)) try {
    dispatchingNativeNetworkChangeRef.current = true;
    window.ZTermNativeLifecycle?.notifyNetworkChange?.();
  } finally {
    dispatchingNativeNetworkChangeRef.current = false;
  }
return undefined;
});

    const appStateListenerHandle = CapacitorApp.addListener('appStateChange', ({ isActive }) => {
runtimeDebug('app.capacitor.appStateChange', {
        isActive,
        wasHidden: foregroundRefreshRuntimeRef.current.wasHidden,
      });
if ((!isActive)) {
markHidden();
return;
}
projectForegroundActive(true);
maybeProjectForegroundResume('appStateChange');
return undefined;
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

  useEffect(() => subscribeSessionStatusSignal((detail) => {
const sessionId = typeof detail?.sessionId === 'string' ? detail.sessionId.trim() : '';
if ((!sessionId)) return undefined;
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
if ((detail?.type === 'closed')) void callbacksRef.current.auditOpenTabsAgainstRemoteSessions('session-status-closed').catch((error) => {
    console.error('[App] Failed to audit remote session truth after session-status closed:', error);
  });
return undefined;
}), [sessionsRef]);
}
