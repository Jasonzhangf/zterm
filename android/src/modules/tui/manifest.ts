// @policy-table
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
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
  type TuiQuickActionItem,
  type TuiShortcutActionItem,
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
  readonly pinnedLiveSessionId: string | null;
  readonly lastGlobalActiveSessionId: string | null;
  readonly draft: string;
}

export type TuiModuleIntent =
  | { readonly type: 'select-session'; readonly serverId: string; readonly sessionId: string }
  | { readonly type: 'connect-host'; readonly hostId: string }
  | { readonly type: 'open-session-picker'; readonly hostId?: string }
  | { readonly type: 'quick-connect'; readonly input: TuiQuickConnectInput }
  | { readonly type: 'select-live-session'; readonly sessionId: string }
  | { readonly type: 'bind-live-session'; readonly sessionId: string }
  | { readonly type: 'close-live-session'; readonly sessionId: string }
  | { readonly type: 'reconnect-live-session'; readonly sessionId: string }
  | { readonly type: 'toggle-modifier'; readonly modifier: 'ctrl' | 'alt' | 'shift' }
  | { readonly type: 'set-ime-visible'; readonly visible: boolean }
  | { readonly type: 'set-connection-state'; readonly state: TuiWindowState['connectionState'] }
  | { readonly type: 'set-draft'; readonly draft: string }
  | { readonly type: 'send-command'; readonly command: string }
  | { readonly type: 'send-literal'; readonly text: string }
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
  readonly quickActions: readonly TuiQuickActionItem[];
  readonly shortcutActions: readonly TuiShortcutActionItem[];
  readonly canOpenSessionPicker: boolean;
  readonly renderLiveStage?: TuiRuntimePort['renderStage'];
}

const DEFAULT_MOCK_SESSIONS: readonly TuiMockSessionDescriptor[] = Object.freeze([
  Object.freeze({ serverId: 'demo-host', sessionId: 'dev-claude', hint: 'LAN · 8ms' }),
  Object.freeze({ serverId: 'demo-host', sessionId: 'api-server', hint: 'LAN · 8ms' }),
  Object.freeze({ serverId: 'vps-hk-01', sessionId: 'deploy-ops', hint: 'Relay · 38ms' }),
]);

const INITIAL_MOCK_LINES: readonly string[] = Object.freeze([
  'zterm v1 modular-shell (M2 Live/Mock TUI)',
  '$ tmux attach -t dev-claude',
  'Connected to demo-host (mux v2 · sparse-buffer ready)',
  '提示：右上角可直接连接已保存的真实 zterm-daemon 主机与会话；未连接时自动保留交互演示模式。',
]);

const TUI_CONNECTION_TONE_TABLE: Readonly<Record<TuiWindowState['connectionState'], 'ok' | 'warn' | 'neutral'>> = Object.freeze({
  connected: 'ok',
  connecting: 'warn',
  disconnected: 'neutral',
});

const LIVE_SESSION_STATUS_TO_CONNECTION_STATE_TABLE: Readonly<
  Record<string, TuiWindowState['connectionState']>
> = Object.freeze({
  connected: 'connected',
  connecting: 'connecting',
});

interface TuiIntentDispatchContext {
  readonly windowId: string;
  readonly current: TuiWindowState;
  readonly liveSessionId: string | null;
  readonly runtimePort: TuiRuntimePort | null;
  readonly syncFromRuntimePort: () => void;
  readonly updateWindow: (updater: (prev: TuiWindowState) => TuiWindowState) => void;
}

type TuiIntentHandlerTable = {
  readonly [K in TuiModuleIntent['type']]: (
    ctx: TuiIntentDispatchContext,
    intent: Extract<TuiModuleIntent, { type: K }>,
  ) => void;
};

