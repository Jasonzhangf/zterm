import {
  assertValidShellModuleConfig,
  BaseModuleOperator,
  type CornerPanelComponentType,
  type OperatorRuntimeContext,
  type ShellModuleConfig,
  type StageComponentType,
} from '../../lib/shell-skeleton';
import { MockStreamCornerPanel, MockStreamStage } from './MockStreamViews';
import type {
  StreamQualityPreset,
  StreamRuntimePort,
  StreamTouchRoutingMode,
} from './stream-runtime-port';

export type { StreamQualityPreset, StreamTouchRoutingMode };

export interface StreamMockTargetDescriptor {
  readonly targetWindowId: string;
  readonly title: string;
  readonly resolution: string;
}

export interface StreamWindowState {
  readonly targetWindowId: string | null;
  readonly targetTitle: string | null;
  readonly streamStatus: 'idle' | 'negotiating' | 'streaming' | 'reconnecting';
  readonly qualityPreset: StreamQualityPreset;
  readonly touchMode: StreamTouchRoutingMode;
  readonly remoteKeyboardActive: boolean;
  readonly fps: number;
  readonly zoomScale: 1 | 1.25 | 1.5;
  readonly lastInputSummary: string;
  readonly operationBusy: boolean;
  readonly operationError: string;
  readonly availableTargets: readonly StreamMockTargetDescriptor[];
  readonly runtimeMode: 'live' | 'mock';
  readonly connectionReady: boolean;
  readonly renderLiveStage?: StreamRuntimePort['renderStage'];
}

export type StreamModuleIntent =
  | { readonly type: 'attach-target'; readonly targetWindowId: string; readonly targetTitle: string }
  | { readonly type: 'detach-target' }
  | { readonly type: 'refresh-targets' }
  | { readonly type: 'set-quality'; readonly preset: StreamQualityPreset }
  | { readonly type: 'set-touch-mode'; readonly mode: StreamTouchRoutingMode }
  | { readonly type: 'set-remote-keyboard'; readonly active: boolean }
  | { readonly type: 'set-zoom-scale'; readonly scale: 1 | 1.25 | 1.5 }
  | { readonly type: 'simulate-touch'; readonly xPct: number; readonly yPct: number }
  | { readonly type: 'send-remote-text'; readonly text: string };

export interface StreamShellProjection {
  readonly windowId: string;
  readonly targetWindowId: string | null;
  readonly targetTitle: string | null;
  readonly streamStatus: StreamWindowState['streamStatus'];
  readonly qualityPreset: StreamQualityPreset;
  readonly touchMode: StreamTouchRoutingMode;
  readonly remoteKeyboardActive: boolean;
  readonly fps: number;
  readonly zoomScale: 1 | 1.25 | 1.5;
  readonly lastInputSummary: string;
  readonly operationBusy: boolean;
  readonly operationError: string;
  readonly availableTargets: readonly StreamMockTargetDescriptor[];
  readonly runtimeMode: 'live' | 'mock';
  readonly connectionReady: boolean;
  readonly renderLiveStage?: StreamRuntimePort['renderStage'];
}

const DEFAULT_STREAM_TARGETS: readonly StreamMockTargetDescriptor[] = Object.freeze([
  Object.freeze({ targetWindowId: 'win-vscode', title: 'VS Code — zterm', resolution: '1920×1080' }),
  Object.freeze({ targetWindowId: 'win-iterm', title: 'iTerm2 — tmux', resolution: '1600×960' }),
  Object.freeze({ targetWindowId: 'win-browser', title: 'Chrome — Preview', resolution: '1440×900' }),
]);

export class StreamContractOperator extends BaseModuleOperator<
  StreamWindowState,
  StreamModuleIntent,
  StreamShellProjection
