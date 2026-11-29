import { useEffect, useMemo, useState } from 'react';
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
import { createTuiShellModuleConfig } from './modules/tui';

export interface ModularShellHostProps {
  readonly onExitModularShell?: () => void;
  readonly viewportOverride?: { readonly widthPx: number; readonly heightPx: number };
}

function registerModuleOperators(
  modules: readonly AnyShellModuleConfig[],
  operatorRegistry: OperatorRegistry,
  eventBus: TypedEventBus<ShellControlEventMap>,
  viewportOverride?: { readonly widthPx: number; readonly heightPx: number },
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
        }),
      );
    }
  }
}

export function ModularShellHost({
  onExitModularShell,
  viewportOverride,
}: ModularShellHostProps) {
  const [, setRuntimeEpoch] = useState(0);

  const runtime = useMemo(() => {
    const eventBus = new TypedEventBus<ShellControlEventMap>();
    const modules: readonly AnyShellModuleConfig[] = [
      createTuiShellModuleConfig(),
      createStreamShellModuleConfig(),
      createMonitorShellModuleConfig(),
    ];
    const operatorRegistry = new OperatorRegistry();
    registerModuleOperators(modules, operatorRegistry, eventBus, viewportOverride);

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
  }, [viewportOverride]);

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
      );
      setRuntimeEpoch((prev) => prev + 1);
    }
    void runtime.operatorRegistry.startAll();
    return () => {
      runtime.operatorRegistry.disposeAll('modular-shell-unmount');
    };
  }, [runtime, viewportOverride]);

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