export const TUI_INTENT_HANDLER_TABLE: TuiIntentHandlerTable = Object.freeze({
  'connect-host': ({ runtimePort, syncFromRuntimePort }, intent) => {
    ((runtimePort) ? (() => {
      runtimePort.connectHost(intent.hostId);
      syncFromRuntimePort();
    })() : undefined);
  },
  'open-session-picker': ({ runtimePort }, intent) => {
    runtimePort?.openSessionPicker?.(intent.hostId);
  },
  'quick-connect': ({ runtimePort, syncFromRuntimePort }, intent) => {
    ((runtimePort?.quickConnect) ? (() => {
      runtimePort.quickConnect(intent.input);
      syncFromRuntimePort();
    })() : undefined);
  },
  'bind-live-session': ({ updateWindow }, intent) => {
    updateWindow((prev) => ({
      ...prev,
      boundLiveSessionId: intent.sessionId,
      activeLiveSessionId: intent.sessionId,
      pinnedLiveSessionId: intent.sessionId,
    }));
  },
  'select-live-session': ({ windowId, runtimePort, syncFromRuntimePort, updateWindow }, intent) => {
    const selectionPlan = decideWorkspaceExact(SELECT_LIVE_BIND_ROWS, {
      workspacePane: windowId.startsWith('pane-'),
    });
    updateWindow((prev) => ({
      ...prev,
      boundLiveSessionId: intent.sessionId,
      activeLiveSessionId: intent.sessionId,
      pinnedLiveSessionId: selectionPlan.op === 'pin' ? intent.sessionId : prev.pinnedLiveSessionId,
    }));
    ((runtimePort) ? (() => {
      runtimePort.selectSession(intent.sessionId, windowId);
      syncFromRuntimePort();
    })() : undefined);
  },
  'close-live-session': ({ runtimePort, syncFromRuntimePort }, intent) => {
    ((runtimePort) ? (() => {
      runtimePort.closeSession(intent.sessionId);
      syncFromRuntimePort();
    })() : undefined);
  },
  'reconnect-live-session': ({ runtimePort, syncFromRuntimePort }, intent) => {
    ((runtimePort) ? (() => {
      runtimePort.reconnectSession(intent.sessionId);
      syncFromRuntimePort();
    })() : undefined);
  },
  'select-session': ({ updateWindow }, intent) => {
    updateWindow((prev) => ({
      ...prev,
      activeServerId: intent.serverId,
      activeSessionId: intent.sessionId,
      sessionCount: Math.max(prev.sessions.length, prev.sessionCount, 1),
      connectionState: 'connected',
      lines: [
        ...prev.lines.slice(-40),
        '$ tmux switch-client -t ' + intent.serverId + '/' + intent.sessionId,
        `[session] attached to ${intent.serverId} :: ${intent.sessionId}`,
      ],
    }));
  },
  'toggle-modifier': ({ updateWindow }, intent) => {
    updateWindow((prev) => ({
      ...prev,
      activeModifierMask: prev.activeModifierMask.includes(intent.modifier)
        ? prev.activeModifierMask.filter((item) => item !== intent.modifier)
        : [...prev.activeModifierMask, intent.modifier],
    }));
  },
  'set-ime-visible': ({ runtimePort, liveSessionId, updateWindow }, intent) => {
    updateWindow((prev) => ({ ...prev, imeVisible: intent.visible }));
    ((runtimePort?.setImeVisible && liveSessionId) ? (() => {
      runtimePort.setImeVisible(liveSessionId, intent.visible);
    })() : undefined);
  },
  'set-connection-state': ({ updateWindow }, intent) => {
    updateWindow((prev) => ({ ...prev, connectionState: intent.state }));
  },
  'set-draft': ({ runtimePort, liveSessionId, updateWindow }, intent) => {
    updateWindow((prev) => ({ ...prev, draft: intent.draft }));
    ((runtimePort?.setDraft && liveSessionId) ? (() => {
      runtimePort.setDraft(liveSessionId, intent.draft);
    })() : undefined);
  },
  'send-command': ({ runtimePort, liveSessionId, updateWindow }, intent) => {
return (runtimePort && liveSessionId) ? (() => {
      runtimePort.sendInput(liveSessionId, `${intent.command}\r`);
      runtimePort.setDraft?.(liveSessionId, '');
      updateWindow((prev) => ({ ...prev, draft: '' }));
      return;
    })() : (() => {
updateWindow((prev) => ({
      ...prev,
      draft: '',
      lines: [
        ...prev.lines.slice(-40),
        `$ ${intent.command}`,
        `[mock-exec] ok (${prev.activeServerId ?? 'local'}/${prev.activeSessionId ?? 'shell'})`,
      ],
    }));
})();
},
  'send-literal': ({ runtimePort, liveSessionId, updateWindow }, intent) => {
return (runtimePort && liveSessionId) ? (() => {
      runtimePort.sendInput(liveSessionId, intent.text);
      return;
    })() : (() => {
updateWindow((prev) => ({
        ...prev,
        lines: [...prev.lines.slice(-40), `$ ${intent.text}`],
      }));
})();
},
  'send-quick-key': ({ current, runtimePort, liveSessionId, updateWindow }, intent) => {
const vtSeq = resolveQuickKeyVtSequence(intent.key, current.activeModifierMask);
return (runtimePort && liveSessionId) ? (() => {
      runtimePort.sendInput(liveSessionId, vtSeq);
      return;
    })() : (() => {
updateWindow((prev) => ({
      ...prev,
      lines: [...prev.lines.slice(-40), `[key] ${intent.key}`],
    }));
})();
},
  'trigger-tool': ({ runtimePort, liveSessionId, updateWindow }, intent) => {
return (runtimePort?.executeTool && liveSessionId) ? (() => {
      runtimePort.executeTool(liveSessionId, intent.tool as TuiToolActionId);
      return;
    })() : (() => {
updateWindow((prev) => ({
      ...prev,
      lines: [...prev.lines.slice(-40), `[tool:${intent.tool}] ${intent.label}`],
    }));
})();
},
  'toggle-copy-mode': ({ updateWindow }) => {
    updateWindow((prev) => ({
      ...prev,
      copyMode: !prev.copyMode,
      lines: [
        ...prev.lines.slice(-40),
        `[tool:copy-mode] ${!prev.copyMode ? '已进入拷贝选择模式' : '已退出拷贝模式'}`,
      ],
    }));
  },
  'toggle-line-numbers': ({ updateWindow }) => {
    updateWindow((prev) => ({ ...prev, showLineNumbers: !prev.showLineNumbers }));
  },
  'toggle-debug-status': ({ updateWindow }) => {
    updateWindow((prev) => ({ ...prev, showDebugStatus: !prev.showDebugStatus }));
  },
  'clear-output': ({ runtimePort, liveSessionId, updateWindow }) => {
return (runtimePort && liveSessionId) ? (() => {
      runtimePort.sendInput(liveSessionId, '\x0c');
      return;
    })() : (() => {
updateWindow((prev) => ({
      ...prev,
      lines: [`[cleared] ${prev.activeServerId ?? 'local'}/${prev.activeSessionId ?? 'shell'}`],
    }));
})();
},
});

