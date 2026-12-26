import { formatRemoteAudioStatsSummary, type RemoteAudioRtpSummary } from '@zterm/shared';
import type { RemoteWindowCanvasLayoutV1, RemoteWindowStreamCapabilityTelemetry } from '../../lib/types';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import type { RemoteWindowReceiverStartupTelemetry } from '../../lib/remote-window-receiver-runtime';
import { formatForegroundResumeDiagnosticsLine, useForegroundResumeSnapshot } from '../../lib/foreground-resume-telemetry';
import type {
  RemoteWindowLiveDiagnostics,
  RemoteWindowVideoDebugSnapshot,
  RemoteWindowViewportDebugSnapshot,
} from './RemoteWindowOverlayController';
import { styles } from './remote-window-overlay-styles';

type RemoteWindowLockedOverlayState = Extract<RemoteWindowOverlayState, { phase: 'targetLocked' }>;

export interface RemoteWindowDeveloperDiagnosticsProps {
  activeSessionId?: string | null;
  appForegroundActive: boolean;
  canvasLayout: RemoteWindowCanvasLayoutV1 | null;
  liveDiagnostics: RemoteWindowLiveDiagnostics | null;
  receiverAttached: boolean;
  receiverFrameSize: { width: number; height: number } | null;
  state: RemoteWindowLockedOverlayState;
  videoDebugSnapshot: RemoteWindowVideoDebugSnapshot | null;
  videoHasPlayed: boolean;
  viewportDebugSnapshot: RemoteWindowViewportDebugSnapshot | null;
  startupTelemetry: RemoteWindowReceiverStartupTelemetry | null;
  streamCapability: RemoteWindowStreamCapabilityTelemetry | null;
  audioStats?: RemoteAudioRtpSummary | null;
}

export function RemoteWindowDeveloperDiagnostics({
  activeSessionId,
  appForegroundActive,
  canvasLayout,
  liveDiagnostics,
  receiverAttached,
  receiverFrameSize,
  state,
  videoDebugSnapshot,
  videoHasPlayed,
  viewportDebugSnapshot,
  startupTelemetry,
  streamCapability,
  audioStats,
}: RemoteWindowDeveloperDiagnosticsProps) {
  const resumeSnapshot = useForegroundResumeSnapshot();
  return (
    <details data-testid="remote-window-developer-diagnostics" style={styles.debugDiagnostics}>
      <summary>开发诊断</summary>
      <div>app: {appForegroundActive ? 'foreground' : 'background'}</div>
      <div data-testid="remote-window-developer-diagnostics-resume">{formatForegroundResumeDiagnosticsLine(resumeSnapshot)}</div>
      <div>phase: {state.phase} / {state.streamStatus}</div>
      <div>session: {activeSessionId || '-'}</div>
      <div>stream: {state.streamId || '-'}</div>
      <div>target: {state.target?.streamTargetId || '-'}</div>
      <div>layout: {canvasLayout ? `v${canvasLayout.version} gen=${canvasLayout.layoutGeneration}` : '-'}</div>
      <div>receiver: {receiverAttached ? 'attached' : 'missing'} / played:{videoHasPlayed ? 'yes' : 'no'}</div>
      <div>startup: capture={startupTelemetry?.captureStartedAt ?? '-'} answer={startupTelemetry?.answerAppliedAt ?? '-'} focus-track={startupTelemetry?.focusTrackAttachedAt ?? '-'} overview-track={startupTelemetry?.overviewTrackAttachedAt ?? '-'}</div>
      <div>capability: {streamCapability ? `${streamCapability.mediaPlan}@v${streamCapability.mediaPlanVersion} lanes=${streamCapability.lanes.map((lane) => `${lane.role}:${lane.requiredForStart ? 'required' : 'optional'}`).join(',')} sck=${streamCapability.screenCaptureKit ? 'yes' : 'no'} typed-status=${streamCapability.typedPerLaneStatus ? 'yes' : 'no'}` : '-'}</div>
      <div>preflight: {streamCapability ? `wrtc=${streamCapability.preflight.wrtc} abi=${streamCapability.preflight.abi} swift=${streamCapability.preflight.swiftHelper} permission=${streamCapability.preflight.screenRecordingPermission} capture=${streamCapability.preflight.capture} sender=${streamCapability.preflight.senderNegotiation}` : '-'}</div>
      <div>playback: track={videoDebugSnapshot?.trackAttachedAt ?? '-'} decoded={videoDebugSnapshot?.decodedFirstFrameAt ?? '-'} playing={videoDebugSnapshot?.playingAt ?? '-'}</div>
      <div>frame: {receiverFrameSize ? `${receiverFrameSize.width}x${receiverFrameSize.height}` : '-'}</div>
      <div>video: {videoDebugSnapshot ? `${videoDebugSnapshot.videoWidth}x${videoDebugSnapshot.videoHeight} ready=${videoDebugSnapshot.readyState} frames=${videoDebugSnapshot.framesReceived}` : '-'}</div>
      <div data-testid="remote-window-developer-diagnostics-audio">audio: {formatRemoteAudioStatsSummary(audioStats) || '-'}</div>
      <div>live: {liveDiagnostics ? `t=${liveDiagnostics.currentTime.toFixed(3)} track=${liveDiagnostics.trackState} frames=${liveDiagnostics.framesReceived}` : '-'}</div>
      <div>error: {state.streamFailureStage ? `[${state.streamFailureStage}] ` : ''}{videoDebugSnapshot?.lastError || state.streamErrorMessage || '-'}</div>
      <div>viewport: {viewportDebugSnapshot ? `${viewportDebugSnapshot.event} window=${viewportDebugSnapshot.window}` : '-'}</div>
    </details>
  );
}
