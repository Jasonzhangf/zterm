// @policy-table
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { AppContent, AppPluginRuntimeErrorView, useAppRuntimeHost } from './App';
import { SessionProvider } from './contexts/SessionContext';
import type { BridgeSettings } from './lib/bridge-settings';
import { createLiveMonitorProbeAdapter } from './lib/monitor-probe';
import {
  OperatorRegistry,
  resolveShellViewportProfile,
  ShellOverlayOperator,
  TypedEventBus,
  UnifiedFourCornerShell,
  WorkspaceOperator,
  type AnyShellModuleConfig,
  type ShellControlEventMap,
} from './lib/shell-skeleton';
import type { TraversalRelayDeviceSnapshot } from './lib/types';
import { createMonitorShellModuleConfig } from './modules/monitor';

export type SingleTrackShellSurface = 'workspace' | 'monitor';

export interface SingleTrackSurfaceSpec {
  readonly workspaceBlocked: boolean;
  readonly monitorVisible: boolean;
}

export const SINGLE_TRACK_SURFACE_TABLE: Readonly<Record<SingleTrackShellSurface, SingleTrackSurfaceSpec>> = Object.freeze({
  workspace: Object.freeze({ workspaceBlocked: false, monitorVisible: false }),
  monitor: Object.freeze({ workspaceBlocked: true, monitorVisible: true }),
});

export function resolveSingleTrackSurface(
  surface: SingleTrackShellSurface,
  table: Readonly<Record<SingleTrackShellSurface, SingleTrackSurfaceSpec>> = SINGLE_TRACK_SURFACE_TABLE,
): SingleTrackSurfaceSpec {
  return table[surface];
}

export interface ModularShellHostProps {
  readonly viewportOverride?: { readonly widthPx: number; readonly heightPx: number };
}

function SingleTrackMonitorOverlay({
  bridgeSettings,
  relayDevicesRef,
  viewportOverride,
  onReturnToWorkspace,
}: {
  readonly bridgeSettings: BridgeSettings;
  readonly relayDevicesRef: MutableRefObject<TraversalRelayDeviceSnapshot[]>;
  readonly viewportOverride?: { readonly widthPx: number; readonly heightPx: number };
  readonly onReturnToWorkspace: () => void;
}) {
  const latestBridgeSettingsRef = useRef(bridgeSettings);
  latestBridgeSettingsRef.current = bridgeSettings;

  const monitorProbe = useMemo(
    () =>
      createLiveMonitorProbeAdapter({
        getConfig: () => {
          const ms = latestBridgeSettingsRef.current.monitorSettings;
          return {
            rccHealthUrl: ms?.rccHealthUrl,
            routerNodes: ms?.routerNodes ?? [
              { id: 'router-primary', name: 'OpenWrt 路由器' },
            ],
            vpsNodes: ms?.vpsNodes ?? [{ id: 'vps-primary', name: 'VPS 边缘节点' }],
            enableCrossModuleAlertBadge: ms?.enableCrossModuleAlertBadge ?? true,
            pollIntervalSec: ms?.pollIntervalSec ?? 15,
          };
        },
        getRelaySnapshot: () => {
          const bs = latestBridgeSettingsRef.current;
          const devices = relayDevicesRef.current;
          const online = devices.filter((d) => d.daemon.connected);
          return {
            relayConfigured: Boolean(bs.traversalRelay?.wsHostUrl?.trim()),
            onlineDeviceCount: online.length,
            totalDeviceCount: devices.length,
            avgRttMs: 0,
          };
        },
      }),
    [relayDevicesRef],
  );

  const runtime = useMemo(() => {
    const eventBus = new TypedEventBus<ShellControlEventMap>();
    const monitorModule = createMonitorShellModuleConfig({ probe: monitorProbe });
    const modules: readonly AnyShellModuleConfig[] = [monitorModule];
    const operatorRegistry = new OperatorRegistry();
    const getViewportProfile = () =>
      resolveShellViewportProfile({
        widthPx: viewportOverride?.widthPx ?? (typeof window !== 'undefined' ? window.innerWidth : 390),
        heightPx: viewportOverride?.heightPx ?? (typeof window !== 'undefined' ? window.innerHeight : 844),
      });
    operatorRegistry.register(
      monitorModule.moduleId,
      monitorModule.createOperator({
        eventBus,
        getViewportProfile,
        services: { monitorProbe },
      }),
    );
    const workspaceOperator = new WorkspaceOperator({
      eventBus,
      initialModuleId: 'monitor',
      initialThemeMode: 'dark',
    });
    const overlayOperator = new ShellOverlayOperator(eventBus);
    return { eventBus, modules, operatorRegistry, workspaceOperator, overlayOperator };
  }, [monitorProbe, viewportOverride]);

  useEffect(() => {
    void runtime.operatorRegistry.startAll();
    return () => {
      runtime.operatorRegistry.disposeAll('single-track-monitor-unmount');
    };
  }, [runtime]);

  useEffect(() => {
    return (typeof window === 'undefined') ? (() => { return; })() : (() => {
      const handleKeyDown = (event: KeyboardEvent) => {
        for (let __policyOnce1 = (event.key === 'Escape' && runtime.overlayOperator.getSnapshot().activeCorner === null) ? 1 : 0; __policyOnce1-- > 0;) {
          event.preventDefault();
          onReturnToWorkspace();
        }
      };
      window.addEventListener('keydown', handleKeyDown);
      return () => window.removeEventListener('keydown', handleKeyDown);
    })();
  }, [onReturnToWorkspace, runtime]);

  return (
    <div
      data-testid="single-track-monitor-overlay"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 240,
        background: 'var(--zterm-shell-bg, #0d1117)',
      }}
    >
      <UnifiedFourCornerShell
        modules={runtime.modules}
        eventBus={runtime.eventBus}
        operatorRegistry={runtime.operatorRegistry}
        workspaceOperator={runtime.workspaceOperator}
        overlayOperator={runtime.overlayOperator}
        viewportOverride={viewportOverride}
      />
      <button
        type="button"
        data-testid="single-track-return-workspace-btn"
        onClick={onReturnToWorkspace}
        style={{
          position: 'fixed',
          top: 'max(10px, env(safe-area-inset-top, 0px))',
          right: 'max(12px, env(safe-area-inset-right, 0px))',
          zIndex: 250,
          height: 32,
          padding: '0 12px',
          borderRadius: 999,
          border: '1px solid rgba(56, 212, 125, 0.45)',
          background: 'rgba(16, 20, 28, 0.88)',
          color: '#38d47d',
          fontSize: 12,
          fontWeight: 700,
          cursor: 'pointer',
          backdropFilter: 'blur(12px)',
        }}
      >
        返回工作台
      </button>
    </div>
  );
}

