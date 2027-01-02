import {
  createLiveMonitorProbeAdapter,
  type InfraHealthSnapshot,
  type MonitorNodeCategory,
  type MonitorPingDiagnosticResult,
  type MonitorProbePort,
} from '../../lib/monitor-probe';
import {
  assertValidShellModuleConfig,
  BaseModuleOperator,
  type CornerPanelComponentType,
  type OperatorRuntimeContext,
  type ShellModuleConfig,
  type StageComponentType,
} from '../../lib/shell-skeleton';
import { MonitorCornerPanel, MonitorStage } from './MonitorViews';

export type MonitorViewMode = 'cards-overview' | 'webui-embed';

export interface MonitorWindowState {
  readonly categoryFilter: MonitorNodeCategory;
  readonly viewMode: MonitorViewMode;
  readonly autoRefreshSec: 0 | 5 | 15 | 30;
  readonly snapshot: InfraHealthSnapshot;
  readonly lastDiagnostic: MonitorPingDiagnosticResult | null;
}

export type MonitorModuleIntent =
  | { readonly type: 'set-category-filter'; readonly category: MonitorNodeCategory }
  | { readonly type: 'set-view-mode'; readonly viewMode: MonitorViewMode }
  | { readonly type: 'set-auto-refresh'; readonly intervalSec: 0 | 5 | 15 | 30 }
  | { readonly type: 'refresh-now' }
  | { readonly type: 'run-ping'; readonly nodeId: string }
  | { readonly type: 'mute-alert'; readonly alertId: string; readonly muted: boolean };

export interface MonitorShellProjection {
  readonly windowId: string;
  readonly categoryFilter: MonitorNodeCategory;
  readonly viewMode: MonitorViewMode;
  readonly autoRefreshSec: 0 | 5 | 15 | 30;
  readonly snapshot: InfraHealthSnapshot;
  readonly unmutedAlertCount: number;
  readonly totalNodeCount: number;
  readonly lastDiagnostic: MonitorPingDiagnosticResult | null;
}

const MONITOR_OVERALL_HEALTH_TONE_TABLE: Readonly<
  Record<InfraHealthSnapshot['overallHealth'], 'danger' | 'warn' | 'ok'>
> = Object.freeze({
  critical: 'danger',
  degraded: 'warn',
  healthy: 'ok',
});

interface MonitorIntentDispatchContext {
  readonly probe: MonitorProbePort;
  readonly updateWindow: (updater: (prev: MonitorWindowState) => MonitorWindowState) => void;
}

type MonitorIntentHandlerTable = {
  readonly [K in MonitorModuleIntent['type']]: (
    ctx: MonitorIntentDispatchContext,
    intent: Extract<MonitorModuleIntent, { type: K }>,
  ) => void | Promise<void>;
};

const RAW_MONITOR_INTENT_HANDLER_TABLE: MonitorIntentHandlerTable = {
  'set-category-filter': ({ updateWindow }, intent) => {
    updateWindow((prev) => ({ ...prev, categoryFilter: intent.category }));
  },
  'set-view-mode': ({ updateWindow }, intent) => {
    updateWindow((prev) => ({ ...prev, viewMode: intent.viewMode }));
  },
  'set-auto-refresh': ({ updateWindow }, intent) => {
    updateWindow((prev) => ({ ...prev, autoRefreshSec: intent.intervalSec }));
  },
  'refresh-now': async ({ probe, updateWindow }) => {
    const latest = await probe.refreshNow();
    updateWindow((prev) => ({ ...prev, snapshot: latest }));
  },
  'run-ping': async ({ probe, updateWindow }, intent) => {
    const result = await probe.runPingDiagnostic(intent.nodeId);
    updateWindow((prev) => ({ ...prev, lastDiagnostic: result }));
  },
  'mute-alert': ({ probe, updateWindow }, intent) => {
    probe.setAlertMuted(intent.alertId, intent.muted);
    updateWindow((prev) => ({ ...prev, snapshot: probe.getSnapshot() }));
  },
};

export const MONITOR_INTENT_HANDLER_TABLE: MonitorIntentHandlerTable = Object.freeze(
  RAW_MONITOR_INTENT_HANDLER_TABLE,
);

export class MonitorContractOperator extends BaseModuleOperator<
  MonitorWindowState,
  MonitorModuleIntent,
  MonitorShellProjection
