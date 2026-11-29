import {
  assertValidShellModuleConfig,
  BaseModuleOperator,
  type CornerPanelComponentType,
  type OperatorRuntimeContext,
  type ShellModuleConfig,
  type StageComponentType,
} from '../../lib/shell-skeleton';
import { MockTuiCornerPanel, MockTuiStage } from './MockTuiViews';

export interface TuiMockSessionDescriptor {
  readonly serverId: string;
  readonly sessionId: string;
  readonly hint: string;
}

export interface TuiWindowState {
  readonly activeServerId: string | null;
  readonly activeSessionId: string | null;
  readonly sessionCount: number;
  readonly connectionState: 'disconnected' | 'connecting' | 'connected';
  readonly imeVisible: boolean;
  readonly activeModifierMask: readonly ('ctrl' | 'alt' | 'shift')[];
  readonly sessions: readonly TuiMockSessionDescriptor[];
  readonly lines: readonly string[];
}

export type TuiModuleIntent =
  | { readonly type: 'select-session'; readonly serverId: string; readonly sessionId: string }
  | { readonly type: 'toggle-modifier'; readonly modifier: 'ctrl' | 'alt' | 'shift' }
  | { readonly type: 'set-ime-visible'; readonly visible: boolean }
  | { readonly type: 'set-connection-state'; readonly state: TuiWindowState['connectionState'] }
  | { readonly type: 'send-command'; readonly command: string }
  | { readonly type: 'send-quick-key'; readonly key: string }
  | { readonly type: 'clear-output' };

export interface TuiShellProjection {
  readonly windowId: string;
  readonly activeServerId: string | null;
  readonly activeSessionId: string | null;
  readonly sessionCount: number;
  readonly connectionState: TuiWindowState['connectionState'];
  readonly imeVisible: boolean;
  readonly activeModifierCount: number;
  readonly activeModifiers: readonly ('ctrl' | 'alt' | 'shift')[];
  readonly sessions: readonly TuiMockSessionDescriptor[];
  readonly lines: readonly string[];
}

const DEFAULT_MOCK_SESSIONS: readonly TuiMockSessionDescriptor[] = Object.freeze([
  Object.freeze({ serverId: 'mac-studio', sessionId: 'dev-claude', hint: 'LAN · 8ms' }),
  Object.freeze({ serverId: 'mac-studio', sessionId: 'api-server', hint: 'LAN · 8ms' }),
  Object.freeze({ serverId: 'vps-hk-01', sessionId: 'deploy-ops', hint: 'Relay · 38ms' }),
]);

const INITIAL_MOCK_LINES: readonly string[] = Object.freeze([
  'zterm v1 modular-shell (M1 Mock TUI)',
  '$ tmux attach -t dev-claude',
  'Connected to mac-studio (mux v2 · sparse-buffer ready)',
  '提示：点击四角悬浮胶囊唤醒抽屉，点空白处即消隐；平板端可在左上角开启双窗/三窗。',
]);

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
        activeServerId: 'mac-studio',
        activeSessionId: 'dev-claude',
        sessionCount: DEFAULT_MOCK_SESSIONS.length,
        connectionState: 'connected',
        imeVisible: false,
        activeModifierMask: [],
        sessions: DEFAULT_MOCK_SESSIONS,
        lines: INITIAL_MOCK_LINES,
      }),
      projectWindowState: (windowId, state) => ({
        windowId,
        activeServerId: state.activeServerId,
        activeSessionId: state.activeSessionId,
        sessionCount: state.sessionCount,
        connectionState: state.connectionState,
        imeVisible: state.imeVisible,
        activeModifierCount: state.activeModifierMask.length,
        activeModifiers: state.activeModifierMask,
        sessions: state.sessions,
        lines: state.lines,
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
          sessionCount: Math.max(prev.sessions.length, prev.sessionCount, 1),
          connectionState: 'connected',
          lines: [
            ...prev.lines.slice(-40),
            `$ tmux switch-client -t ${intent.serverId}/${intent.sessionId}`,
            `[session] attached to ${intent.serverId} :: ${intent.sessionId}`,
          ],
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
      case 'send-command':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          lines: [
            ...prev.lines.slice(-40),
            `$ ${intent.command}`,
            `[mock-exec] ok (${prev.activeServerId ?? 'local'}/${prev.activeSessionId ?? 'shell'})`,
          ],
        }));
        break;
      case 'send-quick-key':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          lines: [...prev.lines.slice(-40), `[key] injected ${intent.key}`],
        }));
        break;
      case 'clear-output':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          lines: [`[cleared] ${prev.activeServerId ?? 'local'}/${prev.activeSessionId ?? 'shell'}`],
        }));
        break;
    }
  }
}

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
    StageComponent: overrides.StageComponent ?? MockTuiStage,
    CornerPanelComponent: overrides.CornerPanelComponent ?? MockTuiCornerPanel,
  });
}
