import {
  createStorageSchemaTable,
  runFourLayerNetworkDiagnostics,
  uploadFourLayerDiagnosticsReport,
  type BridgeSettings,
  type DiagnosticsUploadResult,
  type FourLayerDiagnosticsReport,
} from '@zterm/shared';
import { readMacRelayAccount } from '../server-directory/MacRelayAccount';
import { buildIceServersFromBridgeSettings } from './mac-remote-window-stage-helpers';
import type { MacRemoteWindowRoutePolicy } from './MacRemoteWindowClient';
import {
  MAC_DIAG_SELF_TEST_PROBE_VERDICT_CHIPS,
  MAC_DIAG_SELF_TEST_PROBE_VERDICT_TABLE,
  MAC_DIAG_STORE_FLUSH_AND_CACHE_CHIPS,
  MAC_DIAG_STORE_FLUSH_AND_CACHE_TABLE,
  MAC_DIAG_TARGET_IDENTITY_CHIPS,
  MAC_DIAG_TARGET_IDENTITY_TABLE,
  MAC_DIAG_UPLOAD_ROUTE_CHIPS,
  MAC_DIAG_UPLOAD_ROUTE_TABLE,
} from '../../operators/mac-network-diagnostics-chips';

export interface MacDiagnosticProbeResult {
  id: 'relay-https' | 'webrtc-stun-ipv4' | 'webrtc-stun-ipv6' | 'webrtc-turn-relay';
  label: string;
  ok: boolean;
  rttMs: number | null;
  detail: string;
  testedAt: number;
}

export interface MacConnectionHistoryEntry {
  at: number;
  iso: string;
  kind: string;
  message: string;
  streamId?: string | null;
  routePolicy?: MacRemoteWindowRoutePolicy;
}

export interface MacClientDiagnosticsStatsSnapshot {
  sampledAt: number;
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
  lossAttribution?: string | null;
  diagnosis?: string | null;
}

export interface MacClientDiagnosticsReport {
  updatedAt: string;
  routePolicy: MacRemoteWindowRoutePolicy;
  phase: string;
  activeStreamId: string | null;
  activeTargetTitle: string | null;
  relaySummary: {
    hasAccount: boolean;
    relayBaseUrl: string;
    hasTurnUrl: boolean;
    turnUrlRedacted: string;
    hasTurnUsername: boolean;
    hasTurnCredential: boolean;
  };
  iceServersConfigured: {
    autoCount: number;
    relayOnlyCount: number;
    urls: string[];
  };
  latestStats: MacClientDiagnosticsStatsSnapshot | null;
  probes: MacDiagnosticProbeResult[];
  history: MacConnectionHistoryEntry[];
}

const MAX_HISTORY_ENTRIES = 80;
const STORAGE_KEY = 'zterm:mac:client-diagnostics:v1';

const MAC_NETWORK_DIAGNOSTICS_STORAGE_TABLE = createStorageSchemaTable({
  snapshot: {
    kind: 'custom',
    key: STORAGE_KEY,
    fallback: {
      probes: [] as MacDiagnosticProbeResult[],
      history: [] as MacConnectionHistoryEntry[],
    },
    parse: (raw) => {
      if (!raw) return { probes: [], history: [] };
      const parsed = JSON.parse(raw) as Partial<MacClientDiagnosticsReport>;
      return {
        probes: Array.isArray(parsed.probes) ? parsed.probes : [],
        history: Array.isArray(parsed.history) ? parsed.history.slice(-MAX_HISTORY_ENTRIES) : [],
      };
    },
    serialize: (value) => JSON.stringify(value),
  },
});

