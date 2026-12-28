// ─── Remote window stream target catalog types ───
import type { AtlasPolicyOverride } from '../remote-window/stage-layout-config';

export interface RemoteWindowStreamRequestPayload {
  requestId: string;
  includeAppWindows?: boolean;
  includeIterm2?: boolean;
}

export type RemoteWindowBrowserUserAgent = 'desktop' | 'mobile';

export interface RemoteWindowBrowserUserAgentRequestPayload {
  requestId: string;
  target: RemoteWindowStreamTargetManifest;
  userAgent: RemoteWindowBrowserUserAgent;
}

export interface RemoteWindowBrowserUserAgentResultPayload {
  requestId: string;
  targetId: string;
  userAgent: RemoteWindowBrowserUserAgent;
  status: 'applied' | 'rejected';
  cdpTargetId?: string;
  error?: { code: string; message: string };
}

export interface RemoteWindowStreamRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface RemoteWindowCanvasLayoutV1 {
  version: 1;
  layoutGeneration: number;
  atlasBoundsKnown?: boolean;
  canvasSize: {
    width: number;
    height: number;
  };
  focusTargetId: string;
  windows: Array<{
    windowId: string;
    sourceRectTopLeftPx: RemoteWindowStreamRect;
    canvasRectPx: RemoteWindowStreamRect;
    zIndex: number;
  }>;
}

export interface RemoteWindowStreamTargetManifest {
  streamTargetId: string;
  /** Physical window dimensions from the host capture catalog, supplied as a pair. */
  sourcePixelWidth?: number;
  sourcePixelHeight?: number;
  // Host product policy, separate from native resize capability. Older hosts
  // omit this field; clients must not automatically resize unknown targets.
  geometryPolicy?: 'adapt' | 'preserve';
  /** The host can isolate this exact window in a selected-targets workspace stream. */
  workspaceAtlas?: boolean;
  /** This window supports fixed slots including holes in a 2x2 workspace. */
  workspaceAtlasSlots?: boolean;
  /** Host can hold placement changes pending client commit/cancel. */
  workspaceTransactions?: boolean;
  /** Android display rotation in clockwise degrees, used to align aspect ratio and input mapping. */
  displayRotationDeg?: 0 | 90 | 180 | 270;
  /** True when the active Android surface is protected by FLAG_SECURE and cannot be captured. */
  secureSurfaceBlocked?: boolean;
  videoTarget: {
    kind: 'app-window' | 'iterm2-pane' | 'android-display';
    appBundleId: string;
    ownerName?: string;
    pid: number;
    windowId: string;
    title: string;
    windowBoundsTopLeftPx: RemoteWindowStreamRect;
    paneRectInContentPx?: RemoteWindowStreamRect;
    cropRectTopLeftPx?: RemoteWindowStreamRect;
    contentTopInsetPx?: number;
    isOnScreen?: boolean;
  };
  // 同 app 多窗口组合推流（background pane）：主窗口之外的窗口平铺在画布中
  compositeWindows?: Array<{
    windowId: string;
    title: string;
    ownerName?: string;
    windowBoundsTopLeftPx: RemoteWindowStreamRect;
    cropRectTopLeftPx?: RemoteWindowStreamRect;
  }>;
  /** 可选：将单个主机 APP 窗口自动迁入并全屏适配到该虚拟扩展屏上 */
  adaptedAppTarget?: RemoteWindowStreamTargetManifest;
  inputTarget: {
    kind: 'app-window' | 'iterm2-pane' | 'tmux-pane';
    itermSessionId?: string;
    tty?: string;
    tmuxSession?: string;
    tmuxWindowId?: string;
    tmuxPaneId?: string;
  };
  streamMode: 'view' | 'interactive';
  focusPolicy: 'bring-to-focus' | 'no-focus-steal';
  inputRoute: 'os-event' | 'iterm2-api' | 'tmux-input';
  capture: {
    source: 'ScreenCaptureKit' | 'X11' | 'AndroidMediaProjection' | 'AndroidSurfaceControl';
    coordinateSpace: 'macos-top-left-px' | 'x11-root-px' | 'android-display-px';
    /** Explicit units for legacy *Px geometry fields; absent means unknown. */
    logicalGeometry?: {
      coordinateSpace: 'macos-global-points';
      pointPixelScale: number;
    };
    displayId?: string;
    displayBoundsTopLeftPx?: RemoteWindowStreamRect;
    scale: number;
    createdAt: string;
  };
}