> {
  private readonly runtimePort: StreamRuntimePort | null;
  private unsubscribePort: (() => void) | null = null;
  private unsubscribeLayout: (() => void) | null = null;

  constructor(context: OperatorRuntimeContext, runtimePort?: StreamRuntimePort) {
    const resolvedPort =
      runtimePort ?? (context.services?.streamRuntime as StreamRuntimePort | undefined) ?? null;

    super({
      operatorId: 'operator.stream',
      moduleId: 'stream',
      eventBus: context.eventBus,
      createInitialWindowState: () => {
        const snap = resolvedPort?.getSnapshot();
        const isLive = Boolean(snap && snap.mode === 'live' && snap.connectionReady);
        return {
          targetWindowId: isLive ? null : 'win-vscode',
          targetTitle: isLive ? null : 'VS Code — zterm',
          streamStatus: isLive ? 'idle' : 'streaming',
          qualityPreset: 'smooth',
          touchMode: 'direct-1x',
          remoteKeyboardActive: false,
          fps: isLive ? 0 : 60,
          zoomScale: 1,
          lastInputSummary: isLive ? 'ready (live WebRTC)' : 'ready (WebRTC mock loopback)',
          operationBusy: false,
          operationError: '',
          availableTargets:
            snap && snap.availableTargets.length > 0
              ? snap.availableTargets
              : DEFAULT_STREAM_TARGETS,
          runtimeMode: snap?.mode ?? 'mock',
          connectionReady: snap?.connectionReady ?? false,
        };
      },
      projectWindowState: (windowId, state) => {
        const snap = resolvedPort?.getSnapshot();
        return {
          windowId,
          targetWindowId: state.targetWindowId,
          targetTitle: state.targetTitle,
          streamStatus: state.streamStatus,
          qualityPreset: state.qualityPreset,
          touchMode: state.touchMode,
          remoteKeyboardActive: state.remoteKeyboardActive,
          fps: state.fps,
          zoomScale: state.zoomScale,
          lastInputSummary: state.lastInputSummary,
          operationBusy: state.operationBusy,
          operationError: state.operationError,
          availableTargets: state.availableTargets,
          runtimeMode: snap?.mode ?? 'mock',
          connectionReady: snap?.connectionReady ?? false,
          renderLiveStage: resolvedPort?.renderStage,
        };
      },
    });

    this.runtimePort = resolvedPort;
  }

  protected onStart(): void {
    if (!this.runtimePort) return;
    this.syncFromRuntimePort();
    this.unsubscribePort = this.runtimePort.subscribe(() => {
      this.syncFromRuntimePort();
    });
    this.unsubscribeLayout =
      this.eventBus?.subscribeAll((event) => {
        if (event.topic === 'shell/grid-layout-changed') {
          this.syncFromRuntimePort();
        }
      }) ?? null;
  }

  protected onDispose(): void {
    if (this.unsubscribePort) {
      this.unsubscribePort();
      this.unsubscribePort = null;
    }
    if (this.unsubscribeLayout) {
      this.unsubscribeLayout();
      this.unsubscribeLayout = null;
    }
  }

  private syncFromRuntimePort(): void {
    if (!this.runtimePort) return;
    const snap = this.runtimePort.getSnapshot();
    const targetWindows = this.listWindowIds();
    const windowIds = targetWindows.length > 0 ? targetWindows : ['win-1'];
    for (const windowId of windowIds) {
      const active = snap.activeStreamByWindow[windowId];
      this.updateWindowState(windowId, (prev) => ({
        ...prev,
        availableTargets:
          snap.mode === 'live' && snap.connectionReady
            ? snap.availableTargets
            : snap.availableTargets.length > 0
              ? snap.availableTargets
              : prev.availableTargets,
        targetWindowId: active ? active.targetWindowId : snap.connectionReady ? null : prev.targetWindowId,
        targetTitle: active ? active.targetTitle : snap.connectionReady ? null : prev.targetTitle,
        streamStatus: active ? active.status : snap.connectionReady ? 'idle' : prev.streamStatus,
        qualityPreset: active?.qualityPreset ?? prev.qualityPreset,
        fps: active ? active.fps : snap.connectionReady ? 0 : prev.fps,
      }));
    }
  }

  private async runStreamOperation(windowId: string, operation: () => Promise<void>): Promise<void> {
    this.updateWindowState(windowId, (prev) => ({ ...prev, operationBusy: true, operationError: '' }));
    try {
      await operation();
    } catch (error) {
      this.updateWindowState(windowId, (prev) => ({
        ...prev,
        operationError: error instanceof Error ? error.message : String(error),
      }));
    } finally {
      this.updateWindowState(windowId, (prev) => ({ ...prev, operationBusy: false }));
    }
  }

  protected onIntent(windowId: string, intent: StreamModuleIntent): void | Promise<void> {
    const current = this.getState(windowId);
    const liveReady = Boolean(this.runtimePort && this.runtimePort.getSnapshot().connectionReady);

    switch (intent.type) {
      case 'refresh-targets':
        if (this.runtimePort) {
          void this.runtimePort.refreshTargets();
        }
        break;
      case 'attach-target':
        if (liveReady && this.runtimePort) {
          if (current.operationBusy) return;
          const runtime = this.runtimePort;
          return this.runStreamOperation(windowId, () => (
            runtime.startWindowStream(windowId, intent.targetWindowId, current.qualityPreset)
          ));
        }
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          targetWindowId: intent.targetWindowId,
          targetTitle: intent.targetTitle,
          streamStatus: liveReady ? 'negotiating' : 'streaming',
          fps: prev.qualityPreset === 'quality' ? 45 : 60,
          lastInputSummary: `attached ${intent.targetTitle}`,
        }));
        break;
      case 'detach-target':
        if (liveReady && this.runtimePort) {
          if (current.operationBusy) return;
          const runtime = this.runtimePort;
          return this.runStreamOperation(windowId, () => runtime.stopWindowStream(windowId));
        }
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          targetWindowId: null,
          targetTitle: null,
          streamStatus: 'idle',
          fps: 0,
          lastInputSummary: 'detached',
        }));
        break;
      case 'set-quality':
        if (liveReady && this.runtimePort && current.targetWindowId) {
          if (current.operationBusy) return;
          const runtime = this.runtimePort;
          return this.runStreamOperation(windowId, () => runtime.setStreamQuality(windowId, intent.preset));
        }
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          qualityPreset: intent.preset,
          fps: prev.streamStatus === 'streaming' ? (intent.preset === 'quality' ? 45 : 60) : 0,
          lastInputSummary: `quality -> ${intent.preset}`,
        }));
        break;
      case 'set-touch-mode':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          touchMode: intent.mode,
          lastInputSummary: `touch -> ${intent.mode}`,
        }));
        break;
      case 'set-remote-keyboard':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          remoteKeyboardActive: intent.active,
        }));
        break;
      case 'set-zoom-scale':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          zoomScale: intent.scale,
          touchMode: intent.scale > 1 ? 'local-pan-zoom' : 'direct-1x',
        }));
        break;
      case 'simulate-touch':
        if (liveReady && this.runtimePort) {
          this.runtimePort.sendTouchEvent(windowId, {
            kind: 'tap',
            normalizedX: Math.max(0, Math.min(1, intent.xPct / 100)),
            normalizedY: Math.max(0, Math.min(1, intent.yPct / 100)),
          });
        }
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          lastInputSummary: `touch (${intent.xPct}%, ${intent.yPct}%) [${prev.touchMode}]`,
        }));
        break;
      case 'send-remote-text':
        if (liveReady && this.runtimePort) {
          this.runtimePort.sendKeyInput(windowId, intent.text);
        }
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          remoteKeyboardActive: true,
          lastInputSummary: `keystroke "${intent.text}"`,
        }));
        break;
    }
  }
}

