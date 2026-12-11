import { readMacNetworkPolicy } from '../server-directory/MacServerDirectory';
import { macDiagnosticsStore } from './MacNetworkDiagnostics';
import {
  buildKeyTapEvents,
  dispatchBrowserUserAgentOp,
  dispatchRemoteInputOp,
} from './remote-operations';
import {
  applyBitrateToResolution,
  applyNetworkRouteEvent,
  applyRemoteWindowStreamEvent,
  applyVideoReceiverPlayoutBuffer,
  classifyPathKindFromLabel,
  createInitialNetworkRouteMemory,
  createInitialRemoteWindowStreamMemory,
  createRemoteWindowAbrState,
  deriveEffectiveRoutePolicy,
  deriveIceTransportPolicy,
  enabledNetworkRouteOperations,
  enabledRemoteWindowStreamOperations,
  isDesktopDisplayTarget,
  isFsmOpEnabled,
  matchRememberedStreamTarget,
  negotiateRemoteWindowReceiverOffer,
  normalizeStageFontTierConfig,
  readRememberedStreamTarget,
  readSelectedStageFontTier,
  readStageFontTierConfig,
  RemoteInputPacketLane,
  type EnabledNetworkRouteOp,
  type EnabledRemoteWindowStreamOp,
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
  writeSelectedStageFontTier,
  writeStageFontTierConfig,
  resolveDefaultRemoteWindowTarget,
  resolveRemoteWindowResolutionDimensions,
  resolveRemoteWindowVideoProfile,
  type RemoteWindowResolutionMode,
  resolveSlowStartBitrateBps,
  stepRemoteWindowAbr,
  type BridgeServerMessage,
  type RemoteWindowAbrState,
  type RemoteWindowBrowserUserAgent,
  type RemoteWindowInputEventPayload,
  type RemoteWindowLossAttribution,
  type RemoteWindowQualityPreset,
  type RemoteWindowStreamAnswerV2Payload,
  type RemoteWindowStreamStartRequestV2Payload,
  type RemoteWindowStreamTargetManifest,
  type RemoteWindowTiledLayout,
} from '@zterm/shared';

const MAC_FULLSCREEN_APPS_STORAGE_KEY = 'zterm:mac-rw-fullscreen-apps:v1';

export function resolveAppFullscreenKey(target: RemoteWindowStreamTargetManifest | null | undefined): string {
  const owner = target?.videoTarget?.ownerName?.trim();
  if (owner) return owner.toLowerCase();
  const title = target?.videoTarget?.title?.trim();
  return title ? title.toLowerCase() : '';
}

function readFullscreenAppNames(): string[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(MAC_FULLSCREEN_APPS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string' && v.length > 0) : [];
  } catch {
    return [];
  }
}

function writeFullscreenAppNames(names: string[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(MAC_FULLSCREEN_APPS_STORAGE_KEY, JSON.stringify(names));
  } catch {
    // ignore storage errors
  }
}

export type MacRemoteWindowRoutePolicy =
  | 'auto'
  | 'webrtc-udp-ipv4'
  | 'webrtc-udp-ipv6'
  | 'direct-only'
  | 'relay-only';

function shouldAllowIceCandidateForRoutePolicy(
  candidateStr: string,
  policy: MacRemoteWindowRoutePolicy,
): boolean {
  const trimmed = candidateStr.trim();
  if (!trimmed) return true;
  const parts = trimmed.split(/\s+/);
  const proto = (parts[2] || '').toLowerCase();
  const ip = parts[4] || '';
  const isIpv6 = ip.includes(':');
  const isRelay = trimmed.includes(' typ relay');
  const isTailscale = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip);

  switch (policy) {
    case 'webrtc-udp-ipv4':
      return proto === 'udp' && !isIpv6 && !isRelay && !isTailscale;
    case 'webrtc-udp-ipv6':
      return proto === 'udp' && isIpv6 && !isRelay;
    case 'direct-only':
      return !isRelay && !isIpv6;
    case 'relay-only':
      return isRelay;
    case 'auto':
    default:
      // Prefer stable IPv4 paths (UDP hole-punch / LAN / Tailscale / IPv4 TURN).
      return !isIpv6;
  }
}
export type MacRemoteWindowFpsOption = 5 | 10 | 15 | 24 | 30 | 60;
export type MacRemoteWindowCodecOption = 'auto' | 'h264' | 'hevc' | 'vp8' | 'vp9';
export type MacRemoteWindowCursorMode = 'both' | 'local-only' | 'remote-only';

const MAC_RW_VIDEO_PREFS_KEY = 'zterm:mac-rw-video-prefs:v2';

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
}

