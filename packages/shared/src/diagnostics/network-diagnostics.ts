// @policy-table
import { isPrivateLanIpv4EndpointHost, isTailscaleEndpointHost } from '../connection/bridge-route-auth-table';
import type { RelayPresence } from '../connection/relay-directory';
import {
  CLIENT_PLATFORM_LABEL_TABLE,
  DIAGNOSTIC_DNS_TARGET_CLASSIFY_CHIPS,
  DIAGNOSTIC_DNS_TARGET_TABLE,
  DIAGNOSTIC_ENDPOINT_KIND_TABLE,
  DIAGNOSTIC_LAYER_ORDER,
  DIAGNOSTIC_LAYER_STATUS_ROLLUP_CHIPS,
  DIAGNOSTIC_LAYER_STATUS_ROLLUP_COLD_SLOT,
  DIAGNOSTIC_REPORT_UPLOAD_ROUTE_CHIPS,
  DIAGNOSTIC_REPORT_UPLOAD_TABLE,
  DIAGNOSTIC_TOPOLOGY_SUMMARY_CHIPS,
  DIAGNOSTIC_TOPOLOGY_SUMMARY_TABLE,
  PACKET_SIZE_PROBE_PROFILE_TABLE,
  evaluatePacketSizeMatrixVerdict,
  extractDiagnosticCandidateIp,
  normalizeDiagnosticBaseUrl,
  parseDiagnosticHostname,
  type PacketSizeMatrixVerdictOutcome,
  type PacketSizeProbeProfile,
} from './network-diagnostics-chips';

export type DiagnosticLayerId = 'dns' | 'server' | 'channel' | 'application';

export type DiagnosticCheckStatus = 'pass' | 'warn' | 'fail' | 'skipped';

export interface DiagnosticCheckItem {
  id: string;
  layer: DiagnosticLayerId;
  label: string;
  status: DiagnosticCheckStatus;
  ok: boolean;
  rttMs: number | null;
  detail: string;
  testedAt: number;
}

export interface DiagnosticLayerSummary {
  layer: DiagnosticLayerId;
  title: string;
  status: DiagnosticCheckStatus;
  passedCount: number;
  totalCount: number;
  checks: DiagnosticCheckItem[];
}

export interface DiagnosticLinkEntry {
  id: string;
  segment: 'client-to-relay' | 'relay-to-daemon' | 'client-to-daemon';
  label: string;
  endpoint: string;
  reachable: boolean;
  active?: boolean;
  rttMs: number | null;
  detail: string;
}

export interface DiagnosticTopologySummary {
  clientNode: {
    label: string;
    publicIpv4: string | null;
    relayLoggedIn: boolean;
  };
  relayNode: {
    label: string;
    reachable: boolean;
    rttMs: number | null;
    turnRelayIp: string | null;
    turnRttMs: number | null;
  };
  daemonNode: {
    label: string;
    hostId: string | null;
    relayOnline: boolean | null;
    relayLastSeenAgoSec: number | null;
    advertisedEndpoints: Array<{ kind: string; address: string }>;
  };
  relationshipSummary: string;
  links: DiagnosticLinkEntry[];
}

export interface PacketSizeProbeCellResult {
  readonly id: string;
  readonly label: string;
  readonly tier: PacketSizeProbeProfile['tier'];
  readonly packetBytes: number;
  readonly targetKbps: number;
  readonly ok: boolean;
  readonly sentPackets: number;
  readonly receivedPackets: number;
  readonly outOfOrderCount: number;
  readonly lossPct: number;
  readonly goodputMbps: number;
  readonly jitterMs: number;
  readonly maxGapMs: number;
  readonly elapsedMs: number;
  readonly error?: string;
}

export interface PacketSizeProbePathResult {
  readonly pathId: 'client-to-relay' | 'daemon-to-relay' | 'client-to-daemon-direct' | 'webrtc-auto' | 'webrtc-turn';
  readonly label: string;
  readonly selectedPair?: string | null;
  readonly pathClass?: string | null;
  readonly cells: PacketSizeProbeCellResult[];
  readonly verdict: PacketSizeMatrixVerdictOutcome;
  readonly error?: string;
}

export interface ThreeNodeDebugProbeMatrix {
  readonly generatedAt: string;
  readonly paths: PacketSizeProbePathResult[];
}

export interface FourLayerDiagnosticsReport {
  schemaVersion: 'zterm-4layer-diag/v1';
  generatedAt: string;
  clientPlatform: 'mac' | 'android' | 'web';
  targetLabel: string;
  serverUploadUrl: string | null;
  topology?: DiagnosticTopologySummary;
  debugProbeMatrix?: ThreeNodeDebugProbeMatrix;
  layers: DiagnosticLayerSummary[];
  checks: DiagnosticCheckItem[];
  metadata?: Record<string, unknown>;
}

export interface DiagnosticDaemonCandidate {
  id: string;
  label: string;
  url: string;
}

export interface FourLayerDiagnosticsInput {
  clientPlatform: 'mac' | 'android' | 'web';
  targetLabel?: string;
  relayBaseUrl?: string | null;
  daemonBaseUrl?: string | null;
  /** Optional list of all known daemon endpoints for this machine (active IP, Tailscale, LAN, etc.). */
  daemonCandidates?: DiagnosticDaemonCandidate[];
  authToken?: string | null;
  /** Optional Relay Bearer access token used to inspect Relay <-> Daemon live status via /api/devices. */
  relayAccessToken?: string | null;
  /** Optional target daemon hostId/deviceId on Relay (e.g. 'mac-studio'). */
  targetDaemonHostId?: string | null;
  hasRelayAccount?: boolean;
  hasTurnCredentials?: boolean;
  stunIceServers?: RTCIceServer[];
  relayIceServers?: RTCIceServer[];
  activePhase?: string | null;
  activeRoutePolicy?: string | null;
  activeStreamId?: string | null;
  activeTargetTitle?: string | null;
  latestStats?: {
    rttMs?: number | null;
    packetLossPct?: number | null;
    fps?: number | null;
    width?: number | null;
    height?: number | null;
    pathLabel?: string | null;
    diagnosis?: string | null;
  } | null;
  dnsLookup?: (hostname: string) => Promise<{ ok: boolean; addresses?: string[]; rttMs?: number | null; error?: string }>;
  fetchImpl?: typeof fetch;
  gatherIceCandidates?: WebRtcIceGatherFn;
}

export interface WebRtcIceGatherResult {
  candidates: string[];
  firstCandidateMs: number | null;
  error: string | null;
}

export type WebRtcIceGatherFn = (
  iceServers: RTCIceServer[],
  iceTransportPolicy: RTCIceTransportPolicy,
  timeoutMs: number,
) => Promise<WebRtcIceGatherResult>;

export interface DiagnosticsUploadResult {
  ok: boolean;
  id?: string;
  savedAt?: string;
  status?: number;
  serverUrl: string;
  error?: string;
}

/** Single WebRTC ICE gathering probe shared by every client diagnostics surface. */
export async function gatherWebRtcIceCandidates(
  iceServers: RTCIceServer[],
  iceTransportPolicy: RTCIceTransportPolicy,
  timeoutMs = 3500,
): Promise<WebRtcIceGatherResult> {
return (typeof RTCPeerConnection === 'undefined') ? (() => {
    return { candidates: [], firstCandidateMs: null, error: 'RTCPeerConnection 不可用' };
  })() : (async () => {
const pc = new RTCPeerConnection({ iceServers, iceTransportPolicy });
const startedAt = Date.now();
const candidates: string[] = [];
let firstCandidateMs: number | null = null;
try {
    pc.createDataChannel('zterm-4layer-diag');
    const done = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      pc.onicecandidate = (ev) => {
        ((ev.candidate?.candidate) ? (() => {
          ((firstCandidateMs === null) ? (() => {
            firstCandidateMs = Date.now() - startedAt;
          })() : undefined);
          candidates.push(ev.candidate.candidate);
          ((iceTransportPolicy === 'relay' && ev.candidate.candidate.includes(' typ relay')) ? (() => {
            clearTimeout(timer);
            resolve();
          })() : undefined);
        })() : (() => { ((ev.candidate === null) ? (() => {
          clearTimeout(timer);
          resolve();
        })() : undefined); })());
      };
      pc.onicegatheringstatechange = () => {
        ((pc.iceGatheringState === 'complete') ? (() => {
          clearTimeout(timer);
          resolve();
        })() : undefined);
      };
    });
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await done;
    return { candidates, firstCandidateMs, error: null };
  } catch (err) {
    return {
      candidates,
      firstCandidateMs,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    try {
      pc.close();
    } catch {
      // ignore close errors
    }
  }
})();
}