async function gatherCandidatesWithTimeout(
  iceServers: RTCIceServer[],
  iceTransportPolicy: RTCIceTransportPolicy,
  timeoutMs = 3500,
): Promise<{ candidates: string[]; firstCandidateMs: number | null; error: string | null }> {
  if (typeof RTCPeerConnection === 'undefined') {
    return { candidates: [], firstCandidateMs: null, error: 'RTCPeerConnection unavailable' };
  }
  const pc = new RTCPeerConnection({ iceServers, iceTransportPolicy });
  const startedAt = Date.now();
  const candidates: string[] = [];
  let firstCandidateMs: number | null = null;
  try {
    pc.createDataChannel('zterm-diag');
    const done = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      pc.onicecandidate = (ev) => {
        if (ev.candidate?.candidate) {
          if (firstCandidateMs === null) {
            firstCandidateMs = Date.now() - startedAt;
          }
          candidates.push(ev.candidate.candidate);
          if (
            iceTransportPolicy === 'relay'
            && ev.candidate.candidate.includes(' typ relay')
          ) {
            clearTimeout(timer);
            resolve();
          }
        } else if (ev.candidate === null) {
          clearTimeout(timer);
          resolve();
        }
      };
      pc.onicegatheringstatechange = () => {
        if (pc.iceGatheringState === 'complete') {
          clearTimeout(timer);
          resolve();
        }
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
    try { pc.close(); } catch { /* ignore */ }
  }
}

function extractCandidateIp(cand: string): string {
  const parts = cand.trim().split(/\s+/);
  return parts[4] || '';
}

export async function runMacNetworkSelfTest(
  bridgeSettings?: BridgeSettings,
): Promise<MacDiagnosticProbeResult[]> {
  const now = Date.now();
  const relayAccount = readMacRelayAccount();
  const relayBaseUrl = (
    bridgeSettings?.traversalRelay?.relayBaseUrl?.trim()
    || relayAccount?.relayBaseUrl?.trim()
    || ''
  ).replace(/\/+$/, '');

  // 1. Relay HTTPS reachability
  const relayProbe: MacDiagnosticProbeResult = await (async () => {
    const preflight = MAC_DIAG_SELF_TEST_PROBE_VERDICT_CHIPS.run(
      MAC_DIAG_SELF_TEST_PROBE_VERDICT_TABLE,
      {
        probeKind: 'relay-https',
        hasPrerequisiteConfig: Boolean(relayBaseUrl),
        hasRuntimeError: false,
        targetConfirmed: false,
      },
    );
    if (preflight.detailMode === 'relay-missing-base-endpoint') {
      return {
        id: 'relay-https',
        label: 'Relay HTTPS 信令',
        ok: preflight.ok,
        rttMs: null,
        detail: '未配置 Relay 地址',
        testedAt: now,
      };
    }
    const t0 = Date.now();
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4000);
      const resp = await fetch(`${relayBaseUrl}/updates/latest.json`, {
        method: 'GET',
        cache: 'no-store',
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      const rttMs = Date.now() - t0;
      const verdict = MAC_DIAG_SELF_TEST_PROBE_VERDICT_CHIPS.run(
        MAC_DIAG_SELF_TEST_PROBE_VERDICT_TABLE,
        {
          probeKind: 'relay-https',
          hasPrerequisiteConfig: true,
          hasRuntimeError: false,
          targetConfirmed: resp.ok,
        },
      );
      return {
        id: 'relay-https',
        label: 'Relay HTTPS 信令',
        ok: verdict.ok,
        rttMs: verdict.includeRtt ? rttMs : null,
        detail:
          verdict.detailMode === 'relay-http-ok'
            ? `HTTP ${resp.status} (${rttMs}ms)`
            : `HTTP ${resp.status}`,
        testedAt: Date.now(),
      };
    } catch (err) {
      const verdict = MAC_DIAG_SELF_TEST_PROBE_VERDICT_CHIPS.run(
        MAC_DIAG_SELF_TEST_PROBE_VERDICT_TABLE,
        {
          probeKind: 'relay-https',
          hasPrerequisiteConfig: true,
          hasRuntimeError: true,
          targetConfirmed: false,
        },
      );
      return {
        id: 'relay-https',
        label: 'Relay HTTPS 信令',
        ok: verdict.ok,
        rttMs: verdict.includeRtt ? Date.now() - t0 : null,
        detail: err instanceof Error ? err.message : String(err),
        testedAt: Date.now(),
      };
    }
  })();

  // 2 & 3. WebRTC UDP STUN (IPv4 & IPv6)
  const stunServers = buildIceServersFromBridgeSettings(bridgeSettings, 'webrtc-udp-ipv4');
  const stunGather = await gatherCandidatesWithTimeout(stunServers, 'all', 3500);
  const ipv4Srflx = stunGather.candidates.filter((c) => {
    const ip = extractCandidateIp(c);
    return !ip.includes(':') && c.includes(' typ srflx');
  });
  const ipv4Host = stunGather.candidates.filter((c) => {
    const ip = extractCandidateIp(c);
    return !ip.includes(':') && c.includes(' typ host');
  });
  const ipv6Udp = stunGather.candidates.filter((c) => {
    const ip = extractCandidateIp(c);
    return ip.includes(':') && /\budp\b/i.test(c);
  });

  const stunV4Verdict = MAC_DIAG_SELF_TEST_PROBE_VERDICT_CHIPS.run(
    MAC_DIAG_SELF_TEST_PROBE_VERDICT_TABLE,
    {
      probeKind: 'webrtc-stun-ipv4',
      hasPrerequisiteConfig: true,
      hasRuntimeError: Boolean(stunGather.error),
      targetConfirmed: ipv4Srflx.length > 0,
    },
  );
  const stunIpv4Probe: MacDiagnosticProbeResult = {
    id: 'webrtc-stun-ipv4',
    label: 'WebRTC IPv4 UDP 打洞 (STUN)',
    ok: stunV4Verdict.ok,
    rttMs: stunV4Verdict.includeRtt ? stunGather.firstCandidateMs : null,
    detail:
      stunV4Verdict.detailMode === 'stun-v4-gather-error'
        ? `错误: ${stunGather.error}`
        : stunV4Verdict.detailMode === 'stun-v4-srflx-ok'
          ? `srflx=${ipv4Srflx.map(extractCandidateIp).slice(0, 2).join(', ')} (host=${ipv4Host.length})`
          : `未获取到公网 IPv4 srflx (host=${ipv4Host.length})`,
    testedAt: Date.now(),
  };

  const stunV6Verdict = MAC_DIAG_SELF_TEST_PROBE_VERDICT_CHIPS.run(
    MAC_DIAG_SELF_TEST_PROBE_VERDICT_TABLE,
    {
      probeKind: 'webrtc-stun-ipv6',
      hasPrerequisiteConfig: true,
      hasRuntimeError: false,
      targetConfirmed: ipv6Udp.length > 0,
    },
  );
  const stunIpv6Probe: MacDiagnosticProbeResult = {
    id: 'webrtc-stun-ipv6',
    label: 'WebRTC IPv6 UDP',
    ok: stunV6Verdict.ok,
    rttMs: stunV6Verdict.includeRtt ? stunGather.firstCandidateMs : null,
    detail:
      stunV6Verdict.detailMode === 'stun-v6-udp-ok'
        ? `IPv6 UDP 候选 ${ipv6Udp.length} 个 (${extractCandidateIp(ipv6Udp[0]!)})`
        : '当前网络无可用 IPv6 UDP 候选',
    testedAt: Date.now(),
  };

  // 4. WebRTC Relay TURN Allocation
  const relayServers = buildIceServersFromBridgeSettings(bridgeSettings, 'relay-only');
  const turnProbe: MacDiagnosticProbeResult = await (async () => {
    const preflight = MAC_DIAG_SELF_TEST_PROBE_VERDICT_CHIPS.run(
      MAC_DIAG_SELF_TEST_PROBE_VERDICT_TABLE,
      {
        probeKind: 'webrtc-turn-relay',
        hasPrerequisiteConfig: relayServers.length > 0,
        hasRuntimeError: false,
        targetConfirmed: false,
      },
    );
    if (preflight.detailMode === 'turn-missing-ice-servers') {
      return {
        id: 'webrtc-turn-relay',
        label: 'Relay TURN 中继分配',
        ok: preflight.ok,
        rttMs: null,
        detail: '未获取到 TURN 服务器凭据 (iceServers=0)',
        testedAt: now,
      };
    }
    const turnGather = await gatherCandidatesWithTimeout(relayServers, 'relay', 4000);
    const relayCands = turnGather.candidates.filter((c) => c.includes(' typ relay'));
    const verdict = MAC_DIAG_SELF_TEST_PROBE_VERDICT_CHIPS.run(
      MAC_DIAG_SELF_TEST_PROBE_VERDICT_TABLE,
      {
        probeKind: 'webrtc-turn-relay',
        hasPrerequisiteConfig: true,
        hasRuntimeError: Boolean(turnGather.error),
        targetConfirmed: relayCands.length > 0,
      },
    );
    return {
      id: 'webrtc-turn-relay',
      label: 'Relay TURN 中继分配',
      ok: verdict.ok,
      rttMs: verdict.includeRtt ? turnGather.firstCandidateMs : null,
      detail:
        verdict.detailMode === 'turn-gather-error'
          ? `错误: ${turnGather.error}`
          : verdict.detailMode === 'turn-relay-allocated'
            ? `中继已分配 ${extractCandidateIp(relayCands[0]!)} (${turnGather.firstCandidateMs ?? '--'}ms)`
            : 'TURN 分配超时（未返回 typ relay 候选）',
      testedAt: Date.now(),
    };
  })();

  const results = [relayProbe, stunIpv4Probe, stunIpv6Probe, turnProbe];
  macDiagnosticsStore.setProbes(results, bridgeSettings);
  return results;
}

function buildHttpUrlForHostPort(host: string, port?: number | null): string {
  const trimmed = host.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed.replace(/\/+$/, '');
  }
  const safePort = typeof port === 'number' && Number.isFinite(port) && port > 0 ? port : 3333;
  const formattedHost = trimmed.includes(':') && !trimmed.startsWith('[') ? `[${trimmed}]` : trimmed;
  return `http://${formattedHost}:${safePort}`;
}

