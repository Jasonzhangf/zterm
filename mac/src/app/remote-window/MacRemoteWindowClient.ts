// @policy-table
import { readMacNetworkPolicy } from '../server-directory/MacServerDirectory';
import { macDiagnosticsStore } from './MacNetworkDiagnostics';
import {
  isVirtualDisplayTargetId,
  resolvePreferredDisplayTarget,
  VIRTUAL_DISPLAY_BUNDLE_ID,
} from '../../operators/mac-virtual-display-policy';
import {
  buildKeyTapEvents,
  dispatchBrowserUserAgentOp,
  dispatchRemoteInputOp,
} from './remote-operations';
import {
  DEFAULT_MAC_RW_SILENT_RECOVERY_POLICY,
  MAC_RW_ICE_CANDIDATE_POLICY_CHIPS,
  MAC_RW_ICE_CANDIDATE_POLICY_TABLE,
  MAC_RW_ICE_PATH_LABEL_CHIPS,
  MAC_RW_ICE_PATH_LABEL_TABLE,
  MAC_RW_SILENT_RECOVERY_CHIPS,
  MAC_RW_STREAM_START_MODE_CHIPS,
  MAC_RW_STREAM_START_MODE_TABLE,
  MAC_RW_TARGETS_CATALOG_CHIPS,
  MAC_RW_TARGETS_CATALOG_TABLE,
  MAC_RW_TRANSPORT_RECOVERY_CHIPS,
  MAC_RW_TRANSPORT_RECOVERY_TABLE,
  decideMacRwStopStatusSettlement,
} from '../../operators/mac-remote-window-client-chips';
import {
  applyNetworkRouteEvent,
  applyRemoteWindowStreamEvent,
  areGamepadEventsEqual,
  buildGamepadDisconnectEvent,
  classifyPathKindFromLabel,
  createInitialNetworkRouteMemory,
  createInitialRemoteWindowStreamMemory,
  createLocalIceTrickleGate,
  createReceiverPeerLifecycleMonitor,
  createReceiverPlayoutController,
  createReceiverStatsTracker,
  createRemoteWindowAbrState,
  isAtlasSlotQuarterScaled,
  normalizeHostStreamControlDescriptor,
  type HostStreamControlDescriptor,
  createRpcTransactionTable,
  createStorageSchemaTable,
  decideRemoteWindowProfileApplyAction,
  deriveEffectiveRoutePolicy,
  deriveIceTransportPolicy,
  enabledNetworkRouteOperations,
  enabledRemoteWindowStreamOperations,
  evaluateFrameDispatchTable,
  extractWebRtcStatsSnapshot,
  resolveActiveWebRtcCandidatePair,
  attachRemoteAudioBinaryChannel,
  readAutoRemoteAudioEnabled,
  resolveWebRtcDataChannelRole,
  sendReceiverMediaControl,
  sendVirtualMicBinaryFrame,
  sumReceiverInboundCounters,
  projectNetworkRouteView,
  selectBestRouteCandidate,
  isDesktopDisplayTarget,
  isDesktopDisplayTargetId,
  isFsmOpEnabled,
  isRemoteWindowBrowserTarget,
  HOST_MAX_ATLAS_SLOTS,
  haveGroupMembersChanged,
  syncSharedGroupMemberSelection,
  resolveAdaptiveAbrCeilingPolicy,
  resolveCanonicalAppTarget,
  resolveStreamTargetSelectionDecision,
  type CanonicalAppQuery,
  negotiateRemoteWindowReceiverOffer,
  normalizeStageFontTierConfig,
  normalizeStageFontTierId,
  normalizeAtlasBandwidthStrategy,
  projectWebGamepadToInputEvent,
  readAtlasBandwidthStrategy,
  readAtlasPrimarySecondaryScaling,
  readRememberedStreamTarget,
  readRemoteWindowGameMode,
  readSelectedStageFontTier,
  readStageFontTierConfig,
  resolveAtlasBandwidthStrategySpec,
  RemoteInputPacketLane,
  type AtlasBandwidthStrategy,
  type RemoteGamepadInputEvent,
  type LocalIceTrickleGate,
  type ReceiverDecodeRecoveryAction,
  type ReceiverPeerLifecycleMonitor,
  type ReceiverPeerLostEvent,
  writeRemoteWindowGameMode,
  type EnabledNetworkRouteOp,
  type EnabledRemoteWindowStreamOp,
  type FrameDispatchRow,
  type NetworkRoutePathKind,
  type NetworkRouteView,
  type NetworkRouteEvent,
  type NetworkRouteMemory,
  type NetworkRouteState,
  type NetworkRouteTransitionPlan,
  type NetworkRouteUserPolicy,
  type RemoteWindowStreamMemory,
  type RemoteWindowStreamState,
  type RemoteWindowStageFontTierConfig,
  type RemoteWindowStageFontTierId,
  writeRememberedStreamTarget,
  writeAtlasBandwidthStrategy,
  writeAtlasPrimarySecondaryScaling,
  writeSelectedStageFontTier,
  writeStageFontTierConfig,
  resolveDefaultRemoteWindowTarget,
  resolveClientCodecNegotiation,
  createClientLinkTelemetryState,
  evaluateClientLinkTelemetry,
  resolveRemoteWindowVideoProfile,
  type ClientLinkTelemetryState,
  type RemoteWindowResolutionMode,
  workspaceWindowPixelSize,
  isPrivateLanIpv4EndpointHost,
  parseEndpointHost,
  type BridgeServerMessage,
  type RemoteWindowBrowserUserAgent,
  type RemoteWindowInputEventPayload,
  type RemoteWindowLossAttribution,
  type RemoteWindowQualityPreset,
  type RemoteWindowActiveEncoderGroup,
  type RemoteWindowActiveEncoderGroupMember,
  type RemoteWindowActiveEncoderStreamSummary,
  type RemoteWindowStreamAnswerV2Payload,
  type RemoteWindowStreamStartRequestV2Payload,
  type RemoteWindowStreamTargetManifest,
  type RemoteWindowTiledLayout,
} from '@zterm/shared';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';

import {
  isMacRemoteStreamSourceKind,
  resolveMacStreamSourceBehavior,
  type MacRemoteStreamSourceKind,
} from '../../operators/mac-source-policy';

interface MacNetworkPolicyProfileRule {
  readonly policy: ReturnType<typeof readMacNetworkPolicy>;
  readonly isLanHost: boolean | null;
  readonly sharpPreset: boolean | null;
  readonly locked4k: boolean | null;
  readonly applyWeakNetCap: boolean;
}

/**
 * Pure RFC1918 private LAN classifier. Explicitly excludes Tailscale CGNAT
 * (100.64.0.0/10), loopback (127.0.0.0/8), and link-local/public addresses.
 */
export function isPrivateLanHostIp(rawIp: string | null | undefined): boolean {
return isPrivateLanIpv4EndpointHost(rawIp ?? null);
}

// Local LAN hosts, explicit 4K (2160p), or sharp preset ALWAYS override background weak-net policy clamping.
// @table:decisions object=NetworkRoute module=MacRemoteWindowClient
const MAC_NETWORK_POLICY_PROFILE_RULES: readonly MacNetworkPolicyProfileRule[] = Object.freeze([
  { policy: 'weak-net-stable', isLanHost: true, sharpPreset: null, locked4k: null, applyWeakNetCap: false },
  { policy: 'weak-net-stable', isLanHost: false, sharpPreset: false, locked4k: false, applyWeakNetCap: true },
  { policy: 'weak-net-stable', isLanHost: false, sharpPreset: true, locked4k: null, applyWeakNetCap: false },
  { policy: 'weak-net-stable', isLanHost: false, sharpPreset: false, locked4k: true, applyWeakNetCap: false },
  { policy: 'auto', isLanHost: null, sharpPreset: null, locked4k: null, applyWeakNetCap: false },
  { policy: 'high-quality', isLanHost: null, sharpPreset: null, locked4k: null, applyWeakNetCap: false },
]);

// @table:decisions object=MacRemoteWindowStage module=MacRemoteWindowClient
const MAC_WORKSPACE_ATLAS_REQUEST_RULES: readonly {
  readonly multiAppCount: boolean | null;
  readonly allAppWindows: boolean | null;
  readonly allAtlasEligible: boolean | null;
  readonly useWorkspaceAtlas: boolean;
}[] = Object.freeze([
  { multiAppCount: true, allAppWindows: true, allAtlasEligible: true, useWorkspaceAtlas: true },
  { multiAppCount: false, allAppWindows: null, allAtlasEligible: null, useWorkspaceAtlas: false },
  { multiAppCount: true, allAppWindows: false, allAtlasEligible: null, useWorkspaceAtlas: false },
  { multiAppCount: true, allAppWindows: true, allAtlasEligible: false, useWorkspaceAtlas: false },
]);

function shouldRequestWorkspaceAtlas(targets: readonly RemoteWindowStreamTargetManifest[]): boolean {
  const facts = {
    multiAppCount: targets.length >= 2,
    allAppWindows: targets.length > 0 && targets.every((t) => t.videoTarget.kind === 'app-window' && t.videoTarget.pid > 0),
    allAtlasEligible: targets.length > 0 && targets.every((t) => t.workspaceAtlas !== false),
  };
  return decideWorkspaceExact(MAC_WORKSPACE_ATLAS_REQUEST_RULES, facts).useWorkspaceAtlas;
}
const MAC_FULLSCREEN_APPS_STORAGE_KEY = 'zterm:mac-rw-fullscreen-apps:v1';
const MAC_RW_VIDEO_PREFS_KEY = 'zterm:mac-rw-video-prefs:v2';
export type MacRemoteWindowRoutePolicy =
  | 'auto'
  | 'webrtc-udp-ipv4'
  | 'webrtc-udp-ipv6'
  | 'direct-only'
  | 'relay-only';

export type MacRemoteWindowFpsOption = 5 | 10 | 15 | 24 | 30 | 60 | 90 | 120 | 144;
export type MacRemoteWindowCodecOption = 'auto' | 'h264' | 'hevc' | 'vp8' | 'vp9';
export type MacRemoteWindowCursorMode = 'both' | 'local-only' | 'remote-only';
interface PersistedVideoPrefs {
  qualityPreset?: RemoteWindowQualityPreset;
  resolutionMode?: RemoteWindowResolutionMode;
  maxFrameRateFps?: MacRemoteWindowFpsOption;
  maxBitrateBps?: number | null;
  keyframeIntervalSec?: number | null;
  preferredCodec?: MacRemoteWindowCodecOption | null;
  cursorMode?: MacRemoteWindowCursorMode;
  routePolicy?: MacRemoteWindowRoutePolicy;
  learnedCeilingBps?: number | null;
  learnedCeilingByHost?: Record<string, number>;
  gameMode?: boolean;
}
export const MAC_REMOTE_WINDOW_STORAGE_TABLE = createStorageSchemaTable({
  fullscreenAppNames: {
    kind: 'custom',
    key: MAC_FULLSCREEN_APPS_STORAGE_KEY,
    fallback: [] as string[],
    parse(raw): string[] {
return (!raw) ? (() => { return []; })() : (() => {
const parsed = JSON.parse(raw);
return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string' && v.length > 0) : [];
})();
},
    serialize: (names) => JSON.stringify(names),
  },
  videoPrefs: {
    kind: 'custom',
    key: MAC_RW_VIDEO_PREFS_KEY,
    fallback: {} as PersistedVideoPrefs,
    parse(raw): PersistedVideoPrefs {
return (!raw) ? (() => { return {}; })() : (() => {
const parsed = JSON.parse(raw) as PersistedVideoPrefs;
return parsed && typeof parsed === 'object' ? parsed : {};
})();
},
    serialize: (prefs) => JSON.stringify(prefs),
  },
});
export function resolveAppFullscreenKey(target: RemoteWindowStreamTargetManifest | null | undefined): string {
  return (target?.videoTarget?.ownerName?.trim() || target?.videoTarget?.title?.trim() || '').toLowerCase();
}
const readFullscreenAppNames = () => MAC_REMOTE_WINDOW_STORAGE_TABLE.fullscreenAppNames.read();
const writeFullscreenAppNames = (names: string[]) => {
  MAC_REMOTE_WINDOW_STORAGE_TABLE.fullscreenAppNames.write(names);
};
const readPersistedVideoPrefs = () => MAC_REMOTE_WINDOW_STORAGE_TABLE.videoPrefs.read();
const writePersistedVideoPrefs = (prefs: PersistedVideoPrefs) => {
  MAC_REMOTE_WINDOW_STORAGE_TABLE.videoPrefs.write(prefs);
};
const MAC_ROUTE_POLICY_TO_FSM_TABLE: Record<MacRemoteWindowRoutePolicy, NetworkRouteUserPolicy> = {
  'relay-only': 'relay-only',
  'direct-only': 'direct-only',
  'webrtc-udp-ipv4': 'direct-only',
  'webrtc-udp-ipv6': 'direct-only',
  auto: 'auto',
};
const RECOVERY_CAUSE_EVENT_TYPE_TABLE = {
  'offer-timeout': 'OFFER_TIMEOUT',
  'control-drop': 'CONTROL_DROP',
  'ice-failed': 'ICE_FAILED',
} as const;
const NON_FATAL_REMOTE_WINDOW_ERROR_CODES: ReadonlySet<string> = new Set([
  'unsupported_message_type',
  'remote_window_stream_quality_missing',
]);
const TERMINAL_HOST_CAPTURE_ERROR_CODES: ReadonlySet<string> = new Set([
  'remote_window_source_unavailable',
  'media_projection_required',
  'capture_init_failed',
]);
const HOST_CAPTURE_ERROR_MESSAGES: Readonly<Record<string, string>> = Object.freeze({
  media_projection_required: '手机端尚未开启录屏授权或特权采集服务（请在手机 ZTerm 内授权录屏或启动 Root/Shizuku 采集服务）',
});
/** Platform copy for shared receiver peer-loss events (decision owned by receiver-engine). */
type MacPeerLostKey = 'peer-dead:ice' | 'peer-dead:connection' | 'grace-expired:timer';
const MAC_PEER_LOST_COPY_TABLE: Readonly<Record<MacPeerLostKey, { history: string; reason: string }>> = {
  'peer-dead:ice': { history: 'WebRTC ICE 建连失败，立即切换下一路径', reason: 'WebRTC ICE 建连失败' },
  'peer-dead:connection': { history: 'WebRTC 视频连接失败，自动重连', reason: 'WebRTC 视频连接断开' },
  'grace-expired:timer': { history: 'WebRTC 连接中断超过宽限期，自动重连', reason: 'WebRTC 连接中断' },
};
function shouldAllowIceCandidateForRoutePolicy(
  candidateStr: string,
  policy: MacRemoteWindowRoutePolicy,
): boolean {
  return MAC_RW_ICE_CANDIDATE_POLICY_CHIPS.run(MAC_RW_ICE_CANDIDATE_POLICY_TABLE, {
    candidateStr,
    routePolicy: policy,
  });
}
export interface MacRemoteWindowNetStats {
  downlinkBps: number;
  uplinkBps: number;
  packetLossPct: number;
  rttMs: number | null;
  fps: number | null;
  width: number | null;
  height: number | null;
  localIp: string | null;
  remoteIp: string | null;
  candidateType: string | null;
  pathLabel: string | null;
  adaptedBitrateBps: number | null;
  estimatedCeilingBps?: number | null;
  measuredCleanBitrateBps?: number | null;
  lossAttribution?: RemoteWindowLossAttribution;
  statusLabel?: string;
  diagnosis?: string;
  decoderStalled?: boolean;
}
export interface MacConnectionHistoryEntry {
  atMs: number;
  kind: 'connected' | 'disconnected' | 'error' | 'mode' | 'congestion';
  detail: string;
}

export interface MacRemoteWindowHostUnlockState {
  required: boolean;
  supported: boolean;
  hasSavedCredential: boolean;
  autoUnlockEnabled: boolean;
  username: string;
  pending: boolean;
  feedback: string;
}
export interface MacRemoteWindowEncoderConflictState {
  failedStreamId: string;
  maxEncoders: number;
  activeStreams: RemoteWindowActiveEncoderStreamSummary[];
  activeGroups?: RemoteWindowActiveEncoderGroup[];
  message: string;
}
export interface MacRemoteWindowNetworkPriorityPrompt {
  streamId: string;
  existingNetworkClass: 'lan' | 'wan';
  incomingNetworkClass: 'lan' | 'wan';
  targetKind?: string;
  message: string;
}
export interface MacRemoteWindowSessionSnapshot {
  phase: 'idle' | 'loading-targets' | 'connecting' | 'streaming' | 'stopping' | 'cleanup-pending' | 'stopped' | 'error';
  reconnecting?: boolean;
  targets: RemoteWindowStreamTargetManifest[];
  activeGroups: RemoteWindowActiveEncoderGroup[];
  activeTarget: RemoteWindowStreamTargetManifest | null;
  selectedTargets: RemoteWindowStreamTargetManifest[];
  tiledLayout: RemoteWindowTiledLayout | null;
  atlasBounds: { w: number; h: number } | null;
  atlasLayoutRev: number;
  atlasExpanding: boolean;
  fullscreenAppNames: string[];
  streamId: string | null;
  mediaStream: MediaStream | null;
  qualityPreset: RemoteWindowQualityPreset;
  resolutionMode: RemoteWindowResolutionMode;
  maxFrameRateFps: MacRemoteWindowFpsOption;
  maxBitrateBps: number | null;
  keyframeIntervalSec: number | null;
  preferredCodec: MacRemoteWindowCodecOption | null;
  cursorMode: MacRemoteWindowCursorMode;
  gameMode: boolean;
  routePolicy: MacRemoteWindowRoutePolicy;
  routeState: NetworkRouteState;
  routeView: NetworkRouteView;
  recommendedRouteKind: NetworkRoutePathKind | null;
  enabledRouteOps: readonly EnabledNetworkRouteOp[];
  streamState: RemoteWindowStreamState;
  enabledStreamOps: readonly EnabledRemoteWindowStreamOp[];
  preferredLocalIp: string | null;
  occupied: boolean;
  error: string;
  hostUnlock: MacRemoteWindowHostUnlockState | null;
  encoderConflict: MacRemoteWindowEncoderConflictState | null;
  networkPriorityPrompt?: MacRemoteWindowNetworkPriorityPrompt | null;
  activeNetworkPriority?: 'lan' | 'wan';
  activeNetworkPriorityUpdatedAtMs?: number;
  hostCapabilities?: readonly string[];
  hostStreamControl?: HostStreamControlDescriptor | null;
}
export interface MacRemoteWindowTransportPort {
  sendRawJson: (message: unknown) => boolean;
  sendVirtualMicPcm?: (pcm16: Int16Array, sampleRate: number) => boolean;
  onServerMessage?: (handler: (msg: BridgeServerMessage) => void) => () => void;
  getState?: () => {
    connection: {
      status: string;
      error?: string;
      resolvedEndpoint?: string | null;
      activeTarget?: unknown;
    };
  };
  subscribe?: (listener: () => void) => () => void;
  getIceServers?: (routePolicy: MacRemoteWindowRoutePolicy) => RTCIceServer[];
  getConnectedHostIp?: () => string | null;
  getHostCapabilities?: () => readonly string[] | undefined;
  reconnect?: () => void;
}
export function computeImeReflowDelta(
  prev: string,
  next: string,
): { deleteCount: number; insertText: string } {
  const prevChars = Array.from(prev);
  const nextChars = Array.from(next);
  let common = 0;
  const maxCommon = Math.min(prevChars.length, nextChars.length);
  while (common < maxCommon && prevChars[common] === nextChars[common]) {
    common += 1;
  }
  return {
    deleteCount: prevChars.length - common,
    insertText: nextChars.slice(common).join(''),
  };
}
interface MacPhaseFsmSyncCtx {
  readonly nowMs: number;
  readonly hasTarget: boolean;
  readonly targetId: string;
  readonly streamId: string;
  readonly occupied: boolean;
  readonly error: string;
}
const MAC_STREAM_PHASE_TO_FSM_SYNC_TABLE: Readonly<
  Partial<Record<MacRemoteWindowSessionSnapshot['phase'], (mem: RemoteWindowStreamMemory, ctx: MacPhaseFsmSyncCtx) => RemoteWindowStreamMemory>>
