import {
  assertValidShellModuleConfig,
  BaseModuleOperator,
  type CornerPanelComponentType,
  type OperatorRuntimeContext,
  type ShellModuleConfig,
  type StageComponentType,
} from '../../lib/shell-skeleton';

export type StreamQualityPreset = 'smooth' | 'balanced' | 'quality';

export type StreamTouchRoutingMode = 'direct-1x' | 'local-pan-zoom';

export interface StreamWindowState {
  readonly targetWindowId: string | null;
  readonly targetTitle: string | null;
  readonly streamStatus: 'idle' | 'negotiating' | 'streaming' | 'reconnecting';
  readonly qualityPreset: StreamQualityPreset;
  readonly touchMode: StreamTouchRoutingMode;
  readonly remoteKeyboardActive: boolean;
  readonly fps: number;
}

export type StreamModuleIntent =
  | { readonly type: 'attach-target'; readonly targetWindowId: string; readonly targetTitle: string }
  | { readonly type: 'detach-target' }
  | { readonly type: 'set-quality'; readonly preset: StreamQualityPreset }
  | { readonly type: 'set-touch-mode'; readonly mode: StreamTouchRoutingMode }
  | { readonly type: 'set-remote-keyboard'; readonly active: boolean };

export interface StreamShellProjection {
  readonly windowId: string;
  readonly targetWindowId: string | null;
  readonly targetTitle: string | null;
  readonly streamStatus: StreamWindowState['streamStatus'];
  readonly qualityPreset: StreamQualityPreset;
  readonly touchMode: StreamTouchRoutingMode;
  readonly remoteKeyboardActive: boolean;
  readonly fps: number;
}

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
        targetWindowId: null,
        targetTitle: null,
        streamStatus: 'idle',
        qualityPreset: 'smooth',
        touchMode: 'direct-1x',
        remoteKeyboardActive: false,
        fps: 0,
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
          fps: 60,
        }));
        break;
      case 'detach-target':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          targetWindowId: null,
          targetTitle: null,
          streamStatus: 'idle',
          fps: 0,
        }));
        break;
      case 'set-quality':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          qualityPreset: intent.preset,
        }));
        break;
      case 'set-touch-mode':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          touchMode: intent.mode,
        }));
        break;
      case 'set-remote-keyboard':
        this.updateWindowState(windowId, (prev) => ({
          ...prev,
          remoteKeyboardActive: intent.active,
        }));
        break;
    }
  }
}

const EmptyStreamStage: StageComponentType<StreamShellProjection, StreamModuleIntent> = () => null;
const EmptyStreamCornerPanel: CornerPanelComponentType<
  StreamShellProjection,
  StreamModuleIntent
> = () => null;

export interface CreateStreamModuleConfigOverrides {
  readonly StageComponent?: StageComponentType<StreamShellProjection, StreamModuleIntent>;
  readonly CornerPanelComponent?: CornerPanelComponentType<
    StreamShellProjection,
    StreamModuleIntent
  >;
}

export function createStreamShellModuleConfig(
  overrides: CreateStreamModuleConfigOverrides = {},
): ShellModuleConfig<StreamWindowState, StreamModuleIntent, StreamShellProjection> {
  return assertValidShellModuleConfig({
    moduleId: 'stream',
    displayName: '远端串流',
    requiredCapabilities: ['webrtc.remote-window', 'stream.touch-routing', 'stream.ime-forward'],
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
        overlayKind: 'popover',
        autoDismissOnCommit: false,
        projectTrigger: (projection) => ({
          label: projection.touchMode === 'direct-1x' ? '直触 1x' : '缩放平移',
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
          label: projection.remoteKeyboardActive ? '远端键鼠开' : '远端键鼠',
          icon: 'keyboard',
          statusTone: projection.remoteKeyboardActive ? 'active' : 'neutral',
          visible: true,
        }),
      },
    },
    createOperator: (context) => new StreamContractOperator(context),
    StageComponent: overrides.StageComponent ?? EmptyStreamStage,
    CornerPanelComponent: overrides.CornerPanelComponent ?? EmptyStreamCornerPanel,
  });
}