// @table:objects module=tui_module
export const TUI_MODULE_OBJECTS = Object.freeze([
  { object: 'TuiLiveBinding', idField: 'sessionId', authorityStore: 'tui-module', derivedViews: 'TuiStage', owner: 'tui_module', stateful: false },
]);

// @table:decisions object=TuiLiveBinding module=tui_module
const SELECT_LIVE_BIND_ROWS = [
  { workspacePane: true, op: 'pin' },
  { workspacePane: false, op: 'follow-global' },
] as const;

// @table:decisions object=TuiLiveBinding module=tui_module
const EFFECTIVE_LIVE_SESSION_ROWS = [
  { mode: 'mock', pinned: null, globalChanged: null, active: null, bound: null, source: 'none' },
  { mode: 'live', pinned: true, globalChanged: null, active: null, bound: null, source: 'pinned' },
  { mode: 'live', pinned: false, globalChanged: true, active: true, bound: null, source: 'global' },
  { mode: 'live', pinned: false, globalChanged: true, active: false, bound: true, source: 'bound' },
  { mode: 'live', pinned: false, globalChanged: true, active: false, bound: false, source: 'none' },
  { mode: 'live', pinned: false, globalChanged: false, active: null, bound: true, source: 'bound' },
  { mode: 'live', pinned: false, globalChanged: false, active: true, bound: false, source: 'active' },
  { mode: 'live', pinned: false, globalChanged: false, active: false, bound: false, source: 'none' },
] as const;

export class TuiContractOperator extends BaseModuleOperator<
  TuiWindowState,
  TuiModuleIntent,
  TuiShellProjection