> = {
  'loading-targets': (mem, ctx) =>
    applyRemoteWindowStreamEvent(mem, { type: 'LOAD_TARGETS' }, { nowMs: ctx.nowMs, hasTarget: ctx.hasTarget }).memory,
  connecting: (mem, ctx) => {
return (!ctx.targetId) ? (() => { return mem; })() : (() => {
const res = applyRemoteWindowStreamEvent(
      mem,
      { type: 'START_STREAM', targetId: ctx.targetId, streamId: ctx.streamId },
      { nowMs: ctx.nowMs, hasTarget: true },
    );
return (!res.refusedReason) ? (() => { return res.memory; })() : (() => {
const switched = applyRemoteWindowStreamEvent(
      mem,
      { type: 'SWITCH_TARGET', targetId: ctx.targetId, streamId: ctx.streamId },
      { nowMs: ctx.nowMs, hasTarget: true },
    );
return (!switched.refusedReason) ? (() => { return switched.memory; })() : (() => {
return applyRemoteWindowStreamEvent(
      mem,
      { type: 'RETRY', targetId: ctx.targetId, streamId: ctx.streamId },
      { nowMs: ctx.nowMs, hasTarget: true },
    ).memory;
})();
})();
})();
},
  streaming: (mem, ctx) =>
    applyRemoteWindowStreamEvent(mem, { type: 'FIRST_FRAME_RENDERED' }, { nowMs: ctx.nowMs, hasTarget: ctx.hasTarget }).memory,
  stopping: (mem, ctx) =>
    applyRemoteWindowStreamEvent(mem, { type: 'STOP_REQUESTED', awaitCleanup: true }, { nowMs: ctx.nowMs, hasTarget: ctx.hasTarget }).memory,
  'cleanup-pending': (mem, ctx) =>
    applyRemoteWindowStreamEvent(mem, { type: 'STOP_REQUESTED', awaitCleanup: true }, { nowMs: ctx.nowMs, hasTarget: ctx.hasTarget }).memory,
  stopped: (mem, ctx) => {
    const c = applyRemoteWindowStreamEvent(mem, { type: 'CLEANUP_CONFIRMED' }, { nowMs: ctx.nowMs, hasTarget: ctx.hasTarget });
    return c.refusedReason ? createInitialRemoteWindowStreamMemory(ctx.nowMs) : c.memory;
  },
  idle: (mem, ctx) => {
    const c = applyRemoteWindowStreamEvent(mem, { type: 'CLEANUP_CONFIRMED' }, { nowMs: ctx.nowMs, hasTarget: ctx.hasTarget });
    return c.refusedReason ? createInitialRemoteWindowStreamMemory(ctx.nowMs) : c.memory;
  },
  error: (mem, ctx) =>
    ctx.occupied
      ? applyRemoteWindowStreamEvent(mem, { type: 'STREAM_OCCUPIED', message: ctx.error }, { nowMs: ctx.nowMs, hasTarget: ctx.hasTarget }).memory
      : applyRemoteWindowStreamEvent(mem, { type: 'STREAM_ERROR', message: ctx.error || 'stream error' }, { nowMs: ctx.nowMs, hasTarget: ctx.hasTarget }).memory,
};
export class MacRemoteWindowClient {
  private transport: MacRemoteWindowTransportPort;
  private unsubscribeTransport: (() => void) | null = null;
  private unsubscribeConnection: (() => void) | null = null;
  private stopRequest: { requestId: string; timer: ReturnType<typeof setTimeout> } | null = null;
  private startRequestId: string | null = null;
  private pc: RTCPeerConnection | null = null;
  private inputChannel: RTCDataChannel | null = null;
  private fastInputChannel: RTCDataChannel | null = null;
  private audioChannel: RTCDataChannel | null = null;
  private detachAudioChannel: (() => void) | null = null;
  private audioBinaryHandler: ((frame: ArrayBuffer | Uint8Array) => void) | null = null;
  private pendingRemoteIceCandidates: RTCIceCandidateInit[] = [];
  private listeners = new Set<(snap: MacRemoteWindowSessionSnapshot) => void>();
  private inputSeq = 1;
  private readonly inputPacketLane = new RemoteInputPacketLane({
    coalesceWindowMs: 8,
    dispatch: ({ event, lane }) => {
const { streamId, activeTarget } = this.snapshot;
return (!streamId || !activeTarget) ? (() => {
        return;
      })() : (() => {
const now = Date.now();
dispatchRemoteInputOp({
        transport: this.transport,
        channels: {
          reliable: this.inputChannel,
          continuous: this.fastInputChannel,
        },
        streamId,
        targetId: activeTarget!.streamTargetId,
        event,
        lane,
        sequence: `mac-rw-in-${now}-${this.inputSeq++}`,
        nowMs: now,
      });
})();
},
  });
  private retryTimer: number | null = null;
  private heartbeatTimer: number | null = null;
  private lastHeartbeatAckAt = 0;
  private livenessProbeTimer: ReturnType<typeof setTimeout> | null = null;
  private standbyPc: RTCPeerConnection | null = null;
  private lastSurfaceSize: { width: number; height: number } = { width: 1920, height: 1080 };
  /** Shared receiver engine: stats folding + decode-stall recovery decisions. */
  private readonly statsTracker = createReceiverStatsTracker();
  /** Shared receiver engine: single caller of applyVideoReceiverPlayoutBuffer. */
  private readonly playout = createReceiverPlayoutController({
    getReceivers: () => this.pc?.getReceivers?.() ?? [],
    readPreset: () => this.snapshot.qualityPreset,
    readGameMode: () => this.snapshot.gameMode,
  });
  private iceTrickle: LocalIceTrickleGate | null = null;
  private peerLifecycle: ReceiverPeerLifecycleMonitor | null = null;
  private telemetryState: ClientLinkTelemetryState = createClientLinkTelemetryState();
  /** Single immutable FSM memory owner for all connection/route decisions. */
  private routeMemory: NetworkRouteMemory = createInitialNetworkRouteMemory('auto');
  /** Single immutable FSM memory owner for remote-window stream session lifecycle. */
  private streamMemory: RemoteWindowStreamMemory = createInitialRemoteWindowStreamMemory();
  private lastPathLabel: string | null = null;
  private pendingHotSwitch: {
    requestId: string;
    target: RemoteWindowStreamTargetManifest;
    surfaceSize: { width: number; height: number };
  } | null = null;
  private readonly focusRpc = createRpcTransactionTable<
    'focus', { focus: { sessionId: string; targetId: string; pid: number; windowId: number } },
    { focus: void }, { requestId: string }
  >([{ kind: 'focus', defaultTimeoutMs: 5000, timeoutMessage: '主机未确认窗口焦点，请重新选择窗口' }]);
  private pendingFocusId: string | null = null;
  private offerWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
  private connectingWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
  private userStopped = false;
  private connectionHistory: MacConnectionHistoryEntry[] = [];
  private lastLoggedPathKey: string | null = null;
  private pendingUnlockRequestId: string | null = null;
  private gamepadRafId: number | null = null;
  private lastGamepadStates = new Map<number, RemoteGamepadInputEvent>();
  private clientInstanceId = `mac-${Math.random().toString(36).slice(2, 10)}`;
  private preferredTargetId?: string;
  private preferredSelectedTargetIds: string[] = [];
  private preferredApp?: CanonicalAppQuery;
  private preferredSelectedApps: CanonicalAppQuery[] = [];
  private static lastFocusedHostScope: { streamId: string; targetId: string; atMs: number } | null = null;
  private snapshot: MacRemoteWindowSessionSnapshot = (() => {
    const saved = readPersistedVideoPrefs();
    return {
      phase: 'idle',
      targets: [],
      activeGroups: [],
      activeTarget: null,
      selectedTargets: [],
      tiledLayout: null,
      atlasBounds: null,
      atlasLayoutRev: 0,
      atlasExpanding: false,
      fullscreenAppNames: readFullscreenAppNames(),
      streamId: null,
      mediaStream: null,
      qualityPreset: saved.qualityPreset ?? 'balanced',
      resolutionMode: saved.resolutionMode ?? 'native',
      maxFrameRateFps: saved.maxFrameRateFps ?? 60,
      maxBitrateBps: saved.maxBitrateBps ?? null,
      keyframeIntervalSec: saved.keyframeIntervalSec ?? null,
      preferredCodec: saved.preferredCodec ?? null,
      cursorMode: saved.cursorMode ?? 'local-only',
      gameMode: Boolean(saved.gameMode ?? readRemoteWindowGameMode()),
      // Always boot in 'auto' so a temporary manual lock (e.g. direct-only on home LAN)
      // never traps the Mac client when moving to another network.
      routePolicy: 'auto',
      routeState: 'IDLE',
      routeView: projectNetworkRouteView(createInitialNetworkRouteMemory('auto')),
      recommendedRouteKind: null,
      enabledRouteOps: enabledNetworkRouteOperations(createInitialNetworkRouteMemory('auto'), { nowMs: Date.now() }),
      streamState: 'IDLE',
      enabledStreamOps: enabledRemoteWindowStreamOperations(createInitialRemoteWindowStreamMemory(), { nowMs: Date.now(), hasTarget: false }),
      preferredLocalIp: null,
      occupied: false,
      error: '',
      hostUnlock: null,
      encoderConflict: null,
      reconnecting: false,
      networkPriorityPrompt: null,
      activeNetworkPriority: 'wan',
      activeNetworkPriorityUpdatedAtMs: 0,
    };
  })();
  private streamSourceKind: MacRemoteStreamSourceKind;
  private hostCapabilities: readonly string[];
  private onGlobalNetworkPriorityChange: ((primaryNetwork: 'lan' | 'wan', updatedAtMs: number) => void) | null = null;
  constructor(
    transport: MacRemoteWindowTransportPort,
    private readonly autoStartDefaultTarget = true,
    private readonly hostStorageKey = 'default',
    preferredTargetId?: string,
    preferredSelectedTargetIds?: readonly string[],
    preferredApp?: CanonicalAppQuery,
    preferredSelectedApps?: readonly CanonicalAppQuery[],
    preferSharedGroupRestoreOrSourceKind: boolean | MacRemoteStreamSourceKind = false,
    hostCapabilities?: readonly string[],
  ) {
    this.transport = transport;
    this.streamSourceKind = isMacRemoteStreamSourceKind(preferSharedGroupRestoreOrSourceKind)
      ? preferSharedGroupRestoreOrSourceKind
      : (preferSharedGroupRestoreOrSourceKind ? 'group' : 'standalone');
    this.hostCapabilities = hostCapabilities
      ?? transport.getHostCapabilities?.()
      ?? [];
    this.snapshot = { ...this.snapshot, hostCapabilities: this.hostCapabilities };
    this.preferredTargetId = preferredTargetId?.trim() || undefined;
    this.preferredSelectedTargetIds = preferredSelectedTargetIds ? [...preferredSelectedTargetIds] : [];
    this.preferredApp = preferredApp;
    this.preferredSelectedApps = preferredSelectedApps ? preferredSelectedApps.map((app) => ({ ...app })) : [];
    macDiagnosticsStore.setLiveTransportSender((message) => this.transport.sendRawJson(message));
    this.unsubscribeTransport = transport.onServerMessage?.((msg) => {
      void this.handleServerMessage(msg);
    }) ?? null;
  }

  setStreamSourceKind(kind: MacRemoteStreamSourceKind) {
    this.streamSourceKind = kind;
  }

  getStreamSourceKind(): MacRemoteStreamSourceKind {
    return this.streamSourceKind;
  }

  setHostCapabilities(capabilities?: readonly string[] | null) {
const next = capabilities ? capabilities.map((cap) => String(cap)) : [];
const prev = this.hostCapabilities;
return (prev.length === next.length && prev.every((v, i) => v === next[i])) ? (() => {
      return;
    })() : (() => {
this.hostCapabilities = next;
this.setSnapshot({ hostCapabilities: next });
})();
}

  setHostStreamControl(control?: HostStreamControlDescriptor | null) {
const normalized = control ? normalizeHostStreamControlDescriptor(control) : null;
const prev = this.snapshot.hostStreamControl ?? null;
return (prev?.digest === normalized?.digest && prev?.revision === normalized?.revision && Boolean(prev) === Boolean(normalized)) ? (() => {
      return;
    })() : (() => {
this.setSnapshot({ hostStreamControl: normalized });
})();
}

  setGlobalNetworkPriorityChangeHandler(
    handler: ((primaryNetwork: 'lan' | 'wan', updatedAtMs: number) => void) | null,
  ) {
    this.onGlobalNetworkPriorityChange = handler;
  }

  syncGlobalNetworkPriority(primaryNetwork: 'lan' | 'wan', updatedAtMs: number) {
const currentTs = this.snapshot.activeNetworkPriorityUpdatedAtMs ?? 0;
return (updatedAtMs > 0 && currentTs > 0 && updatedAtMs < currentTs) ? (() => {
      return;
    })() : (this.snapshot.activeNetworkPriority === primaryNetwork
      && (updatedAtMs <= 0 || updatedAtMs === currentTs)) ? (() => {
      return;
    })() : (() => {
this.setSnapshot({
      activeNetworkPriority: primaryNetwork,
      ...(updatedAtMs > 0 ? { activeNetworkPriorityUpdatedAtMs: updatedAtMs } : {}),
    });
})();
}

  setPreferredTarget(
    targetId?: string,
    selectedTargetIds?: readonly string[],
    preferredApp?: CanonicalAppQuery,
    preferredSelectedApps?: readonly CanonicalAppQuery[],
  ) {
    this.preferredTargetId = targetId?.trim() || undefined;
    ((selectedTargetIds !== undefined) ? (() => {
      this.preferredSelectedTargetIds = [...selectedTargetIds];
    })() : undefined);
    ((preferredApp !== undefined) ? (() => {
      this.preferredApp = preferredApp;
    })() : undefined);
    ((preferredSelectedApps !== undefined) ? (() => {
      this.preferredSelectedApps = preferredSelectedApps.map((app) => ({ ...app }));
    })() : undefined);
  }