export function ModularShellHost({ viewportOverride }: ModularShellHostProps = {}) {
  const runtime = useAppRuntimeHost();
  const [activeSurface, setActiveSurface] = useState<SingleTrackShellSurface>('workspace');
  const relayDevicesRef = useRef<TraversalRelayDeviceSnapshot[]>([]);
  const handleRelayDevicesSnapshot = useCallback((devices: TraversalRelayDeviceSnapshot[]) => {
    relayDevicesRef.current = devices;
  }, []);
  const handleOpenMonitor = useCallback(() => setActiveSurface('monitor'), []);
  const handleReturnToWorkspace = useCallback(() => setActiveSurface('workspace'), []);
  const surfaceSpec = resolveSingleTrackSurface(activeSurface);

  return (runtime.pluginRuntimeError) ? (() => {
    return <AppPluginRuntimeErrorView error={runtime.pluginRuntimeError} />;
  })() : (() => {
    return (
      <SessionProvider
        terminalCacheLines={runtime.bridgeSettings.terminalCacheLines}
        bridgeSettings={runtime.bridgeSettings}
        appForegroundActive={runtime.appForegroundActive}
        foregroundResumeEpoch={runtime.foregroundResumeEpoch}
        latestSessionHostsRef={runtime.latestSessionHostsRef}
        networkIdentity={runtime.networkIdentityRuntime}
      >
        <AppContent
          bridgeSettings={runtime.bridgeSettings}
          setBridgeSettings={runtime.setBridgeSettings}
          appForegroundActive={runtime.appForegroundActive}
          onForegroundActiveChange={runtime.setAppForegroundActive}
          onForegroundResume={runtime.handleForegroundResume}
          latestSessionHostsRef={runtime.latestSessionHostsRef}
          networkIdentity={runtime.networkIdentityRuntime}
          shellOverlayBlocked={surfaceSpec.workspaceBlocked}
          onOpenMonitor={handleOpenMonitor}
          onRelayDevicesSnapshot={handleRelayDevicesSnapshot}
          renderDebugConsole={runtime.debugConsoleRender}
          renderFileBrowser={runtime.fileBrowserRender}
          renderSettingsUpdate={runtime.settingsUpdateRender}
          renderRemoteWindow={runtime.remoteWindowRender}
          renderQuickBar={runtime.quickBarRender}
          renderTerminalShell={runtime.terminalShellRender}
        />
        {surfaceSpec.monitorVisible ? (
          <SingleTrackMonitorOverlay
            bridgeSettings={runtime.bridgeSettings}
            relayDevicesRef={relayDevicesRef}
            viewportOverride={viewportOverride}
            onReturnToWorkspace={handleReturnToWorkspace}
          />
        ) : null}
      </SessionProvider>
    );
  })();
}