export type RemoteWindowActiveEncoderGroupKind = 'display' | 'app-group' | 'standalone-app';

export interface RemoteWindowActiveEncoderGroupMember {
  targetId: string;
  pid: number;
  windowId: string;
  title: string;
}

export interface RemoteWindowActiveEncoderGroup {
  groupId: string;
  kind: RemoteWindowActiveEncoderGroupKind;
  title: string;
  subscriberCount: number;
  streamIds: string[];
  width: number;
  height: number;
  fps: number;
  bitrateBps: number;
  suggested?: boolean;
  members: RemoteWindowActiveEncoderGroupMember[];
}

export interface RemoteWindowStreamTargetsResponsePayload {
  requestId: string;
  targets: RemoteWindowStreamTargetManifest[];
  activeGroups?: RemoteWindowActiveEncoderGroup[];
  errors?: RemoteWindowStreamErrorPayload[];
}

export interface RemoteWindowActiveEncoderStreamSummary {
  streamId: string;
  targetId: string;
  targetTitle: string;
  width: number;
  height: number;
  subscriberCount: number;
  isDesktop: boolean;
}

export interface RemoteWindowStreamErrorPayload {
  requestId: string;
  streamId?: string;
  code: string;
  message: string;
  failureStage?: RemoteWindowStreamFailureStage;
  maxEncoders?: number;
  activeStreams?: RemoteWindowActiveEncoderStreamSummary[];
  activeGroups?: RemoteWindowActiveEncoderGroup[];
  unlockSupported?: boolean;
  hasSavedCredential?: boolean;
  autoUnlockEnabled?: boolean;
  username?: string;
}

export type RemoteWindowUnlockLockState = 'unlocked' | 'locked-afu' | 'locked-bfu' | 'screen-off';

export type RemoteWindowUnlockMethod = 'pin' | 'password' | 'pattern' | 'swipe';

export type RemoteWindowAndroidAction =
  | 'back'
  | 'home'
  | 'recents'
  | 'notifications'
  | 'quick-settings'
  | 'power'
  | 'wake'
  | 'lock'
  | 'volume-up'
  | 'volume-down'
  | 'rotate';

export interface RemoteWindowUnlockStatusRequestPayload {
  requestId: string;
}

export interface RemoteWindowUnlockStatusResponsePayload {
  requestId: string;
  supported: boolean;
  locked: boolean;
  hasSavedCredential: boolean;
  autoUnlockEnabled: boolean;
  username: string;
  lockState?: RemoteWindowUnlockLockState;
  unlockMethodsSupported?: RemoteWindowUnlockMethod[];
  consecutiveFailures?: number;
  maxAttemptsBeforeCircuitBreak?: number;
  cooldownUntilMs?: number;
  circuitBroken?: boolean;
}

export interface RemoteWindowUnlockRequestPayload {
  requestId: string;
  password?: string;
  username?: string;
  remember?: boolean;
  autoUnlock?: boolean;
  clearSaved?: boolean;
  unlockMethod?: RemoteWindowUnlockMethod;
  patternPath?: number[];
  wakeScreenOnly?: boolean;
}

export interface RemoteWindowUnlockResponsePayload {
  requestId: string;
  ok: boolean;
  unlocked: boolean;
  hasSavedCredential: boolean;
  autoUnlockEnabled: boolean;
  username: string;
  message: string;
}

export interface RemoteWindowStreamRtcDescription {
  type: 'offer' | 'answer';
  sdp: string;
}

