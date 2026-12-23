// @policy-table
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactElement, type ReactNode } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { TERMINAL_THEME_OPTIONS } from '@zterm/shared/terminal/theme';
import { terminalThemeLabel } from './lib/mobile-ui';
import { ConnectionConfigSection } from './components/settings/ConnectionConfigSection';
import { sessionSemanticOwnersMatch } from '@zterm/shared';
import { AppContent, AppPluginRuntimeErrorView, useAppRuntimeHost } from './App';
import { SessionProvider, subscribeSessionStatusSignal, useSession } from './contexts/SessionContext';
import { createFileHubTransportPort, FileHubDrawer } from './pages/FileHubDrawer';
import { ClipboardHubDrawer } from './pages/ClipboardHubDrawer';
import { readLocalFileHubConfig } from './lib/file-hub-config-client';
import { useAppUpdate } from './hooks/useAppUpdate';
import { useBridgeSettingsStorage } from './hooks/useBridgeSettingsStorage';
import { useAppThemeCssVars } from './pages/useAppThemeCssVars';
import { CONTROL_DEPTH_OPTIONS } from './lib/terminal-shell-skin';
import { useConfigExport } from './hooks/useConfigExport';
import { useScreenOrientationLock } from './hooks/useScreenOrientationLock';
import { useLiveStreamRuntimePort } from './LiveStreamRuntimeAdapter';
import type { WorkspaceStreamSelection } from './hooks/useWorkspaceBook';
import { workspaceStreamHost, workspaceStreamSelection } from './lib/workspace-persistence';
import { useLiveTuiRuntimePort, type LiveTuiRuntimeAdapterResult } from './LiveTuiRuntimeAdapter';
import {
  TERMINAL_FONT_SIZE_OPTIONS,
  TERMINAL_SHELL_SKIN_OPTIONS,
  type BridgeSettings,
} from './lib/bridge-settings';
import type { Host, TraversalRelayDeviceSnapshot } from './lib/types';
import {
  OperatorRegistry,
  resolveShellViewportProfile,
  ShellOverlayOperator,
  TypedEventBus,
  UnifiedFourCornerShell,
  WorkspaceOperator,
  type AnyShellModuleConfig,
  type LiveTerminalConfigBinding,
  type ShellControlEventMap,
} from './lib/shell-skeleton';
import { ModularWorkspaceShell } from './ModularWorkspaceShell';
import type { TerminalTabWizardEntry } from '@zterm/shared/workspace/terminal-tab-wizard';
import {
  createLiveMonitorProbeAdapter,
  type MonitorProbePort,
} from './lib/monitor-probe';
import { createMonitorShellModuleConfig } from './modules/monitor';
import { createStreamShellModuleConfig, type StreamRuntimePort } from './modules/stream';
import { createTuiShellModuleConfig, type TuiRuntimePort } from './modules/tui';
import { useBackgroundLiveSessionHandoff } from './hooks/useOpenTabLifecycleEffects';
import { subscribeNativeForegroundResume } from './lib/native-lifecycle-channel';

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
  readonly singleTrack?: boolean;
  readonly hosts?: readonly Host[];
  readonly onOpenWorkspaceStream?: (selection: WorkspaceStreamSelection) => void;
  readonly onExitModularShell?: () => void;
  readonly viewportOverride?: { readonly widthPx: number; readonly heightPx: number };
  readonly tuiRuntimePortOverride?: TuiRuntimePort;
  readonly streamRuntimePortOverride?: StreamRuntimePort;
  readonly onOpenFileHub?: () => void;
  readonly onOpenClipboardHub?: () => void;
  readonly openConfigRequest?: number;
  readonly newTerminalTabOverride?: TerminalTabWizardEntry;
  readonly disableLiveProvider?: boolean;
}