> {
  private readonly runtimePort: TuiRuntimePort | null;
  private unsubscribePort: (() => void) | null = null;
  private lastVisibleLiveSessionSignature = '';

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
          activeServerId: hasLive ? snap!.activeHostName : 'demo-host',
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
          pinnedLiveSessionId: null,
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
        quickActions: resolvedPort?.getSnapshot().quickActions ?? [],
        shortcutActions: resolvedPort?.getSnapshot().shortcutActions ?? [],
        canOpenSessionPicker: Boolean(resolvedPort?.openSessionPicker),
        renderLiveStage: resolvedPort?.renderStage,
      }),
    });

    this.runtimePort = resolvedPort;
  }

  protected onStart(): void {
return (!this.runtimePort) ? (() => { return; })() : (() => {
this.syncFromRuntimePort();
this.unsubscribePort = this.runtimePort.subscribe(() => {
      this.syncFromRuntimePort();
    });
})();
}

  protected onDispose(): void {
    this.unsubscribePort?.();
    this.unsubscribePort = null;
  }

  private pushVisibleLiveSessionIds(): void {
return (!this.runtimePort?.setVisibleLiveSessionIds) ? (() => { return; })() : (() => {
const ids: string[] = [];
for (const windowId of this.listWindowIds()) {
      const id = this.getState(windowId).activeLiveSessionId;
      ((id && !ids.includes(id)) ? (() => {
        ids.push(id);
      })() : undefined);
    }
const sig = ids.join(',');
((sig !== this.lastVisibleLiveSessionSignature) ? (() => {
      this.lastVisibleLiveSessionSignature = sig;
      this.runtimePort.setVisibleLiveSessionIds(ids);
    })() : undefined);
})();
}

  private syncFromRuntimePort(): void {
return (!this.runtimePort) ? (() => { return; })() : (() => {
const snap = this.runtimePort.getSnapshot();
const targetWindows = this.listWindowIds();
const windowIds = targetWindows.length > 0 ? targetWindows : ['win-1'];
for (const windowId of windowIds) {
      this.updateWindowState(windowId, (prev) => {
        const globalActiveChanged = snap.activeSessionId !== prev.lastGlobalActiveSessionId;
        const boundExists =
          prev.boundLiveSessionId &&
          snap.sessions.some((s) => s.sessionId === prev.boundLiveSessionId);
        const liveSource = decideWorkspaceExact(EFFECTIVE_LIVE_SESSION_ROWS, {
          mode: snap.mode,
          pinned: Boolean(
            prev.pinnedLiveSessionId &&
              (snap.sessions.length === 0 ||
                snap.sessions.some((s) => s.sessionId === prev.pinnedLiveSessionId)),
          ),
          globalChanged: globalActiveChanged,
          active: Boolean(snap.activeSessionId),
          bound: Boolean(boundExists),
        }).source;
        const effectiveLiveId = {
          pinned: prev.pinnedLiveSessionId,
          global: snap.activeSessionId,
          bound: prev.boundLiveSessionId,
          active: snap.activeSessionId,
          none: null,
        }[liveSource];
        const hasLiveSession = Boolean(snap.mode === 'live' && effectiveLiveId);
        const activeLiveItem = snap.sessions.find((s) => s.sessionId === effectiveLiveId);
        const liveConnectionState: TuiWindowState['connectionState'] = activeLiveItem
          ? (LIVE_SESSION_STATUS_TO_CONNECTION_STATE_TABLE[activeLiveItem.status] ?? 'disconnected')
          : snap.connectionState;
        return {
          ...prev,
          runtimeMode: snap.mode,
          liveHosts: snap.hosts,
          liveSessions: snap.sessions,
          activeLiveSessionId: effectiveLiveId,
          boundLiveSessionId: prev.pinnedLiveSessionId ?? effectiveLiveId,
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
})();
}

  protected onIntent(windowId: string, intent: TuiModuleIntent): void {
    const current = this.getState(windowId);
    const handler = TUI_INTENT_HANDLER_TABLE[intent.type] as (
      ctx: TuiIntentDispatchContext,
      payload: TuiModuleIntent,
    ) => void;
    handler(
      {
        windowId,
        current,
        liveSessionId: current.activeLiveSessionId,
        runtimePort: this.runtimePort,
        syncFromRuntimePort: () => this.syncFromRuntimePort(),
        updateWindow: (updater) => this.updateWindowState(windowId, updater),
      },
      intent,
    );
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
          statusTone: TUI_CONNECTION_TONE_TABLE[projection.connectionState],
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
