import { useEffect } from 'react';
import { registerClientDebugSnapshotSource } from '../lib/client-debug-snapshot';
import { compileDagpipeAllPhases, isDagpipeNativeCapable } from '../lib/dagpipe-native-client';
import type { AppUpdateManifest, AppUpdatePreferences } from '../lib/app-update';
import type { Session } from '../lib/types';

export interface UseAppDebugSnapshotOptions {
  pageKind: string;
  activeRuntimeSessionId: string | null;
  sessions: Session[];
  sessionIds: string[];
  terminalActiveSession: Session | null;
  relayAccessToken?: string;
  runtimeVersionCode: number | null;
  appUpdatePreferences: AppUpdatePreferences;
  updateStage: string;
  updateChecking: boolean;
  updateInstalling: boolean;
  updateError: string | null;
  latestManifest: AppUpdateManifest | null;
  availableManifest: AppUpdateManifest | null;
}

/**
 * Single owner for registering the `app-shell` client debug snapshot source
 * and running the one-shot native DAGpipe compile probe on device startup.
 */
export function useAppDebugSnapshot({
  pageKind,
  activeRuntimeSessionId,
  sessions,
  sessionIds,
  terminalActiveSession,
  relayAccessToken,
  runtimeVersionCode,
  appUpdatePreferences,
  updateStage,
  updateChecking,
  updateInstalling,
  updateError,
  latestManifest,
  availableManifest,
}: UseAppDebugSnapshotOptions): void {
  useEffect(() => registerClientDebugSnapshotSource('app-shell', () => ({
    page: pageKind,
    activeRuntimeSessionId,
    runtimeSessionIds: sessions.map((session) => session.id),
    terminalSessionIds: sessionIds,
    terminalActiveSessionId: terminalActiveSession?.id || null,
    terminalActiveSessionRoute: {
      resolvedPath: terminalActiveSession?.resolvedPath || null,
      resolvedRelayTransport: terminalActiveSession?.resolvedRelayTransport || null,
      resolvedEndpoint: terminalActiveSession?.resolvedEndpoint || null,
      selectedIcePair: terminalActiveSession?.selectedIcePair || null,
      lastConnectStage: terminalActiveSession?.lastConnectStage || null,
      lastError: terminalActiveSession?.lastError || null,
    },
    relayConfigured: Boolean(relayAccessToken),
    runtimeVersionCode,
    appUpdateStage: appUpdatePreferences.manifestUrl.trim() ? updateStage : 'idle',
    updateChecking,
    updateInstalling,
    updateError,
    updateManifestUrlConfigured: Boolean(appUpdatePreferences.manifestUrl.trim()),
    updateManifestSource: appUpdatePreferences.manifestSource || 'none',
    updateAutoCheckOnLaunch: Boolean(appUpdatePreferences.autoCheckOnLaunch),
    latestManifestVersionCode: latestManifest?.versionCode || null,
    latestManifestVersionName: latestManifest?.versionName || null,
    availableManifestVersionCode: availableManifest?.versionCode || null,
    availableManifestVersionName: availableManifest?.versionName || null,
  })), [
    activeRuntimeSessionId,
    appUpdatePreferences.autoCheckOnLaunch,
    appUpdatePreferences.manifestSource,
    appUpdatePreferences.manifestUrl,
    availableManifest?.versionCode,
    availableManifest?.versionName,
    latestManifest?.versionCode,
    latestManifest?.versionName,
    pageKind,
    relayAccessToken,
    runtimeVersionCode,
    sessionIds,
    sessions,
    terminalActiveSession,
    updateChecking,
    updateError,
    updateInstalling,
    updateStage,
  ]);

  useEffect(() => {
    if (!isDagpipeNativeCapable()) {
      return;
    }
    let cancelled = false;
    void compileDagpipeAllPhases().then((result) => {
      if (cancelled) {
        return;
      }
      if (!result.ok) {
        // eslint-disable-next-line no-console
        console.error('[dagpipe] all-phase native compile failed', result.error);
        return;
      }
      // Real native entry on device: the Rust core compiles all four approved
      // Android/daemon graphs in the installed runtime before the app proceeds.
      // eslint-disable-next-line no-console
      console.log('[dagpipe] all-phase native compiled', {
        graphs: result.graphs,
      });
    }).catch((error: unknown) => {
      if (cancelled) {
        return;
      }
      // eslint-disable-next-line no-console
      console.error('[dagpipe] all-phase native compile failed', error);
    });
    return () => {
      cancelled = true;
    };
  }, []);
}