function registerModuleOperators(
  modules: readonly AnyShellModuleConfig[],
  operatorRegistry: OperatorRegistry,
  eventBus: TypedEventBus<ShellControlEventMap>,
  viewportOverride?: { readonly widthPx: number; readonly heightPx: number },
  tuiRuntimePort?: TuiRuntimePort,
  streamRuntimePort?: StreamRuntimePort,
  monitorProbe?: MonitorProbePort,
): void {
  const getViewportProfile = () =>
    resolveShellViewportProfile({
      widthPx:
        viewportOverride?.widthPx ?? (typeof window !== 'undefined' ? window.innerWidth : 390),
      heightPx:
        viewportOverride?.heightPx ?? (typeof window !== 'undefined' ? window.innerHeight : 844),
    });

  const services: Record<string, unknown> = {};
  ((tuiRuntimePort) ? (() => { services.tuiRuntime = tuiRuntimePort; })() : undefined);
  ((streamRuntimePort) ? (() => { services.streamRuntime = streamRuntimePort; })() : undefined);
  ((monitorProbe) ? (() => { services.monitorProbe = monitorProbe; })() : undefined);

  for (const mod of modules) {
    ((!operatorRegistry.hasOperator(mod.moduleId)) ? (() => {
      operatorRegistry.register(
        mod.moduleId,
        mod.createOperator({
          eventBus,
          getViewportProfile,
          services: Object.keys(services).length > 0 ? services : undefined,
        }),
      );
    })() : undefined);
  }
}

interface ModularShellInnerProps {
  readonly hosts?: readonly Host[];
  readonly onExitModularShell?: () => void;
  readonly viewportOverride?: { readonly widthPx: number; readonly heightPx: number };
  readonly tuiRuntimePort?: TuiRuntimePort;
  readonly streamRuntimePort?: StreamRuntimePort;
  readonly monitorProbe?: MonitorProbePort;
  readonly onVisibleModulesChange?: (hasStream: boolean, hasTui: boolean) => void;
  readonly renderConnectionSection?: () => ReactElement;
  readonly liveTerminalConfig?: LiveTerminalConfigBinding;
  readonly workspaceProfile?: LiveTuiRuntimeAdapterResult['workspaceProfile'];
  readonly newTerminalTab?: LiveTuiRuntimeAdapterResult['newTerminalTab'];
  readonly onOpenFileHub?: () => void;
  readonly onOpenClipboardHub?: () => void;
  readonly openConfigRequest?: number;
  readonly newTerminalTabOverride?: TerminalTabWizardEntry;
}