> {
  private readonly probe: MonitorProbePort;
  private readonly ownsProbe: boolean;
  private unsubscribeProbe: (() => void) | null = null;

  constructor(context: OperatorRuntimeContext, probe?: MonitorProbePort) {
    const resolvedProbe =
      probe ??
      (context.services?.monitorProbe as MonitorProbePort | undefined) ??
      createLiveMonitorProbeAdapter({
        getConfig: () => ({
          rccHealthUrl: undefined,
          routerNodes: [],
          vpsNodes: [],
          enableCrossModuleAlertBadge: false,
          pollIntervalSec: 0,
        }),
        getRelaySnapshot: () => ({
          relayConfigured: false,
          onlineDeviceCount: 0,
          totalDeviceCount: 0,
          avgRttMs: 0,
        }),
      });

    super({
      operatorId: 'operator.monitor',
      moduleId: 'monitor',
      eventBus: context.eventBus,
      createInitialWindowState: () => ({
        categoryFilter: 'all',
        viewMode: 'cards-overview',
        autoRefreshSec: 15,
        snapshot: resolvedProbe.getSnapshot(),
        lastDiagnostic: null,
      }),
      projectWindowState: (windowId, state) => {
        const unmutedAlertCount = state.snapshot.alerts.filter((a) => !a.muted).length;
        const totalNodeCount =
          state.snapshot.rccNodes.length +
          state.snapshot.routers.length +
          state.snapshot.vpsNodes.length;
        return {
          windowId,
          categoryFilter: state.categoryFilter,
          viewMode: state.viewMode,
          autoRefreshSec: state.autoRefreshSec,
          snapshot: state.snapshot,
          unmutedAlertCount,
          totalNodeCount,
          lastDiagnostic: state.lastDiagnostic,
        };
      },
    });

    this.probe = resolvedProbe;
    this.ownsProbe = !probe && !context.services?.monitorProbe;
  }

  protected onStart(): void {
    this.unsubscribeProbe = this.probe.subscribe((snapshot) => {
      for (const windowId of this.listWindowIds()) this.updateWindowState(windowId, (prev) => ({ ...prev, snapshot }));
      for (const alert of snapshot.alerts) if ((!alert.muted)) this.eventBus?.publish(
            'monitor/alert-raised',
            {
              alertId: alert.id,
              severity: alert.severity,
              nodeId: alert.nodeId,
              summary: alert.summary,
            },
            { source: this.operatorId },
          );
    });
  }

  protected async onIntent(windowId: string, intent: MonitorModuleIntent): Promise<void> {
    const handler = MONITOR_INTENT_HANDLER_TABLE[intent.type] as (
      ctx: MonitorIntentDispatchContext,
      payload: MonitorModuleIntent,
    ) => void | Promise<void>;
    await handler(
      {
        probe: this.probe,
        updateWindow: (updater) => this.updateWindowState(windowId, updater),
      },
      intent,
    );
  }

  protected onDispose(): void {
    this.unsubscribeProbe?.();
    this.unsubscribeProbe = null;
        if ((this.ownsProbe)) this.probe.dispose();
  }
}

export interface CreateMonitorModuleConfigOverrides {
  readonly probe?: MonitorProbePort;
  readonly StageComponent?: StageComponentType<MonitorShellProjection, MonitorModuleIntent>;
  readonly CornerPanelComponent?: CornerPanelComponentType<
    MonitorShellProjection,
    MonitorModuleIntent
  >;
}

export function createMonitorShellModuleConfig(
  overrides: CreateMonitorModuleConfigOverrides = {},
): ShellModuleConfig<MonitorWindowState, MonitorModuleIntent, MonitorShellProjection> {
  return assertValidShellModuleConfig({
    moduleId: 'monitor',
    displayName: '健康监控',
    requiredCapabilities: ['monitor.probe', 'monitor.webui-projection'],
    corners: {
      tl: {
        slot: 'tl',
        overlayKind: 'popover',
        autoDismissOnCommit: true,
        projectTrigger: (projection) => ({
          label: '监控',
          icon: 'activity',
          badgeCount:
            projection.unmutedAlertCount > 0 ? projection.unmutedAlertCount : undefined,
          statusTone:
            MONITOR_OVERALL_HEALTH_TONE_TABLE[projection.snapshot.overallHealth] ?? 'ok',
          visible: true,
        }),
      },
      tr: {
        slot: 'tr',
        overlayKind: 'drawer-right',
        autoDismissOnCommit: true,
        projectTrigger: (projection) => ({
          label:
            projection.categoryFilter === 'all'
              ? `全部节点 (${projection.totalNodeCount})`
              : projection.categoryFilter.toUpperCase(),
          icon: 'server',
          statusTone: projection.categoryFilter === 'all' ? 'neutral' : 'active',
          visible: true,
        }),
      },
      bl: {
        slot: 'bl',
        overlayKind: 'popover',
        autoDismissOnCommit: false,
        projectTrigger: (projection) => ({
          label: projection.viewMode === 'cards-overview' ? '巡检诊断' : 'WebUI 视图',
          icon: 'stethoscope',
          statusTone: projection.viewMode === 'webui-embed' ? 'active' : 'neutral',
          visible: true,
        }),
      },
      br: {
        slot: 'br',
        overlayKind: 'popover',
        autoDismissOnCommit: true,
        projectTrigger: (projection) => ({
          label:
            projection.autoRefreshSec === 0
              ? '手动刷新'
              : `${projection.autoRefreshSec}s 刷新`,
          icon: 'refresh-cw',
          statusTone: projection.autoRefreshSec > 0 ? 'ok' : 'neutral',
          visible: true,
        }),
      },
    },
    createOperator: (context) => new MonitorContractOperator(context, overrides.probe),
    StageComponent: overrides.StageComponent ?? MonitorStage,
    CornerPanelComponent: overrides.CornerPanelComponent ?? MonitorCornerPanel,
  });
}
