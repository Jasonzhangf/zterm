import {
  assertValidShellModuleConfig,
  BaseModuleOperator,
  type CornerPanelComponentType,
  type OperatorRuntimeContext,
  type ShellModuleConfig,
  type StageComponentType,
} from '../../lib/shell-skeleton';
import { MockStreamCornerPanel, MockStreamStage } from './MockStreamViews';

export type StreamQualityPreset = 'smooth' | 'balanced' | 'quality';

export type StreamTouchRoutingMode = 'direct-1x' | 'local-pan-zoom';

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
  readonly availableTargets: readonly StreamMockTargetDescriptor[];
}

export type StreamModuleIntent =
  | { readonly type: 'attach-target'; readonly targetWindowId: string; readonly targetTitle: string }
  | { readonly type: 'detach-target' }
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
  readonly availableTargets: readonly StreamMockTargetDescriptor[];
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
  constructor(context: OperatorRuntimeContext) {
    super({
      operatorId: 'operator.stream',
      moduleId: 'stream',
      eventBus: context.eventBus,
      createInitialWindowState: () => ({
        targetWindowId: 'win-vscode',
        targetTitle: 'VS Code — zterm',
        streamStatus: 'streaming',
        qualityPreset: 'smooth',
        touchMode: 'direct-1x',
        remoteKeyboardActive: false,
        fps: 60,
        zoomScale: 1,
        lastInputSummary: 'ready (WebRTC mock loopback)',
        availableTargets: DEFAULT_STREAM_TARGETS,
      }),
      projectWindowState: (windowId, state) => ({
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
        availableTargets: state.availableTargets,
      }),
    });
  }

  protected onIntent(windowId: string, intent: StreamModuleIntent): void {
    switch (intent.type) {
      case 'attach-target':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          targetWindowId: intent.targetWindowId,
          targetTitle: intent.targetTitle,
          streamStatus: 'streaming',
          fps: prev.qualityPreset === 'quality' ? 45 : 60,
          lastInputSummary: `attached ${intent.targetTitle}`,
        }));
        break;
      case 'detach-target':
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
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          lastInputSummary: `touch (${intent.xPct}%, ${intent.yPct}%) [${prev.touchMode}]`,
        }));
        break;
      case 'send-remote-text':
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
    createOperator: (context) => new StreamContractOperator(context),
    StageComponent: overrides.StageComponent ?? MockStreamStage,
    CornerPanelComponent: overrides.CornerPanelComponent ?? MockStreamCornerPanel,
  });
}