function ModularShellInner({
  onExitModularShell,
  viewportOverride,
  tuiRuntimePort,
  streamRuntimePort,
  monitorProbe,
  onVisibleModulesChange,
  renderConnectionSection,
  liveTerminalConfig,
  workspaceProfile,
  newTerminalTab,
  onOpenFileHub,
  onOpenClipboardHub,
  openConfigRequest,
  hosts,
  newTerminalTabOverride,
}: ModularShellInnerProps) {
  const [, setRuntimeEpoch] = useState(0);

  const runtime = useMemo(() => {
    const eventBus = new TypedEventBus<ShellControlEventMap>();
    const modules: readonly AnyShellModuleConfig[] = [
      createTuiShellModuleConfig({ runtimePort: tuiRuntimePort }),
      createStreamShellModuleConfig({ runtimePort: streamRuntimePort }),
      createMonitorShellModuleConfig({ probe: monitorProbe }),
    ];
    const operatorRegistry = new OperatorRegistry();
    registerModuleOperators(
      modules,
      operatorRegistry,
      eventBus,
      viewportOverride,
      tuiRuntimePort,
      streamRuntimePort,
      monitorProbe,
    );

    const workspaceOperator = new WorkspaceOperator({
      eventBus,
      initialModuleId: 'tui',
      initialThemeMode: 'dark',
    });
    const overlayOperator = new ShellOverlayOperator(eventBus);

    return {
      eventBus,
      modules,
      operatorRegistry,
      workspaceOperator,
      overlayOperator,
    };
  }, [viewportOverride, tuiRuntimePort, streamRuntimePort]);

  useEffect(() => {
    const needsRebind = runtime.modules.some(
      (mod) => !runtime.operatorRegistry.hasOperator(mod.moduleId),
    );
    ((needsRebind) ? (() => {
      registerModuleOperators(
        runtime.modules,
        runtime.operatorRegistry,
        runtime.eventBus,
        viewportOverride,
        tuiRuntimePort,
        streamRuntimePort,
      );
      setRuntimeEpoch((prev) => prev + 1);
    })() : undefined);
    void runtime.operatorRegistry.startAll();
    const notifyVisibleModules = () => {
      const visibleWindows = runtime.workspaceOperator.getSnapshot().visibleWindows;
      const hasStream = visibleWindows.some((w) => w.moduleId === 'stream');
      const hasTui = visibleWindows.some((w) => w.moduleId === 'tui');
      onVisibleModulesChange?.(hasStream, hasTui);
    };
    notifyVisibleModules();
    const unsubLayout = runtime.workspaceOperator.subscribe(notifyVisibleModules);
    return () => {
      unsubLayout();
      runtime.operatorRegistry.disposeAll('modular-shell-unmount');
    };
  }, [runtime, viewportOverride, tuiRuntimePort, streamRuntimePort, onVisibleModulesChange]);

  return (
    <ModularWorkspaceShell
      modules={runtime.modules}
      eventBus={runtime.eventBus}
      operatorRegistry={runtime.operatorRegistry}
      workspaceOperator={runtime.workspaceOperator}
      overlayOperator={runtime.overlayOperator}
      viewportOverride={viewportOverride}
      onExitModularShell={onExitModularShell}
      renderConnectionSection={renderConnectionSection}
      liveTerminalConfig={liveTerminalConfig}
      workspaceProfile={workspaceProfile}
      newTerminalTab={newTerminalTabOverride ?? newTerminalTab}
      onOpenFileHub={onOpenFileHub}
      onOpenClipboardHub={onOpenClipboardHub}
      openConfigRequest={openConfigRequest}
      hosts={hosts}
      tuiRuntimePort={tuiRuntimePort}
      streamRuntimePort={streamRuntimePort}
    />
  );
}

