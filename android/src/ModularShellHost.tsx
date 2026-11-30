import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactElement } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { TERMINAL_THEME_OPTIONS } from '@zterm/shared/terminal/theme';
import { ConnectionConfigSection } from './components/settings/ConnectionConfigSection';
import { SessionProvider, useSession } from './contexts/SessionContext';
import { useAppUpdate } from './hooks/useAppUpdate';
import { useAttachmentNotifications } from './hooks/useAttachmentNotifications';
import { useBridgeSettingsStorage } from './hooks/useBridgeSettingsStorage';
import { useConfigExport } from './hooks/useConfigExport';
import { useBackgroundLiveSessionHandoff } from './hooks/useOpenTabLifecycleEffects';
import { useScreenOrientationLock } from './hooks/useScreenOrientationLock';
import { useLiveStreamRuntimePort } from './LiveStreamRuntimeAdapter';
import { useLiveTuiRuntimePort } from './LiveTuiRuntimeAdapter';
import type { AppUpdateManifestCandidate, AppUpdateRouteSnapshot } from './lib/app-update';
import { buildAppUpdateManifestCandidates } from './lib/app-update-relay-manifest';
import { APP_VERSION } from './lib/app-version';
import {
  TERMINAL_FONT_SIZE_OPTIONS,
  TERMINAL_SHELL_SKIN_OPTIONS,
  type BridgeSettings,
} from './lib/bridge-settings';
import type { Host } from './lib/types';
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
import {
  createLiveMonitorProbeAdapter,
  type MonitorProbePort,
} from './lib/monitor-probe';
import { createMonitorShellModuleConfig } from './modules/monitor';
import { createStreamShellModuleConfig, type StreamRuntimePort } from './modules/stream';
import { createTuiShellModuleConfig, type TuiRuntimePort } from './modules/tui';

export interface ModularShellHostProps {
  readonly onExitModularShell?: () => void;
  readonly viewportOverride?: { readonly widthPx: number; readonly heightPx: number };
  readonly tuiRuntimePortOverride?: TuiRuntimePort;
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
  if (tuiRuntimePort) services.tuiRuntime = tuiRuntimePort;
  if (streamRuntimePort) services.streamRuntime = streamRuntimePort;
  if (monitorProbe) services.monitorProbe = monitorProbe;

  for (const mod of modules) {
    if (!operatorRegistry.hasOperator(mod.moduleId)) {
      operatorRegistry.register(
        mod.moduleId,
        mod.createOperator({
          eventBus,
          getViewportProfile,
          services: Object.keys(services).length > 0 ? services : undefined,
        }),
      );
    }
  }
}

interface ModularShellInnerProps {
  readonly onExitModularShell?: () => void;
  readonly viewportOverride?: { readonly widthPx: number; readonly heightPx: number };
  readonly tuiRuntimePort?: TuiRuntimePort;
  readonly streamRuntimePort?: StreamRuntimePort;
  readonly monitorProbe?: MonitorProbePort;
  readonly onVisibleModulesChange?: (hasStream: boolean, hasTui: boolean) => void;
  readonly renderConnectionSection?: () => ReactElement;
  readonly liveTerminalConfig?: LiveTerminalConfigBinding;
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
    if (needsRebind) {
      registerModuleOperators(
        runtime.modules,
        runtime.operatorRegistry,
        runtime.eventBus,
        viewportOverride,
        tuiRuntimePort,
        streamRuntimePort,
      );
      setRuntimeEpoch((prev) => prev + 1);
    }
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
    <UnifiedFourCornerShell
      modules={runtime.modules}
      eventBus={runtime.eventBus}
      operatorRegistry={runtime.operatorRegistry}
      workspaceOperator={runtime.workspaceOperator}
      overlayOperator={runtime.overlayOperator}
      viewportOverride={viewportOverride}
      onExitModularShell={onExitModularShell}
      renderConnectionSection={renderConnectionSection}
      liveTerminalConfig={liveTerminalConfig}
    />
  );
}