  private mapRoutePolicyToFsm(policy: MacRemoteWindowRoutePolicy): NetworkRouteUserPolicy {
    return MAC_ROUTE_POLICY_TO_FSM_TABLE[policy] ?? 'auto';
  }
  private clearLivenessProbeTimer() {
    this.livenessProbeTimer !== null && clearTimeout(this.livenessProbeTimer);
    this.livenessProbeTimer = null;
  }
  private rebuildStaleStream(target: RemoteWindowStreamTargetManifest) {
    this.recordHistory('mode', '远端 daemon 已重启或旧流无响应，重建视频流');
    this.closePeerTransport();
    this.startStream(target, this.lastSurfaceSize, {
      takeover: true,
      retry: true,
      preserveAutoRouteOverride: true,
    });
  }
  private armStreamLivenessProbe(probeStreamId: string, probeTarget: RemoteWindowStreamTargetManifest) {
    const ackBeforeProbe = this.lastHeartbeatAckAt;
    this.transport.sendRawJson({
      type: 'remote-window-stream-heartbeat',
      payload: { streamId: probeStreamId, ts: Date.now() },
    });
    this.clearLivenessProbeTimer();
    this.livenessProbeTimer = setTimeout(() => {
      this.livenessProbeTimer = null;
      const stillStale = !this.userStopped
        && this.snapshot.phase === 'streaming'
        && this.snapshot.streamId === probeStreamId
        && this.lastHeartbeatAckAt === ackBeforeProbe;
      stillStale && this.rebuildStaleStream(probeTarget);
    }, 2500);
  }
  private maybeStartStreamLivenessProbe(
    nextStatus: string | undefined,
    wasStatus: string | undefined,
    phase: MacRemoteWindowSessionSnapshot['phase'],
    activeTarget: RemoteWindowStreamTargetManifest | null,
  ) {
    const reconnectedAfterDrop = nextStatus === 'connected'
      && (wasStatus === 'error' || wasStatus === 'connecting')
      && phase === 'streaming'
      && Boolean(this.snapshot.streamId)
      && Boolean(activeTarget)
      && !this.userStopped;
    reconnectedAfterDrop && this.armStreamLivenessProbe(this.snapshot.streamId!, activeTarget!);
  }
  private clearWatchdogTimers() {
    ((this.offerWatchdogTimer !== null) ? (() => { clearTimeout(this.offerWatchdogTimer); this.offerWatchdogTimer = null; })() : undefined);
    ((this.connectingWatchdogTimer !== null) ? (() => { clearTimeout(this.connectingWatchdogTimer); this.connectingWatchdogTimer = null; })() : undefined);
    this.clearLivenessProbeTimer();
  }
  private clearRecoveryTimers() {
    this.clearWatchdogTimers();
    ((this.retryTimer !== null) ? (() => { clearTimeout(this.retryTimer); this.retryTimer = null; })() : undefined);
    this.stopHeartbeatLoop();
  }
  private startHeartbeatLoop(streamId: string) {
    this.stopHeartbeatLoop();
    this.heartbeatTimer = setInterval(() => {
return (this.userStopped || this.snapshot.streamId !== streamId) ? (() => {
        this.stopHeartbeatLoop();
        return;
      })() : (() => {
this.transport.sendRawJson({
        type: 'remote-window-stream-heartbeat',
        payload: { streamId, ts: Date.now() },
      });
})();
}, 30_000) as unknown as number;
  }
  private stopHeartbeatLoop() {
    ((this.heartbeatTimer !== null) ? (() => {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    })() : undefined);
  }
  private resetPendingStreamSnapshot(phase: MacRemoteWindowSessionSnapshot['phase']) {
return (this.snapshot.mediaStream && !this.userStopped) ? (() => {
      this.setSnapshot({ reconnecting: true, occupied: false, error: '', encoderConflict: null });
      return;
    })() : (() => {
this.setSnapshot({ phase, reconnecting: false, streamId: null, mediaStream: null, occupied: false, error: '', encoderConflict: null });
})();
}

  private gamepadListenersBound = false;
  private readonly onGamepadConnected = () => {
    this.startGamepadPolling();
  };
  private readonly onGamepadDisconnected = () => {
    const pads = typeof navigator?.getGamepads === 'function' ? (navigator.getGamepads() ?? []) : [];
    const anyConnected = Array.from(pads).some((gp) => Boolean(gp && gp.connected));
    ((!anyConnected) ? (() => {
      ((this.gamepadRafId !== null && typeof window !== 'undefined') ? (() => {
        window.cancelAnimationFrame(this.gamepadRafId);
        this.gamepadRafId = null;
      })() : undefined);
    })() : undefined);
  };

  private startGamepadPolling() {
return (typeof window === 'undefined' || typeof navigator?.getGamepads !== 'function') ? (() => {
      return;
    })() : (() => {
((!this.gamepadListenersBound) ? (() => {
      window.addEventListener('gamepadconnected', this.onGamepadConnected);
      window.addEventListener('gamepaddisconnected', this.onGamepadDisconnected);
      this.gamepadListenersBound = true;
    })() : undefined);
const initialPads = navigator.getGamepads?.() ?? [];
const hasConnectedPad = Array.from(initialPads).some((gp) => Boolean(gp && gp.connected));
return (!hasConnectedPad || this.gamepadRafId !== null) ? (() => {
      return;
    })() : (() => {
const tick = () => {
return (this.snapshot.phase !== 'streaming') ? (() => {
        this.stopGamepadPolling(true);
        return;
      })() : (() => {
const pads = navigator.getGamepads?.() ?? [];
const activeIndices = new Set<number>();
__policyT1: for (const gp of pads) {
        for (let __policyOnce8 = (!gp || !gp.connected) ? 1 : 0; __policyOnce8-- > 0;) { continue __policyT1; }
        activeIndices.add(gp!.index);
        const mapped = projectWebGamepadToInputEvent(gp!);
        const prev = this.lastGamepadStates.get(mapped.padIndex);
        ((!areGamepadEventsEqual(prev, mapped)) ? (() => {
          this.lastGamepadStates.set(mapped.padIndex, mapped);
          this.sendInput(mapped, 'continuous');
        })() : undefined);
      }
for (const padIndex of Array.from(this.lastGamepadStates.keys())) {
        ((!activeIndices.has(padIndex)) ? (() => {
          this.lastGamepadStates.delete(padIndex);
          this.sendInput(buildGamepadDisconnectEvent(padIndex), 'reliable');
        })() : undefined);
      }
return (activeIndices.size === 0) ? (() => {
        this.gamepadRafId = null;
        return;
      })() : (() => {
this.gamepadRafId = window.requestAnimationFrame(tick);
})();
})();
};
this.gamepadRafId = window.requestAnimationFrame(tick);
})();
})();
}

  private stopGamepadPolling(emitDisconnects = false) {
    ((this.gamepadListenersBound && typeof window !== 'undefined') ? (() => {
      window.removeEventListener('gamepadconnected', this.onGamepadConnected);
      window.removeEventListener('gamepaddisconnected', this.onGamepadDisconnected);
      this.gamepadListenersBound = false;
    })() : undefined);
    ((this.gamepadRafId !== null && typeof window !== 'undefined') ? (() => {
      window.cancelAnimationFrame(this.gamepadRafId);
      this.gamepadRafId = null;
    })() : undefined);
    ((emitDisconnects && this.lastGamepadStates.size > 0) ? (() => {
      for (const padIndex of Array.from(this.lastGamepadStates.keys())) {
        this.sendInput(buildGamepadDisconnectEvent(padIndex), 'reliable');
      }
    })() : undefined);
    this.lastGamepadStates.clear();
  }

  private resolveConnectedHostIp(): string | null {
const direct = this.transport.getConnectedHostIp?.();
return (direct && direct.trim()) ? (() => { return direct.trim(); })() : (() => {
const conn = this.transport.getState?.()?.connection;
const rawTarget = conn?.activeTarget as { bridgeHost?: string | null } | null | undefined;
const fromTarget = typeof rawTarget?.bridgeHost === 'string' ? rawTarget.bridgeHost.trim() : '';
return (fromTarget) ? (() => { return fromTarget; })() : (() => {
const endpoint = conn?.resolvedEndpoint?.trim();
return (!endpoint) ? (() => { return null; })() : (() => {
try {
      return new URL(endpoint.includes('://') ? endpoint : `ws://${endpoint}`).hostname || null;
    } catch {
      return parseEndpointHost(endpoint) || null;
    }
})();
})();
})();
}

  public setAudioBinaryHandler(handler: ((frame: ArrayBuffer | Uint8Array) => void) | null) {
    this.audioBinaryHandler = handler;
  }

  public sendVirtualMicPcm(pcm16: Int16Array, sampleRate: number): boolean {
    return sendVirtualMicBinaryFrame(this.audioChannel, pcm16, sampleRate);
  }