export interface CreateStreamModuleConfigOverrides {
  readonly runtimePort?: StreamRuntimePort;
  readonly StageComponent?: StageComponentType<StreamShellProjection, StreamModuleIntent>;
  readonly CornerPanelComponent?: CornerPanelComponentType<StreamShellProjection, StreamModuleIntent>;
}

export function createStreamShellModuleConfig(
  overrides: CreateStreamModuleConfigOverrides = {},
): ShellModuleConfig<StreamWindowState, StreamModuleIntent, StreamShellProjection> {
  return assertValidShellModuleConfig({
    moduleId: 'stream',
    displayName: '串流窗口',
    requiredCapabilities: ['remote-window.webrtc', 'remote-window.touch', 'remote-window.ime'],
    corners: {
      tl: {
        slot: 'tl',
        overlayKind: 'popover',
        autoDismissOnCommit: true,
        projectTrigger: (projection) => ({
          label: '串流',
          icon: 'monitor-play',
          statusTone:
            projection.streamStatus === 'streaming'
              ? 'ok'
              : projection.streamStatus === 'reconnecting'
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
          label: projection.targetTitle ?? '选择窗口',
          icon: 'app-window',
          statusTone: projection.targetWindowId ? 'active' : 'neutral',
          visible: true,
        }),
      },
      bl: {
        slot: 'bl',
        overlayKind: 'sheet-bottom',
        autoDismissOnCommit: false,
        projectTrigger: (projection) => ({
          label: projection.touchMode === 'direct-1x' ? '1x直触' : `${projection.zoomScale}x缩放`,
          icon: 'hand',
          statusTone: projection.touchMode === 'local-pan-zoom' ? 'active' : 'neutral',
          visible: true,
        }),
      },
      br: {
        slot: 'br',
        overlayKind: 'floating-bar',
        autoDismissOnCommit: false,
        projectTrigger: (projection) => ({
          label: projection.remoteKeyboardActive ? '远端键盘' : '键盘',
          icon: 'keyboard',
          statusTone: projection.remoteKeyboardActive ? 'active' : 'neutral',
          visible: true,
        }),
      },
    },
    createOperator: (context) => new StreamContractOperator(context, overrides.runtimePort),
    StageComponent: overrides.StageComponent ?? MockStreamStage,
    CornerPanelComponent: overrides.CornerPanelComponent ?? MockStreamCornerPanel,
  });
}