async function probeHttpUrl(
  url: string,
  fetchFn: typeof fetch,
  timeoutMs = 4000,
): Promise<{ ok: boolean; status: number | null; rttMs: number; error: string | null }> {
  const t0 = Date.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetchFn(url, {
      method: 'GET',
      cache: 'no-store',
      signal: ctrl.signal,
    });
    const rttMs = Date.now() - t0;
    return {
      ok: resp.ok,
      status: resp.status,
      rttMs,
      error: resp.ok ? null : `HTTP ${resp.status}`,
    };
  } catch (err) {
    const rttMs = Date.now() - t0;
    const isAbort = ctrl.signal.aborted
      || (err instanceof Error && (err.name === 'AbortError' || /aborted/i.test(err.message)));
    return {
      ok: false,
      status: null,
      rttMs,
      error: isAbort
        ? `连接超时 (${timeoutMs}ms)`
        : (err instanceof Error ? err.message : String(err)),
    };
  } finally {
    clearTimeout(timer);
  }
}

function summarizeLayer(layer: DiagnosticLayerId, checks: DiagnosticCheckItem[]): DiagnosticLayerSummary {
  return DIAGNOSTIC_LAYER_STATUS_ROLLUP_CHIPS.run(DIAGNOSTIC_LAYER_STATUS_ROLLUP_COLD_SLOT, { layer, checks });
}

interface RelayDeviceEndpointRaw {
  kind?: string;
  host?: string;
  port?: number;
  wsUrl?: string;
  relayHostId?: string;
}

interface RelayDeviceRaw {
  deviceId?: string;
  deviceName?: string;
  daemonHostId?: string;
  daemonConnected?: boolean;
  daemonLastSeenAt?: string;
  lastSeenAt?: string;
  daemonEndpoints?: RelayDeviceEndpointRaw[];
  daemon?: Partial<RelayPresence> & {
    hostId?: string;
    endpoints?: RelayDeviceEndpointRaw[];
    presence?: Partial<RelayPresence>;
  };
}

function normalizeRelayDevice(raw: RelayDeviceRaw) {
  const daemonHostId = raw.daemon?.hostId ?? raw.daemonHostId ?? undefined;
  const daemonEndpoints = Array.isArray(raw.daemon?.endpoints)
    ? raw.daemon!.endpoints!
    : Array.isArray(raw.daemonEndpoints)
      ? raw.daemonEndpoints
      : [];
  const daemonConnected = raw.daemon?.presence?.connected ?? raw.daemon?.connected ?? raw.daemonConnected ?? false;
  const daemonLastSeenAt = raw.daemon?.presence?.lastSeenAt ?? raw.daemon?.lastSeenAt ?? raw.daemonLastSeenAt ?? raw.lastSeenAt ?? '';
  return {
    deviceId: raw.deviceId,
    deviceName: raw.deviceName,
    daemonHostId,
    daemonEndpoints,
    daemonConnected,
    daemonLastSeenAt,
    lastSeenAt: raw.lastSeenAt,
  };
}

interface RelayDaemonObservation {
  hostId: string | null;
  label: string | null;
  relayOnline: boolean;
  relayLastSeenAgoSec: number | null;
  advertisedEndpoints: Array<{ kind: string; address: string; host?: string; port?: number }>;
  queryRttMs: number | null;
  error?: string;
}

function endpointKindLabel(kind: string): string {
  return DIAGNOSTIC_ENDPOINT_KIND_TABLE[kind]?.label ?? kind;
}

function makeDiagnosticCheck(
  id: string,
  layer: DiagnosticLayerId,
  label: string,
  status: DiagnosticCheckStatus,
  ok: boolean,
  detail: string,
  rttMs: number | null = null,
): DiagnosticCheckItem {
  return { id, layer, label, status, ok, rttMs, detail, testedAt: Date.now() };
}

