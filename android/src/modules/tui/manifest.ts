import {
  assertValidShellModuleConfig,
  BaseModuleOperator,
  type CornerPanelComponentType,
  type OperatorRuntimeContext,
  type ShellModuleConfig,
  type StageComponentType,
} from '../../lib/shell-skeleton';
import { MockTuiCornerPanel, MockTuiStage } from './MockTuiViews';
import {
  resolveQuickKeyVtSequence,
  type TuiLiveHostItem,
  type TuiLiveSessionItem,
  type TuiQuickConnectInput,
  type TuiRuntimePort,
  type TuiToolActionId,
} from './tui-runtime-port';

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
  readonly copyMode: boolean;
  readonly showLineNumbers: boolean;
  readonly showDebugStatus: boolean;
  readonly activeModifierMask: readonly ('ctrl' | 'alt' | 'shift')[];
  readonly sessions: readonly TuiMockSessionDescriptor[];
  readonly lines: readonly string[];
  readonly runtimeMode: 'live' | 'mock';
  readonly liveHosts: readonly TuiLiveHostItem[];
  readonly liveSessions: readonly TuiLiveSessionItem[];
  readonly activeLiveSessionId: string | null;
  readonly boundLiveSessionId: string | null;
  readonly lastGlobalActiveSessionId: string | null;
  readonly draft: string;
}

export type TuiModuleIntent =
  | { readonly type: 'select-session'; readonly serverId: string; readonly sessionId: string }
  | { readonly type: 'connect-host'; readonly hostId: string }
  | { readonly type: 'open-session-picker'; readonly hostId?: string }
  | { readonly type: 'quick-connect'; readonly input: TuiQuickConnectInput }
  | { readonly type: 'select-live-session'; readonly sessionId: string }
  | { readonly type: 'close-live-session'; readonly sessionId: string }
  | { readonly type: 'reconnect-live-session'; readonly sessionId: string }
  | { readonly type: 'toggle-modifier'; readonly modifier: 'ctrl' | 'alt' | 'shift' }
  | { readonly type: 'set-ime-visible'; readonly visible: boolean }
  | { readonly type: 'set-connection-state'; readonly state: TuiWindowState['connectionState'] }
  | { readonly type: 'set-draft'; readonly draft: string }
  | { readonly type: 'send-command'; readonly command: string }
  | { readonly type: 'send-quick-key'; readonly key: string }
  | { readonly type: 'trigger-tool'; readonly tool: string; readonly label: string }
  | { readonly type: 'toggle-copy-mode' }
  | { readonly type: 'toggle-line-numbers' }
  | { readonly type: 'toggle-debug-status' }
  | { readonly type: 'clear-output' };

export interface TuiShellProjection {
  readonly windowId: string;
  readonly activeServerId: string | null;
  readonly activeSessionId: string | null;
  readonly sessionCount: number;
  readonly connectionState: TuiWindowState['connectionState'];
  readonly imeVisible: boolean;
  readonly copyMode: boolean;
  readonly showLineNumbers: boolean;
  readonly showDebugStatus: boolean;
  readonly activeModifierCount: number;
  readonly activeModifiers: readonly ('ctrl' | 'alt' | 'shift')[];
  readonly sessions: readonly TuiMockSessionDescriptor[];
  readonly lines: readonly string[];
  readonly runtimeMode: 'live' | 'mock';
  readonly liveHosts: readonly TuiLiveHostItem[];
  readonly liveSessions: readonly TuiLiveSessionItem[];
  readonly activeLiveSessionId: string | null;
  readonly draft: string;
  readonly canOpenSessionPicker: boolean;
  readonly renderLiveStage?: TuiRuntimePort['renderStage'];
}

const DEFAULT_MOCK_SESSIONS: readonly TuiMockSessionDescriptor[] = Object.freeze([
  Object.freeze({ serverId: 'mac-studio', sessionId: 'dev-claude', hint: 'LAN · 8ms' }),
  Object.freeze({ serverId: 'mac-studio', sessionId: 'api-server', hint: 'LAN · 8ms' }),
  Object.freeze({ serverId: 'vps-hk-01', sessionId: 'deploy-ops', hint: 'Relay · 38ms' }),
]);