function LiveSessionModularShell({
  onOpenWorkspaceStream,
  onExitModularShell,
  viewportOverride,
  bridgeSettings,
  setBridgeSettings,
  latestSessionHostsRef,
}: Omit<ModularShellHostProps, 'tuiRuntimePortOverride' | 'disableLiveProvider'> & {
  readonly bridgeSettings: ReturnType<typeof useBridgeSettingsStorage>['settings'];
  readonly setBridgeSettings: ReturnType<typeof useBridgeSettingsStorage>['setSettings'];
  readonly latestSessionHostsRef: MutableRefObject<Host[] | undefined>;
}) {
  const sessionCtx = useSession();
  const { tuiRuntimePort, relayDevices, renderAccessoryOverlays, workspaceProfile, newTerminalTab, hosts, prepareHostSession } = useLiveTuiRuntimePort({
    bridgeSettings,
    setBridgeSettings,
    latestSessionHostsRef,
  });
  const [fileHubOpen, setFileHubOpen] = useState(false);
  const [clipboardHubOpen, setClipboardHubOpen] = useState(false);
  const [openConfigRequest, setOpenConfigRequest] = useState(0);
  const fileHubTransport = useMemo(() => createFileHubTransportPort({
    findConnectedSessionId: (host) => sessionCtx.state.sessions.find(
      (candidate) => candidate.state === 'connected' && sessionSemanticOwnersMatch(host, candidate),
    )?.id ?? null,
    prepareHost: prepareHostSession,
    getSessionState: (sessionId) => sessionCtx.getSession(sessionId),
    subscribeSessionStatus: subscribeSessionStatusSignal,
    sendMessage: (sessionId, msg) => sessionCtx.sendMessageRaw(sessionId, msg),
    subscribeFileTransferMessages: sessionCtx.onFileTransferMessage,
  }), [prepareHostSession, sessionCtx]);
  const openStream = useCallback<NonNullable<Parameters<typeof useLiveStreamRuntimePort>[0]>>((session, target) => {
const host = workspaceStreamHost(latestSessionHostsRef.current ?? [], session);
return (!host) ? (() => { throw new Error('无法确认所选窗口的主机，请重新连接'); })() : (() => {
const selection = workspaceStreamSelection(host.id, target, 'stream');
onOpenWorkspaceStream?.({ ...selection, title: selection.title || selection.ownerName });
})();
}, [latestSessionHostsRef, onOpenWorkspaceStream]);
  const { streamRuntimePort, setHasVisibleStreamPane } = useLiveStreamRuntimePort(onOpenWorkspaceStream ? openStream : undefined);

  const latestMonitorConfigRef = useRef({
    bridgeSettings,
    relayDevices,
  });
  latestMonitorConfigRef.current = { bridgeSettings, relayDevices };

  const monitorProbe = useMemo(
    () =>
      createLiveMonitorProbeAdapter({
        getConfig: () => {
          const ms = latestMonitorConfigRef.current.bridgeSettings.monitorSettings;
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
          const { bridgeSettings: bs, relayDevices: devices } = latestMonitorConfigRef.current;
          const online = devices.filter((d) => d.daemon.connected);
          return {
            relayConfigured: Boolean(bs.traversalRelay?.wsHostUrl?.trim()),
            onlineDeviceCount: online.length,
            totalDeviceCount: devices.length,
            avgRttMs: 0,
          };
        },
      }),
    [],
  );

  const screenOrientationLock = useScreenOrientationLock();
  const { exporting, importing, exportConfig, importConfig } = useConfigExport();
  const { checking: updateChecking, updateStage, checkForUpdates } = useAppUpdate();

  const renderConnectionSection = useCallback(
    () => (
      <ConnectionConfigSection
        settings={bridgeSettings}
        relayDevices={relayDevices}
        onSettingsChange={(updater) => {
          setBridgeSettings(updater);
        }}
        onRemoveDefaultServer={() => {
          setBridgeSettings((current) => ({
            ...current,
            targetHost: '',
            defaultServerId: undefined,
          }));
        }}
        onRelaySettingsChange={(nextRelay) => {
          setBridgeSettings((current) => ({
            ...current,
            traversalRelay: nextRelay,
          }));
        }}
      />
    ),
    [bridgeSettings, relayDevices, setBridgeSettings],
  );

  const fontSizeOptions = useMemo(
    () => TERMINAL_FONT_SIZE_OPTIONS.map((o) => ({ id: o.id, label: o.label, pixels: o.pixels })),
    [],
  );
  const themeOptions = useMemo(
    () => TERMINAL_THEME_OPTIONS.map((t) => ({ id: t.id, label: terminalThemeLabel(t) })),
    [],
  );
  const shellSkinOptions = useMemo(
    () =>
      TERMINAL_SHELL_SKIN_OPTIONS.filter((o) => o.id !== 'blue').map((o) => ({
        id: o.id,
        label: o.label,
      })),
    [],
  );

  const liveTerminalConfig = useMemo<LiveTerminalConfigBinding>(
    () => ({
      widthMode: bridgeSettings.terminalWidthMode,
      onWidthModeChange: (mode) => {
        setBridgeSettings((current) => ({
          ...current,
          terminalWidthMode: mode,
        }));
      },
      fontSize: bridgeSettings.terminalFontSize,
      fontSizeOptions,
      onFontSizeChange: (size) => {
        setBridgeSettings((current) => ({
          ...current,
          terminalFontSize: size as BridgeSettings['terminalFontSize'],
        }));
      },
      themeId: bridgeSettings.terminalThemeId,
      themeOptions,
      onThemeIdChange: (themeId) => {
        setBridgeSettings((current) => ({
          ...current,
          terminalThemeId: themeId as BridgeSettings['terminalThemeId'],
        }));
      },
      shellSkin: bridgeSettings.terminalShellSkin,
      raisedControls: bridgeSettings.raisedControls,
      controlDepthOptions: CONTROL_DEPTH_OPTIONS,
      onRaisedControlsChange: (raisedControls) => {
        setBridgeSettings((current) => ({ ...current, raisedControls }));
      },
      shellSkinOptions,
      onShellSkinChange: (skin) => {
        setBridgeSettings((current) => ({
          ...current,
          terminalShellSkin: skin as BridgeSettings['terminalShellSkin'],
        }));
      },
      orientationLock: Boolean(screenOrientationLock.lockedOrientation),
      onOrientationLockChange: () => {
        screenOrientationLock.requestOrientationSwitch();
      },
      onExportConfig: () => {
        void exportConfig();
      },
      onImportConfig: () => {
        void importConfig();
      },
      configTransferBusy: exporting || importing,
      appUpdateStatus: updateChecking
        ? '检查中...'
        : updateStage && updateStage !== 'idle'
          ? `OTA: ${updateStage}`
          : '检查 OTA 更新',
      onCheckAppUpdate: () => {
        void checkForUpdates();
      },
      monitorRccEndpoint: bridgeSettings.monitorSettings?.rccHealthUrl ?? '',
      monitorRouterUrl: bridgeSettings.monitorSettings?.routerNodes?.[0]?.webUiUrl ?? '',
      monitorVpsEndpoint: bridgeSettings.monitorSettings?.vpsNodes?.[0]?.metricsUrl ?? '',
      monitorAlertBadge: bridgeSettings.monitorSettings?.enableCrossModuleAlertBadge ?? true,
      onMonitorConfigChange: (patch) => {
        setBridgeSettings((current) => {
          const prev = current.monitorSettings ?? {
            enableCrossModuleAlertBadge: true,
            pollIntervalSec: 15 as const,
          };
          return {
            ...current,
            monitorSettings: {
              ...prev,
              ...(patch.rccHealthUrl !== undefined ? { rccHealthUrl: patch.rccHealthUrl } : {}),
              ...(patch.routerWebUiUrl !== undefined
                ? {
                    routerNodes: [
                      {
                        id: 'router-primary',
                        name: 'OpenWrt 路由器',
                        webUiUrl: patch.routerWebUiUrl,
                        metricsUrl: patch.routerWebUiUrl,
                      },
                    ],
                  }
                : {}),
              ...(patch.vpsMetricsUrl !== undefined
                ? {
                    vpsNodes: [
                      {
                        id: 'vps-primary',
                        name: 'VPS 边缘节点',
                        metricsUrl: patch.vpsMetricsUrl,
                      },
                    ],
                  }
                : {}),
              ...(patch.enableCrossModuleAlertBadge !== undefined
                ? { enableCrossModuleAlertBadge: patch.enableCrossModuleAlertBadge }
                : {}),
            },
          };
        });
      },
    }),
    [
      bridgeSettings.terminalFontSize,
      bridgeSettings.terminalShellSkin,
      bridgeSettings.raisedControls,
      bridgeSettings.terminalThemeId,
      bridgeSettings.terminalWidthMode,
      checkForUpdates,
      exportConfig,
      exporting,
      fontSizeOptions,
      importConfig,
      importing,
      screenOrientationLock,
      setBridgeSettings,
      shellSkinOptions,
      themeOptions,
      updateChecking,
      updateStage,
    ],
  );

  return (
    <>
      <ModularShellInner
        onExitModularShell={onExitModularShell}
        viewportOverride={viewportOverride}
        tuiRuntimePort={tuiRuntimePort}
        streamRuntimePort={streamRuntimePort}
        monitorProbe={monitorProbe}
        onVisibleModulesChange={setHasVisibleStreamPane}
        renderConnectionSection={renderConnectionSection}
        liveTerminalConfig={liveTerminalConfig}
        workspaceProfile={workspaceProfile}
        newTerminalTab={newTerminalTab}
        onOpenFileHub={() => setFileHubOpen(true)}
        onOpenClipboardHub={() => setClipboardHubOpen(true)}
        openConfigRequest={openConfigRequest}
        hosts={hosts}
      />
      {renderAccessoryOverlays()}
      <FileHubDrawer
        open={fileHubOpen}
        hosts={hosts}
        transport={fileHubTransport}
        onOpenClipboard={() => {
          setFileHubOpen(false);
          setClipboardHubOpen(true);
        }}
        onOpenSettings={() => setOpenConfigRequest((n) => n + 1)}
        onClose={() => setFileHubOpen(false)}
      />
      <ClipboardHubDrawer
        open={clipboardHubOpen}
        onClose={() => setClipboardHubOpen(false)}
        defaultTab="shared"
        hubHost={(() => {
          const cfg = readLocalFileHubConfig();
          return hosts.find(
            (host) => host.daemonHostId === cfg.defaultStorageDeviceId || host.id === cfg.defaultStorageDeviceId,
          ) ?? hosts[0] ?? null;
        })()}
        hubHosts={hosts}
        onOpenFiles={() => {
          setClipboardHubOpen(false);
          setFileHubOpen(true);
        }}
        hasActiveRemoteTarget={Boolean(tuiRuntimePort.getSnapshot().activeSessionId)}
        onSendTextToRemote={(text) => {
          const activeSessionId = tuiRuntimePort.getSnapshot().activeSessionId;
          activeSessionId ? tuiRuntimePort.sendInput(activeSessionId, text) : undefined;
        }}
      />
    </>
  );
}