async function queryRelayDaemonObservation(options: {
  relayBaseUrl: string;
  relayAccessToken: string;
  targetDaemonHostId?: string | null;
  targetLabel?: string | null;
  candidateHosts: string[];
  fetchFn: typeof fetch;
}): Promise<RelayDaemonObservation | null> {
  const url = `${options.relayBaseUrl}/api/devices`;
  const ctrl = new AbortController();
  const startedAt = Date.now();
  const timer = setTimeout(() => ctrl.abort(), 3500);
  try {
    const resp = await options.fetchFn(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${options.relayAccessToken}` },
      signal: ctrl.signal,
    });
    const rttMs = Date.now() - startedAt;
    for (let __policyOnce5 = (!resp.ok) ? 1 : 0; __policyOnce5-- > 0;) {
      return {
        hostId: options.targetDaemonHostId ?? null,
        label: options.targetLabel ?? null,
        relayOnline: false,
        relayLastSeenAgoSec: null,
        advertisedEndpoints: [],
        queryRttMs: rttMs,
        error: `HTTP ${resp.status}`,
      };
    }
    const json = (await resp.json()) as { devices?: RelayDeviceRaw[] };
    const devices = (Array.isArray(json?.devices) ? json.devices : []).map(normalizeRelayDevice);
    const daemonDevices = devices.filter((d) =>
      Boolean(d.daemonHostId || d.daemonEndpoints.length > 0),
    );
    const wantedHostId = (options.targetDaemonHostId ?? '').trim().toLowerCase();
    const wantedLabel = (options.targetLabel ?? '').trim().toLowerCase();
    const hostSet = new Set(options.candidateHosts.map((h) => h.trim().toLowerCase()).filter(Boolean));

    const matched = (
      (wantedHostId
        ? daemonDevices.find(
            (d) =>
              d.daemonHostId?.toLowerCase() === wantedHostId
              || d.deviceId?.toLowerCase() === wantedHostId,
          )
        : undefined)
      || daemonDevices.find((d) =>
        (d.daemonEndpoints ?? []).some((ep) => ep.host && hostSet.has(ep.host.trim().toLowerCase())),
      )
      || (wantedLabel
        ? daemonDevices.find(
            (d) =>
              d.deviceName?.trim().toLowerCase() === wantedLabel
              || d.daemonHostId?.trim().toLowerCase() === wantedLabel
              || d.deviceId?.trim().toLowerCase() === wantedLabel,
          )
        : undefined)
      || (() => {
        const online = daemonDevices.filter((d) => d.daemonConnected);
        return online.length === 1 ? online[0] : undefined;
      })()
    );

    for (let __policyOnce6 = (!matched) ? 1 : 0; __policyOnce6-- > 0;) {
      return {
        hostId: options.targetDaemonHostId ?? null,
        label: options.targetLabel ?? null,
        relayOnline: false,
        relayLastSeenAgoSec: null,
        advertisedEndpoints: [],
        queryRttMs: rttMs,
        error: 'Relay 上未找到匹配的目标 Daemon',
      };
    }
    const liveMatched = matched!;
    const tsRaw = liveMatched.daemonLastSeenAt || liveMatched.lastSeenAt || '';
    const tsMs = tsRaw ? Date.parse(tsRaw) : NaN;
    const agoSec = Number.isFinite(tsMs) ? Math.max(0, Math.round((Date.now() - tsMs) / 1000)) : null;
    const advertisedEndpoints = (liveMatched.daemonEndpoints ?? []).map((ep) => {
      const kind = (ep.kind || 'unknown').trim();
      const address = ep.host
        ? `${ep.host}:${ep.port ?? 3333}`
        : ep.relayHostId || ep.wsUrl || kind;
      return { kind, address, host: ep.host, port: ep.port };
    });
    return {
      hostId: liveMatched.daemonHostId || liveMatched.deviceId || null,
      label: liveMatched.deviceName || liveMatched.daemonHostId || liveMatched.deviceId || null,
      relayOnline: Boolean(liveMatched.daemonConnected),
      relayLastSeenAgoSec: agoSec,
      advertisedEndpoints,
      queryRttMs: rttMs,
    };
  } catch (err) {
    return {
      hostId: options.targetDaemonHostId ?? null,
      label: options.targetLabel ?? null,
      relayOnline: false,
      relayLastSeenAgoSec: null,
      advertisedEndpoints: [],
      queryRttMs: Date.now() - startedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

export interface WebRtcChannelProbeInput {
  stunIceServers?: RTCIceServer[];
  relayIceServers?: RTCIceServer[];
  gatherIceCandidates?: WebRtcIceGatherFn;
}

export interface WebRtcChannelProbeResult {
  checks: DiagnosticCheckItem[];
  publicIpv4: string | null;
}

/**
 * WebRTC channel layer probe (IPv4 STUN srflx, IPv6 UDP, TURN relay allocation).
 * Shared by the four-layer report and every platform self-test; platforms must not
 * gather or classify ICE candidates themselves.
 */
export async function runWebRtcChannelProbes(input: WebRtcChannelProbeInput): Promise<WebRtcChannelProbeResult> {
  const gatherFn = input.gatherIceCandidates ?? gatherWebRtcIceCandidates;
  const checks: DiagnosticCheckItem[] = [];
  const stunServers = input.stunIceServers && input.stunIceServers.length > 0
    ? input.stunIceServers
    : [
        { urls: 'stun:stun.chat.bilibili.com:3478' },
        { urls: 'stun:stun.hitv.com:3478' },
      ];
  const stunGather = await gatherFn(stunServers, 'all', 3500);
  const ipv4Host = stunGather.candidates.filter((c) => !extractDiagnosticCandidateIp(c).includes(':') && c.includes(' typ host'));
  const ipv4Srflx = stunGather.candidates.filter((c) => !extractDiagnosticCandidateIp(c).includes(':') && c.includes(' typ srflx'));
  const ipv6Udp = stunGather.candidates.filter((c) => extractDiagnosticCandidateIp(c).includes(':') && /\budp\b/i.test(c));

  checks.push(makeDiagnosticCheck(
    'webrtc-stun-ipv4', 'channel', 'WebRTC IPv4 UDP 打洞 (STUN)',
    ipv4Srflx.length > 0 ? 'pass' : ipv4Host.length > 0 ? 'warn' : 'fail', ipv4Srflx.length > 0,
    stunGather.error
      ? `错误: ${stunGather.error}`
      : ipv4Srflx.length > 0
        ? `srflx=${ipv4Srflx.map(extractDiagnosticCandidateIp).slice(0, 2).join(', ')} (host=${ipv4Host.length})`
        : `未获取到公网 IPv4 srflx (host=${ipv4Host.length})`,
    stunGather.firstCandidateMs,
  ));

  checks.push(makeDiagnosticCheck(
    'webrtc-stun-ipv6', 'channel', 'WebRTC IPv6 UDP', ipv6Udp.length > 0 ? 'pass' : 'warn', ipv6Udp.length > 0,
    ipv6Udp.length > 0 ? `IPv6 UDP 候选 ${ipv6Udp.length} 个 (${extractDiagnosticCandidateIp(ipv6Udp[0])})` : '当前网络无可用 IPv6 UDP 候选',
    ipv6Udp.length > 0 ? stunGather.firstCandidateMs : null,
  ));

  const relayServers = input.relayIceServers ?? [];
  for (const __policyCond7 of [(relayServers.length === 0)]) { for (let __policyOnce7 = __policyCond7 ? 1 : 0; __policyOnce7-- > 0;) {
    checks.push(makeDiagnosticCheck('webrtc-turn-relay', 'channel', 'Relay TURN 中继分配', 'warn', false, '未获取到 TURN 服务器凭据 (iceServers=0)'));
  } for (let __policyElse7 = __policyCond7 ? 0 : 1; __policyElse7-- > 0;) {
    const turnGather = await gatherFn(relayServers, 'relay', 4000);
    const relayCands = turnGather.candidates.filter((c) => c.includes(' typ relay'));
    checks.push(makeDiagnosticCheck(
      'webrtc-turn-relay', 'channel', 'Relay TURN 中继分配', relayCands.length > 0 ? 'pass' : 'fail', relayCands.length > 0,
      turnGather.error
        ? `错误: ${turnGather.error}`
        : relayCands.length > 0
          ? `中继已分配 ${extractDiagnosticCandidateIp(relayCands[0])} (${turnGather.firstCandidateMs ?? '--'}ms)`
          : 'TURN 分配超时（未返回 typ relay 候选）',
      turnGather.firstCandidateMs,
    ));
  } }
  return {
    checks,
    publicIpv4: ipv4Srflx.length > 0 ? extractDiagnosticCandidateIp(ipv4Srflx[0]) : null,
  };
}

export interface WebRtcSelfTestInput extends WebRtcChannelProbeInput {
  relayBaseUrl?: string | null;
  fetchImpl?: typeof fetch;
}

/** Lightweight self-test: Relay HTTPS signalling + the shared WebRTC channel probe. */
export async function runWebRtcSelfTestProbes(input: WebRtcSelfTestInput): Promise<DiagnosticCheckItem[]> {
  const relayBaseUrl = normalizeDiagnosticBaseUrl(input.relayBaseUrl);
  let relayCheck: DiagnosticCheckItem;
  for (const __policyCond8 of [(relayBaseUrl)]) { for (let __policyOnce8 = __policyCond8 ? 1 : 0; __policyOnce8-- > 0;) {
    const fetchFn = input.fetchImpl ?? globalThis.fetch.bind(globalThis);
    const relayProbe = await probeHttpUrl(`${relayBaseUrl}/updates/latest.json`, fetchFn, 4000);
    relayCheck = makeDiagnosticCheck(
      'relay-https', 'server', 'Relay HTTPS 信令', relayProbe.ok ? 'pass' : 'fail', relayProbe.ok,
      relayProbe.ok ? `HTTP ${relayProbe.status} (${relayProbe.rttMs}ms)` : relayProbe.error || '连接失败',
      relayProbe.rttMs,
    );
  } for (let __policyElse8 = __policyCond8 ? 0 : 1; __policyElse8-- > 0;) {
    relayCheck = makeDiagnosticCheck('relay-https', 'server', 'Relay HTTPS 信令', 'warn', false, '未配置 Relay 地址');
  } }
  const channelProbe = await runWebRtcChannelProbes(input);
  return [relayCheck!, ...channelProbe.checks];
}

export async function runFourLayerNetworkDiagnostics(
  input: FourLayerDiagnosticsInput,
): Promise<FourLayerDiagnosticsReport> {
  const fetchFn = input.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const relayBaseUrl = normalizeDiagnosticBaseUrl(input.relayBaseUrl);
  const daemonBaseUrl = normalizeDiagnosticBaseUrl(input.daemonBaseUrl);
  const daemonCandidates: DiagnosticDaemonCandidate[] = (() => {
    const seen = new Set<string>();
    const list: DiagnosticDaemonCandidate[] = [];
    __policyT1: for (const item of input.daemonCandidates ?? []) {
      const normalized = normalizeDiagnosticBaseUrl(item.url);
      for (let __policyOnce9 = (!normalized || seen.has(normalized)) ? 1 : 0; __policyOnce9-- > 0;) { continue __policyT1; }
      seen.add(normalized);
      list.push({ id: item.id, label: item.label, url: normalized });
    }
    ((daemonBaseUrl && !seen.has(daemonBaseUrl)) ? (() => {
      seen.add(daemonBaseUrl);
      list.push({ id: 'daemon-http', label: '目标 Daemon 服务连接', url: daemonBaseUrl });
    })() : undefined);
    return list;
  })();
  const checks: DiagnosticCheckItem[] = [];

  // Layer 1: DNS
  const dnsTargets: Array<{ id: string; label: string; url: string }> = [];
  ((relayBaseUrl) ? (() => {
    dnsTargets.push({ id: 'dns-relay', label: 'Relay 域名解析', url: relayBaseUrl });
  })() : undefined);
  for (const candidate of daemonCandidates) {
    dnsTargets.push({ id: `dns-${candidate.id}`, label: `主机解析 (${candidate.label})`, url: candidate.url });
  }
  for (const __policyCond2 of [(dnsTargets.length === 0)]) { for (let __policyOnce2 = __policyCond2 ? 1 : 0; __policyOnce2-- > 0;) {
    checks.push(makeDiagnosticCheck('dns-unconfigured', 'dns', '域名解析', 'warn', false, '未配置 Relay 或目标主机地址'));
  } for (let __policyElse2 = __policyCond2 ? 0 : 1; __policyElse2-- > 0;) {
    __policyT2: for (const target of dnsTargets) {
      const dnsPlan = DIAGNOSTIC_DNS_TARGET_CLASSIFY_CHIPS.run(DIAGNOSTIC_DNS_TARGET_TABLE, {
        url: target.url,
        hasCustomDnsLookup: Boolean(input.dnsLookup),
      });
      for (let __policyOnce12 = (dnsPlan.mode === 'fail-invalid-url' || !dnsPlan.host) ? 1 : 0; __policyOnce12-- > 0;) {
        checks.push(makeDiagnosticCheck(target.id, 'dns', target.label, 'fail', false, `无效地址: ${target.url}`));
        continue __policyT2;
      }
      const host = dnsPlan.host!;
      for (let __policyOnce13 = (dnsPlan.mode === 'pass-ip-literal-bypass') ? 1 : 0; __policyOnce13-- > 0;) {
        checks.push(makeDiagnosticCheck(target.id, 'dns', target.label, 'pass', true, `IP 直连 (${host})，无需 DNS`, 0));
        continue __policyT2;
      }
      for (const __policyCond14 of [(dnsPlan.mode === 'probe-via-custom-lookup' && input.dnsLookup)]) { for (let __policyOnce14 = __policyCond14 ? 1 : 0; __policyOnce14-- > 0;) {
        const res = await input.dnsLookup!(host);
        checks.push(makeDiagnosticCheck(
          target.id, 'dns', target.label, res.ok ? 'pass' : 'fail', res.ok,
          res.ok ? `${host} → ${(res.addresses ?? []).slice(0, 2).join(', ') || '已解析'}` : `${host} 解析失败: ${res.error || 'unknown'}`,
          res.rttMs ?? null,
        ));
      } for (let __policyElse14 = __policyCond14 ? 0 : 1; __policyElse14-- > 0;) {
        const probe = await probeHttpUrl(`${target.url}/health`, fetchFn, 3500);
        const dnsLikeError = probe.error && /ENOTFOUND|NAME_NOT_RESOLVED|getaddrinfo|dns/i.test(probe.error);
        const resolved = probe.status !== null || !dnsLikeError;
        checks.push(makeDiagnosticCheck(
          target.id, 'dns', target.label, resolved ? 'pass' : 'fail', resolved,
          resolved ? `${host} 可解析 (${probe.rttMs}ms)` : `${host} 解析失败: ${probe.error}`,
          probe.rttMs,
        ));
      } }
    }
  } }

  // Layer 2: Server Connection
  let relayHttpsOk = false;
  let relayHttpsRttMs: number | null = null;
  for (const __policyCond15 of [(relayBaseUrl)]) { for (let __policyOnce15 = __policyCond15 ? 1 : 0; __policyOnce15-- > 0;) {
    const relayProbe = await probeHttpUrl(`${relayBaseUrl}/updates/latest.json`, fetchFn, 4000);
    relayHttpsOk = relayProbe.ok;
    relayHttpsRttMs = relayProbe.rttMs;
    checks.push(makeDiagnosticCheck(
      'relay-https', 'server', 'Relay HTTPS 信令', relayProbe.ok ? 'pass' : 'fail', relayProbe.ok,
      relayProbe.ok ? `HTTP ${relayProbe.status} (${relayProbe.rttMs}ms)` : relayProbe.error || '连接失败',
      relayProbe.rttMs,
    ));
  } for (let __policyElse15 = __policyCond15 ? 0 : 1; __policyElse15-- > 0;) {
    checks.push(makeDiagnosticCheck('relay-https', 'server', 'Relay HTTPS 信令', 'warn', false, '未配置 Relay 地址'));
  } }

  let relayDaemonObs: RelayDaemonObservation | null = null;
  const relayToken = (input.relayAccessToken ?? '').trim();
  for (let __policyOnce1 = (relayBaseUrl && relayToken && relayHttpsOk) ? 1 : 0; __policyOnce1-- > 0;) {
    const knownHosts = daemonCandidates.map((c) => parseDiagnosticHostname(c.url) || '').filter(Boolean);
    relayDaemonObs = await queryRelayDaemonObservation({
      relayBaseUrl, relayAccessToken: relayToken, targetDaemonHostId: input.targetDaemonHostId,
      targetLabel: input.targetLabel, candidateHosts: knownHosts, fetchFn,
    });
    for (let __policyOnce3 = (relayDaemonObs) ? 1 : 0; __policyOnce3-- > 0;) {
      const liveRelayDaemonObs = relayDaemonObs!;
      const existingUrls = new Set(daemonCandidates.map((c) => c.url));
      __policyT3: for (const ep of liveRelayDaemonObs.advertisedEndpoints) {
        for (let __policyOnce16 = (!ep.host || !DIAGNOSTIC_ENDPOINT_KIND_TABLE[ep.kind]?.directHttp) ? 1 : 0; __policyOnce16-- > 0;) { continue __policyT3; }
        const hostFmt = ep.host!.includes(':') && !ep.host!.startsWith('[') ? `[${ep.host!}]` : ep.host!;
        const epUrl = `http://${hostFmt}:${ep.port ?? 3333}`;
        ((!existingUrls.has(epUrl)) ? (() => {
          existingUrls.add(epUrl);
          daemonCandidates.push({ id: `relay-ep-${ep.kind}`, label: `Daemon (${endpointKindLabel(ep.kind)})`, url: epUrl });
        })() : undefined);
      }
      checks.push(makeDiagnosticCheck(
        'relay-to-daemon', 'server', `Relay ↔ ${liveRelayDaemonObs.label || '目标 Daemon'}`,
        liveRelayDaemonObs.relayOnline ? 'pass' : 'fail', liveRelayDaemonObs.relayOnline,
        liveRelayDaemonObs.relayOnline
          ? `在线 · 心跳 ${liveRelayDaemonObs.relayLastSeenAgoSec ?? 0}s 前 · 上报 ${liveRelayDaemonObs.advertisedEndpoints.length} 条路径`
          : liveRelayDaemonObs.error || '目标 Daemon 在 Relay 上离线',
        liveRelayDaemonObs.queryRttMs,
      ));
    }
  }

  let reachableDaemonUrl: string | null = null;
  const directDaemonProbes: Array<{ candidate: DiagnosticDaemonCandidate; host: string; ok: boolean; rttMs: number | null; detail: string }> = [];
  for (const __policyCond4 of [(daemonCandidates.length > 0)]) { for (let __policyOnce4 = __policyCond4 ? 1 : 0; __policyOnce4-- > 0;) {
    const probeResults = await Promise.all(
      daemonCandidates.map(async (candidate) => ({ candidate, probe: await probeHttpUrl(`${candidate.url}/health`, fetchFn, 3500) })),
    );
    const anyReachable = probeResults.some((r) => r.probe.ok);
    for (const { candidate, probe } of probeResults) {
      const host = parseDiagnosticHostname(candidate.url) ?? candidate.url;
      ((probe.ok && !reachableDaemonUrl) ? (() => { reachableDaemonUrl = candidate.url; })() : undefined);
      const detail = probe.ok
        ? `HTTP ${probe.status} (${probe.rttMs}ms · ${host})`
        : relayHttpsOk ? `直连不可达 (${host})，可经 WebRTC 打洞或 Relay 接入` : `${probe.error || '连接失败'} (${host})`;
      directDaemonProbes.push({ candidate, host, ok: probe.ok, rttMs: probe.rttMs, detail });
      checks.push(makeDiagnosticCheck(
        `daemon-${candidate.id}`, 'server', candidate.label,
        probe.ok ? 'pass' : (anyReachable || relayHttpsOk) ? 'warn' : 'fail', probe.ok, detail, probe.rttMs,
      ));
    }
  } for (let __policyElse4 = __policyCond4 ? 0 : 1; __policyElse4-- > 0;) {
    checks.push(makeDiagnosticCheck('daemon-http', 'server', '目标 Daemon 服务连接', 'skipped', false, '当前未指定直连 Daemon 地址'));
  } }

  // Layer 3: Network Channels (WebRTC LAN/Host, IPv4 STUN, IPv6 UDP, TURN Relay)
  const channelProbe = await runWebRtcChannelProbes(input);
  checks.push(...channelProbe.checks);
  const { publicIpv4 } = channelProbe;

  // Layer 4: Upper-layer application logic
  const hasAuth = Boolean(input.hasRelayAccount || input.authToken);
  checks.push(makeDiagnosticCheck(
    'app-auth', 'application', '鉴权与中继凭据', hasAuth && input.hasTurnCredentials !== false ? 'pass' : 'warn', hasAuth,
    hasAuth
      ? (input.hasTurnCredentials ? '账号/Token 有效，TURN 凭据齐全' : '已配置连接 Token（未检测到 TURN 凭据）')
      : '未登录 Relay 账号且未配置认证 Token',
  ));

  const stats = input.latestStats;
  const hasActiveStream = Boolean(input.activeStreamId || input.activePhase === 'streaming');
  const lossPct = typeof stats?.packetLossPct === 'number' ? stats.packetLossPct : null;
  const statsDetail = stats
    ? `通道=${stats.pathLabel ?? '未知'} · ${stats.width ?? '--'}×${stats.height ?? '--'}@${stats.fps ?? '--'}fps · 丢包=${lossPct ?? '--'}% · RTT=${stats.rttMs ?? '--'}ms${stats.diagnosis ? ` · ${stats.diagnosis}` : ''}`
    : hasActiveStream
      ? `会话活跃 (${input.activePhase ?? 'connected'})，等待首帧统计`
      : `当前空闲 (${input.activePhase ?? 'idle'})`;
  checks.push(makeDiagnosticCheck(
    'app-session-telemetry', 'application', '会话与串流上层状态',
    lossPct !== null && lossPct >= 5 ? 'warn' : 'pass', !(lossPct !== null && lossPct >= 5),
    statsDetail, typeof stats?.rttMs === 'number' ? stats.rttMs : null,
  ));

  const layers = DIAGNOSTIC_LAYER_ORDER.map((layer) =>
    summarizeLayer(layer, checks.filter((c) => c.layer === layer)),
  );

  const relayHostLabel = parseDiagnosticHostname(relayBaseUrl) || 'Relay 服务器';
  const stunIpv4Check = checks.find((c) => c.id === 'webrtc-stun-ipv4');
  const stunIpv6Check = checks.find((c) => c.id === 'webrtc-stun-ipv6');
  const turnCheck = checks.find((c) => c.id === 'webrtc-turn-relay');
  const turnRelayMatch = turnCheck?.detail.match(/(\d{1,3}(?:\.\d{1,3}){3})/);
  const turnRelayIp = turnRelayMatch ? turnRelayMatch[1] : null;
  const activePathLower = (stats?.pathLabel ?? '').toLowerCase();

  const topologyLinks: DiagnosticLinkEntry[] = [
    {
      id: 'link-client-relay-https',
      segment: 'client-to-relay',
      label: 'Relay HTTPS 信令',
      endpoint: relayHostLabel,
      reachable: relayHttpsOk,
      rttMs: relayHttpsRttMs,
      detail: relayHttpsOk ? `通 (${relayHttpsRttMs ?? '--'}ms)` : '不通',
    },
    {
      id: 'link-client-stun-ipv4',
      segment: 'client-to-relay',
      label: 'WebRTC IPv4 打洞 (STUN)',
      endpoint: publicIpv4 ? `出口 ${publicIpv4}` : 'STUN',
      reachable: Boolean(stunIpv4Check?.ok),
      rttMs: stunIpv4Check?.rttMs ?? null,
      detail: stunIpv4Check?.ok ? `通 (${stunIpv4Check.rttMs ?? '--'}ms)` : '不通',
    },
    {
      id: 'link-client-turn-relay',
      segment: 'client-to-relay',
      label: 'Relay TURN 中继',
      endpoint: turnRelayIp || relayHostLabel,
      reachable: Boolean(turnCheck?.ok),
      rttMs: turnCheck?.rttMs ?? null,
      detail: turnCheck?.ok ? `通 (${turnCheck.rttMs ?? '--'}ms)` : (turnCheck?.detail || '不通'),
    },
  ];

  ((relayDaemonObs) ? (() => {
    topologyLinks.push({
      id: 'link-relay-daemon-ctrl',
      segment: 'relay-to-daemon',
      label: `Relay ↔ ${relayDaemonObs.label || '目标 Daemon'} 控制通道`,
      endpoint: relayDaemonObs.hostId || input.targetLabel || 'daemon',
      reachable: relayDaemonObs.relayOnline,
      rttMs: relayDaemonObs.queryRttMs,
      detail: relayDaemonObs.relayOnline
        ? `在线 · 心跳 ${relayDaemonObs.relayLastSeenAgoSec ?? 0}s 前`
        : relayDaemonObs.error || '离线',
    });
    for (const ep of relayDaemonObs.advertisedEndpoints) {
      topologyLinks.push({
        id: `link-relay-ep-${ep.kind}-${ep.address}`,
        segment: 'relay-to-daemon',
        label: `Daemon 上报: ${endpointKindLabel(ep.kind)}`,
        endpoint: ep.address,
        reachable: relayDaemonObs.relayOnline,
        rttMs: null,
        detail: relayDaemonObs.relayOnline ? '已在 Relay 注册' : 'Daemon 离线',
      });
    }
  })() : undefined);

  for (const probe of directDaemonProbes) {
    const labelLower = probe.candidate.label.toLowerCase();
    const probeIsTailscale = isTailscaleEndpointHost(probe.host);
    const probeIsLan = isPrivateLanIpv4EndpointHost(probe.host);
    const isActive = Boolean(
      activePathLower
      && (
        (activePathLower.includes('tailscale') && (labelLower.includes('tailscale') || probeIsTailscale))
        || (activePathLower.includes('lan') && (labelLower.includes('lan') || probeIsLan))
        || activePathLower.includes(probe.host.toLowerCase())
      ),
    );
    topologyLinks.push({
      id: `link-client-daemon-${probe.candidate.id}`,
      segment: 'client-to-daemon',
      label: probe.candidate.label,
      endpoint: probe.host,
      reachable: probe.ok,
      active: isActive,
      rttMs: probe.rttMs,
      detail: probe.ok ? `直连通 (${probe.rttMs ?? '--'}ms)` : `直连不通 (${probe.rttMs ?? '--'}ms)`,
    });
  }

  const daemonReadyOnRelay = relayDaemonObs ? relayDaemonObs.relayOnline : relayHttpsOk;
  const p2pReady = Boolean((stunIpv4Check?.ok || stunIpv6Check?.ok) && daemonReadyOnRelay);
  const turnReady = Boolean(turnCheck?.ok && daemonReadyOnRelay);
  topologyLinks.push({
    id: 'link-client-daemon-p2p',
    segment: 'client-to-daemon',
    label: 'WebRTC P2P 打洞 (rtc-direct)',
    endpoint: relayDaemonObs?.hostId || input.targetLabel || 'daemon',
    reachable: p2pReady,
    active: activePathLower.includes('webrtc') || activePathLower.includes('rtc-direct') || activePathLower.includes('p2p'),
    rttMs: stunIpv4Check?.rttMs ?? null,
    detail: p2pReady ? `可用 (STUN ${stunIpv4Check?.rttMs ?? '--'}ms)` : '不可用',
  });
  topologyLinks.push({
    id: 'link-client-daemon-turn',
    segment: 'client-to-daemon',
    label: 'Relay TURN 中继 (rtc-relay)',
    endpoint: turnRelayIp || relayHostLabel,
    reachable: turnReady,
    active: activePathLower.includes('relay') || activePathLower.includes('turn'),
    rttMs: turnCheck?.rttMs ?? null,
    detail: turnReady ? `可用 (TURN ${turnCheck?.rttMs ?? '--'}ms)` : '不可用',
  });

  const reachableDirects = directDaemonProbes.filter((p) => p.ok);
  const daemonDisplayName = relayDaemonObs?.label || input.targetLabel || '目标 Daemon';
  const { relationshipSummary } = DIAGNOSTIC_TOPOLOGY_SUMMARY_CHIPS.run(DIAGNOSTIC_TOPOLOGY_SUMMARY_TABLE, {
    daemonDisplayName,
    relayHttpsOk,
    relayHttpsRttMs,
    relayDaemonObserved: Boolean(relayDaemonObs),
    relayDaemonOnline: Boolean(relayDaemonObs?.relayOnline),
    reachableDirectProbes: reachableDirects,
    p2pReady,
    turnReady,
  });

  const topology: DiagnosticTopologySummary = {
    clientNode: {
      label: CLIENT_PLATFORM_LABEL_TABLE[input.clientPlatform],
      publicIpv4,
      relayLoggedIn: Boolean(input.hasRelayAccount),
    },
    relayNode: {
      label: relayHostLabel,
      reachable: relayHttpsOk,
      rttMs: relayHttpsRttMs,
      turnRelayIp,
      turnRttMs: turnCheck?.rttMs ?? null,
    },
    daemonNode: {
      label: daemonDisplayName,
      hostId: relayDaemonObs?.hostId ?? input.targetDaemonHostId ?? null,
      relayOnline: relayDaemonObs ? relayDaemonObs.relayOnline : null,
      relayLastSeenAgoSec: relayDaemonObs?.relayLastSeenAgoSec ?? null,
      advertisedEndpoints: (relayDaemonObs?.advertisedEndpoints ?? []).map((ep) => ({
        kind: ep.kind,
        address: ep.address,
      })),
    },
    relationshipSummary,
    links: topologyLinks,
  };

  const serverUploadUrl = reachableDaemonUrl || daemonBaseUrl || relayBaseUrl || null;

  return {
    schemaVersion: 'zterm-4layer-diag/v1',
    generatedAt: new Date().toISOString(),
    clientPlatform: input.clientPlatform,
    targetLabel: input.targetLabel || daemonBaseUrl || relayBaseUrl || 'local',
    serverUploadUrl,
    topology,
    layers,
    checks,
    metadata: {
      activePhase: input.activePhase ?? null,
      activeRoutePolicy: input.activeRoutePolicy ?? null,
      activeStreamId: input.activeStreamId ?? null,
      activeTargetTitle: input.activeTargetTitle ?? null,
    },
  };
}

