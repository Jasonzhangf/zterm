import {
  createMockMonitorProbeAdapter,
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
      createMockMonitorProbeAdapter();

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
      for (const windowId of this.listWindowIds()) {
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          snapshot,
        }));
      }
      for (const alert of snapshot.alerts) {
        if (!alert.muted) {
          this.eventBus?.publish(
            'monitor/alert-raised',
            {
              alertId: alert.id,
              severity: alert.severity,
              nodeId: alert.nodeId,
              summary: alert.summary,
            },
            { source: this.operatorId },
          );
        }
      }
    });
  }

  protected async onIntent(windowId: string, intent: MonitorModuleIntent): Promise<void> {
    switch (intent.type) {
      case 'set-category-filter':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          categoryFilter: intent.category,
        }));
        break;
      case 'set-view-mode':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          viewMode: intent.viewMode,
        }));
        break;
      case 'set-auto-refresh':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          autoRefreshSec: intent.intervalSec,
        }));
        break;
      case 'refresh-now': {
        const latest = await this.probe.refreshNow();
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          snapshot: latest,
        }));
        break;
      }
      case 'run-ping': {
        const result = await this.probe.runPingDiagnostic(intent.nodeId);
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          lastDiagnostic: result,
        }));
        break;
      }
      case 'mute-alert':
        this.probe.setAlertMuted(intent.alertId, intent.muted);
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          snapshot: this.probe.getSnapshot(),
        }));
        break;
    }
  }

  protected onDispose(): void {
    if (this.unsubscribeProbe) {
      this.unsubscribeProbe();
      this.unsubscribeProbe = null;
    }
    if (this.ownsProbe) {
      this.probe.dispose();
    }
  }
}

const EmptyMonitorStage: StageComponentType<MonitorShellProjection, MonitorModuleIntent> = () =>
  null;
const EmptyMonitorCornerPanel: CornerPanelComponentType<
  MonitorShellProjection,
  MonitorModuleIntent
> = () => null;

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
            projection.snapshot.overallHealth === 'critical'
              ? 'danger'
              : projection.snapshot.overallHealth === 'degraded'
                ? 'warn'
                : 'ok',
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
    StageComponent: overrides.StageComponent ?? EmptyMonitorStage,
    CornerPanelComponent: overrides.CornerPanelComponent ?? EmptyMonitorCornerPanel,
  });
}
