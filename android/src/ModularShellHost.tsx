import { useEffect, useMemo, useState } from 'react';
import { SessionProvider } from './contexts/SessionContext';
import { useBridgeSettingsStorage } from './hooks/useBridgeSettingsStorage';
import { useLiveTuiRuntimePort } from './LiveTuiRuntimeAdapter';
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
import { createMonitorShellModuleConfig } from './modules/monitor';
import { createStreamShellModuleConfig } from './modules/stream';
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
): void {
  const getViewportProfile = () =>
    resolveShellViewportProfile({
      widthPx:
        viewportOverride?.widthPx ?? (typeof window !== 'undefined' ? window.innerWidth : 390),
      heightPx:
        viewportOverride?.heightPx ?? (typeof window !== 'undefined' ? window.innerHeight : 844),
    });

  for (const mod of modules) {
    if (!operatorRegistry.hasOperator(mod.moduleId)) {
      operatorRegistry.register(
        mod.moduleId,
        mod.createOperator({
          eventBus,
          getViewportProfile,
          services: tuiRuntimePort ? { tuiRuntime: tuiRuntimePort } : undefined,
        }),
      );
    }
  }
}

interface ModularShellInnerProps {
  readonly onExitModularShell?: () => void;
  readonly viewportOverride?: { readonly widthPx: number; readonly heightPx: number };
  readonly tuiRuntimePort?: TuiRuntimePort;
}

function ModularShellInner({
  onExitModularShell,
  viewportOverride,
  tuiRuntimePort,
}: ModularShellInnerProps) {
  const [, setRuntimeEpoch] = useState(0);

  const runtime = useMemo(() => {
    const eventBus = new TypedEventBus<ShellControlEventMap>();
    const modules: readonly AnyShellModuleConfig[] = [
      createTuiShellModuleConfig({ runtimePort: tuiRuntimePort }),
      createStreamShellModuleConfig(),
      createMonitorShellModuleConfig(),
    ];
    const operatorRegistry = new OperatorRegistry();
    registerModuleOperators(modules, operatorRegistry, eventBus, viewportOverride, tuiRuntimePort);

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
  }, [viewportOverride, tuiRuntimePort]);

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
      );
      setRuntimeEpoch((prev) => prev + 1);
    }
    void runtime.operatorRegistry.startAll();
    return () => {
      runtime.operatorRegistry.disposeAll('modular-shell-unmount');
    };
  }, [runtime, viewportOverride, tuiRuntimePort]);

  return (
    <UnifiedFourCornerShell
      modules={runtime.modules}
      eventBus={runtime.eventBus}
      operatorRegistry={runtime.operatorRegistry}
      workspaceOperator={runtime.workspaceOperator}
      overlayOperator={runtime.overlayOperator}
      viewportOverride={viewportOverride}
      onExitModularShell={onExitModularShell}
    />
  );
}

function LiveSessionModularShell({
  onExitModularShell,
  viewportOverride,
  bridgeSettings,
  setBridgeSettings,
}: Omit<ModularShellHostProps, 'tuiRuntimePortOverride' | 'disableLiveProvider'> & {
  readonly bridgeSettings: ReturnType<typeof useBridgeSettingsStorage>['settings'];
  readonly setBridgeSettings: ReturnType<typeof useBridgeSettingsStorage>['setSettings'];
}) {
  const tuiRuntimePort = useLiveTuiRuntimePort({
    bridgeSettings,
    setBridgeSettings,
  });
  return (
    <ModularShellInner
      onExitModularShell={onExitModularShell}
      viewportOverride={viewportOverride}
      tuiRuntimePort={tuiRuntimePort}
    />
  );
}

export function ModularShellHost({
  onExitModularShell,
  viewportOverride,
  tuiRuntimePortOverride,
  disableLiveProvider,
}: ModularShellHostProps) {
  const { settings: bridgeSettings, setSettings: setBridgeSettings } = useBridgeSettingsStorage();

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
    <SessionProvider bridgeSettings={bridgeSettings}>
      <LiveSessionModularShell
        onExitModularShell={onExitModularShell}
        viewportOverride={viewportOverride}
        bridgeSettings={bridgeSettings}
        setBridgeSettings={setBridgeSettings}
      />
    </SessionProvider>
  );
}