function resolveMacDaemonCandidates(
  bridgeSettings?: BridgeSettings,
  activeRemoteIp?: string | null,
  activePathLabel?: string | null,
): Array<{ id: string; label: string; url: string }> {
  const port = bridgeSettings?.targetPort ?? 3333;
  const candidates: Array<{ id: string; label: string; url: string }> = [];
  const seen = new Set<string>();
  const add = (id: string, label: string, rawHost: string | null | undefined, customPort?: number | null) => {
    if (!rawHost) return;
    const url = buildHttpUrlForHostPort(rawHost, customPort ?? port);
    if (!url || seen.has(url)) return;
    seen.add(url);
    candidates.push({ id, label, url });
  };

  // 1. Prioritize the actual currently-connected remote IP (e.g. Tailscale 100.66.1.82)
  if (activeRemoteIp && activeRemoteIp.trim()) {
    const tag = activePathLabel ? `当前通道 ${activePathLabel}` : '当前活跃通道';
    add('active', `Daemon (${tag})`, activeRemoteIp, port);
  }
  // 2. Configured targetHost (e.g. LAN 192.168.0.3 or Tailscale preset)
  if (bridgeSettings?.targetHost) {
    add('configured', 'Daemon (配置直连)', bridgeSettings.targetHost, port);
  }
  // 3. Any additional saved server presets matching the same host/daemon
  for (const server of bridgeSettings?.servers ?? []) {
    if (server.targetHost) {
      add(`preset-${server.id}`, `Daemon (${server.name || server.targetHost})`, server.targetHost, server.targetPort ?? port);
    }
  }
  return candidates;
}