function LiveSessionModularShell({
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
  const { tuiRuntimePort, relayDevices, renderAccessoryOverlays } = useLiveTuiRuntimePort({
    bridgeSettings,
    setBridgeSettings,
    latestSessionHostsRef,
  });
  const { streamRuntimePort, setHasVisibleStreamPane } = useLiveStreamRuntimePort();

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
  const {
    state: sessionState,
    getActiveSession,
    getPendingAttachments,
    setActiveBodySubscriptionSuppressed,
    setLiveSessionIds,
  } = useSession();
  const [appForegroundActive, setAppForegroundActive] = useState<boolean>(() =>
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden',
  );
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const syncVisibility = () => {
      setAppForegroundActive(document.visibilityState !== 'hidden');
    };
    document.addEventListener('visibilitychange', syncVisibility);
    let active = true;
    let stateHandle: { remove: () => Promise<void> } | null = null;
    if (Capacitor.isNativePlatform()) {
      void Promise.resolve(
        CapacitorApp.addListener('appStateChange', ({ isActive }) => {
          if (active) setAppForegroundActive(isActive);
        }),
      )
        .then((listener) => {
          if (active) stateHandle = listener;
          else void listener.remove().catch(() => {});
        })
        .catch(() => {});
    }
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', syncVisibility);
      void stateHandle?.remove().catch(() => {});
    };
  }, []);

  useAttachmentNotifications({ getPendingAttachments });
  useBackgroundLiveSessionHandoff({
    appForegroundActive,
    liveSessionIds: sessionState.liveSessionIds || [],
    setActiveBodySubscriptionSuppressed,
    setLiveSessionIds,
  });

  const activeSession = getActiveSession();
  const appUpdateRouteRef = useRef<AppUpdateRouteSnapshot | undefined>(undefined);
  const appUpdateManifestCandidatesRef = useRef<AppUpdateManifestCandidate[]>([]);
  appUpdateRouteRef.current = activeSession
    ? {
        resolvedPath: activeSession.resolvedPath || null,
        resolvedRelayTransport: activeSession.resolvedRelayTransport || null,
        resolvedEndpoint: activeSession.resolvedEndpoint || null,
      }
    : undefined;
  appUpdateManifestCandidatesRef.current = buildAppUpdateManifestCandidates(bridgeSettings);

  const {
    preferences: updatePreferences,
    checking: updateChecking,
    installing: updateInstalling,
    isRollingBack,
    updateStage,
    lastError: updateError,
    latestManifest,
    availableManifest,
    rollbackToPreviousEntry,
    hasNewVersion,
    setPreferences: setUpdatePreferences,
    applyRelayManifestSource,
    checkForUpdates,
    dismissAvailableManifest,
    skipCurrentVersion,
    ignoreUntilManualCheck,
    startUpdate,
    rollbackToPreviousVersion,
  } = useAppUpdate({
    getActiveSessionRoute: () => appUpdateRouteRef.current,
    getManifestCandidates: () => appUpdateManifestCandidatesRef.current,
  });

  useEffect(() => {
    const wsHostUrl = bridgeSettings.traversalRelay?.wsHostUrl?.trim() || '';
    if (!wsHostUrl) {
      return;
    }
    applyRelayManifestSource(wsHostUrl);
  }, [applyRelayManifestSource, bridgeSettings.traversalRelay?.wsHostUrl]);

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
    () => TERMINAL_THEME_OPTIONS.map((t) => ({ id: t.id, label: t.name })),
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
        : hasNewVersion && latestManifest
          ? `发现新版本 ${latestManifest.versionName}`
          : updateStage && updateStage !== 'idle'
            ? `OTA: ${updateStage}`
            : '检查 OTA 更新',
      appUpdateDetail: latestManifest
        ? `当前 ${APP_VERSION} · 远端 ${latestManifest.versionName} (${latestManifest.versionCode})`
        : `当前版本 ${APP_VERSION}`,
      appUpdateError: updateError,
      onCheckAppUpdate: () => {
        void checkForUpdates({ manual: true });
      },
      appUpdateRollbackLabel: rollbackToPreviousEntry
        ? `回退旧版 (${rollbackToPreviousEntry.sourceVersionName || rollbackToPreviousEntry.versionName})`
        : null,
      appUpdateRollingBack: isRollingBack,
      onRollbackAppUpdate: () => {
        void rollbackToPreviousVersion();
      },
      appUpdateAutoCheck: updatePreferences.autoCheckOnLaunch,
      onAppUpdateAutoCheckChange: (enabled) => {
        setUpdatePreferences((current) => ({
          ...current,
          autoCheckOnLaunch: enabled,
        }));
      },
      transportMode: bridgeSettings.transportMode,
      onTransportModeChange: (mode) => {
        setBridgeSettings((current) => ({
          ...current,
          transportMode: mode,
        }));
      },
      traversalPathPriority: bridgeSettings.traversalPathPriority,
      onTraversalPathPriorityChange: (priority) => {
        setBridgeSettings((current) => ({
          ...current,
          traversalPathPriority: priority,
        }));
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
      bridgeSettings.terminalThemeId,
      bridgeSettings.terminalWidthMode,
      bridgeSettings.transportMode,
      bridgeSettings.traversalPathPriority,
      checkForUpdates,
      exportConfig,
      exporting,
      fontSizeOptions,
      hasNewVersion,
      importConfig,
      importing,
      isRollingBack,
      latestManifest,
      rollbackToPreviousEntry,
      rollbackToPreviousVersion,
      screenOrientationLock,
      setBridgeSettings,
      setUpdatePreferences,
      shellSkinOptions,
      themeOptions,
      updateChecking,
      updateError,
      updatePreferences.autoCheckOnLaunch,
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
      />
      {renderAccessoryOverlays()}
      {availableManifest ? (
        <div
          data-testid="modular-ota-update-modal"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 300,
            backgroundColor: 'var(--zterm-sheet-overlay, rgba(8, 12, 18, 0.54))',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '24px',
          }}
        >
          <div
            style={{
              width: 'min(420px, calc(100vw - 24px))',
              borderRadius: '20px',
              backgroundColor: 'var(--zterm-settings-surface, #161b26)',
              color: 'var(--zterm-settings-text, #eef2ff)',
              border: '1px solid var(--zterm-settings-border, rgba(255,255,255,0.14))',
              boxShadow: '0 20px 60px rgba(0, 0, 0, 0.45)',
              padding: '20px',
              display: 'flex',
              flexDirection: 'column',
              gap: '14px',
            }}
          >
            <div>
              <div style={{ fontSize: '20px', fontWeight: 800 }}>发现新版本</div>
              <div style={{ marginTop: '6px', fontSize: '13px', lineHeight: 1.5, opacity: 0.78 }}>
                当前版本 {APP_VERSION}，可下载并调起系统安装。
              </div>
            </div>

            <div
              style={{
                borderRadius: '14px',
                backgroundColor: 'var(--zterm-settings-field, rgba(255,255,255,0.06))',
                padding: '12px 14px',
                display: 'flex',
                flexDirection: 'column',
                gap: '4px',
              }}
            >
              <div style={{ fontSize: '14px', fontWeight: 700 }}>
                Remote: {availableManifest.versionName}
              </div>
              <div style={{ fontSize: '12px', opacity: 0.72 }}>
                versionCode {availableManifest.versionCode}
              </div>
              {availableManifest.notes.map((item, index) => (
                <div key={`${item}-${index}`} style={{ fontSize: '13px' }}>
                  - {item}
                </div>
              ))}
            </div>

            {updateError ? (
              <div style={{ fontSize: '13px', lineHeight: 1.5, color: '#f87171' }}>
                {updateError}
              </div>
            ) : null}

            <div style={{ display: 'grid', gap: '8px' }}>
              <button
                type="button"
                className="zshell-btn"
                data-active="true"
                disabled={updateInstalling}
                onClick={() => {
                  void startUpdate(availableManifest);
                }}
              >
                {updateInstalling ? '准备安装…' : '立即升级'}
              </button>
              <button
                type="button"
                className="zshell-btn"
                onClick={() => skipCurrentVersion(availableManifest)}
              >
                跳过当前版本
              </button>
              <button
                type="button"
                className="zshell-btn"
                onClick={ignoreUntilManualCheck}
              >
                仅手动检查时提醒
              </button>
              <button
                type="button"
                className="zshell-btn"
                onClick={dismissAvailableManifest}
              >
                稍后再说
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

export function ModularShellHost({
  onExitModularShell,
  viewportOverride,
  tuiRuntimePortOverride,
  disableLiveProvider,
}: ModularShellHostProps) {
  const { settings: bridgeSettings, setSettings: setBridgeSettings } = useBridgeSettingsStorage();
  const latestSessionHostsRef = useRef<Host[] | undefined>(undefined);

  if (disableLiveProvider || tuiRuntimePortOverride) {
    return (
      <ModularShellInner
        onExitModularShell={onExitModularShell}
        viewportOverride={viewportOverride}
        tuiRuntimePort={tuiRuntimePortOverride}
      />
    );
  }

  return (
    <SessionProvider
      bridgeSettings={bridgeSettings}
      latestSessionHostsRef={latestSessionHostsRef}
    >
      <LiveSessionModularShell
        onExitModularShell={onExitModularShell}
        viewportOverride={viewportOverride}
        bridgeSettings={bridgeSettings}
        setBridgeSettings={setBridgeSettings}
        latestSessionHostsRef={latestSessionHostsRef}
      />
    </SessionProvider>
  );
}