export interface RelayWsDiagnosticsUploadOptions {
  wsDevicesUrl: string;
  accessToken: string;
  deviceId: string;
  deviceName?: string;
  timeoutMs?: number;
}

export async function uploadDiagnosticsReportViaRelayWs(
  report: FourLayerDiagnosticsReport,
  options: RelayWsDiagnosticsUploadOptions,
): Promise<DiagnosticsUploadResult> {
const wsBase = (options.wsDevicesUrl || '').trim();
const token = (options.accessToken || '').trim();
const deviceId = (options.deviceId || '').trim() || `diag-${report.clientPlatform}`;
return (!wsBase || !token) ? (() => {
    return { ok: false, serverUrl: wsBase, error: '未登录 Relay 账号或缺少 wsDevicesUrl' };
  })() : (typeof WebSocket === 'undefined') ? (() => {
    return { ok: false, serverUrl: wsBase, error: '当前环境不支持 WebSocket' };
  })() : (() => {
const sep = wsBase.includes('?') ? '&' : '?';
const url = `${wsBase}${sep}token=${encodeURIComponent(token)}&deviceId=${encodeURIComponent(deviceId)}&deviceName=${encodeURIComponent(options.deviceName || `${report.clientPlatform}-client`)}&platform=${encodeURIComponent(report.clientPlatform)}`;
const requestId = `diag-relay-${Date.now()}`;
const timeoutMs = Math.max(2000, options.timeoutMs ?? 6000);
return new Promise<DiagnosticsUploadResult>((resolve) => {
    let settled = false;
    let ws: WebSocket | null = null;
    const finish = (result: DiagnosticsUploadResult) => {
return (settled) ? (() => { return; })() : (() => {
settled = true;
clearTimeout(timer);
clearTimeout(ackTimer);
try {
        ws?.close(1000, 'diagnostics-uploaded');
      } catch {
        // ignore close errors
      }
resolve(result);
})();
};
    let ackTimer: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      finish({ ok: false, serverUrl: wsBase, error: `Relay WebSocket 上传超时 (${timeoutMs}ms)` });
    }, timeoutMs);

    try {
      ws = new WebSocket(url);
      ws.onopen = () => {
        try {
          ws?.send(JSON.stringify({
            type: 'client-debug-snapshot',
            payload: {
              deviceId,
              requestId,
              reason: 'four-layer-diagnostics-upload',
              snapshot: report,
            },
          }));
          ackTimer = setTimeout(() => {
            finish({
              ok: true,
              id: requestId,
              savedAt: new Date().toISOString(),
              serverUrl: wsBase,
            });
          }, 350);
        } catch (err) {
          finish({
            ok: false,
            serverUrl: wsBase,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      };
      ws.onmessage = (ev) => {
        try {
          const parsed = JSON.parse(String(ev.data)) as { type?: string; reason?: string };
          ((parsed?.type === 'relay-error') ? (() => {
            finish({
              ok: false,
              serverUrl: wsBase,
              error: parsed.reason || 'Relay 拒绝诊断上报',
            });
          })() : undefined);
        } catch {
          // ignore non-JSON frames
        }
      };
      ws.onerror = () => {
        finish({ ok: false, serverUrl: wsBase, error: 'Relay WebSocket 连接失败' });
      };
      ws.onclose = (ev) => {
        ((!settled && ev.code !== 1000) ? (() => {
          finish({ ok: false, serverUrl: wsBase, error: ev.reason || `Relay 连接关闭 (${ev.code})` });
        })() : undefined);
      };
    } catch (err) {
      finish({
        ok: false,
        serverUrl: wsBase,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
})();
}

export async function uploadFourLayerDiagnosticsReport(
  report: FourLayerDiagnosticsReport,
  options: {
    serverBaseUrl: string;
    authToken?: string | null;
    sendViaTransport?: (report: FourLayerDiagnosticsReport) => Promise<DiagnosticsUploadResult | null>;
    relayWs?: RelayWsDiagnosticsUploadOptions | null;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  },
): Promise<DiagnosticsUploadResult> {
for (let __policyOnce5 = (options.sendViaTransport) ? 1 : 0; __policyOnce5-- > 0;) {
    try {
      const viaTransport = await options.sendViaTransport!(report);
      for (let __policyOnce22 = (viaTransport && viaTransport.ok) ? 1 : 0; __policyOnce22-- > 0;) {
        return viaTransport!;
      }
    } catch {
      // Fall through to Relay WS / HTTP upload.
    }
  }
const base = normalizeDiagnosticBaseUrl(options.serverBaseUrl);
const tryHttp = async (): Promise<DiagnosticsUploadResult | null> => {
return (!base) ? (() => { return null; })() : (async () => {
const url = `${base}/api/v1/diagnostics/report`;
const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
const ctrl = new AbortController();
const timer = setTimeout(() => ctrl.abort(), options.timeoutMs ?? 4500);
try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      const token = options.authToken?.trim();
      ((token) ? (() => {
        headers.Authorization = `Bearer ${token}`;
      })() : undefined);
      const resp = await fetchFn(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(report),
        signal: ctrl.signal,
      });
      const text = await resp.text();
      let parsed: { ok?: boolean; id?: string; savedAt?: string; error?: string; message?: string } | null = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
      for (let __policyOnce24 = (!resp.ok) ? 1 : 0; __policyOnce24-- > 0;) {
        return {
          ok: false,
          status: resp.status,
          serverUrl: url,
          error: parsed?.error || parsed?.message || `HTTP ${resp.status}`,
        };
      }
      return {
        ok: true,
        id: parsed?.id,
        savedAt: parsed?.savedAt,
        status: resp.status,
        serverUrl: url,
      };
    } catch (err) {
      return {
        ok: false,
        serverUrl: url,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      clearTimeout(timer);
    }
})();
};
const uploadStrategy = DIAGNOSTIC_REPORT_UPLOAD_ROUTE_CHIPS.run(DIAGNOSTIC_REPORT_UPLOAD_TABLE, {
    checks: report.checks,
    normalizedHttpBaseUrl: base,
    relayWsDevicesUrl: options.relayWs?.wsDevicesUrl,
    relayWsAccessToken: options.relayWs?.accessToken,
  });
return (uploadStrategy === 'relay-ws-first-then-http' && options.relayWs) ? (async () => {
const relayRes = await uploadDiagnosticsReportViaRelayWs(report, options.relayWs!);
return (relayRes.ok) ? (() => {
      return relayRes;
    })() : (async () => {
const httpRes = await tryHttp();
return httpRes ?? relayRes;
})();
})() : (uploadStrategy === 'http-first-then-relay-ws' && options.relayWs) ? (async () => {
const httpRes = await tryHttp();
return (httpRes?.ok) ? (() => {
      return httpRes!;
    })() : (async () => {
return await uploadDiagnosticsReportViaRelayWs(report, options.relayWs!);
})();
})() : (async () => {
for (let __policyOnce6 = (uploadStrategy === 'http-only') ? 1 : 0; __policyOnce6-- > 0;) {
    const httpRes = await tryHttp();
    for (let __policyOnce25 = (httpRes) ? 1 : 0; __policyOnce25-- > 0;) {
      return httpRes!;
    }
  }
return {
    ok: false,
    serverUrl: '',
    error: '未配置可上传的服务器或 Relay 地址',
  };
})();
}

function summarizeCellsVerdict(cells: readonly PacketSizeProbeCellResult[]): PacketSizeMatrixVerdictOutcome {
const okCells = cells.filter((c) => c.ok);
return (okCells.length === 0) ? (() => {
    return {
      kind: 'underlying-link-loss',
      label: '通道不可达',
      detail: '所有包长探测均失败或超时',
    };
  })() : (() => {
const avgLoss = (list: readonly PacketSizeProbeCellResult[]) =>
    list.length > 0 ? list.reduce((s, c) => s + c.lossPct, 0) / list.length : 0;
const maxVal = (list: readonly PacketSizeProbeCellResult[], pick: (c: PacketSizeProbeCellResult) => number) =>
    list.length > 0 ? Math.max(...list.map(pick)) : 0;
return evaluatePacketSizeMatrixVerdict({
    smallLossPct: avgLoss(okCells.filter((c) => c.tier === 'small')),
    mediumLossPct: avgLoss(okCells.filter((c) => c.tier === 'medium')),
    largeLossPct: avgLoss(okCells.filter((c) => c.tier === 'large')),
    mtuEdgeLossPct: avgLoss(okCells.filter((c) => c.tier === 'mtu-edge')),
    lowRateLossPct: avgLoss(okCells.filter((c) => c.targetKbps <= 4000)),
    highRateLossPct: avgLoss(okCells.filter((c) => c.targetKbps > 4000)),
    jitterMs: maxVal(okCells, (c) => c.jitterMs),
    maxGapMs: maxVal(okCells, (c) => c.maxGapMs),
  });
})();
}

async function runHttpBurstProbeCell(
  baseUrl: string,
  pathPrefix: string,
  profile: PacketSizeProbeProfile,
  fetchFn: typeof fetch,
  timeoutMs = 8000,
): Promise<PacketSizeProbeCellResult> {
  const probeId = `${profile.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const url = `${normalizeDiagnosticBaseUrl(baseUrl)}${pathPrefix}?packetBytes=${profile.packetBytes}&targetKbps=${profile.targetKbps}&durationMs=${profile.durationMs}&probeId=${encodeURIComponent(probeId)}`;
  const startedAt = performance.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetchFn(url, { method: 'GET', cache: 'no-store', signal: ctrl.signal });
    for (let __policyOnce26 = (!resp.ok) ? 1 : 0; __policyOnce26-- > 0;) {
      return {
        id: profile.id, label: profile.label, tier: profile.tier,
        packetBytes: profile.packetBytes, targetKbps: profile.targetKbps,
        ok: false, sentPackets: 0, receivedPackets: 0, outOfOrderCount: 0,
        lossPct: 100, goodputMbps: 0, jitterMs: 0, maxGapMs: 0,
        elapsedMs: Math.round((performance.now() - startedAt) * 10) / 10,
        error: `HTTP ${resp.status}`,
      };
    }
    const plannedFrames = Number.parseInt(resp.headers.get('x-zterm-planned-frames') ?? '0', 10) || 0;
    const pkt = profile.packetBytes;
    let carry = new Uint8Array(0);
    let receivedPackets = 0;
    let receivedBytes = 0;
    let outOfOrderCount = 0;
    let lastSeq: number | null = null;
    let lastArrivalMs: number | null = null;
    let lastSentUs: bigint | null = null;
    let jitterMs = 0;
    let maxGapMs = 0;

    const processChunk = (chunk: Uint8Array) => {
      receivedBytes += chunk.byteLength;
      const merged = new Uint8Array(carry.byteLength + chunk.byteLength);
      merged.set(carry, 0);
      merged.set(chunk, carry.byteLength);
      const arrivalMs = performance.now() - startedAt;
      let offset = 0;
      while (merged.byteLength - offset >= pkt) {
        const view = new DataView(merged.buffer, merged.byteOffset + offset, pkt);
        ((view.getUint8(0) === 0x5a && view.getUint8(1) === 0x50
          && view.getUint8(2) === 0x52 && view.getUint8(3) === 0x42) ? (() => {
          const seq = view.getUint32(8, false);
          const sentUs = view.getBigUint64(12, false);
          ((lastSeq !== null && seq <= lastSeq) ? (() => { outOfOrderCount += 1; })() : undefined);
          lastSeq = seq;
          ((lastArrivalMs !== null && lastSentUs !== null) ? (() => {
            const gapMs = Math.max(0, arrivalMs - lastArrivalMs);
            ((gapMs > maxGapMs) ? (() => { maxGapMs = gapMs; })() : undefined);
            const d = Math.abs(gapMs - Number(sentUs - lastSentUs) / 1000);
            jitterMs += (d - jitterMs) / 16;
          })() : undefined);
          lastArrivalMs = arrivalMs;
          lastSentUs = sentUs;
          receivedPackets += 1;
        })() : undefined);
        offset += pkt;
      }
      carry = merged.slice(offset);
    };

    for (const __policyCond8 of [(resp.body?.getReader)]) { for (let __policyOnce8 = __policyCond8 ? 1 : 0; __policyOnce8-- > 0;) {
      const reader = resp.body!.getReader();
      __policyT4: while (true) {
        const { done, value } = await reader.read();
        for (let __policyOnce29 = (done) ? 1 : 0; __policyOnce29-- > 0;) { break __policyT4; }
        ((value) ? (() => { processChunk(value); })() : undefined);
      }
    } for (let __policyElse8 = __policyCond8 ? 0 : 1; __policyElse8-- > 0;) {
      processChunk(new Uint8Array(await resp.arrayBuffer()));
    } }
    const elapsedMs = Math.max(1, performance.now() - startedAt);
    const sentPackets = Math.max(plannedFrames, receivedPackets);
    const lossPct = sentPackets > 0 ? ((sentPackets - receivedPackets) * 100) / sentPackets : 0;
    const goodputMbps = (receivedBytes * 8) / (elapsedMs * 1000);
    return {
      id: profile.id, label: profile.label, tier: profile.tier,
      packetBytes: pkt, targetKbps: profile.targetKbps,
      ok: true, sentPackets, receivedPackets, outOfOrderCount,
      lossPct: Math.round(lossPct * 100) / 100,
      goodputMbps: Math.round(goodputMbps * 100) / 100,
      jitterMs: Math.round(jitterMs * 10) / 10,
      maxGapMs: Math.round(maxGapMs * 10) / 10,
      elapsedMs: Math.round(elapsedMs * 10) / 10,
    };
  } catch (err) {
    return {
      id: profile.id, label: profile.label, tier: profile.tier,
      packetBytes: profile.packetBytes, targetKbps: profile.targetKbps,
      ok: false, sentPackets: 0, receivedPackets: 0, outOfOrderCount: 0,
      lossPct: 100, goodputMbps: 0, jitterMs: 0, maxGapMs: 0,
      elapsedMs: Math.round((performance.now() - startedAt) * 10) / 10,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
  }
}

export type WebRtcMatrixProbeRunner = (
  mode: 'auto' | 'relay-only',
  profiles: readonly PacketSizeProbeProfile[],
) => Promise<{
  selectedPair?: string | null;
  pathClass?: string | null;
  cells: PacketSizeProbeCellResult[];
  error?: string;
}>;

export async function runThreeNodePacketSizeDebugMatrix(options: {
  relayBaseUrl?: string | null;
  daemonBaseUrl?: string | null;
  fetchImpl?: typeof fetch;
  runWebRtcProbe?: WebRtcMatrixProbeRunner;
  profiles?: readonly PacketSizeProbeProfile[];
}): Promise<ThreeNodeDebugProbeMatrix> {
  const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const fullProfiles = options.profiles ?? PACKET_SIZE_PROBE_PROFILE_TABLE;
  const httpProfiles = fullProfiles.filter((p) => p.id === 'small-4m' || p.id === 'medium-4m' || p.id === 'large-8m');
  const paths: PacketSizeProbePathResult[] = [];

  for (let __policyOnce31 = (options.relayBaseUrl) ? 1 : 0; __policyOnce31-- > 0;) {
    const cells: PacketSizeProbeCellResult[] = [];
    for (const p of httpProfiles) {
      cells.push(await runHttpBurstProbeCell(options.relayBaseUrl!, '/api/diagnostics/probe-burst', p, fetchFn));
    }
    paths.push({
      pathId: 'client-to-relay',
      label: 'Client ↔ Relay (TCP HTTP Burst)',
      cells,
      verdict: summarizeCellsVerdict(cells),
    });
  }

  for (let __policyOnce9 = (options.daemonBaseUrl) ? 1 : 0; __policyOnce9-- > 0;) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15000);
    try {
      const resp = await fetchFn(`${normalizeDiagnosticBaseUrl(options.daemonBaseUrl)}/api/v1/diagnostics/probe-relay`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          relayBaseUrl: options.relayBaseUrl || undefined,
          profiles: httpProfiles.map((p) => ({
            id: p.id, packetBytes: p.packetBytes, targetKbps: p.targetKbps, durationMs: p.durationMs,
          })),
        }),
        signal: ctrl.signal,
      });
      const data = (await resp.json()) as {
        ok?: boolean;
        error?: string;
        results?: Array<Partial<PacketSizeProbeCellResult> & { id?: string; packetBytes?: number; targetKbps?: number }>;
      };
      ((!resp.ok || !data.ok) ? (() => {
        throw new Error(data.error || `HTTP ${resp.status}`);
      })() : undefined);
      const cells: PacketSizeProbeCellResult[] = (data.results ?? []).map((r) => {
        const meta = httpProfiles.find((p) => p.id === r.id) ?? httpProfiles[0]!;
        return {
          id: r.id ?? meta.id,
          label: meta.label,
          tier: meta.tier,
          packetBytes: r.packetBytes ?? meta.packetBytes,
          targetKbps: r.targetKbps ?? meta.targetKbps,
          ok: Boolean(r.ok),
          sentPackets: r.sentPackets ?? 0,
          receivedPackets: r.receivedPackets ?? 0,
          outOfOrderCount: r.outOfOrderCount ?? 0,
          lossPct: r.lossPct ?? (r.ok ? 0 : 100),
          goodputMbps: r.goodputMbps ?? 0,
          jitterMs: r.jitterMs ?? 0,
          maxGapMs: r.maxGapMs ?? 0,
          elapsedMs: r.elapsedMs ?? 0,
          ...(r.error ? { error: r.error } : {}),
        };
      });
      paths.push({
        pathId: 'daemon-to-relay',
        label: 'Host Daemon ↔ Relay',
        cells,
        verdict: summarizeCellsVerdict(cells),
      });
    } catch (err) {
      paths.push({
        pathId: 'daemon-to-relay',
        label: 'Host Daemon ↔ Relay',
        cells: [],
        verdict: { kind: 'underlying-link-loss', label: '测试失败', detail: err instanceof Error ? err.message : String(err) },
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      clearTimeout(timer);
    }

    const directCells: PacketSizeProbeCellResult[] = [];
    for (const p of httpProfiles) {
      directCells.push(await runHttpBurstProbeCell(options.daemonBaseUrl!, '/api/v1/diagnostics/probe-burst', p, fetchFn));
    }
    paths.push({
      pathId: 'client-to-daemon-direct',
      label: 'Client ↔ Daemon 直连 (Tailscale/LAN)',
      cells: directCells,
      verdict: summarizeCellsVerdict(directCells),
    });
  }

  for (let __policyOnce33 = (options.runWebRtcProbe) ? 1 : 0; __policyOnce33-- > 0;) {
    for (const mode of ['auto', 'relay-only'] as const) {
      const label = mode === 'auto'
        ? 'WebRTC Auto (P2P/Tailscale UDP 大小包)'
        : 'WebRTC TURN (relay-only UDP 大小包)';
      try {
        const res = await options.runWebRtcProbe!(mode, fullProfiles);
        paths.push({
          pathId: mode === 'auto' ? 'webrtc-auto' : 'webrtc-turn',
          label,
          selectedPair: res.selectedPair ?? null,
          pathClass: res.pathClass ?? null,
          cells: res.cells,
          verdict: summarizeCellsVerdict(res.cells),
          ...(res.error ? { error: res.error } : {}),
        });
      } catch (err) {
        paths.push({
          pathId: mode === 'auto' ? 'webrtc-auto' : 'webrtc-turn',
          label,
          cells: [],
          verdict: { kind: 'underlying-link-loss', label: '测试失败', detail: err instanceof Error ? err.message : String(err) },
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  return {
    generatedAt: new Date().toISOString(),
    paths,
  };
}

export interface BackgroundRouteProbeHandle {
  stop: () => void;
  runOnce: () => Promise<ThreeNodeDebugProbeMatrix>;
  getLatest: () => ThreeNodeDebugProbeMatrix | null;
}

/**
 * Lightweight periodic background probe runner that refreshes path goodput/loss/RTT
 * without saturating the link (uses only the small + medium low-rate cells).
 */
export function startBackgroundPathProbeScheduler(options: {
  relayBaseUrl?: string | null;
  daemonBaseUrl?: string | null;
  intervalMs?: number;
  fetchImpl?: typeof fetch;
  onUpdate?: (matrix: ThreeNodeDebugProbeMatrix) => void;
}): BackgroundRouteProbeHandle {
  const intervalMs = Math.max(60_000, options.intervalMs ?? 300_000);
  const lightProfiles = PACKET_SIZE_PROBE_PROFILE_TABLE.filter(
    (p) => p.id === 'small-4m' || p.id === 'medium-4m',
  );
  let stopped = false;
  let inFlight = false;
  let latest: ThreeNodeDebugProbeMatrix | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;

  const runOnce = async (): Promise<ThreeNodeDebugProbeMatrix> => {
return (inFlight && latest) ? (() => { return latest; })() : (async () => {
inFlight = true;
try {
      const matrix = await runThreeNodePacketSizeDebugMatrix({
        relayBaseUrl: options.relayBaseUrl,
        daemonBaseUrl: options.daemonBaseUrl,
        fetchImpl: options.fetchImpl,
        profiles: lightProfiles,
      });
      latest = matrix;
      ((!stopped) ? (() => { options.onUpdate?.(matrix); })() : undefined);
      return matrix;
    } finally {
      inFlight = false;
    }
})();
};

  timer = setInterval(() => {
    ((!stopped && !inFlight) ? (() => {
      void runOnce().catch(() => {});
    })() : undefined);
  }, intervalMs);

  return {
    stop: () => {
      stopped = true;
      ((timer) ? (() => {
        clearInterval(timer);
        timer = null;
      })() : undefined);
    },
    runOnce,
    getLatest: () => latest,
  };
}