export async function runMacFourLayerDiagnostics(
  bridgeSettings?: BridgeSettings,
): Promise<FourLayerDiagnosticsReport> {
  const effectiveSettings = bridgeSettings ?? macDiagnosticsStore.getBridgeSettings();
  const relayAccount = readMacRelayAccount();
  const relayBaseUrl = (
    effectiveSettings?.traversalRelay?.relayBaseUrl?.trim()
    || relayAccount?.relayBaseUrl?.trim()
    || ''
  ).replace(/\/+$/, '');
  const current = macDiagnosticsStore.getReport();
  const daemonCandidates = resolveMacDaemonCandidates(
    effectiveSettings,
    current.latestStats?.remoteIp,
    current.latestStats?.pathLabel,
  );
  const daemonBaseUrl = daemonCandidates[0]?.url ?? '';
  const stunIceServers = buildIceServersFromBridgeSettings(effectiveSettings, 'webrtc-udp-ipv4');
  const relayIceServers = buildIceServersFromBridgeSettings(effectiveSettings, 'relay-only');
  const relayAccessToken = effectiveSettings?.traversalRelay?.accessToken || relayAccount?.accessToken || null;
  const rawTargetHost = (effectiveSettings?.targetHost || '').trim();
  const isRawIpHost = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(rawTargetHost) || rawTargetHost.includes(':');
  const matchedServer = (effectiveSettings?.servers ?? []).find((s) =>
    (s.targetHost && rawTargetHost && s.targetHost.trim() === rawTargetHost)
    || (current.latestStats?.remoteIp && s.targetHost?.trim() === current.latestStats.remoteIp.trim()),
  );
  const matchedServerAny = matchedServer as (typeof matchedServer & { daemonHostId?: string; relayHostId?: string }) | undefined;
  const matchedDaemonHostId = matchedServerAny?.daemonHostId?.trim() || '';
  const matchedRelayHostId = matchedServerAny?.relayHostId?.trim() || '';
  const matchedServerName = matchedServer?.name?.trim() || '';
  const hasNonDesktopActiveTitle = Boolean(
    current.activeTargetTitle && current.activeTargetTitle !== '桌面全屏',
  );
  const sharedIdentityFacts = {
    hasMatchedServerDaemonHostId: Boolean(matchedDaemonHostId),
    hasMatchedServerRelayHostId: Boolean(matchedRelayHostId),
    hasRawTargetHost: Boolean(rawTargetHost),
    isRawIpHost,
    hasMatchedServerName: Boolean(matchedServerName),
    hasNonDesktopActiveTargetTitle: hasNonDesktopActiveTitle,
    hasDaemonBaseEndpoint: Boolean(daemonBaseUrl),
    hasRelayBaseEndpoint: Boolean(relayBaseUrl),
  };
  const daemonHostSource = MAC_DIAG_TARGET_IDENTITY_CHIPS.run(
    MAC_DIAG_TARGET_IDENTITY_TABLE,
    { mode: 'daemon-host-id', ...sharedIdentityFacts },
  );
  const targetDaemonHostId =
    daemonHostSource === 'matched-daemon-host-id'
      ? matchedDaemonHostId
      : daemonHostSource === 'matched-relay-host-id'
        ? matchedRelayHostId
        : daemonHostSource === 'raw-target-hostname'
          ? rawTargetHost
          : null;
  const targetLabelSource = MAC_DIAG_TARGET_IDENTITY_CHIPS.run(
    MAC_DIAG_TARGET_IDENTITY_TABLE,
    { mode: 'target-label', ...sharedIdentityFacts },
  );
  const resolvedTargetLabel =
    targetLabelSource === 'matched-server-name'
      ? matchedServerName
      : targetLabelSource === 'active-target-title'
        ? (current.activeTargetTitle ?? 'Mac 客户端')
        : targetLabelSource === 'daemon-base-endpoint'
          ? daemonBaseUrl
          : targetLabelSource === 'relay-base-endpoint'
            ? relayBaseUrl
            : 'Mac 客户端';
  const report = await runFourLayerNetworkDiagnostics({
    clientPlatform: 'mac',
    targetLabel: resolvedTargetLabel,
    relayBaseUrl,
    daemonBaseUrl,
    daemonCandidates,
    authToken: effectiveSettings?.targetAuthToken || relayAccount?.accessToken || null,
    relayAccessToken,
    targetDaemonHostId,
    hasRelayAccount: current.relaySummary.hasAccount,
    hasTurnCredentials: current.relaySummary.hasTurnUrl && current.relaySummary.hasTurnUsername && current.relaySummary.hasTurnCredential,
    stunIceServers,
    relayIceServers,
    activePhase: current.phase,
    activeRoutePolicy: current.routePolicy,
    activeStreamId: current.activeStreamId,
    activeTargetTitle: current.activeTargetTitle,
    latestStats: current.latestStats
      ? {
          rttMs: current.latestStats.rttMs,
          packetLossPct: current.latestStats.packetLossPct,
          fps: current.latestStats.fps,
          width: current.latestStats.width,
          height: current.latestStats.height,
          pathLabel: current.latestStats.pathLabel,
          diagnosis: current.latestStats.diagnosis,
        }
      : null,
  });
  const legacyProbes: MacDiagnosticProbeResult[] = report.checks
    .filter((c): c is typeof c & { id: MacDiagnosticProbeResult['id'] } =>
      c.id === 'relay-https'
      || c.id === 'webrtc-stun-ipv4'
      || c.id === 'webrtc-stun-ipv6'
      || c.id === 'webrtc-turn-relay')
    .map((c) => ({
      id: c.id,
      label: c.label,
      ok: c.ok,
      rttMs: c.rttMs,
      detail: c.detail,
      testedAt: c.testedAt,
    }));
  if (legacyProbes.length > 0) {
    macDiagnosticsStore.setProbes(legacyProbes, effectiveSettings);
  }
  macDiagnosticsStore.setFourLayerReport(report);
  return report;
}