  private closePeerTransport() {
    this.iceTrickle?.clear();
    this.iceTrickle = null;
    this.peerLifecycle?.dispose();
    this.peerLifecycle = null;
    this.pendingFocusId = null;
    this.focusRpc.rejectAll('串流已关闭');
    this.pendingRemoteIceCandidates = [];
    ((this.inputChannel) ? (() => { try { this.inputChannel.close(); } catch { /* ignore */ } this.inputChannel = null; })() : undefined);
    ((this.fastInputChannel) ? (() => { try { this.fastInputChannel.close(); } catch { /* ignore */ } this.fastInputChannel = null; })() : undefined);
    ((this.detachAudioChannel) ? (() => { this.detachAudioChannel(); this.detachAudioChannel = null; })() : undefined);
    ((this.audioChannel) ? (() => { try { this.audioChannel.close(); } catch { /* ignore */ } this.audioChannel = null; })() : undefined);
    ((this.pc) ? (() => { try { this.pc.close(); } catch { /* ignore */ } this.pc = null; })() : undefined);
  }
  private dispatchRouteEvent(event: NetworkRouteEvent): NetworkRouteTransitionPlan | undefined {
    const nowMs = Date.now();
    const report = macDiagnosticsStore.getReport();
    const stunProbe = report.probes.find((p) => p.id === 'webrtc-stun-ipv4');
    const diagnosticsFresh = Boolean(stunProbe && nowMs - stunProbe.testedAt < 60_000);
    const hostIsLan = isPrivateLanHostIp(this.transport.getConnectedHostIp?.());
    const result = applyNetworkRouteEvent(this.routeMemory, event, {
      nowMs,
      diagnosticsProvedDirectDead: Boolean(diagnosticsFresh && stunProbe && !stunProbe.ok),
      relayAvailable: true,
      hostIsLan,
    });
    this.routeMemory = result.memory;
    const nextOps = enabledNetworkRouteOperations(this.routeMemory, {
      nowMs,
      diagnosticsProvedDirectDead: Boolean(diagnosticsFresh && stunProbe && !stunProbe.ok),
      relayAvailable: true,
      hostIsLan,
    });
    const bestCand = selectBestRouteCandidate(this.routeMemory, [
      { id: 'lan', kind: 'lan', available: !diagnosticsFresh || Boolean(stunProbe?.ok) },
      { id: 'p2p', kind: 'p2p', available: !diagnosticsFresh || Boolean(stunProbe?.ok) },
      { id: 'relay', kind: 'relay', available: true },
    ]);
    this.snapshot = {
      ...this.snapshot,
      routeState: this.routeMemory.state,
      routeView: projectNetworkRouteView(this.routeMemory),
      recommendedRouteKind: bestCand?.kind ?? null,
      enabledRouteOps: nextOps,
    };
    return result.plan;
  }
  private effectiveRoutePolicy(): MacRemoteWindowRoutePolicy {
return (this.snapshot.routePolicy !== 'auto') ? (() => { return this.snapshot.routePolicy; })() : (() => {
return deriveEffectiveRoutePolicy(this.routeMemory) === 'relay-only' ? 'relay-only' : 'auto';
})();
}
  getSnapshot(): MacRemoteWindowSessionSnapshot {
    return this.snapshot;
  }
  getConnectionHistory(): readonly MacConnectionHistoryEntry[] {
    return this.connectionHistory;
  }
  private recordHistory(kind: MacConnectionHistoryEntry['kind'], detail: string) {
    this.connectionHistory = [
      { atMs: Date.now(), kind, detail },
      ...this.connectionHistory,
    ].slice(0, 30);
    macDiagnosticsStore.recordEvent({
      kind,
      message: detail,
      streamId: this.snapshot.streamId,
      routePolicy: this.snapshot.routePolicy,
      phase: this.snapshot.phase,
      activeTargetTitle: this.snapshot.activeTarget?.videoTarget.ownerName
        || this.snapshot.activeTarget?.videoTarget.title
        || null,
    });
  }
  subscribe(listener: (snap: MacRemoteWindowSessionSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    return () => {
      this.listeners.delete(listener);
    };
  }
  private setSnapshot(patch: Partial<MacRemoteWindowSessionSnapshot>) {
    const merged = { ...this.snapshot, ...patch };
    const nowMs = Date.now();
    const hasTarget = Boolean(merged.activeTarget);
    ((patch.phase !== undefined) ? (() => {
      const targetId = merged.activeTarget?.streamTargetId ?? '';
      const streamId = merged.streamId ?? '';
      const phaseSyncRule = MAC_STREAM_PHASE_TO_FSM_SYNC_TABLE[patch.phase];
      this.streamMemory = phaseSyncRule
        ? phaseSyncRule(this.streamMemory, {
            nowMs,
            hasTarget,
            targetId,
            streamId,
            occupied: Boolean(merged.occupied),
            error: merged.error,
          })
        : this.streamMemory;
    })() : undefined);
    const enabledStreamOps = enabledRemoteWindowStreamOperations(this.streamMemory, { nowMs, hasTarget });
    this.snapshot = {
      ...merged,
      streamState: this.streamMemory.state,
      enabledStreamOps,
    };
    for (const listener of this.listeners) {
      listener(this.snapshot);
    }
  }
  private buildProfile(
    surfaceSize: { width: number; height: number },
    target = this.snapshot.activeTarget,
    selectedTargets = this.snapshot.selectedTargets,
  ) {
const dpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
      ? window.devicePixelRatio
      : 2;
let captureResolution: { width: number; height: number } | null = null;
((selectedTargets.length >= 2) ? (() => {
      let maxCellW = 0;
      let maxCellH = 0;
      for (const item of selectedTargets) {
        const size = workspaceWindowPixelSize(item);
        const w = item.sourcePixelWidth ?? Math.round(size.width * dpr);
        const h = item.sourcePixelHeight ?? Math.round(size.height * dpr);
        ((w > maxCellW) ? (() => { maxCellW = w; })() : undefined);
        ((h > maxCellH) ? (() => { maxCellH = h; })() : undefined);
      }
      ((maxCellW > 0 && maxCellH > 0) ? (() => {
        const count = selectedTargets.length;
        const cols = count <= 4 ? 2 : count <= 6 ? 3 : 4;
        const rows = 2;
        captureResolution = {
          width: Math.min(3840, maxCellW * cols),
          height: Math.min(2160, maxCellH * rows),
        };
      })() : undefined);
    })() : (() => { ((target?.sourcePixelWidth && target?.sourcePixelHeight && target.sourcePixelWidth > 0 && target.sourcePixelHeight > 0) ? (() => {
      captureResolution = {
        width: Math.min(3840, Math.round(target.sourcePixelWidth)),
        height: Math.min(2160, Math.round(target.sourcePixelHeight)),
      };
    })() : (() => {
      const activeRect = target?.videoTarget.windowBoundsTopLeftPx
        ?? target?.capture?.displayBoundsTopLeftPx
        ?? null;
      ((activeRect && activeRect.width > 0 && activeRect.height > 0) ? (() => {
        captureResolution = {
          // Multiply Retina logical window/display bounds by devicePixelRatio so 4K
          // streams are not starved at 1080p logical-point bitrate (~4 Mbps).
          width: Math.min(3840, Math.round(activeRect.width * dpr)),
          height: Math.min(2160, Math.round(activeRect.height * dpr)),
        };
      })() : undefined);
    })()); })());
const liveHostCaps = this.transport.getHostCapabilities?.() ?? this.hostCapabilities;
const codecNegotiation = resolveClientCodecNegotiation(
      this.snapshot.preferredCodec,
      undefined,
      liveHostCaps,
    );
const base = resolveRemoteWindowVideoProfile(this.snapshot.qualityPreset, surfaceSize, {
      devicePixelRatio: dpr,
      captureResolution,
      resolutionMode: this.snapshot.resolutionMode,
      maxFrameRateFps: this.snapshot.maxFrameRateFps,
      ...(this.snapshot.maxBitrateBps ? { maxBitrateBps: this.snapshot.maxBitrateBps } : {}),
      ...(this.snapshot.keyframeIntervalSec ? { keyframeIntervalSec: this.snapshot.keyframeIntervalSec } : {}),
      preferredCodec: codecNegotiation.preferredCodec,
      cursorMode: this.snapshot.cursorMode,
      gameMode: this.snapshot.gameMode,
    });
base.supportedCodecs = [...codecNegotiation.supportedCodecs];
const policy = readMacNetworkPolicy();
const isLanHost = isPrivateLanHostIp(this.transport.getConnectedHostIp?.());
const sharpPreset = this.snapshot.qualityPreset === 'sharp';
const locked4k = this.snapshot.resolutionMode === '2160p';
const policyDecision = decideWorkspaceExact(MAC_NETWORK_POLICY_PROFILE_RULES, {
      policy,
      isLanHost,
      sharpPreset,
      locked4k,
    });
return (policyDecision.applyWeakNetCap) ? (() => {
      return {
        ...base,
        preference: 'smooth' as const,
        maxBitrateBps: Math.min(base.maxBitrateBps, 2_500_000),
        maxFrameRateFps: Math.min(base.maxFrameRateFps, 15),
      };
    })() : (() => {
return base;
})();
}
  private ensureTransportRecoveryListener() {
return (this.unsubscribeConnection || typeof this.transport.subscribe !== 'function') ? (() => {
      return;
    })() : (() => {
let prevStatus = this.transport.getState?.().connection?.status;
this.unsubscribeConnection = this.transport.subscribe(() => {
const nextStatus = this.transport.getState?.().connection?.status;
return (nextStatus === prevStatus) ? (() => { return; })() : (() => {
const wasStatus = prevStatus;
prevStatus = nextStatus;
const { phase, activeTarget } = this.snapshot;
const recoveryPlan = MAC_RW_TRANSPORT_RECOVERY_CHIPS.run(
        MAC_RW_TRANSPORT_RECOVERY_TABLE,
        {
          nextStatus,
          userStopped: this.userStopped,
          phase,
          hasActiveTarget: Boolean(activeTarget),
          hasPeerConnection: Boolean(this.pc),
          peerConnectionState: this.pc?.connectionState ?? null,
          peerIceConnectionState: this.pc?.iceConnectionState ?? null,
          routeState: this.routeMemory.state,
        },
      );
((recoveryPlan.resetRouteMemory) ? (() => {
        this.routeMemory = createInitialNetworkRouteMemory(
          this.mapRoutePolicyToFsm(this.snapshot.routePolicy),
          Date.now(),
        );
      })() : undefined);
((recoveryPlan.action === 'request-targets') ? (() => {
        this.requestTargets();
      })() : (() => { ((recoveryPlan.action === 'restart-stream' && activeTarget) ? (() => {
        this.startStream(activeTarget, this.lastSurfaceSize, {
          takeover: true,
          preserveAutoRouteOverride: true,
        });
      })() : (() => { ((recoveryPlan.action === 'surface-transport-error') ? (() => {
        const err = this.transport.getState?.().connection?.error || '主机连接失败';
        this.setSnapshot({ phase: 'error', error: err });
      })() : this.maybeStartStreamLivenessProbe(nextStatus, wasStatus, phase, activeTarget)); })()); })());
})();
});
})();
}
  startOrWaitForConnection() {
this.userStopped = false;
this.ensureTransportRecoveryListener();
const status = this.transport.getState?.().connection?.status;
return (!status || status === 'connected') ? (() => {
      this.requestTargets();
      return;
    })() : (() => {
((status === 'error') ? (() => {
      const err = this.transport.getState?.().connection?.error || '主机连接失败';
      this.setSnapshot({ phase: 'error', error: err });
    })() : (() => {
      this.setSnapshot({ phase: 'loading-targets', error: '' });
      ((status === 'disconnected') ? (() => {
        this.transport.reconnect?.();
        window.setTimeout(() => {
          ((this.snapshot.phase === 'loading-targets' && this.transport.getState?.().connection?.status === 'disconnected') ? (() => {
            this.setSnapshot({ phase: 'error', error: '主机连接尚未建立，请先连接主机或点击重试' });
          })() : undefined);
        }, DEFAULT_MAC_RW_SILENT_RECOVERY_POLICY.initialConnectWatchdogMs);
      })() : undefined);
    })());
})();
}
  requestTargets() {
    const loadingCatalog = !this.snapshot.streamId && this.snapshot.phase !== 'streaming';
    ((loadingCatalog) ? (() => {
      this.setSnapshot({ phase: 'loading-targets', error: '' });
    })() : undefined);
    const requestId = `mac-rw-targets-${Date.now()}`;
    const ok = this.transport.sendRawJson({
      type: 'remote-window-targets-request',
      payload: { requestId },
    });
    ((!ok && loadingCatalog) ? (() => {
      this.setSnapshot({ phase: 'error', error: '终端连接未就绪，请先连接主机' });
    })() : undefined);
  }
  launchRemoteApp(options: { kind: 'app' | 'browser'; appName?: string; appBundleId?: string; newWindow?: boolean }): boolean {
    const requestId = `mac-rw-launch-${Date.now()}`;
    return this.transport.sendRawJson({
      type: 'remote-window-launch-request',
      payload: {
        requestId,
        sessionId: this.snapshot.streamId || '',
        kind: options.kind,
        ...(options.appName ? { appName: options.appName } : {}),
        ...(options.appBundleId ? { appBundleId: options.appBundleId } : {}),
        ...(options.newWindow !== undefined ? { newWindow: options.newWindow } : {}),
      },
    });
  }
  closeRemoteTarget(targetId: string): boolean {
    const requestId = `mac-rw-close-${Date.now()}`;
    return this.transport.sendRawJson({
      type: 'remote-window-close-request',
      payload: {
        requestId,
        sessionId: this.snapshot.streamId || '',
        streamId: this.snapshot.streamId || '',
        targetId,
      },
    });
  }
  startStream(
    target: RemoteWindowStreamTargetManifest,
    surfaceSize: { width: number; height: number },
    options?: {
      takeover?: boolean;
      retry?: boolean;
      selectedTargets?: RemoteWindowStreamTargetManifest[];
      fullscreenApp?: boolean;
      preserveAutoRouteOverride?: boolean;
      evictStreamId?: string;
      joinGroupId?: string;
      networkPriorityPreference?: 'lan' | 'wan';
      manualConnect?: boolean;
    },
  ) {
const startOps = enabledRemoteWindowStreamOperations(this.streamMemory, { nowMs: Date.now(), hasTarget: true });
const opPermitted =
      isFsmOpEnabled(startOps, 'startStream')
      || isFsmOpEnabled(startOps, 'switchTarget')
      || Boolean((options?.retry || options?.takeover) && isFsmOpEnabled(startOps, 'retry'))
      || Boolean(options?.takeover && (isFsmOpEnabled(startOps, 'takeover') || isFsmOpEnabled(startOps, 'stopStream')));
const prevTarget = this.snapshot.activeTarget;
const explicitSelected = options?.selectedTargets;
const effectiveSelected = explicitSelected !== undefined
      ? explicitSelected.filter((t) => t.videoTarget.kind === 'app-window' && t.videoTarget.pid > 0).slice(0, HOST_MAX_ATLAS_SLOTS)
      : (this.snapshot.selectedTargets.length >= 2 && target.videoTarget.kind === 'app-window'
        ? this.snapshot.selectedTargets
        : []);
const isAppStream = effectiveSelected.length >= 1
      || (target.videoTarget.kind === 'app-window' && target.videoTarget.pid > 0);
const wantFullscreenApp = Boolean(options?.fullscreenApp);
const startMode = MAC_RW_STREAM_START_MODE_CHIPS.run(
      MAC_RW_STREAM_START_MODE_TABLE,
      {
        opPermitted,
        takeover: Boolean(options?.takeover),
        phase: this.snapshot.phase,
        hasStreamId: Boolean(this.snapshot.streamId),
        hasPeerConnection: Boolean(this.pc),
        targetIsDesktopDisplay: isDesktopDisplayTarget(target),
        effectiveSelectedCount: effectiveSelected.length,
        targetInTiledSlots: Boolean(
          this.snapshot.tiledLayout?.slots.some((s) => s.targetId === target.streamTargetId),
        ),
        isAppStream,
        wantFullscreenApp,
        snapshotSelectedCount: this.snapshot.selectedTargets.length,
        hasPrevTarget: Boolean(prevTarget),
        targetChangedFromPrev:
          Boolean(prevTarget) && prevTarget!.streamTargetId !== target.streamTargetId,
        targetWindowIsDisplayPrefix: isDesktopDisplayTargetId(target.videoTarget.windowId),
        prevWindowIsDisplayPrefix: isDesktopDisplayTargetId(prevTarget?.videoTarget.windowId),
      },
    );
return (startMode === 'reject-op-disabled') ? (() => {
      return;
    })() : (() => {
this.userStopped = false;
this.ensureTransportRecoveryListener();
this.lastSurfaceSize = surfaceSize;
return (startMode === 'local-atlas-crop-switch') ? (() => {
      void this.selectAtlasTarget(target);
      return;
    })() : (() => {
writeRememberedStreamTarget(this.hostStorageKey, target);
this.preferredTargetId = target.streamTargetId;
((target.videoTarget.appBundleId === VIRTUAL_DISPLAY_BUNDLE_ID || isVirtualDisplayTargetId(target.streamTargetId)) ? (() => {
      this.preferredApp = {
        appBundleId: VIRTUAL_DISPLAY_BUNDLE_ID,
        targetRef: target.streamTargetId,
      };
    })() : undefined);
((!options?.preserveAutoRouteOverride) ? (() => {
      this.routeMemory = createInitialNetworkRouteMemory(
        this.mapRoutePolicyToFsm(this.snapshot.routePolicy),
        Date.now(),
      );
    })() : undefined);
((!options?.preserveAutoRouteOverride || this.routeMemory.state === 'IDLE') ? (() => {
      this.dispatchRouteEvent({
        type: 'USER_START',
        policy: this.mapRoutePolicyToFsm(this.snapshot.routePolicy),
      });
    })() : undefined);
for (let __policyOnce4 = (startMode === 'hot-switch-desktop-target') ? 1 : 0; __policyOnce4-- > 0;) {
      const switchReqId = 'mac-rw-switch-' + Date.now();
      const isAppTarget = target.videoTarget.kind === 'app-window' && target.videoTarget.pid > 0;
      const ok = this.transport.sendRawJson({
        type: 'remote-window-stream-switch-target',
        payload: {
          requestId: switchReqId,
          streamId: this.snapshot.streamId,
          targetId: target.streamTargetId,
          targetPid: isAppTarget ? target.videoTarget.pid : 0,
          targetWindowId: isAppTarget ? (Number(target.videoTarget.windowId) || 0) : 0,
          target,
        },
      });
      for (let __policyOnce32 = (ok) ? 1 : 0; __policyOnce32-- > 0;) {
        this.pendingHotSwitch = { requestId: switchReqId, target, surfaceSize };
        this.setSnapshot({
          activeTarget: target,
          selectedTargets: isAppTarget ? [target] : [],
          tiledLayout: null,
          atlasBounds: null,
          atlasLayoutRev: 0,
          atlasExpanding: false,
          error: '',
        });
        this.recordHistory(
          'mode',
          `快速切换目标为 ${isAppTarget ? (target.videoTarget.ownerName || target.videoTarget.title) : '桌面全屏'}`,
        );
        return;
      }
    }
const prevMediaStream = this.snapshot.mediaStream;
const prevTiledLayout = this.snapshot.tiledLayout;
const prevAtlasBounds = this.snapshot.atlasBounds;
const prevAtlasLayoutRev = this.snapshot.atlasLayoutRev;
const preserveFrozenFrame = Boolean((options?.retry || options?.takeover) && prevMediaStream && !this.userStopped);
this.stopStream(false, preserveFrozenFrame);
const streamId = `mac-rw-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
const requestId = `mac-rw-start-${Date.now()}`;
this.startRequestId = requestId;
const baseProfile = this.buildProfile(surfaceSize, target, effectiveSelected);
const effectiveRoutePolicy = this.effectiveRoutePolicy();
const videoProfile = baseProfile;
this.telemetryState = createClientLinkTelemetryState();
const nextSelectedTargets = effectiveSelected.length >= 1
      ? effectiveSelected
      : (target.videoTarget.kind === 'app-window' && target.videoTarget.pid > 0 ? [target] : []);
const useWorkspaceAtlas = shouldRequestWorkspaceAtlas(nextSelectedTargets);
const requestTarget = useWorkspaceAtlas
      ? { ...target, geometryPolicy: 'preserve' as const }
      : target;
this.setSnapshot({
      phase: preserveFrozenFrame ? 'streaming' : 'connecting',
      reconnecting: preserveFrozenFrame,
      activeTarget: target,
      selectedTargets: nextSelectedTargets,
      tiledLayout: preserveFrozenFrame ? prevTiledLayout : null,
      atlasBounds: preserveFrozenFrame ? prevAtlasBounds : null,
      atlasLayoutRev: preserveFrozenFrame ? prevAtlasLayoutRev : 0,
      atlasExpanding: false,
      streamId,
      mediaStream: preserveFrozenFrame ? prevMediaStream : null,
      occupied: false,
      error: '',
      encoderConflict: null,
      networkPriorityPrompt: null,
      activeNetworkPriority: 'wan',
    });
const iceServers = this.transport.getIceServers?.(effectiveRoutePolicy) ?? [];
const iceTransportPolicy = deriveIceTransportPolicy(this.routeMemory);
const networkPathHint: 'lan' | 'wan' = iceTransportPolicy === 'relay'
      ? 'wan'
      : isPrivateLanHostIp(this.transport.getConnectedHostIp?.()) ? 'lan' : 'wan';
const payload: RemoteWindowStreamStartRequestV2Payload = {
      requestId,
      streamId,
      clientInstanceId: this.clientInstanceId,
      ...(options?.takeover ? { takeover: true } : {}),
      ...(options?.evictStreamId ? { evictStreamId: options.evictStreamId } : {}),
      ...(options?.joinGroupId ? { joinGroupId: options.joinGroupId } : {}),
      audioEnabled: readAutoRemoteAudioEnabled(),
      ...(options?.manualConnect ? { manualConnect: true } : {}),
      networkPathHint,
      ...(options?.networkPriorityPreference ? { networkPriorityPreference: options.networkPriorityPreference } : {}),
      purpose: 'focus',
      mediaPlan: 'single-focus',
      mediaPlanVersion: 2,
      target: requestTarget,
      ...(nextSelectedTargets.length >= 1 ? { selectedTargets: nextSelectedTargets } : {}),
      ...(useWorkspaceAtlas
        ? {
            workspaceAtlas: true,
            workspaceAtlasSlots: nextSelectedTargets.map((_, idx) => idx + 1),
          }
        : {}),
      ...(wantFullscreenApp ? { fullscreenApp: true } : {}),
      ...(iceServers.length > 0 ? { iceServers: iceServers as unknown as Array<Record<string, unknown>> } : {}),
      iceTransportPolicy,
      videoProfile,
    };
const ok = this.transport.sendRawJson({
      type: 'remote-window-stream-start-v2-request',
      payload,
    });
return (!ok) ? (() => {
      this.startRequestId = null;
      this.setSnapshot({ phase: 'error', error: '无法发送串流请求：连接已断开' });
      return;
    })() : (() => {
const offerTimeoutMs = iceTransportPolicy === 'relay'
      ? DEFAULT_MAC_RW_SILENT_RECOVERY_POLICY.offerTimeoutRelayMs
      : DEFAULT_MAC_RW_SILENT_RECOVERY_POLICY.offerTimeoutDirectMs;
const watchdogTimeoutMs = iceTransportPolicy === 'relay'
      ? DEFAULT_MAC_RW_SILENT_RECOVERY_POLICY.streamWatchdogRelayMs
      : DEFAULT_MAC_RW_SILENT_RECOVERY_POLICY.streamWatchdogDirectMs;
this.offerWatchdogTimer = setTimeout(() => {
      this.offerWatchdogTimer = null;
      ((this.snapshot.streamId === streamId && this.snapshot.phase === 'connecting' && !this.pc) ? (() => {
        this.recordHistory('disconnected', `未收到远端信令 offer（${Math.round(offerTimeoutMs / 1000)}s），重建控制面并保持直连优先`);
        this.scheduleSilentRecovery('远端信令无响应', { cause: 'offer-timeout', forceTransportReconnect: true });
      })() : undefined);
    }, offerTimeoutMs);
this.connectingWatchdogTimer = setTimeout(() => {
      this.connectingWatchdogTimer = null;
      ((this.snapshot.streamId === streamId && this.snapshot.phase === 'connecting') ? (() => {
        this.recordHistory('disconnected', `视频流建立超时（${Math.round(watchdogTimeoutMs / 1000)}s），主动切换下一路径`);
        this.scheduleSilentRecovery('视频流建立超时');
      })() : undefined);
    }, watchdogTimeoutMs);
})();
})();
})();
}
  selectStreamTargets(
    targets: RemoteWindowStreamTargetManifest[],
    surfaceSize: { width: number; height: number },
  ) {
const appTargets = targets
      .filter((t) => t.videoTarget.kind === 'app-window' && t.videoTarget.pid > 0)
      .slice(0, HOST_MAX_ATLAS_SLOTS);
return (appTargets.length === 0) ? (() => {
      const desktopTarget = this.snapshot.targets.find(
        (t) => t.videoTarget.pid === 0 || t.videoTarget.windowId === '0',
      ) ?? resolveDefaultRemoteWindowTarget(this.snapshot.targets);
      ((desktopTarget) ? (() => {
        this.recordHistory('mode', '切换为全屏桌面模式');
        this.startStream(desktopTarget, surfaceSize, { selectedTargets: [], fullscreenApp: false, manualConnect: true });
      })() : undefined);
      return;
    })() : (appTargets.length === 1) ? (() => {
      const app = appTargets[0]!;
      this.recordHistory(
        'mode',
        `切换为单应用面板模式: ${app.videoTarget.ownerName || app.videoTarget.title}`,
      );
      this.startStream(app, surfaceSize, { selectedTargets: [], fullscreenApp: false, manualConnect: true });
      return;
    })() : (() => {
const names = appTargets.map((t) => t.videoTarget.ownerName || t.videoTarget.title).join(' + ');
this.recordHistory('mode', `切换为多应用拼图模式 (${appTargets.length}): ${names}`);
this.startStream(appTargets[0]!, surfaceSize, { selectedTargets: appTargets, fullscreenApp: false, manualConnect: true });
})();
}

  joinActiveGroup(
    group: RemoteWindowActiveEncoderGroup,
    focusTargetId: string | null,
    surfaceSize: { width: number; height: number },
  ) {
return (group.kind === 'display') ? (() => {
      const member = group.members[0];
      const display = this.snapshot.targets.find((t) =>
        isDesktopDisplayTarget(t)
        && (
          (member?.targetId && t.streamTargetId === member.targetId)
          || (member?.windowId && t.videoTarget.windowId === member.windowId)
        ),
      ) ?? this.snapshot.targets.find((t) => isDesktopDisplayTarget(t));
      ((display) ? (() => {
        this.recordHistory('mode', `加入共享全屏编码组: ${display.videoTarget.title}`);
        this.startStream(display, surfaceSize, { selectedTargets: [], fullscreenApp: false, manualConnect: true });
      })() : undefined);
      return;
    })() : (() => {
const resolved = group.members
      .map((member) => this.snapshot.targets.find((t) =>
        t.videoTarget.kind === 'app-window'
        && t.videoTarget.pid > 0
        && (
          t.streamTargetId === member.targetId
          || (t.videoTarget.pid === member.pid && t.videoTarget.windowId === member.windowId)
        ),
      ))
      .filter((t): t is RemoteWindowStreamTargetManifest => Boolean(t));
return (resolved.length === 0) ? (() => {
      return;
    })() : (group.kind === 'standalone-app' || resolved.length === 1) ? (() => {
      const single = resolved[0]!;
      this.recordHistory('mode', `接入独立应用流: ${single.videoTarget.ownerName || single.videoTarget.title}`);
      this.startStream(single, surfaceSize, { selectedTargets: [], fullscreenApp: false, manualConnect: true });
      return;
    })() : (() => {
const primary = (focusTargetId ? resolved.find((t) => t.streamTargetId === focusTargetId) : null) ?? resolved[0]!;
const names = resolved.map((t) => t.videoTarget.ownerName || t.videoTarget.title).join(' + ');
this.recordHistory('mode', `加入 App 组合编码 (${resolved.length}): ${names}`);
this.startStream(primary, surfaceSize, { selectedTargets: resolved, fullscreenApp: false, manualConnect: true });
})();
})();
}

  toggleAppFullscreenPreference(
    target: RemoteWindowStreamTargetManifest,
    surfaceSize: { width: number; height: number },
  ) {
const key = resolveAppFullscreenKey(target);
return (!key) ? (() => { return; })() : (() => {
const exists = this.snapshot.fullscreenAppNames.includes(key);
const nextNames = exists
      ? this.snapshot.fullscreenAppNames.filter((n) => n !== key)
      : [...this.snapshot.fullscreenAppNames, key];
writeFullscreenAppNames(nextNames);
this.setSnapshot({ fullscreenAppNames: nextNames });
this.recordHistory(
      'mode',
      `${exists ? '取消' : '记住'}应用全屏串流: ${target.videoTarget.ownerName || target.videoTarget.title}`,
    );
this.startStream(target, surfaceSize, { selectedTargets: [], fullscreenApp: !exists, manualConnect: true });
})();
}
  chooseEncoderNetworkPriority(
    primaryNetwork: 'lan' | 'wan',
    surfaceSize: { width: number; height: number },
  ) {
const updatedAtMs = Date.now();
this.setSnapshot({
      networkPriorityPrompt: null,
      activeNetworkPriority: primaryNetwork,
      activeNetworkPriorityUpdatedAtMs: updatedAtMs,
    });
return (this.snapshot.streamId && this.snapshot.phase === 'streaming') ? (() => {
      this.transport.sendRawJson({
        type: 'remote-window-encoder-priority-request',
        payload: { streamId: this.snapshot.streamId, primaryNetwork, updatedAtMs },
      });
      this.recordHistory('mode', primaryNetwork === 'lan' ? '已切换：局域网优先（当前单元）' : '已切换：广域网优先（当前单元）');
      return;
    })() : (() => {
((this.snapshot.activeTarget) ? (() => {
      this.startStream(this.snapshot.activeTarget, surfaceSize, {
        networkPriorityPreference: primaryNetwork,
        selectedTargets: this.snapshot.selectedTargets.length > 0 ? this.snapshot.selectedTargets : undefined,
      });
    })() : undefined);
})();
}
  toggleEncoderNetworkPriority(
    surfaceSize: { width: number; height: number },
  ) {
    const next: 'lan' | 'wan' = this.snapshot.activeNetworkPriority === 'lan' ? 'wan' : 'lan';
    this.chooseEncoderNetworkPriority(next, surfaceSize);
  }
  setQualityPreset(
    preset: RemoteWindowQualityPreset,
    surfaceSize: { width: number; height: number },
  ) {
    this.updateVideoOptions({ qualityPreset: preset }, surfaceSize);
  }
  updateVideoOptions(
    patch: Partial<Pick<MacRemoteWindowSessionSnapshot, 'qualityPreset' | 'resolutionMode' | 'maxFrameRateFps' | 'maxBitrateBps' | 'keyframeIntervalSec' | 'preferredCodec' | 'cursorMode' | 'routePolicy' | 'gameMode'>>,
    surfaceSize: { width: number; height: number },
  ) {
const prevProfile = this.buildProfile(surfaceSize);
const prevRoutePolicy = this.snapshot.routePolicy;
(('qualityPreset' in patch || 'resolutionMode' in patch || 'maxBitrateBps' in patch || 'maxFrameRateFps' in patch || 'keyframeIntervalSec' in patch || 'gameMode' in patch) ? (() => {
      this.telemetryState = createClientLinkTelemetryState();
    })() : undefined);
this.setSnapshot(patch);
(('gameMode' in patch) ? (() => {
      writeRemoteWindowGameMode(Boolean(patch.gameMode));
    })() : undefined);
((('qualityPreset' in patch || 'gameMode' in patch) && this.pc) ? (() => {
      this.playout.reapply();
    })() : undefined);
((patch.routePolicy && patch.routePolicy !== prevRoutePolicy) ? (() => {
      this.dispatchRouteEvent({
        type: 'USER_SET_POLICY',
        policy: this.mapRoutePolicyToFsm(patch.routePolicy),
      });
      this.recordHistory('mode', `网络模式切换为 ${patch.routePolicy}`);
    })() : undefined);
writePersistedVideoPrefs({
      ...readPersistedVideoPrefs(),
      qualityPreset: this.snapshot.qualityPreset,
      resolutionMode: this.snapshot.resolutionMode,
      maxFrameRateFps: this.snapshot.maxFrameRateFps,
      maxBitrateBps: this.snapshot.maxBitrateBps,
      keyframeIntervalSec: this.snapshot.keyframeIntervalSec,
      preferredCodec: this.snapshot.preferredCodec,
      cursorMode: this.snapshot.cursorMode,
      gameMode: this.snapshot.gameMode,
      routePolicy: this.snapshot.routePolicy,
    });
const { streamId, activeTarget } = this.snapshot;
return (!streamId || !activeTarget) ? (() => {
      return;
    })() : (() => {
const nextProfile = { ...this.buildProfile(surfaceSize), userInitiated: true };
this.transport.sendRawJson({
      type: 'remote-window-stream-quality-request',
      payload: {
        requestId: `mac-rw-quality-${Date.now()}`,
        streamId,
        targetId: activeTarget.streamTargetId,
        mediaPlan: 'single-focus',
        purpose: 'focus',
        videoProfile: nextProfile,
      },
    });
((decideRemoteWindowProfileApplyAction(prevProfile, nextProfile) === 'restart-stream') ? (() => {
      this.startStream(activeTarget, surfaceSize);
    })() : undefined);
})();
}
  setPreferredLocalIp(ip: string | null, surfaceSize: { width: number; height: number }) {
const normalized = ip?.trim() || null;
return (this.snapshot.preferredLocalIp === normalized) ? (() => { return; })() : (() => {
this.setSnapshot({ preferredLocalIp: normalized });
((this.snapshot.activeTarget && this.snapshot.streamId) ? (() => {
      this.startStream(this.snapshot.activeTarget, surfaceSize);
    })() : undefined);
})();
}
  async getNetworkStats(): Promise<MacRemoteWindowNetStats | null> {
const pc = this.pc;
return (!pc || typeof pc.getStats !== 'function') ? (() => { return null; })() : (async () => {
try {
      const stats = await pc.getStats();
      const extracted = extractWebRtcStatsSnapshot(
        stats as unknown as { forEach: (cb: (report: Record<string, unknown>) => void) => void },
      );
      const activePair = resolveActiveWebRtcCandidatePair(extracted);
      const tick = this.statsTracker.sample({
        counters: sumReceiverInboundCounters(extracted.inboundVideoReports, extracted.bytesSent || activePair?.bytesSent || 0),
        nowMs: Date.now(),
        armed: this.snapshot.phase === 'streaming',
      });
      const { deltas } = tick;
      const downlinkBps = Math.round(deltas.receivedBitrateBps ?? 0);
      const uplinkBps = Math.round(deltas.sentBitrateBps ?? 0);
      const packetLossPct = deltas.packetLossRatio === null ? 0 : Number((deltas.packetLossRatio * 100).toFixed(2));
      const rttMs = typeof activePair?.currentRoundTripTime === 'number'
        ? Math.round(activePair.currentRoundTripTime * 1000)
        : null;
      const localCand = activePair?.localCandidateId ? extracted.candidates.get(activePair.localCandidateId) : undefined;
      const remoteCand = activePair?.remoteCandidateId ? extracted.candidates.get(activePair.remoteCandidateId) : undefined;
      const localIp = localCand?.address ?? localCand?.ip ?? null;
      const remoteIp = remoteCand?.address ?? remoteCand?.ip ?? null;
      const candidateType = localCand?.candidateType ?? null;
      const pathLabel = MAC_RW_ICE_PATH_LABEL_CHIPS.run(MAC_RW_ICE_PATH_LABEL_TABLE, { localIp, remoteIp, candidateType, remoteCandidateType: remoteCand?.candidateType ?? null });
      const pathKey = `${pathLabel ?? '-'}:${localIp ?? '-'}:${remoteIp ?? '-'}`;
      ((this.lastLoggedPathKey !== pathKey && (localIp || remoteIp)) ? (() => {
        this.lastLoggedPathKey = pathKey;
        this.recordHistory('connected', `通道确认: ${pathLabel ?? 'Direct'} (${localIp ?? '?'} → ${remoteIp ?? '?'})`);
      })() : undefined);
      this.lastPathLabel = pathLabel;
      this.playout.observePathKind(pathLabel ? classifyPathKindFromLabel(pathLabel) : 'unknown');
      this.playout.observeNetworkSample({
        jitterMs: deltas.jitterBufferDelayMs,
        lossPct: packetLossPct,
        freezeDelta: deltas.freezeDelta,
        pliDelta: deltas.pliDelta,
        framesDroppedDelta: deltas.framesDroppedDelta,
        isMobileClient: false,
      });
      this.statsRecoveryExecutors[tick.action]();
      this.maybeAdaptBitrateForNetwork(
        packetLossPct,
        rttMs,
        deltas.freezeDelta ?? 0,
        deltas.pliDelta ?? 0,
        downlinkBps,
        tick.mediaStalled,
        extracted.fps,
      );
      const snapshotStats = {
        downlinkBps,
        uplinkBps,
        packetLossPct,
        rttMs,
        fps: extracted.fps,
        width: extracted.width || null,
        height: extracted.height || null,
        localIp,
        remoteIp,
        candidateType,
        pathLabel,
        adaptedBitrateBps: null,
        estimatedCeilingBps: null,
        measuredCleanBitrateBps: this.telemetryState.measuredCleanBitrateBps,
        lossAttribution: this.telemetryState.lastAttribution,
        statusLabel: this.telemetryState.lastStatusLabel,
        diagnosis: this.telemetryState.lastDiagnosis,
        decoderStalled: tick.mediaStalled,
      };
      macDiagnosticsStore.recordStats(snapshotStats, {
        routePolicy: this.snapshot.routePolicy,
        phase: this.snapshot.phase,
        streamId: this.snapshot.streamId,
        targetTitle: this.snapshot.activeTarget?.videoTarget.ownerName
          || this.snapshot.activeTarget?.videoTarget.title
          || null,
      });
      return snapshotStats;
    } catch {
      return null;
    }
})();
}
  /** Executes the shared decode-stall recovery action key (decision owned by receiver-engine). */
  private readonly statsRecoveryExecutors: Readonly<Record<ReceiverDecodeRecoveryAction, () => void>> = {
    reset: () => {},
    observe: () => {},
    'request-keyframe': () => { sendReceiverMediaControl(this.inputChannel, 'keyframe'); },
    escalate: () => {
return (!this.snapshot.activeTarget) ? (() => { return; })() : (() => {
this.recordHistory('mode', '画面解码停滞，自动无感重建连接');
this.startStream(this.snapshot.activeTarget, this.lastSurfaceSize, {
        takeover: true,
        retry: true,
        preserveAutoRouteOverride: true,
      });
})();
},
  };
  private maybeAdaptBitrateForNetwork(
    packetLossPct: number,
    rttMs: number | null,
    freezeDelta = 0,
    pliDelta = 0,
    receivedBitrateBps: number | null = null,
    decoderStalled = false,
    decodedFps: number | null = null,
  ) {
const { streamId, activeTarget } = this.snapshot;
return (!streamId || !activeTarget || this.snapshot.phase !== 'streaming') ? (() => {
      return;
    })() : (() => {
const telemetry = evaluateClientLinkTelemetry(this.telemetryState, {
      downlinkBps: receivedBitrateBps ?? 0,
      packetLossPct,
      rttMs,
      decodedFps,
      decoderStalled,
    });
this.telemetryState = telemetry.state;
const routePlan = this.dispatchRouteEvent({
      type: 'TELEMETRY_SAMPLE',
      rttMs,
      lossPct: packetLossPct,
      bandwidthBps: receivedBitrateBps ?? 0,
      routeDegraded: telemetry.attribution === 'route-degraded',
      mediaStalled: decoderStalled || ((receivedBitrateBps ?? 0) <= 0 && (pliDelta > 0 || freezeDelta > 0)),
    });
return (routePlan?.restartStream) ? (() => {
      this.recordHistory('mode', routePlan.reason);
      this.startStream(activeTarget, this.lastSurfaceSize, {
        takeover: true,
        retry: true,
        preserveAutoRouteOverride: true,
      });
      return;
    })() : (() => {
})();
})();
}
  private async selectAtlasTarget(target: RemoteWindowStreamTargetManifest) {
const { streamId } = this.snapshot;
const targetId = target.streamTargetId;
const pid = target.videoTarget.pid;
const windowId = Number(target.videoTarget.windowId);
const isCurrentSlot = () => this.snapshot.streamId === streamId && this.snapshot.phase === 'streaming'
      && this.snapshot.tiledLayout?.slots.some(slot =>
        slot.targetId === targetId && slot.pid === pid && slot.windowId === windowId);
return (!streamId || !isCurrentSlot()) ? (() => {
      this.setSnapshot({ error: '当前串流没有匹配的窗口' });
      return;
    })() : (async () => {
const prevActiveTarget = this.snapshot.activeTarget;
const atlasSlots = this.snapshot.tiledLayout?.slots ?? [];
const matchedSlot = atlasSlots.find((slot) =>
      slot.targetId === targetId && slot.pid === pid && slot.windowId === windowId,
    );
const instantUniformSwitch = Boolean(
      matchedSlot
      && !isAtlasSlotQuarterScaled(
        atlasSlots.map((slot) => ({ width: slot.nw, height: slot.nh })),
        { width: matchedSlot.nw, height: matchedSlot.nh },
      ),
    );
this.inputPacketLane.clear();
this.focusRpc.rejectAll('已选择其他窗口');
const requestId = `mac-rw-focus-${Date.now()}-${this.inputSeq++}`;
this.pendingFocusId = requestId;
((instantUniformSwitch) ? (() => {
      // Uniform native atlas already contains the target at full resolution; switch locally in 0ms.
      writeRememberedStreamTarget(this.hostStorageKey, target);
      this.setSnapshot({ activeTarget: target, error: '' });
      this.recordHistory('mode', `切换至 ${target.videoTarget.ownerName || target.videoTarget.title}`);
    })() : (() => { ((this.snapshot.error) ? (() => {
      this.setSnapshot({ error: '' });
    })() : undefined); })());
try {
      await this.focusRpc.begin('focus', requestId, { sessionId: streamId, targetId, pid, windowId }, () => {
return (!this.sendFocus(requestId, streamId, targetId, pid, windowId)) ? (() => { throw new Error('窗口焦点请求发送失败'); })() : (() => {
})();
});
    } catch (error) {
      for (let __policyOnce46 = (this.pendingFocusId !== requestId) ? 1 : 0; __policyOnce46-- > 0;) { return; }
      this.pendingFocusId = null;
      this.setSnapshot({
        ...(instantUniformSwitch ? { activeTarget: prevActiveTarget } : {}),
        error: error instanceof Error ? error.message : String(error),
      });
      return;
    }
return (this.pendingFocusId !== requestId) ? (() => { return; })() : (async () => {
this.pendingFocusId = null;
return (!isCurrentSlot()) ? (() => {
      this.setSnapshot({ error: '窗口布局已改变，请重新选择窗口' });
      return;
    })() : (() => {
((!instantUniformSwitch) ? (() => {
      writeRememberedStreamTarget(this.hostStorageKey, target);
      this.setSnapshot({ activeTarget: target, selectedTargets: [target], error: '' });
      this.recordHistory('mode', `切换至 ${target.videoTarget.ownerName || target.videoTarget.title}`);
    })() : undefined);
})();
})();
})();
}
  focusStreamTarget(targetId: string, pid: number, windowId: number) {
const { streamId } = this.snapshot;
return (!streamId || pid <= 0 || windowId <= 0 || this.pendingFocusId) ? (() => { return; })() : (() => {
const now = Date.now();
const last = MacRemoteWindowClient.lastFocusedHostScope;
return (last
      && last.streamId === streamId
      && last.targetId === targetId
      && (now - last.atMs) < 350) ? (() => {
      return;
    })() : (() => {
MacRemoteWindowClient.lastFocusedHostScope = { streamId, targetId, atMs: now };
const matchedTarget =
      this.snapshot.selectedTargets.find((t) => t.streamTargetId === targetId)
      ?? this.snapshot.targets.find((t) => t.streamTargetId === targetId)
      ?? null;
((matchedTarget && this.snapshot.activeTarget?.streamTargetId !== matchedTarget.streamTargetId) ? (() => {
      this.setSnapshot({ activeTarget: matchedTarget });
    })() : undefined);
this.sendFocus(`mac-rw-focus-${now}-${this.inputSeq++}`, streamId, targetId, pid, windowId);
})();
})();
}

  focusCurrentStream() {
const { streamId, activeTarget, phase } = this.snapshot;
return (!streamId || !activeTarget || phase !== 'streaming' || this.pendingFocusId) ? (() => { return; })() : (() => {
const isDesktop = isDesktopDisplayTarget(activeTarget);
const pid = isDesktop ? 0 : activeTarget.videoTarget.pid;
const windowId = isDesktop ? 0 : (Number(activeTarget.videoTarget.windowId) || 0);
const now = Date.now();
const last = MacRemoteWindowClient.lastFocusedHostScope;
return (last
      && last.streamId === streamId
      && last.targetId === activeTarget.streamTargetId
      && (now - last.atMs) < 350) ? (() => {
      return;
    })() : (() => {
MacRemoteWindowClient.lastFocusedHostScope = {
      streamId,
      targetId: activeTarget.streamTargetId,
      atMs: now,
    };
this.sendFocus(`mac-rw-focus-${now}-${this.inputSeq++}`, streamId, activeTarget.streamTargetId, pid, windowId);
})();
})();
}
  private sendFocus(requestId: string, streamId: string, targetId: string, pid: number, windowId: number) {
    return this.transport.sendRawJson({
      type: 'remote-window-stream-update-focus',
      payload: {
        requestId,
        streamId,
        targetId,
        targetPid: pid,
        targetWindowId: windowId,
        roiPriority: true,
      },
    });
  }
  /** Requests daemon one-click priority relayout (row-major 10:12, overflow unstaged). */
  requestStageRelayout(): boolean {
    return this.transport.sendRawJson({
      type: 'remote-window-stage-relayout-request',
      payload: {
        requestId: `mac-stage-relayout-${Date.now()}`,
      },
    });
  }

  /** Moves the chosen host application window onto the currently streamed display (and optionally fullscreens it). */
  moveAppToDisplay(target: RemoteWindowStreamTargetManifest, fullscreen: boolean): boolean {
return (!this.snapshot.streamId || !(target.videoTarget.pid > 0)) ? (() => { return false; })() : (() => {
return this.transport.sendRawJson({
      type: 'remote-window-move-app-to-display-request',
      payload: {
        requestId: `mac-move-app-${Date.now()}`,
        streamId: this.snapshot.streamId,
        targetPid: target.videoTarget.pid,
        targetWindowId: Number(target.videoTarget.windowId),
        fullscreen,
      },
    });
})();
}

  /** Syncs selected font-scale tier, optional pixel dims & global atlas bandwidth strategy to daemon (single owner). */
  requestStageFontScale(
    tier: RemoteWindowStageFontTierId,
    tiers?: RemoteWindowStageFontTierConfig,
    atlasPrimarySecondaryScaling?: boolean,
    atlasBandwidthStrategy?: AtlasBandwidthStrategy,
  ): boolean {
    writeSelectedStageFontTier(tier);
    const normalized = tiers ? writeStageFontTierConfig(tiers) : readStageFontTierConfig();
    const strategy = atlasBandwidthStrategy !== undefined
      ? writeAtlasBandwidthStrategy(atlasBandwidthStrategy)
      : typeof atlasPrimarySecondaryScaling === 'boolean'
        ? writeAtlasBandwidthStrategy(atlasPrimarySecondaryScaling ? 'primary-quarter' : 'uniform-native')
        : readAtlasBandwidthStrategy();
    const scaling = typeof atlasPrimarySecondaryScaling === 'boolean' && atlasBandwidthStrategy === undefined
      ? (writeAtlasPrimarySecondaryScaling(atlasPrimarySecondaryScaling), atlasPrimarySecondaryScaling)
      : resolveAtlasBandwidthStrategySpec(strategy).primarySecondaryScaling;
    return this.transport.sendRawJson({
      type: 'remote-window-stage-font-scale-request',
      payload: {
        requestId: `mac-stage-font-${Date.now()}`,
        tier,
        tiers: normalized,
        atlasPrimarySecondaryScaling: scaling,
        atlasBandwidthStrategy: strategy,
      },
    });
  }
  sendInput(
    event: RemoteWindowInputEventPayload['event'],
    lane: 'reliable' | 'continuous' = 'reliable',
  ) {
const { streamId, activeTarget, atlasExpanding } = this.snapshot;
return (!streamId || !activeTarget || atlasExpanding || this.pendingFocusId) ? (() => {
      return;
    })() : (() => {
((lane === 'reliable') ? (() => {
      this.statsTracker.recordInput(Date.now());
    })() : undefined);
this.inputPacketLane.enqueue(event, lane);
})();
}
  setBrowserUserAgent(
    target: RemoteWindowStreamTargetManifest,
    userAgent: RemoteWindowBrowserUserAgent,
  ): boolean {
    return dispatchBrowserUserAgentOp({
      transport: this.transport,
      target,
      userAgent,
      requestId: `mac-rw-ua-${Date.now()}-${this.inputSeq++}`,
    });
  }
  sendKeyTap(
    key: string,
    modifiers?: { metaKey?: boolean; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; code?: string },
  ) {
    const [downEvent, upEvent] = buildKeyTapEvents(key, modifiers);
    this.sendInput(downEvent, 'reliable');
    this.sendInput(upEvent, 'reliable');
  }
  stopStream(confirmCleanup = true, preserveFrozen = false) {
this.stopGamepadPolling(true);
this.startRequestId = null;
this.inputPacketLane.clear();
this.pendingFocusId = null;
this.focusRpc.rejectAll('串流已停止');
((confirmCleanup) ? (() => {
      this.userStopped = true;
      this.dispatchRouteEvent({ type: 'USER_STOP' });
    })() : undefined);
this.clearWatchdogTimers();
return (confirmCleanup && this.stopRequest) ? (() => { return; })() : (() => {
((this.stopRequest) ? (() => {
      clearTimeout(this.stopRequest.timer);
      this.stopRequest = null;
    })() : undefined);
this.clearRecoveryTimers();
this.statsTracker.reset();
this.telemetryState = createClientLinkTelemetryState();
this.lastLoggedPathKey = null;
const { streamId, activeTarget } = this.snapshot;
this.closePeerTransport();
for (let __policyOnce4 = (streamId && activeTarget) ? 1 : 0; __policyOnce4-- > 0;) {
      const requestId = `mac-rw-stop-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      ((confirmCleanup) ? (() => {
        this.setSnapshot({ phase: 'stopping', mediaStream: null, error: '' });
        const timer = setTimeout(() => {
          this.stopRequest = null;
          this.setSnapshot({ phase: 'cleanup-pending', error: '远端尚未确认释放串流资源。' });
        }, DEFAULT_MAC_RW_SILENT_RECOVERY_POLICY.stopCleanupTimeoutMs);
        this.stopRequest = { requestId, timer };
      })() : undefined);
      const sent = this.transport.sendRawJson({
        type: 'remote-window-stream-stop-request',
        payload: {
          requestId,
          streamId,
          targetId: activeTarget!.streamTargetId,
        },
      });
      for (let __policyOnce6 = (confirmCleanup) ? 1 : 0; __policyOnce6-- > 0;) {
        ((!sent && this.stopRequest) ? (() => {
          clearTimeout(this.stopRequest.timer);
          this.stopRequest = null;
          this.setSnapshot({ phase: 'cleanup-pending', error: '停止请求发送失败，请重试。' });
        })() : undefined);
        return;
      }
    }
((!preserveFrozen) ? (() => {
      this.setSnapshot({
        phase: this.snapshot.targets.length > 0 ? 'idle' : this.snapshot.phase,
        streamId: null,
        mediaStream: null,
        encoderConflict: null,
      });
    })() : undefined);
})();
}
  dispose() {
    this.inputPacketLane.dispose();
    this.audioBinaryHandler = null;
    this.unsubscribeConnection?.();
    this.unsubscribeConnection = null;
    this.stopStream(false);
    this.unsubscribeTransport?.();
    this.unsubscribeTransport = null;
    this.listeners.clear();
  }
  private readonly serverDispatchTable: readonly FrameDispatchRow<{ type: string; payload?: Record<string, unknown> }, undefined, void | Promise<void>>[] = [
    {
      on: 'remote-window-stage-layout-state',
      handle: (typed) => {
        const stage = typed.payload?.stage as {
          activeTier?: string;
          tiers?: Partial<RemoteWindowStageFontTierConfig>;
          atlasPrimarySecondaryScaling?: boolean;
          atlasBandwidthStrategy?: string;
        } | undefined;
        ((stage?.activeTier) ? (() => {
          writeSelectedStageFontTier(normalizeStageFontTierId(stage.activeTier));
        })() : undefined);
        ((stage?.tiers) ? (() => { writeStageFontTierConfig(normalizeStageFontTierConfig(stage.tiers)); })() : undefined);
        ((stage?.atlasBandwidthStrategy) ? (() => {
          writeAtlasBandwidthStrategy(normalizeAtlasBandwidthStrategy(stage.atlasBandwidthStrategy));
        })() : (() => { ((typeof stage?.atlasPrimarySecondaryScaling === 'boolean') ? (() => {
          writeAtlasPrimarySecondaryScaling(stage.atlasPrimarySecondaryScaling);
        })() : undefined); })());
        const liveControl = normalizeHostStreamControlDescriptor(typed.payload?.streamControl);
        ((liveControl) ? (() => {
          this.setHostStreamControl(liveControl);
        })() : undefined);
      },
    },
    {
      on: 'remote-window-stream-switched',
      handle: ({ payload }) => {
return (!payload || typeof payload.requestId !== 'string') ? (() => { return; })() : (() => {
this.focusRpc.settleIf('focus', payload.requestId,
          meta => meta.sessionId === payload.streamId && meta.targetId === payload.targetId
            && meta.pid === payload.targetPid && meta.windowId === payload.targetWindowId,
          () => payload.switched === true ? { ok: true, value: undefined }
            : { ok: false, error: new Error('主机未切换到所选窗口：' + payload.reason) });
})();
},
    },
    {
      on: 'remote-window-stream-switch-target-reply',
      handle: (typed) => {
        const reqId = typeof typed.payload?.requestId === 'string' ? typed.payload.requestId : '';
        const pending = this.pendingHotSwitch;
        ((pending && (!reqId || pending.requestId === reqId)) ? (() => {
          this.pendingHotSwitch = null;
          ((typed.payload?.switched !== true) ? (() => {
            this.startStream(pending.target, pending.surfaceSize, { takeover: true });
          })() : undefined);
        })() : undefined);
      },
    },
    {
      on: 'remote-window-targets-response',
      handle: (typed) => {
const targets = (typed.payload?.targets as RemoteWindowStreamTargetManifest[] | undefined) ?? [];
const activeGroups = Array.isArray(typed.payload?.activeGroups) ? typed.payload.activeGroups : [];
const { activeTarget, streamId, phase } = this.snapshot;
const explicitlyStopped = phase === 'stopped';
((targets.length > 0 && this.snapshot.hostUnlock) ? (() => {
          this.setSnapshot({ hostUnlock: null });
        })() : undefined);
const seenDisplayKeys = new Set<string>();
for (const t of targets) {
          ((isDesktopDisplayTarget(t)
            && t.videoTarget.appBundleId !== 'com.zterm.virtual-display'
            && !t.videoTarget.windowId?.startsWith('display:virtual:')) ? (() => {
            seenDisplayKeys.add(t.videoTarget.windowId || t.streamTargetId);
          })() : undefined);
        }
const resolveCatalogGroupTargets = (
          group: RemoteWindowActiveEncoderGroup,
        ): RemoteWindowStreamTargetManifest[] => {
          const matched: RemoteWindowStreamTargetManifest[] = [];
          const reserved = new Set<string>();
          for (const member of group.members.slice(0, HOST_MAX_ATLAS_SLOTS)) {
            const exact = targets.find((t) =>
              t.videoTarget.kind === 'app-window'
              && t.videoTarget.pid > 0
              && !reserved.has(t.streamTargetId)
              && (
                t.streamTargetId === member.targetId
                || (member.pid > 0 && t.videoTarget.pid === member.pid && t.videoTarget.windowId === member.windowId)
              ),
            ) ?? (member.title
              ? resolveCanonicalAppTarget({
                  saved: { appName: member.title, title: member.title },
                  targets: targets.filter((t) => t.videoTarget.kind === 'app-window' && t.videoTarget.pid > 0),
                  reserved,
                })
              : null);
            ((exact) ? (() => {
              reserved.add(exact.streamTargetId);
              matched.push(exact);
            })() : undefined);
          }
          return matched;
        };
const preferredSelected: RemoteWindowStreamTargetManifest[] = [];
((!streamId && this.preferredSelectedApps.length >= 2) ? (() => {
          const reserved = new Set<string>();
          for (const appQuery of this.preferredSelectedApps) {
            const matched = resolveCanonicalAppTarget({ saved: appQuery, targets, reserved });
            ((matched) ? (() => {
              reserved.add(matched.streamTargetId);
              preferredSelected.push(matched);
            })() : undefined);
          }
        })() : (() => { ((!streamId && this.preferredSelectedTargetIds.length >= 2) ? (() => {
          for (const id of this.preferredSelectedTargetIds) {
            const found = targets.find((t) => t.streamTargetId === id);
            ((found && found.videoTarget.kind === 'app-window' && found.videoTarget.pid > 0) ? (() => {
              preferredSelected.push(found);
            })() : undefined);
          }
        })() : undefined); })());
const expectedSavedGroupCount = Math.max(this.preferredSelectedApps.length, this.preferredSelectedTargetIds.length);
const savedGroupIds = new Set(preferredSelected.map((t) => t.streamTargetId));
const liveServerGroupCandidates = (!streamId
          ? activeGroups.filter((g) => g.kind === 'app-group' && !g.suggested && g.members.length >= 2)
          : []).map((group) => ({ group, targets: resolveCatalogGroupTargets(group) }));
const liveServerGroupMatchRules: readonly {
          readonly savedExact: boolean | undefined;
          readonly hasPreferredTarget: boolean | undefined;
          readonly includesPreferredTarget: boolean | undefined;
          readonly match: boolean;
        }[] = [
          { savedExact: true, hasPreferredTarget: undefined, includesPreferredTarget: undefined, match: true },
          { savedExact: false, hasPreferredTarget: true, includesPreferredTarget: true, match: true },
          { savedExact: false, hasPreferredTarget: true, includesPreferredTarget: false, match: false },
          { savedExact: false, hasPreferredTarget: false, includesPreferredTarget: undefined, match: true },
        ];
const preferredAppTargetMatch = this.preferredApp
          ? resolveCanonicalAppTarget({ saved: this.preferredApp, targets })
          : null;
const preferredIdentityId = this.preferredTargetId ?? preferredAppTargetMatch?.streamTargetId;
const liveServerGroupEntry = liveServerGroupCandidates.find(({ targets: memberTargets }) => {
          const memberIds = memberTargets.map((t) => t.streamTargetId);
          const savedExact = expectedSavedGroupCount >= 2
            && preferredSelected.length === expectedSavedGroupCount
            && memberIds.length === savedGroupIds.size
            && memberIds.every((id) => savedGroupIds.has(id));
          const hasPreferredTarget = Boolean(preferredIdentityId);
          const includesPreferredTarget = Boolean(preferredIdentityId && memberIds.includes(preferredIdentityId));
          return decideWorkspaceExact(liveServerGroupMatchRules, {
            savedExact,
            hasPreferredTarget,
            includesPreferredTarget,
          }).match && memberIds.length >= 2;
        });
const liveServerGroup = liveServerGroupEntry?.group;
const liveServerGroupTargets = liveServerGroupEntry?.targets ?? [];
const preferredIsVirtualDisplay = isVirtualDisplayTargetId(this.preferredTargetId)
          || this.preferredApp?.appBundleId === VIRTUAL_DISPLAY_BUNDLE_ID;
const preferredIsDisplay = Boolean(
          preferredIsVirtualDisplay
          || isDesktopDisplayTargetId(this.preferredTargetId),
        );
const effectiveCatalogSourceKind = preferredIsDisplay ? 'fullscreen' : this.streamSourceKind;
const sourceBehavior = resolveMacStreamSourceBehavior(effectiveCatalogSourceKind);
const allowGroupRestore = sourceBehavior.allowAutoJoinSharedGroup;
const hasLocalMultiPreference = allowGroupRestore && (this.preferredSelectedApps.length >= 2 || this.preferredSelectedTargetIds.length >= 2);
const hasExplicitSingleTarget = !allowGroupRestore && Boolean(this.preferredTargetId || this.preferredApp);
const initialGroupSourceRules: readonly {
          readonly liveGroupReady: boolean | undefined;
          readonly localMultiReady: boolean | undefined;
          readonly source: 'live-server-group' | 'local-multi' | 'none';
        }[] = [
          { liveGroupReady: true, localMultiReady: undefined, source: 'live-server-group' },
          { liveGroupReady: false, localMultiReady: true, source: 'local-multi' },
          { liveGroupReady: false, localMultiReady: false, source: 'none' },
        ];
const initialGroupSource = decideWorkspaceExact(initialGroupSourceRules, {
          liveGroupReady: allowGroupRestore && !hasExplicitSingleTarget && !hasLocalMultiPreference && liveServerGroupTargets.length >= 2 && (allowGroupRestore || hasLocalMultiPreference),
          localMultiReady: allowGroupRestore && preferredSelected.length >= 2,
        }).source;
const chosenGroupTargets = initialGroupSource === 'live-server-group'
          ? liveServerGroupTargets
          : initialGroupSource === 'local-multi'
            ? preferredSelected
            : [];
const chosenJoinGroupId = initialGroupSource === 'live-server-group'
          ? liveServerGroup?.groupId
          : undefined;
const preferredAppMatch = !streamId && targets.length > 0 && chosenGroupTargets.length < 2 && this.preferredApp
          ? resolveCanonicalAppTarget({
              saved: {
                ...this.preferredApp,
                ...(this.preferredTargetId && !this.preferredApp.targetRef
                  ? { targetRef: this.preferredTargetId }
                  : {}),
              },
              targets,
            })
          : null;
const rawRememberedTarget = sourceBehavior.preferDisplayTarget || sourceBehavior.preferBrowserTarget
          ? null
          : readRememberedStreamTarget(this.hostStorageKey);
const rememberedIsVirtualDisplay = Boolean(
          rawRememberedTarget
          && (
            isVirtualDisplayTargetId(rawRememberedTarget.streamTargetId)
            || rawRememberedTarget.appBundleId === VIRTUAL_DISPLAY_BUNDLE_ID
          ),
        );
const rememberedTarget = rememberedIsVirtualDisplay ? null : rawRememberedTarget;
const displayMatch = !streamId && sourceBehavior.preferDisplayTarget
          ? resolvePreferredDisplayTarget({
              targets,
              preferredTargetId: this.preferredTargetId,
              preferredAppBundleId: this.preferredApp?.appBundleId ?? null,
            })
          : null;
const browserMatch = !streamId && sourceBehavior.preferBrowserTarget
          ? (targets.find((t) => isRemoteWindowBrowserTarget(t) && this.preferredTargetId && t.streamTargetId === this.preferredTargetId)
            ?? targets.find((t) => isRemoteWindowBrowserTarget(t))
            ?? null)
          : null;
const exactPreferredTarget = !streamId && this.preferredTargetId
          ? (targets.find((t) => t.streamTargetId === this.preferredTargetId) ?? null)
          : null;
const focusedGroupMember = chosenGroupTargets.length >= 2 && this.preferredTargetId
          ? chosenGroupTargets.find((t) => t.streamTargetId === this.preferredTargetId)
          : undefined;
const nextTarget = !streamId && targets.length > 0
          ? (sourceBehavior.preferDisplayTarget
              ? displayMatch
              : sourceBehavior.preferBrowserTarget
                ? browserMatch
                : chosenGroupTargets.length >= 2
                  ? (focusedGroupMember ?? chosenGroupTargets[0]!)
                  : !this.autoStartDefaultTarget
                    ? (activeTarget && targets.some((t) => t.streamTargetId === activeTarget.streamTargetId)
                        ? targets.find((t) => t.streamTargetId === activeTarget.streamTargetId) ?? null
                        : (preferredAppMatch ?? exactPreferredTarget ?? null))
                    : resolveStreamTargetSelectionDecision({
                          targets,
                          activeTargetId: activeTarget?.streamTargetId
                            ?? preferredAppMatch?.streamTargetId
                            ?? this.preferredTargetId
                            ?? null,
                          remembered: rememberedTarget,
                          explicitlyStopped,
                          allowDefaultFallback: this.autoStartDefaultTarget,
                          pickDefaultTarget: (items) => resolveDefaultRemoteWindowTarget([...items]),
                        }))
          : null;
const disposition = MAC_RW_TARGETS_CATALOG_CHIPS.run(MAC_RW_TARGETS_CATALOG_TABLE, {
          targetCount: targets.length,
          hasStreamId: Boolean(streamId),
          phase,
          hasResolvedTarget: Boolean(nextTarget),
        });
return (disposition === 'error-empty-catalog') ? (() => {
          this.setSnapshot({
            phase: 'error', targets: [], activeGroups, activeTarget: null,
            error: '未获取到可串流窗口目标（请确认远端屏幕录制权限与媒体服务状态），可点击重试',
          });
          return;
        })() : (disposition === 'refresh-live-stream-targets') ? (() => {
          const listed = targets.find((t) => t.streamTargetId === activeTarget?.streamTargetId);
          this.setSnapshot({ targets, activeGroups, activeTarget: listed ?? activeTarget });
          return;
        })() : (() => {
this.setSnapshot({ phase: disposition === 'keep-stopped-catalog' ? 'stopped' : 'idle', targets, activeGroups, activeTarget: nextTarget });
((disposition === 'auto-start-resolved-target' && nextTarget) ? (() => {
          const isDisplayStart = sourceBehavior.preferDisplayTarget || isDesktopDisplayTarget(nextTarget);
          this.startStream(nextTarget, this.lastSurfaceSize, {
            selectedTargets: !isDisplayStart && chosenGroupTargets.length >= 2 ? chosenGroupTargets : [],
            fullscreenApp: false,
            ...(!isDisplayStart && chosenJoinGroupId ? { joinGroupId: chosenJoinGroupId } : {}),
          });
        })() : undefined);
})();
},
    },
    {
      on: 'remote-window-stream-offer-v2',
      handle: async (typed) => {
const streamId = String(typed.payload?.streamId || '');
const offerRequestId = String(typed.payload?.requestId || '');
const offer = typed.payload?.offer as RTCSessionDescriptionInit | undefined;
const tiledLayout = (typed.payload as { tiledLayout?: RemoteWindowTiledLayout | null })?.tiledLayout ?? null;
const rawOfferAtlasBounds = (typed.payload as { atlasBounds?: { w?: number; h?: number } | null })?.atlasBounds;
const offerAtlasBounds = rawOfferAtlasBounds && Number(rawOfferAtlasBounds.w) > 0 && Number(rawOfferAtlasBounds.h) > 0
          ? { w: Number(rawOfferAtlasBounds.w), h: Number(rawOfferAtlasBounds.h) }
          : null;
return (!streamId || streamId !== this.snapshot.streamId || !offer
          || this.snapshot.phase === 'stopping' || this.snapshot.phase === 'cleanup-pending') ? (() => {
          return;
        })() : (async () => {
this.startRequestId = null;
((this.offerWatchdogTimer !== null) ? (() => {
          clearTimeout(this.offerWatchdogTimer);
          this.offerWatchdogTimer = null;
        })() : undefined);
this.setSnapshot({ tiledLayout, atlasBounds: tiledLayout ? offerAtlasBounds : null });
try {
          ((this.standbyPc) ? (() => {
            try { this.standbyPc.close(); } catch {}
            this.standbyPc = null;
          })() : undefined);
          const makeBeforeBreak = Boolean(this.snapshot.reconnecting && this.snapshot.mediaStream && this.pc);
          ((!makeBeforeBreak) ? (() => {
            this.closePeerTransport();
          })() : undefined);
          const routePolicy = this.effectiveRoutePolicy();
          const iceServers = this.transport.getIceServers?.(routePolicy) ?? [];
          const rtcConfig: RTCConfiguration = {
            ...(iceServers.length > 0 ? { iceServers } : {}),
            ...(routePolicy === 'relay-only' ? { iceTransportPolicy: 'relay' } : {}),
          };
          const pc = new RTCPeerConnection(Object.keys(rtcConfig).length > 0 ? rtcConfig : undefined);
          ((makeBeforeBreak) ? (() => {
            this.standbyPc = pc;
          })() : (() => {
            this.pc = pc;
          })());
          const iceTrickle = createLocalIceTrickleGate({ readIceConnectionState: () => pc.iceConnectionState });
          this.iceTrickle = iceTrickle;
          const peerLifecycle = createReceiverPeerLifecycleMonitor({
            peer: pc,
            graceMs: DEFAULT_MAC_RW_SILENT_RECOVERY_POLICY.disconnectGraceMs,
            onLost: (event) => {
return (this.pc !== pc) ? (() => { return; })() : (() => {
const copy = MAC_PEER_LOST_COPY_TABLE[`${event.cause}:${event.source}` as MacPeerLostKey];
this.recordHistory('disconnected', copy.history);
this.scheduleSilentRecovery(copy.reason);
})();
},
          });
          this.peerLifecycle = peerLifecycle;
          pc.ondatachannel = (ev) => {
            const detachAudio = attachRemoteAudioBinaryChannel(
              ev.channel,
              (frame) => {
                ((readAutoRemoteAudioEnabled()) ? (() => {
                  this.audioBinaryHandler?.(frame);
                })() : undefined);
              },
              () => this.pc === pc && this.audioChannel === ev.channel,
            );
return (detachAudio) ? (() => {
              this.detachAudioChannel?.();
              this.audioChannel = ev.channel;
              this.detachAudioChannel = detachAudio;
              return;
            })() : (() => {
const role = resolveWebRtcDataChannelRole(ev.channel.label);
return (!role) ? (() => { return; })() : (() => {
((role.slot === 'reliableInput') ? (() => { this.inputChannel = ev.channel; })() : undefined);
((role.slot === 'fastInput') ? (() => { this.fastInputChannel = ev.channel; })() : undefined);
((ev.channel.readyState === 'open') ? (() => { this.inputPacketLane.notifyTransportEvent({ type: role.openEventType }); })() : (() => { ev.channel.onopen = () => this.inputPacketLane.notifyTransportEvent({ type: role.openEventType }); })());
ev.channel.onclose = () => this.inputPacketLane.notifyTransportEvent({ type: 'DC_CLOSED' });
})();
})();
};
          pc.onicecandidate = (ev) => {
return (!ev.candidate || this.snapshot.streamId !== streamId) ? (() => { return; })() : (() => {
const candidateStr = ev.candidate.candidate || '';
const policy = this.effectiveRoutePolicy();
return (!shouldAllowIceCandidateForRoutePolicy(candidateStr, policy)) ? (() => { return; })() : (() => {
const prefIp = this.snapshot.preferredLocalIp;
return (prefIp && candidateStr.includes(' typ host ') && !candidateStr.includes(` ${prefIp} `)) ? (() => { return; })() : (() => {
const json = ev.candidate.toJSON();
iceTrickle.submit(candidateStr, () => {
return (this.pc !== pc || this.snapshot.streamId !== streamId) ? (() => { return; })() : (() => {
this.transport.sendRawJson({
                type: 'remote-window-stream-ice-candidate',
                payload: { streamId, purpose: 'focus', candidate: json },
              });
})();
}, { staggered: policy === 'auto', preferredHostIp: this.resolveConnectedHostIp() });
})();
})();
})();
};
          pc.ontrack = (ev) => {
const isActivePeer = this.pc === pc;
const isStandbyPeer = this.standbyPc === pc;
return ((!isActivePeer && !isStandbyPeer) || this.snapshot.streamId !== streamId) ? (() => { return; })() : (() => {
((isStandbyPeer) ? (() => {
              const prevPc = this.pc;
              this.pc = pc;
              this.standbyPc = null;
              ((prevPc && prevPc !== pc) ? (() => {
                try { prevPc.close(); } catch {}
              })() : undefined);
            })() : undefined);
iceTrickle.clear();
this.playout.applyToReceiver(ev.receiver);
const stream = ev.streams[0] ?? new MediaStream([ev.track]);
const pathLabel = this.lastPathLabel || (deriveIceTransportPolicy(this.routeMemory) === 'relay' ? 'Relay TURN' : 'WebRTC Direct');
this.dispatchRouteEvent({ type: 'ICE_CONNECTED', path: { kind: classifyPathKindFromLabel(pathLabel), label: pathLabel } });
((this.retryTimer !== null) ? (() => { clearTimeout(this.retryTimer); this.retryTimer = null; })() : undefined);
this.clearWatchdogTimers();
this.setSnapshot({ phase: 'streaming', reconnecting: false, mediaStream: stream, occupied: false, error: '', encoderConflict: null });
this.startHeartbeatLoop(streamId);
this.startGamepadPolling();
})();
};
          pc.oniceconnectionstatechange = () => {
            ((this.pc === pc) ? (() => { peerLifecycle.observe('ice'); })() : undefined);
          };
          pc.onconnectionstatechange = () => {
            ((this.pc === pc) ? (() => { peerLifecycle.observe('connection'); })() : undefined);
          };
          const answer = await negotiateRemoteWindowReceiverOffer(pc, offer, {
            preferredCodec: this.snapshot.preferredCodec ?? 'auto',
            pendingRemoteIceCandidates: this.pendingRemoteIceCandidates,
          });
          for (let __policyOnce77 = (this.pc !== pc || this.snapshot.streamId !== streamId) ? 1 : 0; __policyOnce77-- > 0;) { return; }
          const answerPayload: RemoteWindowStreamAnswerV2Payload = {
            requestId: offerRequestId || `mac-rw-ans-${Date.now()}`,
            streamId,
            mediaPlanVersion: 2,
            answer: { type: 'answer', sdp: answer.sdp || '' },
          };
          this.transport.sendRawJson({ type: 'remote-window-stream-answer-v2', payload: answerPayload });
        } catch (err) {
          for (let __policyOnce78 = (this.snapshot.streamId !== streamId) ? 1 : 0; __policyOnce78-- > 0;) { return; }
          this.setSnapshot({ phase: 'error', error: err instanceof Error ? err.message : 'WebRTC answer failed' });
        }
})();
},
    },
    {
      on: 'remote-window-stream-ice-candidate',
      handle: async (typed) => {
const streamId = String(typed.payload?.streamId || '');
const candidate = typed.payload?.candidate as RTCIceCandidateInit | undefined;
return (streamId !== this.snapshot.streamId || !candidate) ? (() => { return; })() : (!shouldAllowIceCandidateForRoutePolicy(candidate.candidate || '', this.snapshot.routePolicy)) ? (() => { return; })() : (async () => {
for (const __policyCond79 of [(this.pc?.remoteDescription)]) { for (let __policyOnce79 = __policyCond79 ? 1 : 0; __policyOnce79-- > 0;) { await this.pc!.addIceCandidate(candidate).catch((err) => { console.warn('[MacRemoteWindowClient] addIceCandidate rejected:', err); }); } for (let __policyElse79 = __policyCond79 ? 0 : 1; __policyElse79-- > 0;) { this.pendingRemoteIceCandidates.push(candidate); } }
})();
},
    },
    {
      on: 'remote-window-atlas-expanding',
      handle: (typed) => {
        ((typed.payload?.streamId && String(typed.payload.streamId) === this.snapshot.streamId) ? (() => {
          this.setSnapshot({ atlasExpanding: true });
        })() : undefined);
      },
    },
    {
      on: 'remote-window-atlas-layout',
      handle: (typed) => {
return (!typed.payload?.streamId || String(typed.payload.streamId) !== this.snapshot.streamId) ? (() => { return; })() : (() => {
const nextRev = Number(typed.payload?.layoutRev ?? this.snapshot.atlasLayoutRev);
for (let __policyOnce6 = (nextRev >= this.snapshot.atlasLayoutRev) ? 1 : 0; __policyOnce6-- > 0;) {
          const nextTiledLayout = (typed.payload as { tiledLayout?: RemoteWindowTiledLayout | null } | undefined)?.tiledLayout ?? this.snapshot.tiledLayout;
          const rawAtlasBounds = (typed.payload as { atlasBounds?: { w?: number; h?: number } | null } | undefined)?.atlasBounds;
          const nextAtlasBounds = nextTiledLayout
            ? (rawAtlasBounds && Number(rawAtlasBounds.w) > 0 && Number(rawAtlasBounds.h) > 0
                ? { w: Number(rawAtlasBounds.w), h: Number(rawAtlasBounds.h) }
                : this.snapshot.atlasBounds)
            : null;
          const rawMembers = Array.isArray(typed.payload?.members)
            ? (typed.payload.members as RemoteWindowActiveEncoderGroupMember[])
            : [];
          for (let __policyOnce11 = (rawMembers.length > 0
            && haveGroupMembersChanged(
              this.snapshot.selectedTargets.map((t) => t.streamTargetId),
              rawMembers,
            )) ? 1 : 0; __policyOnce11-- > 0;) {
            const currentIds = this.snapshot.selectedTargets.map((t) => t.streamTargetId);
            const synced = syncSharedGroupMemberSelection({
              currentIds,
              activeId: this.snapshot.activeTarget?.streamTargetId ?? null,
              incomingMemberIds: rawMembers.map((m) => m.targetId),
              mode: 'live-sync',
            });
            for (let __policyOnce81 = (synced.changed) ? 1 : 0; __policyOnce81-- > 0;) {
              const survivingSet = new Set(synced.memberIds);
              const nextSelected = this.snapshot.selectedTargets.filter((t) => survivingSet.has(t.streamTargetId));
              const nextActive = nextSelected.find((t) => t.streamTargetId === synced.nextActiveId)
                ?? nextSelected[0]
                ?? this.snapshot.activeTarget;
              this.setSnapshot({
                tiledLayout: nextTiledLayout,
                atlasBounds: nextAtlasBounds,
                atlasLayoutRev: nextRev,
                atlasExpanding: false,
                selectedTargets: nextSelected,
                activeTarget: nextActive,
              });
              return;
            }
          }
          this.setSnapshot({ tiledLayout: nextTiledLayout, atlasBounds: nextAtlasBounds, atlasLayoutRev: nextRev, atlasExpanding: false });
        }
})();
},
    },
    {
      on: 'remote-window-encoder-priority-result',
      handle: (typed) => {
const p = typed.payload as {
          streamId?: string;
          ok?: boolean;
          primaryNetwork?: string;
          updatedAtMs?: number;
          global?: boolean;
        } | undefined;
return (!p?.ok) ? (() => { return; })() : (() => {
const matchesStream = Boolean(p.streamId && p.streamId === this.snapshot.streamId);
return (!matchesStream) ? (() => { return; })() : (() => {
((p.primaryNetwork === 'lan' || p.primaryNetwork === 'wan') ? (() => {
          const ts = typeof p.updatedAtMs === 'number' && Number.isFinite(p.updatedAtMs) ? p.updatedAtMs : 0;
          this.syncGlobalNetworkPriority(p.primaryNetwork, ts);
        })() : undefined);
})();
})();
},
    },
    {
      on: 'remote-window-stream-status',
      handle: (typed) => {
const streamId = String(typed.payload?.streamId || '');
return (!streamId || streamId !== this.snapshot.streamId) ? (() => { return; })() : (() => {
const statusStage = String((typed.payload as { stage?: string } | undefined)?.stage || '');
return (statusStage === 'network-priority-prompt') ? (() => {
          const p = typed.payload as {
            existingNetworkClass?: string;
            incomingNetworkClass?: string;
            message?: string;
          };
          this.setSnapshot({
            networkPriorityPrompt: {
              streamId,
              existingNetworkClass: p.existingNetworkClass === 'lan' ? 'lan' : 'wan',
              incomingNetworkClass: p.incomingNetworkClass === 'lan' ? 'lan' : 'wan',
              message: String(p.message || '当前目标同时存在局域网与广域网连接，请选择以哪路为主'),
            },
          });
          return;
        })() : (String(typed.payload?.phase || '') !== 'stopped') ? (() => { return; })() : (() => {
const reason = String(typed.payload?.reason || '');
return (reason === 'subsumed_by_group') ? (() => {
          this.userStopped = true;
          this.clearRecoveryTimers();
          this.closePeerTransport();
          this.setSnapshot({
            phase: 'stopped',
            streamId: null,
            mediaStream: null,
            occupied: false,
            error: '',
          });
          this.recordHistory('mode', String(typed.payload?.message || '窗口已并入 App 组合，独立流已自动取消'));
          return;
        })() : (this.snapshot.phase === 'stopping' || this.snapshot.phase === 'cleanup-pending') ? (() => {
const pending = this.stopRequest;
return (!pending || typed.payload?.requestId !== pending.requestId) ? (() => { return; })() : (() => {
clearTimeout(pending.timer);
this.stopRequest = null;
const cleanup = typed.payload?.cleanup as { status?: string; errors?: Array<{ message: string }> } | undefined;
((cleanup?.status === 'released' || cleanup?.status === 'absent') ? (() => {
            this.setSnapshot({ phase: 'stopped', streamId: null, error: '' });
          })() : (() => {
            this.setSnapshot({ phase: 'cleanup-pending', error: cleanup?.errors?.[0]?.message || '远端尚未确认释放串流资源。' });
          })());
return;
})();
})() : (() => {
this.closePeerTransport();
this.scheduleSilentRecovery(String(typed.payload?.message || '') || '远程串流已断开');
})();
})();
})();
},
    },
    {
      on: 'remote-window-unlock-response',
      handle: (typed) => {
const reqId = typeof typed.payload?.requestId === 'string' ? typed.payload.requestId : '';
return (this.pendingUnlockRequestId && reqId && reqId !== this.pendingUnlockRequestId) ? (() => {
          return;
        })() : (() => {
this.pendingUnlockRequestId = null;
const ok = typed.payload?.ok === true;
const unlocked = typed.payload?.unlocked === true;
const hasSavedCredential = Boolean(typed.payload?.hasSavedCredential);
const autoUnlockEnabled = Boolean(typed.payload?.autoUnlockEnabled);
const username = String(typed.payload?.username || this.snapshot.hostUnlock?.username || '');
const message = String(typed.payload?.message || '');
return (ok && unlocked) ? (() => {
          this.setSnapshot({ hostUnlock: null, error: '' });
          this.recordHistory('mode', message || 'Windows 远端解锁成功');
          this.forceReconnectNow(this.lastSurfaceSize);
          return;
        })() : (() => {
this.setSnapshot({
          phase: 'error',
          hostUnlock: {
            required: this.snapshot.hostUnlock?.required ?? true,
            supported: this.snapshot.hostUnlock?.supported ?? true,
            hasSavedCredential,
            autoUnlockEnabled,
            username,
            pending: false,
            feedback: message || '解锁失败，请检查密码',
          },
        });
})();
})();
},
    },
    {
      on: 'remote-window-stream-heartbeat-ack',
      handle: () => {
        this.lastHeartbeatAckAt = Date.now();
        this.clearLivenessProbeTimer();
      },
    },
    {
      on: 'remote-window-launch-result',
      handle: (typed) => {
        ((typed.payload?.status === 'launched') ? (() => {
          this.requestTargets();
        })() : undefined);
      },
    },
    {
      on: 'remote-window-close-result',
      handle: (typed) => {
        ((typed.payload?.status === 'closed') ? (() => {
          this.requestTargets();
        })() : undefined);
      },
    },
    {
      on: 'remote-window-error',
      handle: (typed) => {
const message = String(typed.payload?.message || 'Remote window stream error');
const errCode = typeof typed.payload?.code === 'string' ? typed.payload.code : '';
const errStreamId = typeof typed.payload?.streamId === 'string' ? typed.payload.streamId.trim() : '';
return (errCode === 'WINDOWS_INTERACTIVE_DISPLAY_UNAVAILABLE') ? (() => {
          this.clearRecoveryTimers();
          this.closePeerTransport();
          this.setSnapshot({
            phase: 'error',
            streamId: null,
            mediaStream: null,
            occupied: false,
            error: message,
            hostUnlock: {
              required: true,
              supported: typed.payload?.unlockSupported !== false,
              hasSavedCredential: Boolean(typed.payload?.hasSavedCredential),
              autoUnlockEnabled: Boolean(typed.payload?.autoUnlockEnabled),
              username: String(typed.payload?.username || ''),
              pending: false,
              feedback: '',
            },
          });
          this.recordHistory('error', message);
          return;
        })() : (() => {
const rawGroups = Array.isArray(typed.payload?.activeGroups)
          ? (typed.payload.activeGroups as RemoteWindowActiveEncoderGroup[])
          : [];
return (errCode === 'remote_window_encoder_budget_exceeded'
          || (errCode === 'remote_window_source_unavailable' && rawGroups.length > 0)) ? (() => {
return (errStreamId &&
            this.snapshot.streamId &&
            errStreamId !== this.snapshot.streamId) ? (() => {
            return;
          })() : (() => {
const rawActive = Array.isArray(typed.payload?.activeStreams)
            ? (typed.payload?.activeStreams as RemoteWindowActiveEncoderStreamSummary[])
            : [];
const maxEncoders = Number(typed.payload?.maxEncoders ?? 1) || 1;
const failedStreamId = String(errStreamId || this.snapshot.streamId || '');
this.clearRecoveryTimers();
this.closePeerTransport();
this.setSnapshot({
            phase: 'error',
            streamId: null,
            mediaStream: null,
            occupied: false,
            error: message,
            encoderConflict: {
              failedStreamId,
              maxEncoders,
              activeStreams: rawActive,
              ...(rawGroups.length > 0 ? { activeGroups: rawGroups } : {}),
              message,
            },
          });
this.recordHistory('error', message);
return;
})();
})() : (errCode === 'LAN_WAN_PRIORITY_CONFLICT') ? (() => {
const p = typed.payload as {
            streamId?: string;
            existingNetworkClass?: string;
            incomingNetworkClass?: string;
            targetKind?: string;
            message?: string;
          };
return (p.streamId && this.snapshot.streamId && p.streamId !== this.snapshot.streamId) ? (() => {
            return;
          })() : (() => {
this.clearRecoveryTimers();
this.setSnapshot({
            reconnecting: false,
            networkPriorityPrompt: {
              streamId: String(p.streamId || this.snapshot.streamId || ''),
              existingNetworkClass: p.existingNetworkClass === 'lan' ? 'lan' : 'wan',
              incomingNetworkClass: p.incomingNetworkClass === 'lan' ? 'lan' : 'wan',
              targetKind: p.targetKind,
              message: String(p.message || '当前这一路目标同时存在局域网与广域网连接，请选择本路以哪方为主（仅影响当前路）'),
            },
          });
this.recordHistory('mode', message);
return;
})();
})() : (errCode === 'remote_window_codec_fallback_h264') ? (() => {
return (errStreamId &&
            this.snapshot.streamId &&
            errStreamId !== this.snapshot.streamId) ? (() => {
            return;
          })() : (() => {
this.recordHistory('mode', message);
this.setSnapshot({ preferredCodec: 'h264' });
this.scheduleSilentRecovery(message);
return;
})();
})() : (TERMINAL_HOST_CAPTURE_ERROR_CODES.has(errCode)) ? (() => {
const matchesActiveAttempt =
  (errStreamId && errStreamId === this.snapshot.streamId)
  || (Boolean(this.startRequestId) && typed.payload?.requestId === this.startRequestId);
const displayMessage = HOST_CAPTURE_ERROR_MESSAGES[errCode] ?? message;
return (!matchesActiveAttempt) ? (() => { return; })() : (() => {
this.stopStream(false);
this.setSnapshot({ phase: 'error', activeTarget: null, selectedTargets: [], error: displayMessage });
this.recordHistory('error', displayMessage);
return;
})();
})() : (() => {
const fallbackActions: Record<'log-mode' | 'ignore' | 'log-error' | 'recover' | 'recover-stale-stream', () => void> = {
  'log-mode': () => { this.recordHistory('mode', message); },
  ignore: () => {},
  'log-error': () => { this.recordHistory('error', message); },
  recover: () => {
    this.recordHistory('error', message);
    this.scheduleSilentRecovery(message);
  },
  'recover-stale-stream': () => {
    this.recordHistory('mode', `远端视频流已失效 (${errCode})，自动重建连接`);
    this.closePeerTransport();
    this.scheduleSilentRecovery(message);
  },
};
const fallbackAction: keyof typeof fallbackActions = (errCode === 'stream_not_found' || errCode === 'stream_closed') && this.snapshot.phase === 'streaming'
  ? 'recover-stale-stream'
  : NON_FATAL_REMOTE_WINDOW_ERROR_CODES.has(errCode)
  ? 'log-mode'
  : errStreamId && this.snapshot.streamId && errStreamId !== this.snapshot.streamId
    ? 'ignore'
    : !errStreamId && this.snapshot.phase === 'streaming' && Boolean(this.snapshot.streamId)
      ? 'log-error'
      : 'recover';
fallbackActions[fallbackAction]();
})();
})();
},
    },
  ];
  private async handleServerMessage(msg: BridgeServerMessage) {
    await evaluateFrameDispatchTable(this.serverDispatchTable, msg as { type: string; payload?: Record<string, unknown> });
  }

  private resolveGroupMemberTargets(
    members: readonly RemoteWindowActiveEncoderGroupMember[],
  ): RemoteWindowStreamTargetManifest[] {
    let neededSynthesis = false;
    const resolved: RemoteWindowStreamTargetManifest[] = [];
    __policyT2: for (const member of members.slice(0, HOST_MAX_ATLAS_SLOTS)) {
      const matched = this.snapshot.targets.find((t) =>
        t.streamTargetId === member.targetId
        || (member.pid > 0 && t.videoTarget.pid === member.pid && t.videoTarget.windowId === member.windowId),
      ) ?? this.snapshot.selectedTargets.find((t) =>
        t.streamTargetId === member.targetId
        || (member.pid > 0 && t.videoTarget.pid === member.pid && t.videoTarget.windowId === member.windowId),
      );
      for (let __policyOnce86 = (matched) ? 1 : 0; __policyOnce86-- > 0;) {
        resolved.push(matched!);
        continue __policyT2;
      }
      neededSynthesis = true;
      resolved.push({
        streamTargetId: member.targetId,
        streamMode: 'interactive',
        workspaceAtlas: true,
        workspaceAtlasSlots: true,
        videoTarget: {
          kind: member.pid > 0 ? 'app-window' : 'iterm2-pane',
          appBundleId: '',
          pid: member.pid,
          windowId: member.windowId,
          title: member.title || member.targetId,
          ownerName: member.title || member.targetId,
          windowBoundsTopLeftPx: { x: 0, y: 0, width: 1280, height: 800 },
        },
        inputTarget: {
          kind: member.pid > 0 ? 'app-window' : 'iterm2-pane',
        },
        focusPolicy: 'bring-to-focus',
        inputRoute: 'os-event',
        capture: {
          source: 'ScreenCaptureKit',
          coordinateSpace: 'macos-top-left-px',
          scale: 1,
          createdAt: new Date().toISOString(),
        },
      });
    }
    ((neededSynthesis) ? (() => {
      this.requestTargets();
    })() : undefined);
    return resolved;
  }

  public acceptSupportedGroupConflict(
    group: RemoteWindowActiveEncoderGroup,
    surfaceSize: { width: number; height: number },
  ) {
this.setSnapshot({ encoderConflict: null });
const joinGroupId = group.suggested ? undefined : group.groupId;
return (group.kind === 'display') ? (() => {
const member = group.members[0];
const display = this.snapshot.targets.find((t) =>
        isDesktopDisplayTarget(t)
        && (
          (member?.targetId && t.streamTargetId === member.targetId)
          || (member?.windowId && t.videoTarget.windowId === member.windowId)
        ),
      ) ?? this.snapshot.targets.find((t) => isDesktopDisplayTarget(t));
return (!display) ? (() => { return; })() : (() => {
this.recordHistory('mode', `切换到主机支持的全屏桌面: ${display.videoTarget.title}`);
this.startStream(display, surfaceSize, {
        selectedTargets: [],
        fullscreenApp: false,
        joinGroupId,
        manualConnect: true,
      });
return;
})();
})() : (() => {
const resolved = this.resolveGroupMemberTargets(group.members);
return (resolved.length === 0) ? (() => { return; })() : (group.kind === 'standalone-app' || resolved.length === 1) ? (() => {
      const single = resolved[0]!;
      this.recordHistory('mode', `切换到主机支持的应用: ${single.videoTarget.ownerName || single.videoTarget.title}`);
      this.startStream(single, surfaceSize, {
        selectedTargets: [single],
        fullscreenApp: false,
        joinGroupId,
        manualConnect: true,
      });
      return;
    })() : (() => {
const primary = resolved.find((t) => t.streamTargetId === this.snapshot.activeTarget?.streamTargetId) ?? resolved[0]!;
const names = resolved.map((t) => t.videoTarget.ownerName || t.videoTarget.title).join(' + ');
this.recordHistory('mode', `切换到主机支持的组合 (${resolved.length}): ${names}`);
this.startStream(primary, surfaceSize, {
      selectedTargets: resolved,
      fullscreenApp: false,
      joinGroupId,
      manualConnect: true,
    });
})();
})();
}

  public resolveEncoderConflictByEvicting(
    evictStreamId: string,
    surfaceSize: { width: number; height: number },
  ) {
const target = this.snapshot.activeTarget;
const selectedTargets = this.snapshot.selectedTargets;
this.setSnapshot({ encoderConflict: null });
return (!target) ? (() => { return; })() : (() => {
this.startStream(target, surfaceSize, {
      takeover: true,
      evictStreamId,
      selectedTargets: selectedTargets.length > 0 ? selectedTargets : undefined,
      manualConnect: true,
    });
})();
}

  public dismissEncoderConflict() {
    this.setSnapshot({ encoderConflict: null });
  }

  public submitRemoteUnlock(params: {
    password?: string;
    remember?: boolean;
    autoUnlock?: boolean;
    clearSaved?: boolean;
  }) {
    const requestId = `mac-rw-unlock-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    this.pendingUnlockRequestId = requestId;
    ((this.snapshot.hostUnlock) ? (() => {
      this.setSnapshot({
        hostUnlock: {
          ...this.snapshot.hostUnlock,
          pending: true,
          feedback: '',
        },
      });
    })() : undefined);
    const ok = this.transport.sendRawJson({
      type: 'remote-window-unlock-request',
      payload: {
        requestId,
        ...params,
      },
    });
    ((!ok) ? (() => {
      this.pendingUnlockRequestId = null;
      ((this.snapshot.hostUnlock) ? (() => {
        this.setSnapshot({
          hostUnlock: {
            ...this.snapshot.hostUnlock,
            pending: false,
            feedback: '终端连接未就绪，无法发送解锁请求',
          },
        });
      })() : undefined);
    })() : undefined);
  }

  public forceReconnectNow(surfaceSize: { width: number; height: number }) {
this.userStopped = false;
this.ensureTransportRecoveryListener();
this.clearRecoveryTimers();
this.routeMemory = createInitialNetworkRouteMemory(this.mapRoutePolicyToFsm(this.snapshot.routePolicy), Date.now());
this.closePeerTransport();
this.recordHistory('mode', '用户手动触发立即重连');
const connStatus = this.transport.getState?.().connection.status;
return (connStatus && connStatus !== 'connected') ? (() => {
      this.resetPendingStreamSnapshot(this.snapshot.activeTarget ? 'connecting' : 'loading-targets');
      this.connectingWatchdogTimer = setTimeout(() => {
        this.connectingWatchdogTimer = null;
        const latest = this.transport.getState?.().connection;
        ((latest && latest.status !== 'connected' && this.snapshot.phase !== 'streaming') ? (() => {
          this.setSnapshot({ phase: 'error', error: latest.error || '主机连接超时，请点击立即重连' });
        })() : undefined);
      }, DEFAULT_MAC_RW_SILENT_RECOVERY_POLICY.forceReconnectWatchdogMs);
      this.transport.reconnect?.();
      return;
    })() : (() => {
((this.snapshot.activeTarget) ? (() => {
      this.startStream(this.snapshot.activeTarget, surfaceSize, { takeover: true, retry: true });
    })() : (() => {
      this.resetPendingStreamSnapshot('loading-targets');
      this.requestTargets();
    })());
})();
}
  private scheduleSilentRecovery(
    reason: string,
    options?: { cause?: 'control-drop' | 'offer-timeout' | 'ice-failed'; forceTransportReconnect?: boolean },
  ) {
return (this.userStopped) ? (() => { return; })() : (() => {
this.startRequestId = null;
this.ensureTransportRecoveryListener();
this.clearWatchdogTimers();
const peerDeadForRecovery = Boolean(
  this.pc
  && (
    this.pc.iceConnectionState === 'disconnected'
    || this.pc.iceConnectionState === 'failed'
    || this.pc.iceConnectionState === 'closed'
  ),
);
((!this.snapshot.mediaStream || peerDeadForRecovery || options?.cause === 'control-drop') ? (() => {
      this.closePeerTransport();
    })() : undefined);
const target = this.snapshot.activeTarget;
const connStatus = this.transport.getState?.().connection.status;
const controlDisconnected = Boolean(connStatus && connStatus !== 'connected');
const plan = this.dispatchRouteEvent(
      controlDisconnected
        ? { type: 'CONTROL_DROP', reason }
        : { type: RECOVERY_CAUSE_EVENT_TYPE_TABLE[options?.cause ?? 'ice-failed'], reason },
    );
const decision = MAC_RW_SILENT_RECOVERY_CHIPS.run(DEFAULT_MAC_RW_SILENT_RECOVERY_POLICY, {
      userStopped: this.userStopped,
      connStatus,
      hasActiveTarget: Boolean(target),
      routeNextState: plan?.nextState ?? null,
      routeRestartStream: Boolean(plan?.restartStream),
      routeRetryDelayMs: plan?.retryDelayMs ?? 0,
      forceTransportReconnect: Boolean(options?.forceTransportReconnect),
      routeReconnectControl: Boolean(plan?.reconnectControlTransport),
      hasReconnectFn: typeof this.transport.reconnect === 'function',
    });
return (decision.action === 'await-control-reconnect') ? (() => {
      this.resetPendingStreamSnapshot(target ? 'connecting' : 'loading-targets');
      ((decision.triggerTransportReconnect) ? (() => { this.transport.reconnect?.(); })() : undefined);
      return;
    })() : (decision.action === 'reconnect-transport-and-retry' || decision.action === 'delayed-stream-retry') ? (() => {
      ((this.retryTimer !== null) ? (() => {
        clearTimeout(this.retryTimer);
        this.retryTimer = null;
      })() : undefined);
      this.resetPendingStreamSnapshot('connecting');
      ((plan) ? (() => { this.recordHistory('mode', plan.reason); })() : undefined);
      ((decision.triggerTransportReconnect) ? (() => { this.transport.reconnect?.(); })() : undefined);
      const requireConnected = decision.action === 'reconnect-transport-and-retry';
      this.retryTimer = setTimeout(() => {
this.retryTimer = null;
return (this.userStopped || !this.snapshot.activeTarget) ? (() => { return; })() : (() => {
for (let __policyOnce13 = (requireConnected) ? 1 : 0; __policyOnce13-- > 0;) {
          for (let __policyOnce97 = (this.snapshot.streamId) ? 1 : 0; __policyOnce97-- > 0;) { return; }
          const latestConn = this.transport.getState?.().connection.status;
          for (let __policyOnce98 = (latestConn && latestConn !== 'connected') ? 1 : 0; __policyOnce98-- > 0;) { return; }
        }
this.startStream(this.snapshot.activeTarget, this.lastSurfaceSize, {
          takeover: true,
          retry: true,
          preserveAutoRouteOverride: true,
        });
})();
}, decision.retryDelayMs) as unknown as number;
      return;
    })() : (() => {
this.setSnapshot({
      phase: 'error',
      streamId: null,
      mediaStream: null,
      occupied: false,
      error: reason ? `已穷尽所有直连与中继路径仍无法恢复：${reason}` : '已穷尽所有路径，请检查网络后重试',
    });
})();
})();
}
}