const INITIAL_MOCK_LINES: readonly string[] = Object.freeze([
  'zterm v1 modular-shell (M2 Live/Mock TUI)',
  '$ tmux attach -t dev-claude',
  'Connected to mac-studio (mux v2 · sparse-buffer ready)',
  '提示：右上角可直接连接已保存的真实 zterm-daemon 主机与会话；未连接时自动保留交互演示模式。',
]);

export class TuiContractOperator extends BaseModuleOperator<
  TuiWindowState,
  TuiModuleIntent,
  TuiShellProjection
> {
  private readonly runtimePort: TuiRuntimePort | null;
  private unsubscribePort: (() => void) | null = null;

  constructor(context: OperatorRuntimeContext, runtimePort?: TuiRuntimePort) {
    const resolvedPort =
      runtimePort ?? (context.services?.tuiRuntime as TuiRuntimePort | undefined) ?? null;

    super({
      operatorId: 'operator.tui',
      moduleId: 'tui',
      eventBus: context.eventBus,
      createInitialWindowState: () => {
        const snap = resolvedPort?.getSnapshot();
        const hasLive = Boolean(snap && snap.mode === 'live' && snap.activeSessionId);
        const liveSessionId = snap?.activeSessionId ?? null;
        return {
          activeServerId: hasLive ? snap!.activeHostName : 'mac-studio',
          activeSessionId: hasLive ? snap!.activeSessionId : 'dev-claude',
          sessionCount:
            snap && snap.mode === 'live'
              ? Math.max(snap.sessions.length, snap.hosts.length)
              : DEFAULT_MOCK_SESSIONS.length,
          connectionState: snap && snap.mode === 'live' ? snap.connectionState : 'connected',
          imeVisible: false,
          copyMode: false,
          showLineNumbers: false,
          showDebugStatus: false,
          activeModifierMask: [],
          sessions: DEFAULT_MOCK_SESSIONS,
          lines: INITIAL_MOCK_LINES,
          runtimeMode: snap?.mode ?? 'mock',
          liveHosts: snap?.hosts ?? [],
          liveSessions: snap?.sessions ?? [],
          activeLiveSessionId: liveSessionId,
          boundLiveSessionId: liveSessionId,
          lastGlobalActiveSessionId: liveSessionId,
          draft: liveSessionId && resolvedPort?.getDraft ? resolvedPort.getDraft(liveSessionId) : '',
        };
      },
      projectWindowState: (windowId, state) => ({
        windowId,
        activeServerId: state.activeServerId,
        activeSessionId: state.activeSessionId,
        sessionCount: state.sessionCount,
        connectionState: state.connectionState,
        imeVisible: state.imeVisible,
        copyMode: state.copyMode,
        showLineNumbers: state.showLineNumbers,
        showDebugStatus: state.showDebugStatus,
        activeModifierCount: state.activeModifierMask.length,
        activeModifiers: state.activeModifierMask,
        sessions: state.sessions,
        lines: state.lines,
        runtimeMode: state.runtimeMode,
        liveHosts: state.liveHosts,
        liveSessions: state.liveSessions,
        activeLiveSessionId: state.activeLiveSessionId,
        draft: state.draft,
        canOpenSessionPicker: Boolean(resolvedPort?.openSessionPicker),
        renderLiveStage: resolvedPort?.renderStage,
      }),
    });

    this.runtimePort = resolvedPort;
  }

  private lastVisibleLiveSessionSignature = '';

  protected onStart(): void {
    if (!this.runtimePort) return;
    this.syncFromRuntimePort();
    this.unsubscribePort = this.runtimePort.subscribe(() => {
      this.syncFromRuntimePort();
    });
  }

  protected onDispose(): void {
    if (this.unsubscribePort) {
      this.unsubscribePort();
      this.unsubscribePort = null;
    }
  }

  private pushVisibleLiveSessionIds(): void {
    if (!this.runtimePort?.setVisibleLiveSessionIds) return;
    const ids: string[] = [];
    for (const windowId of this.listWindowIds()) {
      const id = this.getState(windowId).activeLiveSessionId;
      if (id && !ids.includes(id)) {
        ids.push(id);
      }
    }
    const sig = ids.join(',');
    if (sig !== this.lastVisibleLiveSessionSignature) {
      this.lastVisibleLiveSessionSignature = sig;
      this.runtimePort.setVisibleLiveSessionIds(ids);
    }
  }

  private syncFromRuntimePort(): void {
    if (!this.runtimePort) return;
    const snap = this.runtimePort.getSnapshot();
    const targetWindows = this.listWindowIds();
    const windowIds = targetWindows.length > 0 ? targetWindows : ['win-1'];
    for (const windowId of windowIds) {
      this.updateWindowState(windowId, (prev) => {
        const globalActiveChanged = snap.activeSessionId !== prev.lastGlobalActiveSessionId;
        const boundExists =
          prev.boundLiveSessionId &&
          snap.sessions.some((s) => s.sessionId === prev.boundLiveSessionId);
        const effectiveLiveId =
          snap.mode === 'live'
            ? globalActiveChanged && snap.activeSessionId
              ? snap.activeSessionId
              : boundExists
                ? prev.boundLiveSessionId
                : snap.activeSessionId
            : null;
        const hasLiveSession = Boolean(snap.mode === 'live' && effectiveLiveId);
        const activeLiveItem = snap.sessions.find((s) => s.sessionId === effectiveLiveId);
        const liveConnectionState: TuiWindowState['connectionState'] = activeLiveItem
          ? activeLiveItem.status === 'connected'
            ? 'connected'
            : activeLiveItem.status === 'connecting'
              ? 'connecting'
              : 'disconnected'
          : snap.connectionState;
        return {
          ...prev,
          runtimeMode: snap.mode,
          liveHosts: snap.hosts,
          liveSessions: snap.sessions,
          activeLiveSessionId: effectiveLiveId,
          boundLiveSessionId: effectiveLiveId,
          lastGlobalActiveSessionId: snap.activeSessionId,
          activeServerId: hasLiveSession
            ? (activeLiveItem?.hostName ?? snap.activeHostName ?? prev.activeServerId)
            : prev.activeServerId,
          activeSessionId: hasLiveSession
            ? (activeLiveItem?.title ?? effectiveLiveId)
            : prev.activeSessionId,
          sessionCount:
            snap.mode === 'live' && (snap.sessions.length > 0 || snap.hosts.length > 0)
              ? snap.sessions.length > 0
                ? snap.sessions.length
                : snap.hosts.length
              : prev.sessions.length,
          connectionState: hasLiveSession ? liveConnectionState : prev.connectionState,
          draft:
            effectiveLiveId && this.runtimePort?.getDraft
              ? this.runtimePort.getDraft(effectiveLiveId)
              : prev.draft,
        };
      });
    }
    this.pushVisibleLiveSessionIds();
  }

  protected onIntent(windowId: string, intent: TuiModuleIntent): void {
    const current = this.getState(windowId);
    const liveSessionId = current.activeLiveSessionId;

    switch (intent.type) {
      case 'connect-host':
        if (this.runtimePort) {
          this.runtimePort.connectHost(intent.hostId);
          this.syncFromRuntimePort();
        }
        break;
      case 'open-session-picker':
        if (this.runtimePort?.openSessionPicker) {
          this.runtimePort.openSessionPicker(intent.hostId);
        }
        break;
      case 'quick-connect':
        if (this.runtimePort?.quickConnect) {
          this.runtimePort.quickConnect(intent.input);
          this.syncFromRuntimePort();
        }
        break;
      case 'select-live-session':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          boundLiveSessionId: intent.sessionId,
          activeLiveSessionId: intent.sessionId,
        }));
        if (this.runtimePort) {
          this.runtimePort.selectSession(intent.sessionId, windowId);
          this.syncFromRuntimePort();
        }
        break;
      case 'close-live-session':
        if (this.runtimePort) {
          this.runtimePort.closeSession(intent.sessionId);
          this.syncFromRuntimePort();
        }
        break;
      case 'reconnect-live-session':
        if (this.runtimePort) {
          this.runtimePort.reconnectSession(intent.sessionId);
          this.syncFromRuntimePort();
        }
        break;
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
        if (this.runtimePort?.setImeVisible && liveSessionId) {
          this.runtimePort.setImeVisible(liveSessionId, intent.visible);
        }
        break;
      case 'set-connection-state':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          connectionState: intent.state,
        }));
        break;
      case 'set-draft':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          draft: intent.draft,
        }));
        if (this.runtimePort?.setDraft && liveSessionId) {
          this.runtimePort.setDraft(liveSessionId, intent.draft);
        }
        break;
      case 'send-command':
        if (this.runtimePort && liveSessionId) {
          this.runtimePort.sendInput(liveSessionId, `${intent.command}\r`);
          this.runtimePort.setDraft?.(liveSessionId, '');
          this.updateWindowState(windowId, (prev) => ({
            ...prev,
            draft: '',
          }));
        } else {
          this.updateWindowState(windowId, (prev) => ({
            ...prev,
            draft: '',
            lines: [
              ...prev.lines.slice(-40),
              `$ ${intent.command}`,
              `[mock-exec] ok (${prev.activeServerId ?? 'local'}/${prev.activeSessionId ?? 'shell'})`,
            ],
          }));
        }
        break;
      case 'send-quick-key': {
        const vtSeq = resolveQuickKeyVtSequence(intent.key, current.activeModifierMask);
        if (this.runtimePort && liveSessionId) {
          this.runtimePort.sendInput(liveSessionId, vtSeq);
        } else {
          this.updateWindowState(windowId, (prev) => ({
            ...prev,
            lines: [...prev.lines.slice(-40), `[key] ${intent.key}`],
          }));
        }
        break;
      }
      case 'trigger-tool':
        if (this.runtimePort?.executeTool && liveSessionId) {
          this.runtimePort.executeTool(liveSessionId, intent.tool as TuiToolActionId);
        } else {
          this.updateWindowState(windowId, (prev) => ({
            ...prev,
            lines: [...prev.lines.slice(-40), `[tool:${intent.tool}] ${intent.label}`],
          }));
        }
        break;
      case 'toggle-copy-mode':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          copyMode: !prev.copyMode,
          lines: [
            ...prev.lines.slice(-40),
            `[tool:copy-mode] ${!prev.copyMode ? '已进入拷贝选择模式' : '已退出拷贝模式'}`,
          ],
        }));
        break;
      case 'toggle-line-numbers':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          showLineNumbers: !prev.showLineNumbers,
        }));
        break;
      case 'toggle-debug-status':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          showDebugStatus: !prev.showDebugStatus,
        }));
        break;
      case 'clear-output':
        if (this.runtimePort && liveSessionId) {
          this.runtimePort.sendInput(liveSessionId, '\x0c');
        } else {
          this.updateWindowState(windowId, (prev) => ({
            ...prev,
            lines: [`[cleared] ${prev.activeServerId ?? 'local'}/${prev.activeSessionId ?? 'shell'}`],
          }));
        }
        break;
    }
  }
}

export interface CreateTuiModuleConfigOverrides {
  readonly runtimePort?: TuiRuntimePort;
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
          label: projection.activeLiveSessionId ? 'TUI · 实时' : 'TUI',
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
          statusTone:
            projection.copyMode || projection.activeModifierCount > 0 ? 'active' : 'neutral',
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
    createOperator: (context) => new TuiContractOperator(context, overrides.runtimePort),
    StageComponent: overrides.StageComponent ?? MockTuiStage,
    CornerPanelComponent: overrides.CornerPanelComponent ?? MockTuiCornerPanel,
  });
}