export interface RemoteWindowStreamIceCandidate {
  candidate: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

export type RemoteWindowStreamPurpose = 'preview' | 'focus';

export type RemoteWindowStreamMediaPlan = 'single-focus' | 'overview-plus-focus';

export type RemoteWindowStreamLaneRole = 'focus' | 'overview';

export interface RemoteWindowStreamMediaLaneContract {
  role: RemoteWindowStreamLaneRole;
  requiredForStart: true;
}

export interface RemoteWindowStreamMediaPlanContract {
  id: RemoteWindowStreamMediaPlan;
  version: 1;
  lanes: readonly RemoteWindowStreamMediaLaneContract[];
}

export interface RemoteWindowStreamMediaPlanV2Contract {
  id: RemoteWindowStreamMediaPlan;
  version: 2;
  lanes: readonly RemoteWindowStreamMediaLaneContract[];
}

const REMOTE_WINDOW_MEDIA_PLAN_CONTRACTS: Record<RemoteWindowStreamMediaPlan, RemoteWindowStreamMediaPlanContract> = {
  'single-focus': {
    id: 'single-focus',
    version: 1,
    lanes: [{ role: 'focus', requiredForStart: true }],
  },
  'overview-plus-focus': {
    id: 'overview-plus-focus',
    version: 1,
    lanes: [
      { role: 'focus', requiredForStart: true },
      { role: 'overview', requiredForStart: true },
    ],
  },
};

export function getRemoteWindowMediaPlanContract(
  id: RemoteWindowStreamMediaPlan,
): RemoteWindowStreamMediaPlanContract {
  return REMOTE_WINDOW_MEDIA_PLAN_CONTRACTS[id];
}

export function getRemoteWindowMediaPlanV2Contract(
  id: RemoteWindowStreamMediaPlan,
): RemoteWindowStreamMediaPlanV2Contract {
  const base = getRemoteWindowMediaPlanContract(id);
  return { ...base, version: 2 };
}
export type RemoteWindowStreamFailureStage =
  | 'request-validation'
  | 'platform-capability'
  | 'stream-lifecycle'
  | 'media-plan-validation'
  | 'target-validation'
  | 'offer-apply'
  | 'focus-capture-start'
  | 'focus-capture-first-frame'
  | 'input-helper-warm'
  | 'overview-capture-start'
  | 'answer-create'
  | 'answer-apply'
  | 'track-attach';

/**
 * Session stage as the user sees it. The two post-connect stages are the gap
 * between a working transport and a visible picture: the client can be
 * attached and still show nothing. `awaiting-first-data` closes only on a real
 * daemon `capture-started` event, and `awaiting-first-frame` closes only on a
 * real decoded frame. A UI timer must not advance either stage.
 */
export type RemoteWindowSessionStage =
  | 'idle'
  | 'resolving-route'
  | 'signaling'
  | 'negotiating-media'
  | 'awaiting-first-data'
  | 'awaiting-first-frame'
  | 'streaming'
  | 'reconnecting'
  | 'error';

/** Chroma subsampling format of the encoded video lane. */
export type RemoteWindowStreamChromaFormat = '420' | '422' | '444';

export interface RemoteWindowStreamCapabilityTelemetry {
  mediaPlan: RemoteWindowStreamMediaPlan;
  mediaPlanVersion: 1 | 2;
  lanes: readonly RemoteWindowStreamMediaLaneContract[];
  maxVideoLanes: 1 | 2;
  screenCaptureKit: true;
  typedPerLaneStatus: true;
  /**
   * Chroma subsampling formats this transport can carry. The video path is
   * capture(BGRA) -> I420 -> VP8, and VP8 has no 4:4:4 profile, so the honest
   * value is `['420']`. Clarity tiers must gate on this field instead of offering
   * a 4:4:4 tier the encoder cannot carry.
   */
  chromaFormats: readonly RemoteWindowStreamChromaFormat[];
  preflight: {
    wrtc: 'available';
    abi: 'supported';
    swiftHelper: 'configured';
    screenRecordingPermission: 'pending-capture';
    capture: 'pending';
    senderNegotiation: 'pending';
  };
}

export type RemoteWindowVideoPreference = 'smooth' | 'quality';

export interface RemoteWindowVideoProfile {
  preference: RemoteWindowVideoPreference;
  maxBitrateBps: number;
  maxFrameRateFps: number;
  maxCaptureWidth: number;
  maxCaptureHeight: number;
  maxFrameAgeMs: number;
  interactionActive: boolean;
  overviewMaxBitrateBps: number;
  overviewMaxFrameRateFps: number;
  preferredCodec?: 'auto' | 'h264' | 'hevc' | 'vp9' | 'vp8' | 'av1';
  /** Explicit client-supported codecs for capability negotiation; legacy clients omit this and stay on H.264. */
  supportedCodecs?: string[];
  keyframeIntervalSec?: number;
  cursorMode?: 'both' | 'local-only' | 'remote-only';
  /** Pause video frame delivery on host while keeping peer/control transport alive. */
  videoPaused?: boolean;
  /** High-FPS ultra-low-latency game streaming mode. */
  gameMode?: boolean;
  /** True when the user explicitly clicked a quality control, granting this route leader priority. */
  userInitiated?: boolean;
}

export interface RemoteWindowStreamGroupBudget {
  totalMaxBitrateBps: number;
  focus: {
    maxBitrateBps: number;
    maxFrameRateFps: number;
    maxCaptureWidth: number;
    maxCaptureHeight: number;
    maxFrameAgeMs: number;
  };
  overview?: {
    maxBitrateBps: number;
    maxFrameRateFps: number;
    maxCaptureWidth: number;
    maxCaptureHeight: number;
    maxFrameAgeMs: number;
  };
}

export interface RemoteWindowStreamStartRequestPayload {
  requestId: string;
  streamId: string;
  purpose?: RemoteWindowStreamPurpose;
  mediaPlan: RemoteWindowStreamMediaPlan;
  mediaPlanVersion: 1;
  target: RemoteWindowStreamTargetManifest;
  offer: RemoteWindowStreamRtcDescription;
  iceServers?: Array<Record<string, unknown>>;
  videoProfile: RemoteWindowVideoProfile;
}

export interface RemoteWindowStreamStartRequestV2Payload {
  requestId: string;
  streamId: string;
  clientInstanceId?: string;
  takeover?: boolean;
  purpose?: RemoteWindowStreamPurpose;
  mediaPlan: RemoteWindowStreamMediaPlan;
  mediaPlanVersion: 2;
  target: RemoteWindowStreamTargetManifest;
  selectedTargets?: RemoteWindowStreamTargetManifest[];
  /** Opt into the workspace tile layout, independent of ordinary selectedTargets requests. */
  workspaceAtlas?: boolean;
  /** One-based fixed positions in selectedTargets order. */
  workspaceAtlasSlots?: number[];
  /** Ordered unique primary target IDs kept at full native resolution in multi-primary Atlas. */
  primaryTargetIds?: string[];
  /** Explicit LAN/WAN multi-primary Atlas policy override. */
  atlasPolicyOverride?: AtlasPolicyOverride;
  /** A prepared stream keeps host placement reversible until the client decides. */
  workspaceAttemptId?: string;
  fullscreenApp?: boolean;
  iceServers?: Array<Record<string, unknown>>;
  iceTransportPolicy?: 'all' | 'relay';
  evictStreamId?: string;
  joinGroupId?: string;
  audioEnabled?: boolean;
  manualConnect?: boolean;
  networkPathHint?: 'lan' | 'wan';
  networkPriorityPreference?: 'lan' | 'wan';
  videoProfile: RemoteWindowVideoProfile;
}

export const REMOTE_WINDOW_STREAM_ANSWER_CANCELLED_CODE = 'remote_window_stream_answer_cancelled';

export function isRemoteWindowStreamStartRequestV2(
  value: unknown,
): value is RemoteWindowStreamStartRequestV2Payload {
if ((!value || typeof value !== 'object')) return false;
const payload = value as Partial<RemoteWindowStreamStartRequestV2Payload> & { offer?: unknown };
return typeof payload.requestId === 'string'
    && payload.requestId.length > 0
    && typeof payload.streamId === 'string'
    && payload.streamId.length > 0
    && (payload.mediaPlan === 'single-focus' || payload.mediaPlan === 'overview-plus-focus')
    && payload.mediaPlanVersion === 2
    && !Object.prototype.hasOwnProperty.call(payload, 'offer');
}

const REMOTE_WINDOW_CLOSE_STATUSES: readonly RemoteWindowCloseStatus[] = [
  'closed',
  'not_closed',
  'unverified',
  'failed',
  'unsupported',
];

const REMOTE_WINDOW_LAUNCH_STATUSES: readonly RemoteWindowLaunchStatus[] = [
  'launched',
  'failed',
  'unsupported',
];

export function isRemoteWindowLaunchRequestPayload(value: unknown): value is RemoteWindowLaunchRequestPayload {
if ((!value || typeof value !== 'object')) return false;
const payload = value as Record<string, unknown>;
const validKind = payload.kind === 'browser' || payload.kind === 'app';
const validAppName = payload.appName === undefined || (typeof payload.appName === 'string' && payload.appName.trim().length > 0);
const validBundleId = payload.appBundleId === undefined || (typeof payload.appBundleId === 'string' && payload.appBundleId.trim().length > 0);
return typeof payload.requestId === 'string'
    && payload.requestId.length > 0
    && typeof payload.sessionId === 'string'
    && payload.sessionId.length > 0
    && validKind
    && validAppName
    && validBundleId
    && (payload.kind === 'browser' || Boolean(payload.appName || payload.appBundleId));
}

export function isRemoteWindowLaunchResultPayload(value: unknown): value is RemoteWindowLaunchResultPayload {
if ((!value || typeof value !== 'object')) return false;
const payload = value as Record<string, unknown>;
return typeof payload.requestId === 'string'
    && payload.requestId.length > 0
    && typeof payload.sessionId === 'string'
    && payload.sessionId.length > 0
    && typeof payload.status === 'string'
    && (REMOTE_WINDOW_LAUNCH_STATUSES as readonly string[]).includes(payload.status);
}

export function isRemoteWindowCloseRequestPayload(value: unknown): value is RemoteWindowCloseRequestPayload {
if ((!value || typeof value !== 'object')) return false;
const payload = value as Record<string, unknown>;
return typeof payload.requestId === 'string'
    && payload.requestId.length > 0
    && typeof payload.sessionId === 'string'
    && payload.sessionId.length > 0
    && typeof payload.streamId === 'string'
    && payload.streamId.length > 0
    && typeof payload.targetId === 'string'
    && payload.targetId.length > 0;
}

export function isRemoteWindowCloseResultPayload(value: unknown): value is RemoteWindowCloseResultPayload {
if ((!value || typeof value !== 'object')) return false;
const payload = value as Record<string, unknown>;
return typeof payload.requestId === 'string'
    && payload.requestId.length > 0
    && typeof payload.sessionId === 'string'
    && payload.sessionId.length > 0
    && typeof payload.streamId === 'string'
    && payload.streamId.length > 0
    && typeof payload.targetId === 'string'
    && payload.targetId.length > 0
    && typeof payload.status === 'string'
    && (REMOTE_WINDOW_CLOSE_STATUSES as readonly string[]).includes(payload.status);
}

// 双流：切换高码率主窗口（focus）流的捕获目标；低码率总览（overview）流保持不变
export interface RemoteWindowStreamUpdateFocusRequestPayload {
  requestId: string;
  streamId: string;
  revision: number;
  target: RemoteWindowStreamTargetManifest;
  primaryTargetIds?: string[];
  atlasPolicyOverride?: AtlasPolicyOverride;
}

export type RemoteWindowStreamFocusPhase = 'accepted' | 'ready' | 'error';

export interface RemoteWindowStreamFocusResultPayload {
  requestId: string;
  streamId: string;
  revision: number;
  targetId: string;
  phase: RemoteWindowStreamFocusPhase;
  code?: string;
  message?: string;
}

export interface RemoteWindowStreamStartedPayload {
  requestId: string;
  streamId: string;
  purpose?: RemoteWindowStreamPurpose;
  mediaPlan: RemoteWindowStreamMediaPlan;
  mediaPlanVersion: 1 | 2;
  targetId: string;
  answer: RemoteWindowStreamRtcDescription;
  capture: {
    source: 'ScreenCaptureKit';
    frameWidth: number;
    frameHeight: number;
    frameRate: number;
    maxBitrateBps?: number;
    targetKind: 'app-window' | 'iterm2-pane';
  };
  canvasLayout?: RemoteWindowCanvasLayoutV1;
  transport: {
    kind: 'webrtc-video';
    selectedRoute?: string;
  };
}

export interface RemoteWindowNormalizedRect {
  nx: number;
  ny: number;
  nw: number;
  nh: number;
}

export interface RemoteWindowTiledSlot {
  targetId: string;
  pid: number;
  windowId: number;
  nx: number;
  ny: number;
  nw: number;
  nh: number;
}

export interface RemoteWindowTiledLayout {
  cols: number;
  rows: number;
  slots: RemoteWindowTiledSlot[];
  maskRects?: RemoteWindowNormalizedRect[];
}

export interface RemoteWindowStreamStartedOfferV2Payload {
  requestId: string;
  streamId: string;
  purpose?: RemoteWindowStreamPurpose;
  mediaPlan: RemoteWindowStreamMediaPlan;
  mediaPlanVersion: 2;
  targetId: string;
  offer: RemoteWindowStreamRtcDescription;
  mediaBindings: readonly RemoteWindowStreamMediaBinding[];
  capture: {
    source: RemoteWindowStreamTargetManifest['capture']['source'];
    frameWidth: number;
    frameHeight: number;
    frameRate: number;
    targetKind: 'app-window' | 'iterm2-pane';
  };
  canvasLayout?: RemoteWindowCanvasLayoutV1;
  tiledLayout?: RemoteWindowTiledLayout;
  groupId?: string;
  /** One-based positions in tiledLayout.slots order, which can differ from request order. */
  workspaceAtlasSlots?: number[];
  workspaceAttemptId?: string;
  workspaceEpoch?: string;
  transport: {
    kind: 'webrtc-video';
    selectedRoute?: string;
  };
}

export interface RemoteWindowStreamMediaBinding {
  role: RemoteWindowStreamLaneRole;
  epoch: number;
  mediaStreamId: string;
  trackId: string;
}

export interface RemoteWindowStreamAnswerV2Payload {
  requestId: string;
  streamId: string;
  mediaPlanVersion: 2;
  answer: RemoteWindowStreamRtcDescription;
}

export interface RemoteWindowAtlasExpandingPayload {
  streamId: string;
  nextLayoutRev: number;
  nextAtlasBounds: {
    x: number;
    y: number;
    w: number;
    h: number;
  };
}

export interface RemoteWindowAtlasLayoutPayload {
  streamId: string;
  layoutRev: number;
  groupId?: string;
  members?: RemoteWindowActiveEncoderGroupMember[];
  atlasBounds: {
    x: number;
    y: number;
    w: number;
    h: number;
  };
  tiledLayout?: RemoteWindowTiledLayout | null;
}

export interface RemoteWindowStreamIceCandidatePayload {
  requestId?: string;
  streamId: string;
  purpose?: RemoteWindowStreamPurpose;
  candidate: RemoteWindowStreamIceCandidate;
}

/**
 * Daemon-observed latency telemetry for one stream. Every field is optional and
 * nullable because a sample is only meaningful once the encoder and the remote
 * inbound report have produced data. These values are measurements, never
 * control state: no owner may derive routing, quality or lifecycle decisions
 * from them.
 */
export interface RemoteWindowStreamLatencyTelemetry {
  /** Window the rolling samples below cover. */
  sampleWindowMs?: number | null;
  /** Capture timestamp -> encoder handoff, last frame (ms). */
  captureToEncodeMs?: number | null;
  /** Capture timestamp -> encoder handoff, rolling median (ms). */
  captureToEncodeP50Ms?: number | null;
  /** Capture timestamp -> encoder handoff, rolling 95th percentile (ms). */
  captureToEncodeP95Ms?: number | null;
  /** Encoder time per encoded frame from outbound-rtp totals (ms). */
  encodeMsPerFrame?: number | null;
  /** Pacer/send delay per sent packet from outbound-rtp totals (ms). */
  packetSendDelayMs?: number | null;
  /** Frames the capture source delivered to the daemon per second in the window. */
  capturedFps?: number | null;
  /**
   * Frames the daemon handed to the encoder per second in the window. It is
   * lower than `capturedFps` whenever the frame-age policy or the latest-frame
   * slot discards capture frames, so the two together separate a slow capture
   * source from a drop policy that discards what the source produced.
   */
  dispatchedFps?: number | null;
  /** Frames the encoder produced per second in the window. */
  encodedFps?: number | null;
  /** Outbound payload bitrate in the window (bits/s). */
  sentBitrateBps?: number | null;
  /** Negotiated outbound video codec, e.g. `video/VP8`. */
  codecMimeType?: string | null;
  /** remote-inbound-rtp round trip time (ms). */
  networkRttMs?: number | null;
  /** remote-inbound-rtp jitter (ms). */
  networkJitterMs?: number | null;
  /** Lost/sent packet ratio in the window (0..1). */
  packetLossRatio?: number | null;
  /** Input path: daemon receive -> macOS injection complete, rolling median (ms). */
  inputInjectP50Ms?: number | null;
  /** Input path: daemon receive -> macOS injection complete, 95th percentile (ms). */
  inputInjectP95Ms?: number | null;
  /** Input path sample count behind the two percentiles. */
  inputInjectSamples?: number | null;
  /**
   * Capture resolution the daemon actually runs after the applied video
   * profile. It is the encoder's input size, so it is the honest witness of a
   * zoom-aware capture raise: the client's requested `maxCaptureWidth` is only
   * an intention until the daemon reports what it captured.
   */
  captureWidth?: number | null;
  /** Capture height the daemon actually runs after the applied video profile. */
  captureHeight?: number | null;
}

export interface RemoteWindowStreamStatusPayload {
  requestId?: string;
  streamId: string;
  purpose?: RemoteWindowStreamPurpose;
  phase: 'starting' | 'streaming' | 'stopped';
  stage?: 'capability-verified' | 'capture-started';
  lane?: 'focus' | 'overview';
  capability?: RemoteWindowStreamCapabilityTelemetry;
  framesSent?: number;
  framesDropped?: number;
  frameAgeMs?: number;
  frameWidth?: number;
  frameHeight?: number;
  latency?: RemoteWindowStreamLatencyTelemetry;
  message?: string;
  reason?: string;
  canvasLayout?: RemoteWindowCanvasLayoutV1;
  /** Typed cleanup result attached to the terminal remote-window stop status. */
  cleanup?: RemoteWindowStreamCleanupResult;
  /** Optional projection of the daemon input-helper release result for the current UX. */
  inputRelease?: RemoteWindowStreamInputReleaseProjection;
}

export interface RemoteWindowStreamStopRequestPayload {
  requestId: string;
  streamId: string;
  purpose?: RemoteWindowStreamPurpose;
}

export type RemoteWindowStreamCleanupStatus =
  | 'released'
  | 'cleanup_failed'
  | 'failed'
  | 'unverified'
  | 'absent';

export interface RemoteWindowStreamCleanupResourceError {
  resource?: string;
  code?: string;
  message: string;
}

export interface RemoteWindowStreamCleanupResult {
  status: RemoteWindowStreamCleanupStatus;
  remainingResources: string[];
  errors: RemoteWindowStreamCleanupResourceError[];
}

export interface RemoteWindowStreamInputReleaseProjection {
  status: 'released' | 'failed' | 'unverified';
  released: string[];
  sharedReleased: string[];
  remaining: string[];
  errors: string[];
}

export interface RemoteWindowCloseRequestPayload {
  requestId: string;
  sessionId: string;
  streamId: string;
  targetId: string;
}

export type RemoteWindowCloseStatus =
  | 'closed'
  | 'not_closed'
  | 'unverified'
  | 'failed'
  | 'unsupported';

export interface RemoteWindowCloseResultPayload {
  requestId: string;
  sessionId: string;
  streamId: string;
  targetId: string;
  status: RemoteWindowCloseStatus;
  error?: string;
}

export interface RemoteWindowLaunchRequestPayload {
  requestId: string;
  sessionId: string;
  kind: 'browser' | 'app';
  appName?: string;
  appBundleId?: string;
  newWindow?: boolean;
}

export type RemoteWindowLaunchStatus =
  | 'launched'
  | 'failed'
  | 'unsupported';

export interface RemoteWindowLaunchResultPayload {
  requestId: string;
  sessionId: string;
  status: RemoteWindowLaunchStatus;
  error?: string;
}

interface WorkspaceDecisionFields {
  workspaceAction?: 'commit' | 'cancel';
  workspaceRequestId?: string;
  workspaceAttemptId?: string;
  workspaceEpoch?: string;
}

export interface RemoteWindowStreamQualityRequestPayload extends WorkspaceDecisionFields {
  requestId: string;
  streamId: string;
  streamGroupId: string;
  mediaPlan: RemoteWindowStreamMediaPlan;
  mediaPlanVersion: 1 | 2;
  revision: number;
  purpose?: RemoteWindowStreamPurpose;
  targetId: string;
  videoProfile: RemoteWindowVideoProfile;
  audioEnabled?: boolean;
}

export interface RemoteWindowStreamQualityResultPayload extends WorkspaceDecisionFields {
  accepted?: boolean;
  reason?: string;
  requestId: string;
  streamId: string;
  streamGroupId: string;
  mediaPlan: RemoteWindowStreamMediaPlan;
  mediaPlanVersion: 1 | 2;
  revision: number;
  purpose?: RemoteWindowStreamPurpose;
  targetId: string;
  /**
   * `degraded-unknown-bitrate` means the capture profile applied but a sender
   * rejected the bitrate update while its previous bitrate is unknown. The
   * applied budget then reports an unbounded (`0`) bitrate for that lane
   * instead of inventing the requested limit.
   */
  status: 'applied' | 'degraded-unknown-bitrate' | 'rejected';
  requestedVideoProfile: RemoteWindowVideoProfile;
  appliedVideoProfile?: RemoteWindowVideoProfile;
  appliedGroupBudget?: RemoteWindowStreamGroupBudget;
  /**
   * Lanes whose negotiated sender encodings could not be updated, so the
   * encoder kept its previous bitrate. The capture profile in
   * `appliedVideoProfile` and the capture fields of `appliedGroupBudget` did
   * apply; only the bitrate/frame-rate part of the group budget is missing for
   * these lanes. A runtime whose `RTCRtpSender.setParameters()` rejects every
   * negotiated update (observed in the pinned @roamhq/wrtc build) reports the
   * lane here instead of failing the whole request.
   */
  senderParametersDegraded?: Array<{
    lane: 'focus' | 'overview';
    reason: string;
  }>;
  error?: {
    code: string;
    message: string;
  };
}

export interface RemoteWindowInputEventPayload {
  streamId: string;
  targetId: string;
  /** Business input class. Sample timestamps are client monotonic time, not send time. */
  deliveryKind?: 'action' | 'sample';
  sampledAtMs?: number;
  /** Action expiry deadline in the client's monotonic clock domain. */
  deadlineMs?: number;
  /** Required for composite-canvas input; daemon rejects stale/missing generations. */
  layoutGeneration?: number;
  event:
    | {
        kind: 'focus';
      }
    | {
        kind: 'pointer';
        phase: 'move' | 'down' | 'up';
        pointerId: number;
        button: 'left' | 'middle' | 'right' | 'none';
        buttons: number;
        x: number;
        y: number;
        normalizedX: number;
        normalizedY: number;
        shiftKey?: boolean;
        altKey?: boolean;
        ctrlKey?: boolean;
        metaKey?: boolean;
      }
    | {
        kind: 'click';
        pointerId: number;
        button: 'left' | 'middle' | 'right';
        x: number;
        y: number;
        normalizedX: number;
        normalizedY: number;
        clickCount?: number;
        moveCursor?: boolean;
      }
    | {
        kind: 'scroll';
        phase?: 'start' | 'update' | 'end';
        gestureId?: string;
        unit: 'pixel';
        deltaX: number;
        deltaY: number;
        x: number;
        y: number;
        normalizedX: number;
        normalizedY: number;
        // 触控模式滚动不驱动远程鼠标光标移动（缺省 true = 保持鼠标语义）
        moveCursor?: boolean;
      }
    | {
        kind: 'gesture';
        gesture: 'swipe';
        phase: 'end';
        unit: 'pixel';
        pointerId: number;
        startX: number;
        startY: number;
        x: number;
        y: number;
        startNormalizedX: number;
        startNormalizedY: number;
        normalizedX: number;
        normalizedY: number;
        deltaX: number;
        deltaY: number;
        durationMs: number;
        velocityX: number;
        velocityY: number;
      }
    | {
        kind: 'window-resize';
        x?: number;
        y?: number;
        width: number;
        height: number;
      }
    | {
        kind: 'close-window';
      }
    | {
        kind: 'key';
        phase: 'down' | 'up';
        key: string;
        code: string;
        text?: string;
        hardwareKeycode?: boolean;
        repeat?: boolean;
        shiftKey?: boolean;
        altKey?: boolean;
        ctrlKey?: boolean;
        metaKey?: boolean;
      }
    | {
        kind: 'gamepad';
        padIndex: number;
        connected: boolean;
        buttons: number;
        leftTrigger: number;
        rightTrigger: number;
        thumbLx: number;
        thumbLy: number;
        thumbRx: number;
        thumbRy: number;
      }
    | {
        kind: 'android-action';
        action: RemoteWindowAndroidAction;
      };
}

export type RemoteWindowKeyboardMode = 'auto' | 'hardware';

export type RemoteWindowTimedGestureActionPayload = Omit<
  RemoteWindowInputEventPayload,
  'deliveryKind' | 'sampledAtMs' | 'deadlineMs'
> & {
  deliveryKind: 'action';
  sampledAtMs: number;
  deadlineMs: number;
};

export type RemoteWindowContinuousSamplePayload = Omit<
  RemoteWindowInputEventPayload,
  'deliveryKind' | 'sampledAtMs' | 'deadlineMs'
> & {
  deliveryKind: 'sample';
  sampledAtMs: number;
  deadlineMs?: never;
};

export type RemoteWindowInputDeliveryPayload =
  | RemoteWindowTimedGestureActionPayload
  | RemoteWindowContinuousSamplePayload;

export interface RemoteWindowInputDeliveryControl {
  version: 1;
  sequence: string;
  lane: 'reliable' | 'continuous';
  attempt: number;
  sentAtMs: number;
}

export interface RemoteWindowInputAckControl {
  version: 1;
  sequence: string;
  accepted: boolean;
  retryable: boolean;
  duplicate: boolean;
  receivedAtMs: number;
  error?: {
    code: string;
    message: string;
  };
}

export interface RemoteWindowInputResultPayload {
  streamId: string;
  targetId: string;
  target?: RemoteWindowStreamTargetManifest;
  capture?: {
    source: 'ScreenCaptureKit';
    frameWidth: number;
    frameHeight: number;
    frameRate?: number;
    targetKind: 'app-window' | 'iterm2-pane';
  };
  textInputFocused?: boolean;
}