function readPersistedVideoPrefs(): PersistedVideoPrefs {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(MAC_RW_VIDEO_PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as PersistedVideoPrefs;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writePersistedVideoPrefs(prefs: PersistedVideoPrefs): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(MAC_RW_VIDEO_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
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
  diagnosis?: string;
}

export interface MacConnectionHistoryEntry {
  atMs: number;
  kind: 'connected' | 'disconnected' | 'error' | 'mode' | 'congestion';
  detail: string;
}

function classifyIcePathLabel(
  localIp: string | null,
  remoteIp: string | null,
  candidateType: string | null,
  remoteCandidateType: string | null,
): string | null {
  if (candidateType === 'relay' || remoteCandidateType === 'relay') {
    return 'Relay (TURN)';
  }
  const ip = (remoteIp || localIp || '').trim().toLowerCase();
  if (!ip) return candidateType ? candidateType : null;
  if (ip.startsWith('fd7a:115c:a1e0:') || ip.startsWith('fd7a:')) {
    return 'Tailscale IPv6';
  }
  if (/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip)) {
    return 'Tailscale';
  }
  if (
    ip.startsWith('192.168.')
    || ip.startsWith('10.')
    || /^172\.(1[6-9]|2\d|3[01])\./.test(ip)
  ) {
    return 'LAN';
  }
  if (ip.includes(':')) {
    return 'IPv6';
  }
  return 'IPv4';
}

export interface MacRemoteWindowSessionSnapshot {
  phase: 'idle' | 'loading-targets' | 'connecting' | 'streaming' | 'stopping' | 'cleanup-pending' | 'stopped' | 'error';
  targets: RemoteWindowStreamTargetManifest[];
  activeTarget: RemoteWindowStreamTargetManifest | null;
  selectedTargets: RemoteWindowStreamTargetManifest[];
  tiledLayout: RemoteWindowTiledLayout | null;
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
  routePolicy: MacRemoteWindowRoutePolicy;
  routeState: NetworkRouteState;
  enabledRouteOps: readonly EnabledNetworkRouteOp[];
  streamState: RemoteWindowStreamState;
  enabledStreamOps: readonly EnabledRemoteWindowStreamOp[];
  preferredLocalIp: string | null;
  occupied: boolean;
  error: string;
}

export interface MacRemoteWindowTransportPort {
  sendRawJson: (message: unknown) => boolean;
  onServerMessage?: (handler: (msg: BridgeServerMessage) => void) => () => void;
  getState?: () => { connection: { status: string; error?: string } };
  subscribe?: (listener: () => void) => () => void;
  getIceServers?: (routePolicy: MacRemoteWindowRoutePolicy) => RTCIceServer[];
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

export class MacRemoteWindowClient {
  private transport: MacRemoteWindowTransportPort;
  private unsubscribeTransport: (() => void) | null = null;
  private unsubscribeConnection: (() => void) | null = null;
  private stopRequest: { requestId: string; timer: ReturnType<typeof setTimeout> } | null = null;
  private startRequestId: string | null = null;
  private pc: RTCPeerConnection | null = null;
  private inputChannel: RTCDataChannel | null = null;
  private fastInputChannel: RTCDataChannel | null = null;
  private pendingRemoteIceCandidates: RTCIceCandidateInit[] = [];
  private listeners = new Set<(snap: MacRemoteWindowSessionSnapshot) => void>();
  private inputSeq = 1;
  private readonly inputPacketLane = new RemoteInputPacketLane({
    coalesceWindowMs: 8,
    dispatch: ({ event, lane }) => {
      const { streamId, activeTarget } = this.snapshot;
      if (!streamId || !activeTarget) {
        return;
      }
      const now = Date.now();
      dispatchRemoteInputOp({
        transport: this.transport,
        channels: {
          // Dedicated small-packet UDP/SCTP DataChannels directly to zterm-media-rs:
          // continuous moves/scrolls use unordered maxRetransmits=0 (`zterm-input-fast`),
          // discrete clicks/keys use ordered small-packet (`zterm-input`), avoiding TCP WS HOL blocking.
          reliable: this.inputChannel,
          continuous: this.fastInputChannel,
        },
        streamId,
        targetId: activeTarget.streamTargetId,
        event,
        lane,
        sequence: `mac-rw-in-${now}-${this.inputSeq++}`,
        nowMs: now,
      });
    },
  });
  private retryTimer: number | null = null;
  private lastSurfaceSize: { width: number; height: number } = { width: 1920, height: 1080 };
  private prevStatsAtMs = 0;
  private prevBytesRecv = 0;
  private prevBytesSent = 0;
  private prevPacketsLost = 0;
  private prevPacketsRecv = 0;
  private prevFreezeCount = 0;
  private prevPliCount = 0;
  private abrState: RemoteWindowAbrState = createRemoteWindowAbrState();
  private learnedCeilingBps: number | null = readPersistedVideoPrefs().learnedCeilingBps ?? null;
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
  private disconnectGraceTimer: number | null = null;
  private offerWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
  private connectingWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
  private userStopped = false;
  private connectionHistory: MacConnectionHistoryEntry[] = [];
  private lastLoggedPathKey: string | null = null;
  private clientInstanceId = `mac-${Math.random().toString(36).slice(2, 10)}`;
  private snapshot: MacRemoteWindowSessionSnapshot = (() => {
    const saved = readPersistedVideoPrefs();
    return {
      phase: 'idle',
      targets: [],
      activeTarget: null,
      selectedTargets: [],
      tiledLayout: null,
      atlasLayoutRev: 0,
      atlasExpanding: false,
      fullscreenAppNames: readFullscreenAppNames(),
      streamId: null,
      mediaStream: null,
      qualityPreset: saved.qualityPreset ?? 'balanced',
      resolutionMode: saved.resolutionMode ?? 'native',
      maxFrameRateFps: saved.maxFrameRateFps ?? 30,
      maxBitrateBps: saved.maxBitrateBps ?? null,
      keyframeIntervalSec: saved.keyframeIntervalSec ?? null,
      preferredCodec: saved.preferredCodec ?? null,
      cursorMode: saved.cursorMode ?? 'local-only',
      // Always boot in 'auto' so a temporary manual lock (e.g. direct-only on home LAN)
      // never traps the Mac client when moving to another network.
      routePolicy: 'auto',
      routeState: 'IDLE',
      enabledRouteOps: enabledNetworkRouteOperations(createInitialNetworkRouteMemory('auto'), { nowMs: Date.now() }),
      streamState: 'IDLE',
      enabledStreamOps: enabledRemoteWindowStreamOperations(createInitialRemoteWindowStreamMemory(), { nowMs: Date.now(), hasTarget: false }),
      preferredLocalIp: null,
      occupied: false,
      error: '',
    };
  })();

  constructor(
    transport: MacRemoteWindowTransportPort,
    private readonly autoStartDefaultTarget = true,
    private readonly hostStorageKey = 'default',
  ) {
    this.transport = transport;
    macDiagnosticsStore.setLiveTransportSender((message) => this.transport.sendRawJson(message));
    this.unsubscribeTransport = transport.onServerMessage?.((msg) => {
      void this.handleServerMessage(msg);
    }) ?? null;
  }

  private mapRoutePolicyToFsm(policy: MacRemoteWindowRoutePolicy): NetworkRouteUserPolicy {
    if (policy === 'relay-only') return 'relay-only';
    if (policy === 'direct-only' || policy === 'webrtc-udp-ipv4' || policy === 'webrtc-udp-ipv6') {
      return 'direct-only';
    }
    return 'auto';
  }

  private dispatchRouteEvent(event: NetworkRouteEvent): NetworkRouteTransitionPlan | undefined {
    const nowMs = Date.now();
    const report = macDiagnosticsStore.getReport();
    const stunProbe = report.probes.find((p) => p.id === 'webrtc-stun-ipv4');
    const diagnosticsFresh = Boolean(stunProbe && nowMs - stunProbe.testedAt < 60_000);
    const result = applyNetworkRouteEvent(this.routeMemory, event, {
      nowMs,
      diagnosticsProvedDirectDead: Boolean(diagnosticsFresh && stunProbe && !stunProbe.ok),
      relayAvailable: true,
    });
    this.routeMemory = result.memory;
    const nextOps = enabledNetworkRouteOperations(this.routeMemory, {
      nowMs,
      diagnosticsProvedDirectDead: Boolean(diagnosticsFresh && stunProbe && !stunProbe.ok),
      relayAvailable: true,
    });
    this.snapshot = {
      ...this.snapshot,
      routeState: this.routeMemory.state,
      enabledRouteOps: nextOps,
    };
    return result.plan;
  }

  private effectiveRoutePolicy(): MacRemoteWindowRoutePolicy {
    if (this.snapshot.routePolicy !== 'auto') return this.snapshot.routePolicy;
    return deriveEffectiveRoutePolicy(this.routeMemory) === 'relay-only' ? 'relay-only' : 'auto';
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
    if (patch.phase !== undefined) {
      const targetId = merged.activeTarget?.streamTargetId ?? '';
      const streamId = merged.streamId ?? '';
      let nextMem = this.streamMemory;
      if (patch.phase === 'loading-targets') {
        nextMem = applyRemoteWindowStreamEvent(nextMem, { type: 'LOAD_TARGETS' }, { nowMs, hasTarget }).memory;
      } else if (patch.phase === 'connecting' && targetId) {
        const res = applyRemoteWindowStreamEvent(nextMem, { type: 'START_STREAM', targetId, streamId }, { nowMs, hasTarget: true });
        nextMem = res.refusedReason
          ? applyRemoteWindowStreamEvent(nextMem, { type: 'SWITCH_TARGET', targetId, streamId }, { nowMs, hasTarget: true }).memory
          : res.memory;
      } else if (patch.phase === 'streaming') {
        nextMem = applyRemoteWindowStreamEvent(nextMem, { type: 'FIRST_FRAME_RENDERED' }, { nowMs, hasTarget }).memory;
      } else if (patch.phase === 'stopping' || patch.phase === 'cleanup-pending') {
        nextMem = applyRemoteWindowStreamEvent(nextMem, { type: 'STOP_REQUESTED', awaitCleanup: true }, { nowMs, hasTarget }).memory;
      } else if (patch.phase === 'stopped' || patch.phase === 'idle') {
        const confirmed = applyRemoteWindowStreamEvent(nextMem, { type: 'CLEANUP_CONFIRMED' }, { nowMs, hasTarget });
        nextMem = confirmed.refusedReason
          ? createInitialRemoteWindowStreamMemory(nowMs)
          : confirmed.memory;
      } else if (patch.phase === 'error') {
        nextMem = merged.occupied
          ? applyRemoteWindowStreamEvent(nextMem, { type: 'STREAM_OCCUPIED', message: merged.error }, { nowMs, hasTarget }).memory
          : applyRemoteWindowStreamEvent(nextMem, { type: 'STREAM_ERROR', message: merged.error || 'stream error' }, { nowMs, hasTarget }).memory;
      }
      this.streamMemory = nextMem;
    }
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
  ) {
    const dpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
      ? window.devicePixelRatio
      : 2;
    const activeRect = target?.videoTarget.windowBoundsTopLeftPx
      ?? target?.capture?.displayBoundsTopLeftPx
      ?? null;
    const captureResolution = activeRect && activeRect.width > 0 && activeRect.height > 0
      ? {
          // Multiply Retina logical window/display bounds by devicePixelRatio so 4K
          // streams are not starved at 1080p logical-point bitrate (~4 Mbps).
          width: Math.min(3840, Math.round(activeRect.width * dpr)),
          height: Math.min(2160, Math.round(activeRect.height * dpr)),
        }
      : null;
    const base = resolveRemoteWindowVideoProfile(this.snapshot.qualityPreset, surfaceSize, {
      devicePixelRatio: dpr,
      captureResolution,
      maxFrameRateFps: this.snapshot.maxFrameRateFps,
      ...(this.snapshot.maxBitrateBps ? { maxBitrateBps: this.snapshot.maxBitrateBps } : {}),
      ...(this.snapshot.keyframeIntervalSec ? { keyframeIntervalSec: this.snapshot.keyframeIntervalSec } : {}),
      ...(this.snapshot.preferredCodec ? { preferredCodec: this.snapshot.preferredCodec } : {}),
      cursorMode: this.snapshot.cursorMode,
    });
    const lockedSize = resolveRemoteWindowResolutionDimensions(
      { width: base.maxCaptureWidth, height: base.maxCaptureHeight },
      this.snapshot.resolutionMode,
    );
    const resolvedBase = {
      ...base,
      maxCaptureWidth: lockedSize.width,
      maxCaptureHeight: lockedSize.height,
    };
    const policy = readMacNetworkPolicy();
    if (policy === 'weak-net-stable') {
      return {
        ...resolvedBase,
        preference: 'smooth' as const,
        maxBitrateBps: Math.min(resolvedBase.maxBitrateBps, 2_500_000),
        maxFrameRateFps: Math.min(resolvedBase.maxFrameRateFps, 15),
      };
    }
    return resolvedBase;
  }

  private ensureTransportRecoveryListener() {
    if (this.unsubscribeConnection || typeof this.transport.subscribe !== 'function') {
      return;
    }
    let prevStatus = this.transport.getState?.().connection?.status;
    this.unsubscribeConnection = this.transport.subscribe(() => {
      const nextStatus = this.transport.getState?.().connection?.status;
      if (nextStatus === prevStatus) return;
      prevStatus = nextStatus;
      if (nextStatus === 'connected') {
        if (this.userStopped) return;
        // Preserve in-flight routeMemory (e.g. attemptInPhase / FALLBACK_RELAY) across control reconnects
        // so direct ICE failures can actually escalate to FALLBACK_RELAY instead of looping at attempt 1.
        if (this.routeMemory.state === 'IDLE' || this.routeMemory.state === 'FAILED_EXHAUSTED') {
          this.routeMemory = createInitialNetworkRouteMemory(
            this.mapRoutePolicyToFsm(this.snapshot.routePolicy),
            Date.now(),
          );
        }
        const { phase, activeTarget } = this.snapshot;
        if (phase === 'loading-targets' || (phase === 'error' && !activeTarget)) {
          this.requestTargets();
        } else if ((phase === 'error' || (phase === 'connecting' && !this.pc)) && activeTarget) {
          this.startStream(activeTarget, this.lastSurfaceSize, {
            takeover: true,
            preserveAutoRouteOverride: true,
          });
        }
      } else if (nextStatus === 'error') {
        const err = this.transport.getState?.().connection?.error || '主机连接失败';
        if (this.snapshot.phase !== 'streaming' && !this.userStopped) {
          this.setSnapshot({ phase: 'error', error: err });
        }
      }
    });
  }

  startOrWaitForConnection() {
    this.userStopped = false;
    this.ensureTransportRecoveryListener();
    const status = this.transport.getState?.().connection?.status;
    if (!status || status === 'connected') {
      this.requestTargets();
      return;
    }
    if (status === 'error') {
      const err = this.transport.getState?.().connection?.error || '主机连接失败';
      this.setSnapshot({ phase: 'error', error: err });
    } else {
      this.setSnapshot({ phase: 'loading-targets', error: '' });
      if (status === 'disconnected') {
        this.transport.reconnect?.();
        window.setTimeout(() => {
          if (this.snapshot.phase === 'loading-targets' && this.transport.getState?.().connection?.status === 'disconnected') {
            this.setSnapshot({ phase: 'error', error: '主机连接尚未建立，请先连接主机或点击重试' });
          }
        }, 6000);
      }
    }
  }

  requestTargets() {
    const loadingCatalog = !this.snapshot.streamId && this.snapshot.phase !== 'streaming';
    if (loadingCatalog) {
      this.setSnapshot({ phase: 'loading-targets', error: '' });
    }
    const requestId = `mac-rw-targets-${Date.now()}`;
    const ok = this.transport.sendRawJson({
      type: 'remote-window-targets-request',
      payload: { requestId },
    });
    if (!ok && loadingCatalog) {
      this.setSnapshot({ phase: 'error', error: '终端连接未就绪，请先连接主机' });
    }
  }

  refreshTargetsAsync(timeoutMs = 1500): Promise<RemoteWindowStreamTargetManifest[]> {
    const prevTargets = this.snapshot.targets;
    return new Promise((resolve) => {
      let settled = false;
      const done = (targets: RemoteWindowStreamTargetManifest[]) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        unsub();
        resolve(targets);
      };
      const timer = setTimeout(() => done(this.snapshot.targets), timeoutMs);
      const unsub = this.subscribe((snap) => {
        if (snap.targets !== prevTargets) {
          done(snap.targets);
        }
      });
      this.requestTargets();
    });
  }

  startStream(
    target: RemoteWindowStreamTargetManifest,
    surfaceSize: { width: number; height: number },
    options?: {
      takeover?: boolean;
      selectedTargets?: RemoteWindowStreamTargetManifest[];
      fullscreenApp?: boolean;
      preserveAutoRouteOverride?: boolean;
    },
  ) {
    const startOps = enabledRemoteWindowStreamOperations(this.streamMemory, { nowMs: Date.now(), hasTarget: true });
    if (
      !isFsmOpEnabled(startOps, 'startStream')
      && !isFsmOpEnabled(startOps, 'switchTarget')
      && !(options?.takeover && isFsmOpEnabled(startOps, 'takeover'))
    ) {
      return;
    }
    this.userStopped = false;
    writeRememberedStreamTarget(this.hostStorageKey, target);
    if (!options?.preserveAutoRouteOverride) {
      this.routeMemory = createInitialNetworkRouteMemory(
        this.mapRoutePolicyToFsm(this.snapshot.routePolicy),
        Date.now(),
      );
      this.dispatchRouteEvent({
        type: 'USER_START',
        policy: this.mapRoutePolicyToFsm(this.snapshot.routePolicy),
      });
    } else if (this.routeMemory.state === 'IDLE') {
      this.dispatchRouteEvent({
        type: 'USER_START',
        policy: this.mapRoutePolicyToFsm(this.snapshot.routePolicy),
      });
    }
    this.ensureTransportRecoveryListener();
    this.lastSurfaceSize = surfaceSize;
    const prevTarget = this.snapshot.activeTarget;
    const explicitSelected = options?.selectedTargets;
    const effectiveSelected = explicitSelected !== undefined
      ? explicitSelected.filter((t) => t.videoTarget.kind === 'app-window' && t.videoTarget.pid > 0).slice(0, 6)
      : (this.snapshot.selectedTargets.length >= 2 && target.videoTarget.kind === 'app-window'
        ? this.snapshot.selectedTargets
        : []);
    const isAppStream = effectiveSelected.length >= 1
      || (target.videoTarget.kind === 'app-window' && target.videoTarget.pid > 0);
    // Single-app streaming always runs in pane mode (never fullscreen).
    const wantFullscreenApp = false;
    // Unified Stage Atlas: 0ms local crop switch when the target APP is already packed
    // inside the live Stage Atlas tiledLayout (no WebRTC renegotiation, no encoder restart).
    const canLocalAtlasCropSwitch =
      !options?.takeover
      && this.snapshot.phase === 'streaming'
      && Boolean(this.snapshot.streamId)
      && Boolean(this.pc)
      && !isDesktopDisplayTarget(target)
      && effectiveSelected.length <= 1
      && Boolean(this.snapshot.tiledLayout?.slots.some((s) => s.targetId === target.streamTargetId));
    if (canLocalAtlasCropSwitch) {
      this.setSnapshot({
        activeTarget: target,
        selectedTargets: [target],
        error: '',
      });
      this.focusStreamTarget(
        target.streamTargetId,
        target.videoTarget.pid,
        Number(target.videoTarget.windowId) || 0,
      );
      this.recordHistory(
        'mode',
        `Atlas 本地零延迟切换至 ${target.videoTarget.ownerName || target.videoTarget.title}`,
      );
      return;
    }
    // Only hot-switch when transitioning to Fullscreen Desktop; all AppStageMode transitions
    // go through start-v2 so HostStage arranges windows and emits authoritative tiledLayout.
    const canHotSwitch =
      !options?.takeover
      && !isAppStream
      && !wantFullscreenApp
      && this.snapshot.selectedTargets.length === 0
      && this.snapshot.phase === 'streaming'
      && Boolean(this.snapshot.streamId)
      && Boolean(this.pc)
      && Boolean(prevTarget)
      && prevTarget!.streamTargetId !== target.streamTargetId
      && isDesktopDisplayTarget(target)
      && !target.videoTarget.windowId?.startsWith('display:')
      && !prevTarget?.videoTarget.windowId?.startsWith('display:');
    if (canHotSwitch) {
      const switchReqId = `mac-rw-switch-${Date.now()}`;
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
      if (ok) {
        this.pendingHotSwitch = { requestId: switchReqId, target, surfaceSize };
        this.setSnapshot({
          activeTarget: target,
          selectedTargets: isAppTarget ? [target] : [],
          tiledLayout: null,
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
    this.stopStream(false);
    const streamId = `mac-rw-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const requestId = `mac-rw-start-${Date.now()}`;
    this.startRequestId = requestId;
    const baseProfile = this.buildProfile(surfaceSize, target);
    const effectiveRoutePolicy = this.effectiveRoutePolicy();
    // Single-owner bitrate control: pass the full target maxBitrateBps to the host
    // so server-side VideoQoS owns VBR ramp/congestion without client-side 3Mbps
    // slow-start clamping fighting the server every 20 seconds.
    const videoProfile = baseProfile;
    this.abrState = createRemoteWindowAbrState(null, null);
    const nextSelectedTargets = effectiveSelected.length >= 1
      ? effectiveSelected
      : (target.videoTarget.kind === 'app-window' && target.videoTarget.pid > 0 ? [target] : []);
    this.setSnapshot({
      phase: 'connecting',
      activeTarget: target,
      selectedTargets: nextSelectedTargets,
      tiledLayout: null,
      atlasLayoutRev: 0,
      atlasExpanding: false,
      streamId,
      mediaStream: null,
      occupied: false,
      error: '',
    });
    const iceServers = this.transport.getIceServers?.(effectiveRoutePolicy) ?? [];
    const iceTransportPolicy = deriveIceTransportPolicy(this.routeMemory);
    const payload: RemoteWindowStreamStartRequestV2Payload = {
      requestId,
      streamId,
      clientInstanceId: this.clientInstanceId,
      ...(options?.takeover ? { takeover: true } : {}),
      purpose: 'focus',
      mediaPlan: 'single-focus',
      mediaPlanVersion: 2,
      target,
      ...(nextSelectedTargets.length >= 1 ? { selectedTargets: nextSelectedTargets } : {}),
      ...(wantFullscreenApp ? { fullscreenApp: true } : {}),
      ...(iceServers.length > 0 ? { iceServers: iceServers as unknown as Array<Record<string, unknown>> } : {}),
      iceTransportPolicy,
      videoProfile,
    };
    const ok = this.transport.sendRawJson({
      type: 'remote-window-stream-start-v2-request',
      payload,
    });
    if (!ok) {
      this.startRequestId = null;
      this.setSnapshot({ phase: 'error', error: '无法发送串流请求：连接已断开' });
      return;
    }
    const offerTimeoutMs = iceTransportPolicy === 'relay' ? 5_000 : 4_000;
    const watchdogTimeoutMs = iceTransportPolicy === 'relay' ? 8_000 : 6_000;
    this.offerWatchdogTimer = setTimeout(() => {
      this.offerWatchdogTimer = null;
      if (this.snapshot.streamId === streamId && this.snapshot.phase === 'connecting' && !this.pc) {
        this.recordHistory('disconnected', `未收到远端信令 offer（${Math.round(offerTimeoutMs / 1000)}s），重建控制面并保持直连优先`);
        this.scheduleSilentRecovery('远端信令无响应', { cause: 'offer-timeout', forceTransportReconnect: true });
      }
    }, offerTimeoutMs);
    this.connectingWatchdogTimer = setTimeout(() => {
      this.connectingWatchdogTimer = null;
      if (this.snapshot.streamId === streamId && this.snapshot.phase === 'connecting') {
        this.recordHistory('disconnected', `视频流建立超时（${Math.round(watchdogTimeoutMs / 1000)}s），主动切换下一路径`);
        this.scheduleSilentRecovery('视频流建立超时');
      }
    }, watchdogTimeoutMs);
  }

  selectStreamTargets(
    targets: RemoteWindowStreamTargetManifest[],
    surfaceSize: { width: number; height: number },
  ) {
    const appTargets = targets
      .filter((t) => t.videoTarget.kind === 'app-window' && t.videoTarget.pid > 0)
      .slice(0, 6);
    if (appTargets.length === 0) {
      const desktopTarget = this.snapshot.targets.find(
        (t) => t.videoTarget.pid === 0 || t.videoTarget.windowId === '0',
      ) ?? resolveDefaultRemoteWindowTarget(this.snapshot.targets);
      if (desktopTarget) {
        this.recordHistory('mode', '切换为全屏桌面模式');
        this.startStream(desktopTarget, surfaceSize, { selectedTargets: [], fullscreenApp: false });
      }
      return;
    }
    if (appTargets.length === 1) {
      const app = appTargets[0]!;
      this.recordHistory(
        'mode',
        `切换为单应用面板模式: ${app.videoTarget.ownerName || app.videoTarget.title}`,
      );
      this.startStream(app, surfaceSize, { selectedTargets: [], fullscreenApp: false });
      return;
    }
    const names = appTargets.map((t) => t.videoTarget.ownerName || t.videoTarget.title).join(' + ');
    this.recordHistory('mode', `切换为多应用拼图模式 (${appTargets.length}): ${names}`);
    this.startStream(appTargets[0]!, surfaceSize, { selectedTargets: appTargets, fullscreenApp: false });
  }

  toggleAppFullscreenPreference(
    target: RemoteWindowStreamTargetManifest,
    surfaceSize: { width: number; height: number },
  ) {
    const key = resolveAppFullscreenKey(target);
    if (!key) return;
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
    this.startStream(target, surfaceSize, { selectedTargets: [], fullscreenApp: !exists });
  }

  setQualityPreset(
    preset: RemoteWindowQualityPreset,
    surfaceSize: { width: number; height: number },
  ) {
    this.updateVideoOptions({ qualityPreset: preset }, surfaceSize);
  }

  updateVideoOptions(
    patch: Partial<Pick<MacRemoteWindowSessionSnapshot, 'qualityPreset' | 'resolutionMode' | 'maxFrameRateFps' | 'maxBitrateBps' | 'keyframeIntervalSec' | 'preferredCodec' | 'cursorMode' | 'routePolicy'>>,
    surfaceSize: { width: number; height: number },
  ) {
    const prevProfile = this.buildProfile(surfaceSize);
    const prevRoutePolicy = this.snapshot.routePolicy;
    if ('qualityPreset' in patch || 'resolutionMode' in patch || 'maxBitrateBps' in patch || 'maxFrameRateFps' in patch || 'keyframeIntervalSec' in patch) {
      this.abrState = createRemoteWindowAbrState();
    }
    if ('qualityPreset' in patch && this.pc) {
      for (const receiver of this.pc.getReceivers?.() ?? []) {
        if (receiver.track?.kind === 'video') {
          applyVideoReceiverPlayoutBuffer(receiver, this.snapshot.qualityPreset);
        }
      }
    }
    this.setSnapshot(patch);
    if (patch.routePolicy && patch.routePolicy !== prevRoutePolicy) {
      this.dispatchRouteEvent({
        type: 'USER_SET_POLICY',
        policy: this.mapRoutePolicyToFsm(patch.routePolicy),
      });
      this.learnedCeilingBps = null;
      this.recordHistory('mode', `网络模式切换为 ${patch.routePolicy}`);
    }
    writePersistedVideoPrefs({
      ...readPersistedVideoPrefs(),
      qualityPreset: this.snapshot.qualityPreset,
      resolutionMode: this.snapshot.resolutionMode,
      maxFrameRateFps: this.snapshot.maxFrameRateFps,
      maxBitrateBps: this.snapshot.maxBitrateBps,
      keyframeIntervalSec: this.snapshot.keyframeIntervalSec,
      preferredCodec: this.snapshot.preferredCodec,
      cursorMode: this.snapshot.cursorMode,
      routePolicy: this.snapshot.routePolicy,
    });
    const { streamId, activeTarget } = this.snapshot;
    if (!streamId || !activeTarget) {
      return;
    }
    const nextProfile = this.buildProfile(surfaceSize);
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
    const profileChanged = prevProfile.preferredCodec !== nextProfile.preferredCodec;
    if (profileChanged) {
      this.startStream(activeTarget, surfaceSize);
    }
  }

  setPreferredLocalIp(ip: string | null, surfaceSize: { width: number; height: number }) {
    const normalized = ip?.trim() || null;
    if (this.snapshot.preferredLocalIp === normalized) return;
    this.setSnapshot({ preferredLocalIp: normalized });
    if (this.snapshot.activeTarget && this.snapshot.streamId) {
      this.startStream(this.snapshot.activeTarget, surfaceSize);
    }
  }

  async getNetworkStats(): Promise<MacRemoteWindowNetStats | null> {
    const pc = this.pc;
    if (!pc || typeof pc.getStats !== 'function') return null;
    try {
      const stats = await pc.getStats();
      const nowMs = Date.now();
      let bytesRecv = 0;
      let bytesSent = 0;
      let packetsLost = 0;
      let packetsRecv = 0;
      let freezeCount = 0;
      let pliCount = 0;
      let fps: number | null = null;
      let width: number | null = null;
      let height: number | null = null;
      let rttMs: number | null = null;
      let selectedCandidatePairId: string | null = null;
      const candidatePairs = new Map<string, {
        selected?: boolean;
        nominated?: boolean;
        state?: string;
        currentRoundTripTime?: number;
        bytesSent?: number;
        localCandidateId?: string;
        remoteCandidateId?: string;
      }>();
      const candidates = new Map<string, { address?: string; ip?: string; candidateType?: string }>();

      stats.forEach((report) => {
        if (report.type === 'inbound-rtp' && report.kind === 'video') {
          bytesRecv += Number(report.bytesReceived ?? 0);
          packetsLost += Number(report.packetsLost ?? 0);
          packetsRecv += Number(report.packetsReceived ?? 0);
          freezeCount += Number((report as { freezeCount?: number }).freezeCount ?? 0);
          pliCount += Number((report as { pliCount?: number }).pliCount ?? 0);
          if (typeof report.framesPerSecond === 'number') fps = Math.round(report.framesPerSecond);
          if (typeof report.frameWidth === 'number') width = report.frameWidth;
          if (typeof report.frameHeight === 'number') height = report.frameHeight;
        } else if (report.type === 'outbound-rtp') {
          bytesSent += Number(report.bytesSent ?? 0);
        } else if (report.type === 'transport' && typeof report.selectedCandidatePairId === 'string') {
          selectedCandidatePairId = report.selectedCandidatePairId;
        } else if (report.type === 'candidate-pair') {
          candidatePairs.set(report.id, {
            selected: Boolean(report.selected),
            nominated: Boolean(report.nominated),
            state: typeof report.state === 'string' ? report.state : undefined,
            currentRoundTripTime: typeof report.currentRoundTripTime === 'number' ? report.currentRoundTripTime : undefined,
            bytesSent: typeof report.bytesSent === 'number' ? report.bytesSent : undefined,
            localCandidateId: report.localCandidateId ? String(report.localCandidateId) : undefined,
            remoteCandidateId: report.remoteCandidateId ? String(report.remoteCandidateId) : undefined,
          });
        } else if (report.type === 'local-candidate' || report.type === 'remote-candidate') {
          candidates.set(report.id, {
            address: report.address,
            ip: report.ip,
            candidateType: report.candidateType,
          });
        }
      });

      let activePair = selectedCandidatePairId ? candidatePairs.get(selectedCandidatePairId) : undefined;
      if (!activePair) {
        const allPairs = Array.from(candidatePairs.values());
        activePair = allPairs.find((p) => p.nominated && p.state === 'succeeded')
          ?? allPairs.find((p) => p.selected)
          ?? allPairs.find((p) => p.state === 'succeeded');
      }
      if (activePair) {
        if (typeof activePair.currentRoundTripTime === 'number') {
          rttMs = Math.round(activePair.currentRoundTripTime * 1000);
        }
        if (activePair.bytesSent && bytesSent === 0) {
          bytesSent = activePair.bytesSent;
        }
      }
      const localCandidateId = activePair?.localCandidateId ?? null;
      const remoteCandidateId = activePair?.remoteCandidateId ?? null;

      const dtSec = this.prevStatsAtMs > 0 ? Math.max(0.2, (nowMs - this.prevStatsAtMs) / 1000) : 1;
      const downlinkBps = this.prevStatsAtMs > 0 ? Math.max(0, Math.round(((bytesRecv - this.prevBytesRecv) * 8) / dtSec)) : 0;
      const uplinkBps = this.prevStatsAtMs > 0 ? Math.max(0, Math.round(((bytesSent - this.prevBytesSent) * 8) / dtSec)) : 0;
      const deltaLost = this.prevStatsAtMs > 0 ? Math.max(0, packetsLost - this.prevPacketsLost) : 0;
      const deltaRecv = this.prevStatsAtMs > 0 ? Math.max(0, packetsRecv - this.prevPacketsRecv) : 0;
      const freezeDelta = this.prevStatsAtMs > 0 ? Math.max(0, freezeCount - this.prevFreezeCount) : 0;
      const pliDelta = this.prevStatsAtMs > 0 ? Math.max(0, pliCount - this.prevPliCount) : 0;
      const packetLossPct = deltaLost + deltaRecv > 0 ? Number(((deltaLost * 100) / (deltaLost + deltaRecv)).toFixed(2)) : 0;

      this.prevStatsAtMs = nowMs;
      this.prevBytesRecv = bytesRecv;
      this.prevBytesSent = bytesSent;
      this.prevPacketsLost = packetsLost;
      this.prevPacketsRecv = packetsRecv;
      this.prevFreezeCount = freezeCount;
      this.prevPliCount = pliCount;

      const localCand = localCandidateId ? candidates.get(localCandidateId) : undefined;
      const remoteCand = remoteCandidateId ? candidates.get(remoteCandidateId) : undefined;
      const localIp = localCand?.address ?? localCand?.ip ?? null;
      const remoteIp = remoteCand?.address ?? remoteCand?.ip ?? null;
      const candidateType = localCand?.candidateType ?? null;
      const pathLabel = classifyIcePathLabel(
        localIp,
        remoteIp,
        candidateType,
        remoteCand?.candidateType ?? null,
      );
      const pathKey = `${pathLabel ?? '-'}:${localIp ?? '-'}:${remoteIp ?? '-'}`;
      if (this.lastLoggedPathKey !== pathKey && (localIp || remoteIp)) {
        this.lastLoggedPathKey = pathKey;
        this.recordHistory('connected', `通道确认: ${pathLabel ?? 'Direct'} (${localIp ?? '?'} → ${remoteIp ?? '?'})`);
      }

      this.lastPathLabel = pathLabel;
      this.maybeAdaptBitrateForNetwork(packetLossPct, rttMs, freezeDelta, pliDelta, downlinkBps);

      const snapshotStats = {
        downlinkBps,
        uplinkBps,
        packetLossPct,
        rttMs,
        fps,
        width,
        height,
        localIp,
        remoteIp,
        candidateType,
        pathLabel,
        adaptedBitrateBps: this.abrState.adaptedBitrateBps,
        estimatedCeilingBps: this.abrState.estimatedCeilingBps,
        measuredCleanBitrateBps: this.abrState.measuredCleanBitrateBps,
        lossAttribution: this.abrState.lastLossAttribution,
        diagnosis: this.abrState.lastDiagnosis,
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
  }

  private maybeAdaptBitrateForNetwork(
    packetLossPct: number,
    rttMs: number | null,
    freezeDelta = 0,
    pliDelta = 0,
    receivedBitrateBps: number | null = null,
  ) {
    const { streamId, activeTarget, qualityPreset, maxBitrateBps } = this.snapshot;
    if (!streamId || !activeTarget || this.snapshot.phase !== 'streaming') {
      return;
    }
    const baseProfile = this.buildProfile(this.lastSurfaceSize);
    const result = stepRemoteWindowAbr(this.abrState, {
      packetLossPct,
      rttMs,
      targetBitrateBps: baseProfile.maxBitrateBps,
      targetFps: baseProfile.maxFrameRateFps,
      baseGopSec: baseProfile.keyframeIntervalSec ?? 4,
      userLockedGop: this.snapshot.keyframeIntervalSec !== null,
      receivedBitrateBps,
      freezeDelta,
      pliDelta,
    });
    this.abrState = result.state;
    const isRelayPath = deriveIceTransportPolicy(this.routeMemory) === 'relay'
      || Boolean(this.lastPathLabel?.toLowerCase().includes('relay'));
    if (result.state.estimatedCeilingBps !== null && !isRelayPath) {
      this.learnedCeilingBps = result.state.estimatedCeilingBps;
      writePersistedVideoPrefs({
        ...readPersistedVideoPrefs(),
        learnedCeilingBps: result.state.estimatedCeilingBps,
      });
    }

    // Thin FSM executor: feed live telemetry into the shared pure network-route-fsm.
    const routePlan = this.dispatchRouteEvent({
      type: 'TELEMETRY_SAMPLE',
      rttMs,
      lossPct: packetLossPct,
      bandwidthBps: receivedBitrateBps ?? result.nextBitrateBps,
      routeDegraded: result.lossAttribution === 'route-degraded',
    });
    if (routePlan?.restartStream) {
      this.recordHistory('mode', routePlan.reason);
      this.startStream(activeTarget, this.lastSurfaceSize, {
        takeover: true,
        preserveAutoRouteOverride: true,
      });
      return;
    }
    // Single-owner bitrate control: server VideoQoS owns real-time VBR ramp/cut from
    // RTCP Receiver Reports. Client-side telemetry only records diagnostics & auto-route
    // recommendations and never sends conflicting quality-request clamps.
    void qualityPreset;
    void maxBitrateBps;
    void baseProfile;
    return;
  }

  focusStreamTarget(targetId: string, pid: number, windowId: number) {
    const { streamId } = this.snapshot;
    if (!streamId || pid <= 0 || windowId <= 0) {
      return;
    }
    this.transport.sendRawJson({
      type: 'remote-window-stream-update-focus',
      payload: {
        requestId: `mac-rw-focus-${Date.now()}`,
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

  /** Syncs selected font-scale tier & optional custom pixel dimensions to daemon (single owner). */
  requestStageFontScale(
    tier: RemoteWindowStageFontTierId,
    tiers?: RemoteWindowStageFontTierConfig,
  ): boolean {
    writeSelectedStageFontTier(tier);
    const normalized = tiers ? writeStageFontTierConfig(tiers) : readStageFontTierConfig();
    return this.transport.sendRawJson({
      type: 'remote-window-stage-font-scale-request',
      payload: {
        requestId: `mac-stage-font-${Date.now()}`,
        tier,
        tiers: normalized,
      },
    });
  }

  sendInput(
    event: RemoteWindowInputEventPayload['event'],
    lane: 'reliable' | 'continuous' = 'reliable',
  ) {
    const { streamId, activeTarget, atlasExpanding } = this.snapshot;
    if (!streamId || !activeTarget || atlasExpanding) {
      return;
    }
    // Dedicated low-latency input packetizer/coalescer decoupled from video RTP/DataChannels:
    // discrete actions dispatch immediately, while continuous moves/scrolls coalesce cleanly.
    this.inputPacketLane.enqueue(event, lane);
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

  pasteTextToRemote(text: string) {
    for (const ch of Array.from(text)) {
      this.sendKeyTap(ch);
    }
  }

  stopStream(confirmCleanup = true) {
    this.startRequestId = null;
    this.inputPacketLane.clear();
    if (confirmCleanup) {
      this.userStopped = true;
      this.dispatchRouteEvent({ type: 'USER_STOP' });
    }
    if (this.offerWatchdogTimer !== null) {
      clearTimeout(this.offerWatchdogTimer);
      this.offerWatchdogTimer = null;
    }
    if (this.connectingWatchdogTimer !== null) {
      clearTimeout(this.connectingWatchdogTimer);
      this.connectingWatchdogTimer = null;
    }
    if (confirmCleanup && this.stopRequest) return;
    if (this.stopRequest) {
      clearTimeout(this.stopRequest.timer);
      this.stopRequest = null;
    }
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.disconnectGraceTimer !== null) {
      clearTimeout(this.disconnectGraceTimer);
      this.disconnectGraceTimer = null;
    }
    this.prevStatsAtMs = 0;
    this.prevBytesRecv = 0;
    this.prevBytesSent = 0;
    this.prevPacketsLost = 0;
    this.prevPacketsRecv = 0;
    this.prevFreezeCount = 0;
    this.prevPliCount = 0;
    this.abrState = createRemoteWindowAbrState();
    this.lastLoggedPathKey = null;
    const { streamId, activeTarget } = this.snapshot;
    this.pendingRemoteIceCandidates = [];
    if (this.inputChannel) {
      try { this.inputChannel.close(); } catch { /* ignore */ }
      this.inputChannel = null;
    }
    if (this.fastInputChannel) {
      try { this.fastInputChannel.close(); } catch { /* ignore */ }
      this.fastInputChannel = null;
    }
    if (this.pc) {
      try { this.pc.close(); } catch { /* ignore */ }
      this.pc = null;
    }
    if (streamId && activeTarget) {
      const requestId = `mac-rw-stop-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      if (confirmCleanup) {
        this.setSnapshot({ phase: 'stopping', mediaStream: null, error: '' });
        const timer = setTimeout(() => {
          this.stopRequest = null;
          this.setSnapshot({ phase: 'cleanup-pending', error: '远端尚未确认释放串流资源。' });
        }, 12000);
        this.stopRequest = { requestId, timer };
      }
      const sent = this.transport.sendRawJson({
        type: 'remote-window-stream-stop-request',
        payload: {
          requestId,
          streamId,
          targetId: activeTarget.streamTargetId,
        },
      });
      if (confirmCleanup) {
        if (!sent && this.stopRequest) {
          clearTimeout(this.stopRequest.timer);
          this.stopRequest = null;
          this.setSnapshot({ phase: 'cleanup-pending', error: '停止请求发送失败，请重试。' });
        }
        return;
      }
    }
    this.setSnapshot({
      phase: this.snapshot.targets.length > 0 ? 'idle' : this.snapshot.phase,
      streamId: null,
      mediaStream: null,
    });
  }

  dispose() {
    this.inputPacketLane.dispose();
    this.unsubscribeConnection?.();
    this.unsubscribeConnection = null;
    this.stopStream(false);
    this.unsubscribeTransport?.();
    this.unsubscribeTransport = null;
    this.listeners.clear();
  }

  private async handleServerMessage(msg: BridgeServerMessage) {
    const typed = msg as { type: string; payload?: Record<string, unknown> };
    if (typed.type === 'remote-window-stage-layout-state') {
      const stage = typed.payload?.stage as {
        activeTier?: string;
        tiers?: Partial<RemoteWindowStageFontTierConfig>;
      } | undefined;
      if (stage?.activeTier === 'xlarge' || stage?.activeTier === 'large' || stage?.activeTier === 'standard') {
        writeSelectedStageFontTier(stage.activeTier);
      }
      if (stage?.tiers) {
        writeStageFontTierConfig(normalizeStageFontTierConfig(stage.tiers));
      }
      return;
    }
    if (typed.type === 'remote-window-stream-switch-target-reply') {
      const reqId = typeof typed.payload?.requestId === 'string' ? typed.payload.requestId : '';
      const switched = typed.payload?.switched === true;
      const pending = this.pendingHotSwitch;
      if (pending && (!reqId || pending.requestId === reqId)) {
        this.pendingHotSwitch = null;
        if (!switched) {
          this.startStream(pending.target, pending.surfaceSize, { takeover: true });
        }
      }
      return;
    }
    if (typed.type === 'remote-window-targets-response') {
      const targets = (typed.payload?.targets as RemoteWindowStreamTargetManifest[] | undefined) ?? [];
      const explicitlyStopped = this.snapshot.phase === 'stopped';
      if (targets.length === 0 && !this.snapshot.streamId && !explicitlyStopped) {
        this.setSnapshot({
          phase: 'error',
          targets: [],
          activeTarget: null,
          error: '未获取到可串流窗口目标（请确认远端屏幕录制权限与媒体服务状态），可点击重试',
        });
        return;
      }
      const { activeTarget, streamId } = this.snapshot;
      const listedTarget = targets.find((target) => target.streamTargetId === activeTarget?.streamTargetId);
      // A catalog refresh cannot change the source of an existing media stream.
      if (streamId) {
        this.setSnapshot({ targets, activeTarget: listedTarget ?? activeTarget });
        return;
      }
      const rememberedTarget = matchRememberedStreamTarget(
        targets,
        readRememberedStreamTarget(this.hostStorageKey),
      );
      const nextTarget = listedTarget
        ?? rememberedTarget
        ?? (this.autoStartDefaultTarget ? resolveDefaultRemoteWindowTarget(targets) : null);
      this.setSnapshot({
        phase: explicitlyStopped ? 'stopped' : 'idle',
        targets,
        activeTarget: nextTarget,
      });
      if (nextTarget && !explicitlyStopped) {
        this.startStream(nextTarget, this.lastSurfaceSize, { selectedTargets: [], fullscreenApp: false });
      }
      return;
    }

    if (typed.type === 'remote-window-stream-offer-v2') {
      const streamId = String(typed.payload?.streamId || '');
      const offerRequestId = String(typed.payload?.requestId || '');
      const offer = typed.payload?.offer as RTCSessionDescriptionInit | undefined;
      const tiledLayout = (typed.payload as { tiledLayout?: RemoteWindowTiledLayout | null })?.tiledLayout ?? null;
      if (!streamId || streamId !== this.snapshot.streamId || !offer
        || this.snapshot.phase === 'stopping' || this.snapshot.phase === 'cleanup-pending') {
        return;
      }
      this.startRequestId = null;
      if (this.offerWatchdogTimer !== null) {
        clearTimeout(this.offerWatchdogTimer);
        this.offerWatchdogTimer = null;
      }
      this.setSnapshot({ tiledLayout });
      try {
        if (this.inputChannel) {
          this.inputChannel.close();
          this.inputChannel = null;
        }
        if (this.fastInputChannel) {
          this.fastInputChannel.close();
          this.fastInputChannel = null;
        }
        if (this.pc) {
          this.pc.close();
        }
        const routePolicy = this.effectiveRoutePolicy();
        const iceServers = this.transport.getIceServers?.(routePolicy) ?? [];
        const rtcConfig: RTCConfiguration = {
          ...(iceServers.length > 0 ? { iceServers } : {}),
          ...(routePolicy === 'relay-only' ? { iceTransportPolicy: 'relay' } : {}),
        };
        const pc = new RTCPeerConnection(
          Object.keys(rtcConfig).length > 0 ? rtcConfig : undefined,
        );
        this.pc = pc;
        pc.ondatachannel = (ev) => {
          if (ev.channel.label === 'zterm-input') {
            this.inputChannel = ev.channel;
            if (ev.channel.readyState === 'open') {
              this.inputPacketLane.notifyTransportEvent({ type: 'RELIABLE_DC_OPENED' });
            } else {
              ev.channel.onopen = () => this.inputPacketLane.notifyTransportEvent({ type: 'RELIABLE_DC_OPENED' });
            }
            ev.channel.onclose = () => this.inputPacketLane.notifyTransportEvent({ type: 'DC_CLOSED' });
          } else if (ev.channel.label === 'zterm-input-fast') {
            this.fastInputChannel = ev.channel;
            if (ev.channel.readyState === 'open') {
              this.inputPacketLane.notifyTransportEvent({ type: 'FAST_DC_OPENED' });
            } else {
              ev.channel.onopen = () => this.inputPacketLane.notifyTransportEvent({ type: 'FAST_DC_OPENED' });
            }
            ev.channel.onclose = () => this.inputPacketLane.notifyTransportEvent({ type: 'DC_CLOSED' });
          }
        };
        pc.onicecandidate = (ev) => {
          if (ev.candidate && this.snapshot.streamId === streamId) {
            if (!shouldAllowIceCandidateForRoutePolicy(ev.candidate.candidate || '', this.effectiveRoutePolicy())) {
              return;
            }
            const prefIp = this.snapshot.preferredLocalIp;
            if (prefIp && ev.candidate.candidate.includes(' typ host ') && !ev.candidate.candidate.includes(` ${prefIp} `)) {
              return;
            }
            this.transport.sendRawJson({
              type: 'remote-window-stream-ice-candidate',
              payload: {
                streamId,
                purpose: 'focus',
                candidate: ev.candidate.toJSON(),
              },
            });
          }
        };
        pc.ontrack = (ev) => {
          applyVideoReceiverPlayoutBuffer(ev.receiver, this.snapshot.qualityPreset);
          const stream = ev.streams[0] ?? new MediaStream([ev.track]);
          const pathLabel = this.lastPathLabel || (deriveIceTransportPolicy(this.routeMemory) === 'relay' ? 'Relay TURN' : 'WebRTC Direct');
          this.dispatchRouteEvent({
            type: 'ICE_CONNECTED',
            path: {
              kind: classifyPathKindFromLabel(pathLabel),
              label: pathLabel,
            },
          });
          if (this.retryTimer !== null) {
            clearTimeout(this.retryTimer);
            this.retryTimer = null;
          }
          if (this.offerWatchdogTimer !== null) {
            clearTimeout(this.offerWatchdogTimer);
            this.offerWatchdogTimer = null;
          }
          if (this.connectingWatchdogTimer !== null) {
            clearTimeout(this.connectingWatchdogTimer);
            this.connectingWatchdogTimer = null;
          }
          this.setSnapshot({ phase: 'streaming', mediaStream: stream, occupied: false, error: '' });
        };
        pc.oniceconnectionstatechange = () => {
          if (this.pc !== pc) return;
          if (pc.iceConnectionState === 'failed') {
            if (this.disconnectGraceTimer !== null) {
              clearTimeout(this.disconnectGraceTimer);
              this.disconnectGraceTimer = null;
            }
            this.recordHistory('disconnected', 'WebRTC ICE 建连失败，立即切换下一路径');
            this.scheduleSilentRecovery('WebRTC ICE 建连失败');
          }
        };
        pc.onconnectionstatechange = () => {
          if (this.pc !== pc) return;
          if (pc.connectionState === 'connected') {
            if (this.disconnectGraceTimer !== null) {
              clearTimeout(this.disconnectGraceTimer);
              this.disconnectGraceTimer = null;
            }
          } else if (pc.connectionState === 'disconnected') {
            if (this.disconnectGraceTimer === null) {
              this.disconnectGraceTimer = setTimeout(() => {
                this.disconnectGraceTimer = null;
                if (this.pc === pc && pc.connectionState === 'disconnected') {
                  this.recordHistory('disconnected', 'WebRTC 连接中断超过 5s，自动重连');
                  this.scheduleSilentRecovery('WebRTC 连接中断');
                }
              }, 5000) as unknown as number;
            }
          } else if (pc.connectionState === 'failed') {
            if (this.disconnectGraceTimer !== null) {
              clearTimeout(this.disconnectGraceTimer);
              this.disconnectGraceTimer = null;
            }
            this.recordHistory('disconnected', 'WebRTC 视频连接失败，自动重连');
            this.scheduleSilentRecovery('WebRTC 视频连接断开');
          }
        };
        const answer = await negotiateRemoteWindowReceiverOffer(pc, offer, {
          preferredCodec: this.snapshot.preferredCodec ?? 'auto',
          pendingRemoteIceCandidates: this.pendingRemoteIceCandidates,
        });
        const answerPayload: RemoteWindowStreamAnswerV2Payload = {
          requestId: offerRequestId || `mac-rw-ans-${Date.now()}`,
          streamId,
          mediaPlanVersion: 2,
          answer: {
            type: 'answer',
            sdp: answer.sdp || '',
          },
        };
        this.transport.sendRawJson({
          type: 'remote-window-stream-answer-v2',
          payload: answerPayload,
        });
      } catch (err) {
        this.setSnapshot({
          phase: 'error',
          error: err instanceof Error ? err.message : 'WebRTC answer failed',
        });
      }
      return;
    }

    if (typed.type === 'remote-window-stream-ice-candidate') {
      const streamId = String(typed.payload?.streamId || '');
      const candidate = typed.payload?.candidate as RTCIceCandidateInit | undefined;
      if (streamId === this.snapshot.streamId && candidate) {
        if (!shouldAllowIceCandidateForRoutePolicy(candidate.candidate || '', this.snapshot.routePolicy)) {
          return;
        }
        if (this.pc && this.pc.remoteDescription) {
          await this.pc.addIceCandidate(candidate).catch(() => {});
        } else {
          this.pendingRemoteIceCandidates.push(candidate);
        }
      }
      return;
    }

    if (typed.type === 'remote-window-atlas-expanding') {
      const streamId = String(typed.payload?.streamId || '');
      if (!streamId || streamId !== this.snapshot.streamId) {
        return;
      }
      // Phase 1 of smooth Atlas expansion: hold full primary frame & pause stale crop input.
      this.setSnapshot({ atlasExpanding: true });
      return;
    }

    if (typed.type === 'remote-window-atlas-layout') {
      const streamId = String(typed.payload?.streamId || '');
      if (!streamId || streamId !== this.snapshot.streamId) {
        return;
      }
      // Phase 3 of smooth Atlas expansion: atomically apply new tiledLayout & resume crop.
      const nextRev = Number(typed.payload?.layoutRev ?? this.snapshot.atlasLayoutRev);
      if (nextRev >= this.snapshot.atlasLayoutRev) {
        const nextTiledLayout = (typed.payload as { tiledLayout?: RemoteWindowTiledLayout | null } | undefined)?.tiledLayout ?? this.snapshot.tiledLayout;
        this.setSnapshot({
          tiledLayout: nextTiledLayout,
          atlasLayoutRev: nextRev,
          atlasExpanding: false,
        });
      }
      return;
    }

    if (typed.type === 'remote-window-stream-status') {
      const streamId = String(typed.payload?.streamId || '');
      const phase = String(typed.payload?.phase || '');
      if (streamId && streamId === this.snapshot.streamId && phase === 'stopped') {
        if (this.snapshot.phase === 'stopping' || this.snapshot.phase === 'cleanup-pending') {
          const pending = this.stopRequest;
          if (!pending || typed.payload?.requestId !== pending.requestId) return;
          clearTimeout(pending.timer);
          this.stopRequest = null;
          const cleanup = typed.payload?.cleanup as { status?: string; errors?: Array<{ message: string }> } | undefined;
          if (cleanup?.status === 'released' || cleanup?.status === 'absent') {
            this.setSnapshot({ phase: 'stopped', streamId: null, error: '' });
          } else {
            this.setSnapshot({
              phase: 'cleanup-pending',
              error: cleanup?.errors?.[0]?.message || '远端尚未确认释放串流资源。',
            });
          }
          return;
        }
        const rawMsg = String(typed.payload?.message || '');
        if (this.pc) {
          this.pc.close();
          this.pc = null;
        }
        this.scheduleSilentRecovery(rawMsg || '远程串流已断开');
      }
      return;
    }

    if (typed.type === 'remote-window-error') {
      const message = String(typed.payload?.message || 'Remote window stream error');
      if (typed.payload?.code === 'remote_window_source_unavailable') {
        if (!this.startRequestId || typed.payload.requestId !== this.startRequestId
          || typed.payload.streamId !== this.snapshot.streamId) {
          return;
        }
        this.stopStream(false);
        this.setSnapshot({ phase: 'error', activeTarget: null, selectedTargets: [], error: message });
        this.recordHistory('error', message);
        return;
      }
      this.recordHistory('error', message);
      this.scheduleSilentRecovery(message);
    }
  }

  public forceReconnectNow(surfaceSize: { width: number; height: number }) {
    this.userStopped = false;
    this.ensureTransportRecoveryListener();
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (this.disconnectGraceTimer !== null) {
      clearTimeout(this.disconnectGraceTimer);
      this.disconnectGraceTimer = null;
    }
    if (this.offerWatchdogTimer !== null) {
      clearTimeout(this.offerWatchdogTimer);
      this.offerWatchdogTimer = null;
    }
    if (this.connectingWatchdogTimer !== null) {
      clearTimeout(this.connectingWatchdogTimer);
      this.connectingWatchdogTimer = null;
    }
    this.routeMemory = createInitialNetworkRouteMemory(
      this.mapRoutePolicyToFsm(this.snapshot.routePolicy),
      Date.now(),
    );
    if (this.pc) {
      try {
        this.pc.close();
      } catch {
        // ignore close errors during forced reconnect
      }
      this.pc = null;
    }
    this.recordHistory('mode', '用户手动触发立即重连');
    const connStatus = this.transport.getState?.().connection.status;
    if (connStatus && connStatus !== 'connected') {
      this.transport.reconnect?.();
      this.setSnapshot({
        phase: this.snapshot.activeTarget ? 'connecting' : 'loading-targets',
        streamId: null,
        mediaStream: null,
        occupied: false,
        error: '',
      });
      this.connectingWatchdogTimer = setTimeout(() => {
        this.connectingWatchdogTimer = null;
        const latest = this.transport.getState?.().connection;
        if (latest && latest.status !== 'connected' && this.snapshot.phase !== 'streaming') {
          this.setSnapshot({
            phase: 'error',
            error: latest.error || '主机连接超时，请点击立即重连',
          });
        }
      }, 10_000);
      return;
    }
    if (this.snapshot.activeTarget) {
      this.startStream(this.snapshot.activeTarget, surfaceSize, { takeover: true });
    } else {
      this.setSnapshot({ phase: 'loading-targets', streamId: null, mediaStream: null, error: '' });
      this.requestTargets();
    }
  }

  private scheduleSilentRecovery(
    reason: string,
    options?: { cause?: 'control-drop' | 'offer-timeout' | 'ice-failed'; forceTransportReconnect?: boolean },
  ) {
    if (this.userStopped) return;
    this.startRequestId = null;
    this.ensureTransportRecoveryListener();
    if (this.offerWatchdogTimer !== null) {
      clearTimeout(this.offerWatchdogTimer);
      this.offerWatchdogTimer = null;
    }
    if (this.connectingWatchdogTimer !== null) {
      clearTimeout(this.connectingWatchdogTimer);
      this.connectingWatchdogTimer = null;
    }
    // Always tear down the dead PeerConnection immediately so transport recovery
    // (phase === 'connecting' && !this.pc) is never blocked by a stale RTCPeerConnection.
    this.pendingRemoteIceCandidates = [];
    if (this.inputChannel) {
      try { this.inputChannel.close(); } catch { /* ignore */ }
      this.inputChannel = null;
    }
    if (this.fastInputChannel) {
      try { this.fastInputChannel.close(); } catch { /* ignore */ }
      this.fastInputChannel = null;
    }
    if (this.pc) {
      try { this.pc.close(); } catch { /* ignore */ }
      this.pc = null;
    }
    const target = this.snapshot.activeTarget;
    const connStatus = this.transport.getState?.().connection.status;
    if (connStatus && connStatus !== 'connected') {
      this.dispatchRouteEvent({ type: 'CONTROL_DROP', reason });
      this.transport.reconnect?.();
      this.setSnapshot({
        phase: target ? 'connecting' : 'loading-targets',
        streamId: null,
        mediaStream: null,
        occupied: false,
        error: '',
      });
      return;
    }
    const fsmEvent: NetworkRouteEvent = options?.cause === 'offer-timeout'
      ? { type: 'OFFER_TIMEOUT', reason }
      : options?.cause === 'control-drop'
        ? { type: 'CONTROL_DROP', reason }
        : { type: 'ICE_FAILED', reason };
    const plan = this.dispatchRouteEvent(fsmEvent);
    if (target && plan && plan.nextState !== 'FAILED_EXHAUSTED' && plan.restartStream) {
      if (this.retryTimer !== null) {
        clearTimeout(this.retryTimer);
        this.retryTimer = null;
      }
      this.setSnapshot({
        phase: 'connecting',
        streamId: null,
        mediaStream: null,
        occupied: false,
        error: '',
      });
      const shouldReconnectTransport = Boolean(options?.forceTransportReconnect || plan.reconnectControlTransport);
      this.recordHistory('mode', plan.reason);
      if (shouldReconnectTransport && typeof this.transport.reconnect === 'function') {
        this.transport.reconnect();
        this.retryTimer = setTimeout(() => {
          this.retryTimer = null;
          if (!this.userStopped && this.snapshot.activeTarget && !this.snapshot.streamId) {
            const latestConn = this.transport.getState?.().connection.status;
            if (!latestConn || latestConn === 'connected') {
              this.startStream(this.snapshot.activeTarget, this.lastSurfaceSize, {
                takeover: true,
                preserveAutoRouteOverride: true,
              });
            }
          }
        }, Math.max(800, plan.retryDelayMs)) as unknown as number;
        return;
      }
      this.retryTimer = setTimeout(() => {
        this.retryTimer = null;
        if (!this.userStopped && this.snapshot.activeTarget) {
          this.startStream(this.snapshot.activeTarget, this.lastSurfaceSize, {
            takeover: true,
            preserveAutoRouteOverride: true,
          });
        }
      }, plan.retryDelayMs) as unknown as number;
      return;
    }
    this.setSnapshot({
      phase: 'error',
      streamId: null,
      mediaStream: null,
      occupied: false,
      error: reason ? `已穷尽所有直连与中继路径仍无法恢复：${reason}` : '已穷尽所有路径，请检查网络后重试',
    });
  }
}