export async function sendMacDiagnosticsToServer(
  report: FourLayerDiagnosticsReport,
  bridgeSettings?: BridgeSettings,
): Promise<DiagnosticsUploadResult> {
  const effectiveSettings = bridgeSettings ?? macDiagnosticsStore.getBridgeSettings();
  const relayAccount = readMacRelayAccount();
  const current = macDiagnosticsStore.getReport();
  const daemonCandidates = resolveMacDaemonCandidates(
    effectiveSettings,
    current.latestStats?.remoteIp,
    current.latestStats?.pathLabel,
  );
  const relayBaseUrl = (
    effectiveSettings?.traversalRelay?.relayBaseUrl?.trim()
    || relayAccount?.relayBaseUrl?.trim()
    || ''
  ).replace(/\/+$/, '');
  const provenUploadEndpoint = report.serverUploadUrl || '';
  const firstDaemonEndpoint = daemonCandidates[0]?.url || '';
  const candidateEndpoint =
    provenUploadEndpoint || firstDaemonEndpoint || relayBaseUrl;
  const wsDevicesUrl = effectiveSettings?.traversalRelay?.wsDevicesUrl || relayAccount?.wsDevicesUrl || '';
  const relayAccessToken = effectiveSettings?.traversalRelay?.accessToken || relayAccount?.accessToken || '';
  const uploadRoute = MAC_DIAG_UPLOAD_ROUTE_CHIPS.run(
    MAC_DIAG_UPLOAD_ROUTE_TABLE,
    {
      hasProvenReportEndpoint: Boolean(provenUploadEndpoint),
      hasDaemonCandidateEndpoint: Boolean(firstDaemonEndpoint),
      hasRelayBaseEndpoint: Boolean(relayBaseUrl),
      selectedEndpointMatchesRelayBase: Boolean(
        relayBaseUrl && candidateEndpoint === relayBaseUrl,
      ),
      hasRelayWsEndpoint: Boolean(wsDevicesUrl),
      hasRelayAccessToken: Boolean(relayAccessToken),
    },
  );
  const serverBaseUrl =
    uploadRoute.endpointSource === 'proven-report-endpoint'
      ? provenUploadEndpoint
      : uploadRoute.endpointSource === 'first-daemon-candidate'
        ? firstDaemonEndpoint
        : uploadRoute.endpointSource === 'relay-base-endpoint'
          ? relayBaseUrl
          : '';
  const authToken =
    uploadRoute.authTokenOrder === 'relay-token-then-target-token'
      ? (relayAccount?.accessToken || effectiveSettings?.targetAuthToken || null)
      : (effectiveSettings?.targetAuthToken || null);
  const relayWs = uploadRoute.enableRelayWsFallback
    ? {
        wsDevicesUrl,
        accessToken: relayAccessToken,
        deviceId: effectiveSettings?.traversalRelay?.deviceId || 'zterm-mac-diag',
        deviceName: effectiveSettings?.traversalRelay?.deviceName || 'Mac Client',
      }
    : null;
  return uploadFourLayerDiagnosticsReport(report, {
    serverBaseUrl,
    authToken,
    relayWs,
    sendViaTransport: async (payload) => macDiagnosticsStore.sendReportViaLiveTransport(payload),
  });
}

