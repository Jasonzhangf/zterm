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
import { MockMonitorStage } from './modules/monitor/MockMonitorViews';
import { SETTINGS_NAVIGATION_HANDOFF_SESSION_TABLE } from './lib/mobile-ui';
import { resolveEffectiveTerminalShellSkin } from './lib/terminal-shell-skin';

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
  onOpenLogin,
}: {
  readonly bridgeSettings: BridgeSettings;
  readonly relayDevicesRef: MutableRefObject<TraversalRelayDeviceSnapshot[]>;
  readonly viewportOverride?: { readonly widthPx: number; readonly heightPx: number };
  readonly onReturnToWorkspace: () => void;
  readonly onOpenLogin: () => void;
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
    const monitorModule = createMonitorShellModuleConfig({
      probe: monitorProbe,
      StageComponent: (stageProps) => (
        <MockMonitorStage {...stageProps} onOpenLogin={onOpenLogin} />
      ),
    });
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
    const initialThemeMode = resolveEffectiveTerminalShellSkin(latestBridgeSettingsRef.current.terminalShellSkin) === 'light'
      ? 'light'
      : 'dark';
    const workspaceOperator = new WorkspaceOperator({
      eventBus,
      initialModuleId: 'monitor',
      initialThemeMode,
    });
    const overlayOperator = new ShellOverlayOperator(eventBus);
    return { eventBus, modules, operatorRegistry, workspaceOperator, overlayOperator };
  }, [monitorProbe, onOpenLogin, viewportOverride]);

  useEffect(() => {
    void runtime.operatorRegistry.startAll();
    return () => {
      runtime.operatorRegistry.disposeAll('single-track-monitor-unmount');
    };
  }, [runtime]);

  useEffect(() => {
        if ((typeof window === 'undefined')) return undefined;
        const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.key === 'Escape' && runtime.overlayOperator.getSnapshot().activeCorner === null)) {
        event.preventDefault();
        onReturnToWorkspace();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onReturnToWorkspace, runtime]);

  return (
    <div
      data-testid="single-track-monitor-overlay"
      className="single-track-monitor-overlay"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 240,
        background: 'var(--zterm-shell-bg, #0d1117)',
      }}
    >
      <header
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
          flex: '0 0 auto',
          padding: 'max(8px, var(--zterm-native-safe-top, 0px), env(safe-area-inset-top, 0px)) max(12px, env(safe-area-inset-right, 0px)) 8px max(12px, env(safe-area-inset-left, 0px))',
          borderBottom: '1px solid var(--zterm-panel-border, rgba(255,255,255,0.12))',
          background: 'var(--zterm-shell-bg, #0d1117)',
          zIndex: 250,
        }}
      >
        <span style={{ fontSize: 15, fontWeight: 600, color: 'var(--zterm-panel-text, #f2f5fa)' }}>
          系统监控
        </span>
        <button
          type="button"
          data-testid="single-track-return-workspace-btn"
          onClick={onReturnToWorkspace}
          style={{
            minHeight: 36,
            padding: '0 14px',
            borderRadius: 999,
            border: '1px solid rgba(56, 212, 125, 0.45)',
            background: 'rgba(16, 20, 28, 0.88)',
            color: '#38d47d',
            fontSize: 13,
            fontWeight: 600,
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          返回工作台
        </button>
      </header>
      <UnifiedFourCornerShell
        modules={runtime.modules}
        eventBus={runtime.eventBus}
        operatorRegistry={runtime.operatorRegistry}
        workspaceOperator={runtime.workspaceOperator}
        overlayOperator={runtime.overlayOperator}
        viewportOverride={viewportOverride}
      />
    </div>
  );
}

export function ModularShellHost({ viewportOverride }: ModularShellHostProps = {}) {
  const runtime = useAppRuntimeHost();
  const [activeSurface, setActiveSurface] = useState<SingleTrackShellSurface>('workspace');
  const relayDevicesRef = useRef<TraversalRelayDeviceSnapshot[]>([]);
  const openSettingsFromMonitorRef = useRef<(() => void) | null>(null);
  const handleRelayDevicesSnapshot = useCallback((devices: TraversalRelayDeviceSnapshot[]) => {
    relayDevicesRef.current = devices;
  }, []);
  const handleOpenMonitor = useCallback(() => setActiveSurface('monitor'), []);
  const handleReturnToWorkspace = useCallback(() => setActiveSurface('workspace'), []);
  const handleOpenLoginFromMonitor = useCallback(() => {
    SETTINGS_NAVIGATION_HANDOFF_SESSION_TABLE.initialCategory.write('connection');
    SETTINGS_NAVIGATION_HANDOFF_SESSION_TABLE.expandRelayLogin.write(true);
    setActiveSurface('workspace');
    openSettingsFromMonitorRef.current?.();
  }, []);
  const surfaceSpec = resolveSingleTrackSurface(activeSurface);

  return (runtime.pluginRuntimeError) ? (<AppPluginRuntimeErrorView error={runtime.pluginRuntimeError} />) : ((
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
          onRegisterOpenSettings={(fn) => { openSettingsFromMonitorRef.current = fn; }}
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
            onOpenLogin={handleOpenLoginFromMonitor}
          />
        ) : null}
      </SessionProvider>
    ));
}