function LiveBackgroundHandoff({ appForegroundActive }: { readonly appForegroundActive: boolean }) {
  const sessionCtx = useSession();
  useBackgroundLiveSessionHandoff({
    appForegroundActive,
    liveSessionIds: sessionCtx.state.liveSessionIds,
    setActiveBodySubscriptionSuppressed: sessionCtx.setActiveBodySubscriptionSuppressed,
    setLiveSessionIds: sessionCtx.setLiveSessionIds,
  });
  return null;
}

function ModularSessionProvider({
  bridgeSettings,
  latestSessionHostsRef,
  children,
}: {
  readonly bridgeSettings: ReturnType<typeof useBridgeSettingsStorage>['settings'];
  readonly latestSessionHostsRef: MutableRefObject<Host[] | undefined>;
  readonly children: ReactNode;
}) {
  const [appForegroundActive, setAppForegroundActive] = useState(
    typeof document === 'undefined' || document.visibilityState !== 'hidden',
  );
  const [foregroundResumeEpoch, setForegroundResumeEpoch] = useState(0);
  useEffect(() => {
    let disposed = false;
    let listener: { remove: () => Promise<void> | void } | null = null;
    const markResumed = () => {
      setAppForegroundActive(true);
      setForegroundResumeEpoch((current) => current + 1);
    };
    const handleVisibilityChange = () => {
      const visible = document.visibilityState !== 'hidden';
      setAppForegroundActive(visible);
      (visible ? setForegroundResumeEpoch((current) => current + 1) : undefined);
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    const unsubNativeResume = subscribeNativeForegroundResume(markResumed);
    void Promise.resolve(
      CapacitorApp.addListener('appStateChange', ({ isActive }) => {
        setAppForegroundActive(isActive);
        (isActive ? setForegroundResumeEpoch((current) => current + 1) : undefined);
      }),
    )
      .then((handle) => {
        (disposed ? void handle?.remove() : (() => { listener = handle; })());
      })
      .catch(() => undefined);
    return () => {
      disposed = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      unsubNativeResume();
      (listener ? void listener.remove() : undefined);
    };
  }, []);
  return (
    <SessionProvider
      terminalCacheLines={bridgeSettings.terminalCacheLines}
      bridgeSettings={bridgeSettings}
      appForegroundActive={appForegroundActive}
      foregroundResumeEpoch={foregroundResumeEpoch}
      latestSessionHostsRef={latestSessionHostsRef}
    >
      <LiveBackgroundHandoff appForegroundActive={appForegroundActive} />
      {children}
    </SessionProvider>
  );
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
    const modules: readonly AnyShellModuleConfig[] = [
      createMonitorShellModuleConfig({ probe: monitorProbe }),
    ];
    const operatorRegistry = new OperatorRegistry();
    registerModuleOperators(
      modules,
      operatorRegistry,
      eventBus,
      viewportOverride,
      undefined,
      undefined,
      monitorProbe,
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

function SingleTrackModularApp({
  viewportOverride,
}: Pick<ModularShellHostProps, 'viewportOverride'>) {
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

export function ModularShellHost({
  singleTrack = false,
  onOpenWorkspaceStream,
  onExitModularShell,
  viewportOverride,
  tuiRuntimePortOverride,
  streamRuntimePortOverride,
  onOpenFileHub,
  onOpenClipboardHub,
  newTerminalTabOverride,
  disableLiveProvider,
}: ModularShellHostProps) {
  return (singleTrack && !disableLiveProvider && !tuiRuntimePortOverride) ? (() => {
    return <SingleTrackModularApp viewportOverride={viewportOverride} />;
  })() : (() => {
    return (
      <WorkspaceModularShellHost
        onOpenWorkspaceStream={onOpenWorkspaceStream}
        onExitModularShell={onExitModularShell}
        viewportOverride={viewportOverride}
        tuiRuntimePortOverride={tuiRuntimePortOverride}
        streamRuntimePortOverride={streamRuntimePortOverride}
        onOpenFileHub={onOpenFileHub}
        onOpenClipboardHub={onOpenClipboardHub}
        newTerminalTabOverride={newTerminalTabOverride}
        disableLiveProvider={disableLiveProvider}
      />
    );
  })();
}

function WorkspaceModularShellHost({
  onOpenWorkspaceStream,
  onExitModularShell,
  viewportOverride,
  tuiRuntimePortOverride,
  streamRuntimePortOverride,
  onOpenFileHub,
  onOpenClipboardHub,
  newTerminalTabOverride,
  disableLiveProvider,
}: Omit<ModularShellHostProps, 'singleTrack'>) {
const { settings: bridgeSettings, setSettings: setBridgeSettings } = useBridgeSettingsStorage();
useAppThemeCssVars(bridgeSettings.terminalShellSkin, bridgeSettings.raisedControls);
const latestSessionHostsRef = useRef<Host[] | undefined>(undefined);
return (disableLiveProvider || tuiRuntimePortOverride) ? (() => {
    return (
      <ModularShellInner
        onExitModularShell={onExitModularShell}
        viewportOverride={viewportOverride}
        tuiRuntimePort={tuiRuntimePortOverride}
        streamRuntimePort={streamRuntimePortOverride}
        onOpenFileHub={onOpenFileHub}
        onOpenClipboardHub={onOpenClipboardHub}
        newTerminalTabOverride={newTerminalTabOverride}
      />
    );
  })() : (() => {
return (
    <ModularSessionProvider
      bridgeSettings={bridgeSettings}
      latestSessionHostsRef={latestSessionHostsRef}
    >
      <LiveSessionModularShell
        onOpenWorkspaceStream={onOpenWorkspaceStream}
        onExitModularShell={onExitModularShell}
        viewportOverride={viewportOverride}
        bridgeSettings={bridgeSettings}
        setBridgeSettings={setBridgeSettings}
        latestSessionHostsRef={latestSessionHostsRef}
      />
    </ModularSessionProvider>
  );
})();
}