class MacDiagnosticsStore {
  private routePolicy: MacRemoteWindowRoutePolicy = 'auto';
  private phase = 'idle';
  private activeStreamId: string | null = null;
  private activeTargetTitle: string | null = null;
  private latestStats: MacClientDiagnosticsStatsSnapshot | null = null;
  private probes: MacDiagnosticProbeResult[] = [];
  private fourLayerReport: FourLayerDiagnosticsReport | null = null;
  private history: MacConnectionHistoryEntry[] = [];
  private lastDiskFlushAt = 0;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private bridgeSettingsRef: BridgeSettings | undefined;
  private liveTransportSender: ((message: unknown) => boolean) | null = null;
  private autoProbeStarted = false;

  constructor() {
    this.restoreFromStorage();
  }

  private restoreFromStorage() {
    const saved = MAC_NETWORK_DIAGNOSTICS_STORAGE_TABLE.snapshot.read();
    this.history = saved.history;
    this.probes = saved.probes;
  }

  setBridgeSettings(settings?: BridgeSettings) {
    this.bridgeSettingsRef = settings;
  }

  setLiveTransportSender(sender: ((message: unknown) => boolean) | null) {
    this.liveTransportSender = sender;
  }

  async sendReportViaLiveTransport(report: FourLayerDiagnosticsReport): Promise<DiagnosticsUploadResult | null> {
    if (!this.liveTransportSender) return null;
    const requestId = `diag-ws-${Date.now()}`;
    const sent = this.liveTransportSender({
      type: 'diagnostics-report-upload',
      payload: {
        requestId,
        report,
      },
    });
    if (!sent) return null;
    return {
      ok: true,
      id: requestId,
      savedAt: new Date().toISOString(),
      serverUrl: 'relay-mux://diagnostics-report-upload',
    };
  }

