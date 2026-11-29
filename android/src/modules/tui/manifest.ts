import {
  assertValidShellModuleConfig,
  BaseModuleOperator,
  type CornerPanelComponentType,
  type OperatorRuntimeContext,
  type ShellModuleConfig,
  type StageComponentType,
} from '../../lib/shell-skeleton';

export interface TuiWindowState {
  readonly activeServerId: string | null;
  readonly activeSessionId: string | null;
  readonly sessionCount: number;
  readonly connectionState: 'disconnected' | 'connecting' | 'connected';
  readonly imeVisible: boolean;
  readonly activeModifierMask: readonly ('ctrl' | 'alt' | 'shift')[];
}

export type TuiModuleIntent =
  | { readonly type: 'select-session'; readonly serverId: string; readonly sessionId: string }
  | { readonly type: 'toggle-modifier'; readonly modifier: 'ctrl' | 'alt' | 'shift' }
  | { readonly type: 'set-ime-visible'; readonly visible: boolean }
  | { readonly type: 'set-connection-state'; readonly state: TuiWindowState['connectionState'] };

export interface TuiShellProjection {
  readonly windowId: string;
  readonly activeServerId: string | null;
  readonly activeSessionId: string | null;
  readonly sessionCount: number;
  readonly connectionState: TuiWindowState['connectionState'];
  readonly imeVisible: boolean;
  readonly activeModifierCount: number;
}

export class TuiContractOperator extends BaseModuleOperator<
  TuiWindowState,
  TuiModuleIntent,
  TuiShellProjection
> {
  constructor(context: OperatorRuntimeContext) {
    super({
      operatorId: 'operator.tui',
      moduleId: 'tui',
      eventBus: context.eventBus,
      createInitialWindowState: () => ({
        activeServerId: null,
        activeSessionId: null,
        sessionCount: 0,
        connectionState: 'disconnected',
        imeVisible: false,
        activeModifierMask: [],
      }),
      projectWindowState: (windowId, state) => ({
        windowId,
        activeServerId: state.activeServerId,
        activeSessionId: state.activeSessionId,
        sessionCount: state.sessionCount,
        connectionState: state.connectionState,
        imeVisible: state.imeVisible,
        activeModifierCount: state.activeModifierMask.length,
      }),
    });
  }

  protected onIntent(windowId: string, intent: TuiModuleIntent): void {
    switch (intent.type) {
      case 'select-session':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          activeServerId: intent.serverId,
          activeSessionId: intent.sessionId,
          sessionCount: Math.max(1, prev.sessionCount),
          connectionState: 'connected',
        }));
        break;
      case 'toggle-modifier':
        this.updateWindowState(windowId, (prev) => {
          const exists = prev.activeModifierMask.includes(intent.modifier);
          const nextModifiers = exists
            ? prev.activeModifierMask.filter((item) => item !== intent.modifier)
            : [...prev.activeModifierMask, intent.modifier];
          return {
            ...prev,
            activeModifierMask: nextModifiers,
          };
        });
        break;
      case 'set-ime-visible':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          imeVisible: intent.visible,
        }));
        break;
      case 'set-connection-state':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          connectionState: intent.state,
        }));
        break;
    }
  }
}

const EmptyTuiStage: StageComponentType<TuiShellProjection, TuiModuleIntent> = () => null;
const EmptyTuiCornerPanel: CornerPanelComponentType<TuiShellProjection, TuiModuleIntent> = () => null;

export interface CreateTuiModuleConfigOverrides {
  readonly StageComponent?: StageComponentType<TuiShellProjection, TuiModuleIntent>;
  readonly CornerPanelComponent?: CornerPanelComponentType<TuiShellProjection, TuiModuleIntent>;
}

export function createTuiShellModuleConfig(
  overrides: CreateTuiModuleConfigOverrides = {},
): ShellModuleConfig<TuiWindowState, TuiModuleIntent, TuiShellProjection> {
  return assertValidShellModuleConfig({
    moduleId: 'tui',
    displayName: 'TUI 终端',
    requiredCapabilities: ['terminal.session', 'terminal.buffer', 'terminal.ime'],
    corners: {
      tl: {
        slot: 'tl',
        overlayKind: 'popover',
        autoDismissOnCommit: true,
        projectTrigger: (projection) => ({
          label: 'TUI',
          icon: 'terminal',
          statusTone:
            projection.connectionState === 'connected'
              ? 'ok'
              : projection.connectionState === 'connecting'
                ? 'warn'
                : 'neutral',
          visible: true,
        }),
      },
      tr: {
        slot: 'tr',
        overlayKind: 'drawer-right',
        autoDismissOnCommit: true,
        projectTrigger: (projection) => ({
          label: projection.activeSessionId ?? '会话',
          icon: 'layers',
          badgeCount: projection.sessionCount > 0 ? projection.sessionCount : undefined,
          statusTone: projection.activeSessionId ? 'active' : 'neutral',
          visible: true,
        }),
      },
      bl: {
        slot: 'bl',
        overlayKind: 'sheet-bottom',
        autoDismissOnCommit: false,
        projectTrigger: (projection) => ({
          label: '快捷',
          icon: 'command',
          badgeCount:
            projection.activeModifierCount > 0 ? projection.activeModifierCount : undefined,
          statusTone: projection.activeModifierCount > 0 ? 'active' : 'neutral',
          visible: true,
        }),
      },
      br: {
        slot: 'br',
        overlayKind: 'floating-bar',
        autoDismissOnCommit: false,
        projectTrigger: (projection) => ({
          label: projection.imeVisible ? '收起输入' : '输入',
          icon: 'keyboard',
          statusTone: projection.imeVisible ? 'active' : 'neutral',
          visible: true,
        }),
      },
    },
    createOperator: (context) => new TuiContractOperator(context),
    StageComponent: overrides.StageComponent ?? EmptyTuiStage,
    CornerPanelComponent: overrides.CornerPanelComponent ?? EmptyTuiCornerPanel,
  });
}