  getBridgeSettings(): BridgeSettings | undefined {
    return this.bridgeSettingsRef;
  }

  setFourLayerReport(report: FourLayerDiagnosticsReport) {
    this.fourLayerReport = report;
    this.scheduleFlush(true);
  }

  getFourLayerReport(): FourLayerDiagnosticsReport | null {
    return this.fourLayerReport;
  }

  maybeRunInitialAutoProbe(settings?: BridgeSettings) {
    if (settings) this.bridgeSettingsRef = settings;
    if (this.autoProbeStarted || typeof window === 'undefined') return;
    this.autoProbeStarted = true;
    void runMacNetworkSelfTest(this.bridgeSettingsRef);
  }

  recordEvent(entry: {
    kind: string;
    message: string;
    streamId?: string | null;
    routePolicy?: MacRemoteWindowRoutePolicy;
    phase?: string;
    activeTargetTitle?: string | null;
  }) {
    if (entry.routePolicy) this.routePolicy = entry.routePolicy;
    if (entry.phase) this.phase = entry.phase;
    if (entry.streamId !== undefined) this.activeStreamId = entry.streamId;
    if (entry.activeTargetTitle !== undefined) this.activeTargetTitle = entry.activeTargetTitle;
    const now = Date.now();
    this.history = [
      ...this.history.slice(-(MAX_HISTORY_ENTRIES - 1)),
      {
        at: now,
        iso: new Date(now).toISOString(),
        kind: entry.kind,
        message: entry.message,
        streamId: entry.streamId ?? this.activeStreamId,
        routePolicy: entry.routePolicy ?? this.routePolicy,
      },
    ];
    this.scheduleFlush(true);
  }

  recordStats(
    stats: Omit<MacClientDiagnosticsStatsSnapshot, 'sampledAt'>,
    meta?: { routePolicy?: MacRemoteWindowRoutePolicy; phase?: string; streamId?: string | null; targetTitle?: string | null },
  ) {
    if (meta?.routePolicy) this.routePolicy = meta.routePolicy;
    if (meta?.phase) this.phase = meta.phase;
    if (meta?.streamId !== undefined) this.activeStreamId = meta.streamId;
    if (meta?.targetTitle !== undefined) this.activeTargetTitle = meta.targetTitle;
    this.latestStats = { ...stats, sampledAt: Date.now() };
    this.scheduleFlush(false);
  }

  setProbes(probes: MacDiagnosticProbeResult[], settings?: BridgeSettings) {
    if (settings) this.bridgeSettingsRef = settings;
    this.probes = probes;
    this.scheduleFlush(true);
  }

  getReport(): MacClientDiagnosticsReport {
    const relayAccount = readMacRelayAccount();
    const autoServers = buildIceServersFromBridgeSettings(this.bridgeSettingsRef, 'auto');
    const relayOnlyServers = buildIceServersFromBridgeSettings(this.bridgeSettingsRef, 'relay-only');
    const urls = autoServers.flatMap((s) => (Array.isArray(s.urls) ? s.urls : [s.urls]));
    const turnUrl = this.bridgeSettingsRef?.traversalRelay?.turnUrl?.trim()
      || this.bridgeSettingsRef?.turnServerUrl?.trim()
      || relayAccount?.turnUrl?.trim()
      || '';
    return {
      updatedAt: new Date().toISOString(),
      routePolicy: this.routePolicy,
      phase: this.phase,
      activeStreamId: this.activeStreamId,
      activeTargetTitle: this.activeTargetTitle,
      relaySummary: {
        hasAccount: Boolean(relayAccount?.accessToken),
        relayBaseUrl: this.bridgeSettingsRef?.traversalRelay?.relayBaseUrl || relayAccount?.relayBaseUrl || '',
        hasTurnUrl: Boolean(turnUrl),
        turnUrlRedacted: turnUrl,
        hasTurnUsername: Boolean(
          this.bridgeSettingsRef?.traversalRelay?.turnUsername
          || this.bridgeSettingsRef?.turnUsername
          || relayAccount?.turnUsername,
        ),
        hasTurnCredential: Boolean(
          this.bridgeSettingsRef?.traversalRelay?.turnCredential
          || this.bridgeSettingsRef?.turnCredential
          || relayAccount?.turnCredential,
        ),
      },
      iceServersConfigured: {
        autoCount: autoServers.length,
        relayOnlyCount: relayOnlyServers.length,
        urls,
      },
      latestStats: this.latestStats,
      probes: this.probes,
      history: this.history,
    };
  }

  getReachabilityByHost(): Map<string, { ok: boolean; rttMs: number | null }> {
    const map = new Map<string, { ok: boolean; rttMs: number | null }>();
    const report = this.fourLayerReport;
    if (!report) return map;
    const ageMs = Date.now() - Date.parse(report.generatedAt);
    for (const check of report.checks) {
      const hostMatch = check.detail.match(/\((?:[^·]*·\s*)?([0-9a-fA-F.:]+)\)/);
      const host = hostMatch?.[1]?.trim().toLowerCase() || '';
      const prev = host ? map.get(host) : undefined;
      const cacheAction = MAC_DIAG_STORE_FLUSH_AND_CACHE_CHIPS.run(
        MAC_DIAG_STORE_FLUSH_AND_CACHE_TABLE,
        {
          mode: 'host-reachability',
          immediateFlushRequested: false,
          elapsedSinceLastFlushMs: 0,
          hasPendingFlushTimer: false,
          reportAgeMs: ageMs,
          isDaemonCheckId: check.id.startsWith('daemon-'),
          hasParsedHost: Boolean(host),
          hasExistingHostEntry: Boolean(prev),
          existingHostOk: Boolean(prev?.ok),
          candidateCheckOk: check.ok,
        },
      );
      if (cacheAction === 'skip-stale-report') {
        return map;
      }
      if (cacheAction === 'upsert-host-reachability' && host) {
        map.set(host, { ok: check.ok, rttMs: check.rttMs });
      }
    }
    return map;
  }

  getLastFourLayerTopology() {
    return this.fourLayerReport?.topology ?? null;
  }

  private scheduleFlush(immediate: boolean) {
    const now = Date.now();
    const elapsed = now - this.lastDiskFlushAt;
    const flushAction = MAC_DIAG_STORE_FLUSH_AND_CACHE_CHIPS.run(
      MAC_DIAG_STORE_FLUSH_AND_CACHE_TABLE,
      {
        mode: 'flush-schedule',
        immediateFlushRequested: immediate,
        elapsedSinceLastFlushMs: elapsed,
        hasPendingFlushTimer: Boolean(this.flushTimer),
        reportAgeMs: 0,
        isDaemonCheckId: false,
        hasParsedHost: false,
        hasExistingHostEntry: false,
        existingHostOk: false,
        candidateCheckOk: false,
      },
    );
    if (flushAction === 'flush-now-and-clear-timer') {
      if (this.flushTimer) {
        clearTimeout(this.flushTimer);
        this.flushTimer = null;
      }
      this.flushNow();
      return;
    }
    if (flushAction === 'arm-delayed-flush-timer') {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        this.flushNow();
      }, 8000 - elapsed);
    }
  }

  private flushNow() {
    this.lastDiskFlushAt = Date.now();
    const report = this.getReport();
    MAC_NETWORK_DIAGNOSTICS_STORAGE_TABLE.snapshot.write({
      probes: report.probes,
      history: report.history,
    });
    try {
      const api = (window as unknown as {
        ztermMac?: { diagnostics?: { writeReport?: (data: unknown) => Promise<unknown> } };
      }).ztermMac?.diagnostics?.writeReport;
      if (typeof api === 'function') {
        void api(report);
      }
    } catch {
      // ignore IPC errors in unit tests
    }
  }
}

export const macDiagnosticsStore = new MacDiagnosticsStore();
