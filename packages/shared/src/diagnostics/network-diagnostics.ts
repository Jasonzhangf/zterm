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

export interface FourLayerDiagnosticsReport {
  schemaVersion: 'zterm-4layer-diag/v1';
  generatedAt: string;
  clientPlatform: 'mac' | 'android' | 'web';
  targetLabel: string;
  serverUploadUrl: string | null;
  topology?: DiagnosticTopologySummary;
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
  gatherIceCandidates?: (
    iceServers: RTCIceServer[],
    iceTransportPolicy: RTCIceTransportPolicy,
    timeoutMs: number,
  ) => Promise<{ candidates: string[]; firstCandidateMs: number | null; error: string | null }>;
}

export interface DiagnosticsUploadResult {
  ok: boolean;
  id?: string;
  savedAt?: string;
  status?: number;
  serverUrl: string;
  error?: string;
}

const LAYER_TITLES: Record<DiagnosticLayerId, string> = {
  dns: '1. DNS 解析',
  server: '2. 服务器连接',
  channel: '3. 网络通道',
  application: '4. 上层逻辑',
};

const LAYER_ORDER: readonly DiagnosticLayerId[] = ['dns', 'server', 'channel', 'application'];

function isIpLiteral(host: string): boolean {
  const clean = host.replace(/^\[|\]$/g, '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(clean)) return true;
  if (clean.includes(':')) return true;
  return false;
}

function parseHostname(rawUrl: string | null | undefined): string | null {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed.includes('://') ? trimmed : `https://${trimmed}`);
    return parsed.hostname || null;
  } catch {
    return null;
  }
}

function normalizeBaseUrl(rawUrl: string | null | undefined): string {
  return (rawUrl ?? '').trim().replace(/\/+$/, '');
}

function extractCandidateIp(cand: string): string {
  const parts = cand.trim().split(/\s+/);
  return parts[4] || '';
}

async function defaultGatherIceCandidates(
  iceServers: RTCIceServer[],
  iceTransportPolicy: RTCIceTransportPolicy,
  timeoutMs = 3500,
): Promise<{ candidates: string[]; firstCandidateMs: number | null; error: string | null }> {
  if (typeof RTCPeerConnection === 'undefined') {
    return { candidates: [], firstCandidateMs: null, error: 'RTCPeerConnection 不可用' };
  }
  const pc = new RTCPeerConnection({ iceServers, iceTransportPolicy });
  const startedAt = Date.now();
  const candidates: string[] = [];
  let firstCandidateMs: number | null = null;
  try {
    pc.createDataChannel('zterm-4layer-diag');
    const done = new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, timeoutMs);
      pc.onicecandidate = (ev) => {
        if (ev.candidate?.candidate) {
          if (firstCandidateMs === null) {
            firstCandidateMs = Date.now() - startedAt;
          }
          candidates.push(ev.candidate.candidate);
          if (iceTransportPolicy === 'relay' && ev.candidate.candidate.includes(' typ relay')) {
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
    try {
      pc.close();
    } catch {
      // ignore close errors
    }
  }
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
  const passedCount = checks.filter((c) => c.ok).length;
  const hasFail = checks.some((c) => c.status === 'fail');
  const hasWarn = checks.some((c) => c.status === 'warn');
  const allSkipped = checks.length > 0 && checks.every((c) => c.status === 'skipped');
  const status: DiagnosticCheckStatus = allSkipped
    ? 'skipped'
    : hasFail
      ? 'fail'
      : hasWarn
        ? 'warn'
        : 'pass';
  return {
    layer,
    title: LAYER_TITLES[layer],
    status,
    passedCount,
    totalCount: checks.length,
    checks,
  };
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
  daemon?: {
    hostId?: string;
    endpoints?: RelayDeviceEndpointRaw[];
    presence?: {
      connected?: boolean;
      lastSeenAt?: string;
    };
  };
}

function normalizeRelayDevice(raw: RelayDeviceRaw) {
  const daemonHostId = raw.daemon?.hostId ?? raw.daemonHostId ?? undefined;
  const daemonEndpoints = Array.isArray(raw.daemon?.endpoints)
    ? raw.daemon!.endpoints!
    : Array.isArray(raw.daemonEndpoints)
      ? raw.daemonEndpoints
      : [];
  const daemonConnected = raw.daemon?.presence?.connected !== undefined
    ? Boolean(raw.daemon.presence.connected)
    : Boolean(raw.daemonConnected);
  const daemonLastSeenAt = raw.daemon?.presence?.lastSeenAt ?? raw.daemonLastSeenAt ?? raw.lastSeenAt ?? '';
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
  switch (kind) {
    case 'lan': return 'LAN 局域网';
    case 'tailscale': return 'Tailscale';
    case 'ipv4': return '公网 IPv4';
    case 'ipv6': return '公网 IPv6';
    case 'rtc-direct': return 'WebRTC P2P 打洞';
    case 'relay-rtc': return 'Relay TURN 中继';
    default: return kind;
  }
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
    if (!resp.ok) {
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

    if (!matched) {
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
    const tsRaw = matched.daemonLastSeenAt || matched.lastSeenAt || '';
    const tsMs = tsRaw ? Date.parse(tsRaw) : NaN;
    const agoSec = Number.isFinite(tsMs) ? Math.max(0, Math.round((Date.now() - tsMs) / 1000)) : null;
    const advertisedEndpoints = (matched.daemonEndpoints ?? []).map((ep) => {
      const kind = (ep.kind || 'unknown').trim();
      const address = ep.host
        ? `${ep.host}:${ep.port ?? 3333}`
        : ep.relayHostId || ep.wsUrl || kind;
      return { kind, address, host: ep.host, port: ep.port };
    });
    return {
      hostId: matched.daemonHostId || matched.deviceId || null,
      label: matched.deviceName || matched.daemonHostId || matched.deviceId || null,
      relayOnline: Boolean(matched.daemonConnected),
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

export async function runFourLayerNetworkDiagnostics(
  input: FourLayerDiagnosticsInput,
): Promise<FourLayerDiagnosticsReport> {
  const fetchFn = input.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const gatherFn = input.gatherIceCandidates ?? defaultGatherIceCandidates;
  const relayBaseUrl = normalizeBaseUrl(input.relayBaseUrl);
  const daemonBaseUrl = normalizeBaseUrl(input.daemonBaseUrl);
  const daemonCandidates: DiagnosticDaemonCandidate[] = (() => {
    const seen = new Set<string>();
    const list: DiagnosticDaemonCandidate[] = [];
    for (const item of input.daemonCandidates ?? []) {
      const normalized = normalizeBaseUrl(item.url);
      if (!normalized || seen.has(normalized)) continue;
      seen.add(normalized);
      list.push({ id: item.id, label: item.label, url: normalized });
    }
    if (daemonBaseUrl && !seen.has(daemonBaseUrl)) {
      seen.add(daemonBaseUrl);
      list.push({ id: 'daemon-http', label: '目标 Daemon 服务连接', url: daemonBaseUrl });
    }
    return list;
  })();
  const checks: DiagnosticCheckItem[] = [];

  // Layer 1: DNS
  const dnsTargets: Array<{ id: string; label: string; url: string }> = [];
  if (relayBaseUrl) {
    dnsTargets.push({ id: 'dns-relay', label: 'Relay 域名解析', url: relayBaseUrl });
  }
  for (const candidate of daemonCandidates) {
    dnsTargets.push({ id: `dns-${candidate.id}`, label: `主机解析 (${candidate.label})`, url: candidate.url });
  }
  if (dnsTargets.length === 0) {
    checks.push({
      id: 'dns-unconfigured',
      layer: 'dns',
      label: '域名解析',
      status: 'warn',
      ok: false,
      rttMs: null,
      detail: '未配置 Relay 或目标主机地址',
      testedAt: Date.now(),
    });
  } else {
    for (const target of dnsTargets) {
      const host = parseHostname(target.url);
      if (!host) {
        checks.push({
          id: target.id,
          layer: 'dns',
          label: target.label,
          status: 'fail',
          ok: false,
          rttMs: null,
          detail: `无效地址: ${target.url}`,
          testedAt: Date.now(),
        });
        continue;
      }
      if (isIpLiteral(host)) {
        checks.push({
          id: target.id,
          layer: 'dns',
          label: target.label,
          status: 'pass',
          ok: true,
          rttMs: 0,
          detail: `IP 直连 (${host})，无需 DNS`,
          testedAt: Date.now(),
        });
        continue;
      }
      if (input.dnsLookup) {
        const res = await input.dnsLookup(host);
        checks.push({
          id: target.id,
          layer: 'dns',
          label: target.label,
          status: res.ok ? 'pass' : 'fail',
          ok: res.ok,
          rttMs: res.rttMs ?? null,
          detail: res.ok
            ? `${host} → ${(res.addresses ?? []).slice(0, 2).join(', ') || '已解析'}`
            : `${host} 解析失败: ${res.error || 'unknown'}`,
          testedAt: Date.now(),
        });
      } else {
        const probe = await probeHttpUrl(`${target.url}/health`, fetchFn, 3500);
        const dnsLikeError = probe.error && /ENOTFOUND|NAME_NOT_RESOLVED|getaddrinfo|dns/i.test(probe.error);
        const resolved = probe.status !== null || !dnsLikeError;
        checks.push({
          id: target.id,
          layer: 'dns',
          label: target.label,
          status: resolved ? 'pass' : 'fail',
          ok: resolved,
          rttMs: probe.rttMs,
          detail: resolved
            ? `${host} 可解析 (${probe.rttMs}ms)`
            : `${host} 解析失败: ${probe.error}`,
          testedAt: Date.now(),
        });
      }
    }
  }

  // Layer 2: Server Connection
  let relayHttpsOk = false;
  let relayHttpsRttMs: number | null = null;
  if (relayBaseUrl) {
    const relayProbe = await probeHttpUrl(`${relayBaseUrl}/updates/latest.json`, fetchFn, 4000);
    relayHttpsOk = relayProbe.ok;
    relayHttpsRttMs = relayProbe.rttMs;
    checks.push({
      id: 'relay-https',
      layer: 'server',
      label: 'Relay HTTPS 信令',
      status: relayProbe.ok ? 'pass' : 'fail',
      ok: relayProbe.ok,
      rttMs: relayProbe.rttMs,
      detail: relayProbe.ok
        ? `HTTP ${relayProbe.status} (${relayProbe.rttMs}ms)`
        : relayProbe.error || '连接失败',
      testedAt: Date.now(),
    });
  } else {
    checks.push({
      id: 'relay-https',
      layer: 'server',
      label: 'Relay HTTPS 信令',
      status: 'warn',
      ok: false,
      rttMs: null,
      detail: '未配置 Relay 地址',
      testedAt: Date.now(),
    });
  }

  // Query Relay <-> Target Daemon live status and advertised endpoints
  let relayDaemonObs: RelayDaemonObservation | null = null;
  const relayToken = (input.relayAccessToken ?? '').trim();
  if (relayBaseUrl && relayToken && relayHttpsOk) {
    const knownHosts = daemonCandidates
      .map((c) => parseHostname(c.url) || '')
      .filter(Boolean);
    relayDaemonObs = await queryRelayDaemonObservation({
      relayBaseUrl,
      relayAccessToken: relayToken,
      targetDaemonHostId: input.targetDaemonHostId,
      targetLabel: input.targetLabel,
      candidateHosts: knownHosts,
      fetchFn,
    });
    if (relayDaemonObs) {
      // Merge any direct endpoints advertised by Daemon on Relay so client probes ALL of them
      const existingUrls = new Set(daemonCandidates.map((c) => c.url));
      for (const ep of relayDaemonObs.advertisedEndpoints) {
        if (!ep.host || (ep.kind !== 'lan' && ep.kind !== 'tailscale' && ep.kind !== 'ipv4' && ep.kind !== 'ipv6')) {
          continue;
        }
        const hostFmt = ep.host.includes(':') && !ep.host.startsWith('[') ? `[${ep.host}]` : ep.host;
        const epUrl = `http://${hostFmt}:${ep.port ?? 3333}`;
        if (!existingUrls.has(epUrl)) {
          existingUrls.add(epUrl);
          daemonCandidates.push({
            id: `relay-ep-${ep.kind}`,
            label: `Daemon (${endpointKindLabel(ep.kind)})`,
            url: epUrl,
          });
        }
      }
      checks.push({
        id: 'relay-to-daemon',
        layer: 'server',
        label: `Relay ↔ ${relayDaemonObs.label || '目标 Daemon'}`,
        status: relayDaemonObs.relayOnline ? 'pass' : 'fail',
        ok: relayDaemonObs.relayOnline,
        rttMs: relayDaemonObs.queryRttMs,
        detail: relayDaemonObs.relayOnline
          ? `在线 · 心跳 ${relayDaemonObs.relayLastSeenAgoSec ?? 0}s 前 · 上报 ${relayDaemonObs.advertisedEndpoints.length} 条路径`
          : relayDaemonObs.error || '目标 Daemon 在 Relay 上离线',
        testedAt: Date.now(),
      });
    }
  }

  let reachableDaemonUrl: string | null = null;
  const directDaemonProbes: Array<{
    candidate: DiagnosticDaemonCandidate;
    host: string;
    ok: boolean;
    rttMs: number | null;
    detail: string;
  }> = [];
  if (daemonCandidates.length > 0) {
    const probeResults = await Promise.all(
      daemonCandidates.map(async (candidate) => ({
        candidate,
        probe: await probeHttpUrl(`${candidate.url}/health`, fetchFn, 3500),
      })),
    );
    const anyReachable = probeResults.some((r) => r.probe.ok);
    for (const { candidate, probe } of probeResults) {
      const host = parseHostname(candidate.url) ?? candidate.url;
      if (probe.ok && !reachableDaemonUrl) {
        reachableDaemonUrl = candidate.url;
      }
      const detail = probe.ok
        ? `HTTP ${probe.status} (${probe.rttMs}ms · ${host})`
        : relayHttpsOk
          ? `直连不可达 (${host})，可经 WebRTC 打洞或 Relay 接入`
          : `${probe.error || '连接失败'} (${host})`;
      directDaemonProbes.push({
        candidate,
        host,
        ok: probe.ok,
        rttMs: probe.rttMs,
        detail,
      });
      checks.push({
        id: `daemon-${candidate.id}`,
        layer: 'server',
        label: candidate.label,
        status: probe.ok ? 'pass' : (anyReachable || relayHttpsOk) ? 'warn' : 'fail',
        ok: probe.ok,
        rttMs: probe.rttMs,
        detail,
        testedAt: Date.now(),
      });
    }
  } else {
    checks.push({
      id: 'daemon-http',
      layer: 'server',
      label: '目标 Daemon 服务连接',
      status: 'skipped',
      ok: false,
      rttMs: null,
      detail: '当前未指定直连 Daemon 地址',
      testedAt: Date.now(),
    });
  }

  // Layer 3: Network Channels (WebRTC LAN/Host, IPv4 STUN, IPv6 UDP, TURN Relay)
  const stunServers = input.stunIceServers && input.stunIceServers.length > 0
    ? input.stunIceServers
    : [{ urls: 'stun:stun.cloudflare.com:3478' }];
  const stunGather = await gatherFn(stunServers, 'all', 3500);
  const ipv4Host = stunGather.candidates.filter((c) => {
    const ip = extractCandidateIp(c);
    return !ip.includes(':') && c.includes(' typ host');
  });
  const ipv4Srflx = stunGather.candidates.filter((c) => {
    const ip = extractCandidateIp(c);
    return !ip.includes(':') && c.includes(' typ srflx');
  });
  const ipv6Udp = stunGather.candidates.filter((c) => {
    const ip = extractCandidateIp(c);
    return ip.includes(':') && /\budp\b/i.test(c);
  });

  checks.push({
    id: 'webrtc-stun-ipv4',
    layer: 'channel',
    label: 'WebRTC IPv4 UDP 打洞 (STUN)',
    status: ipv4Srflx.length > 0 ? 'pass' : ipv4Host.length > 0 ? 'warn' : 'fail',
    ok: ipv4Srflx.length > 0,
    rttMs: stunGather.firstCandidateMs,
    detail: stunGather.error
      ? `错误: ${stunGather.error}`
      : ipv4Srflx.length > 0
        ? `srflx=${ipv4Srflx.map(extractCandidateIp).slice(0, 2).join(', ')} (host=${ipv4Host.length})`
        : `未获取到公网 IPv4 srflx (host=${ipv4Host.length})`,
    testedAt: Date.now(),
  });

  checks.push({
    id: 'webrtc-stun-ipv6',
    layer: 'channel',
    label: 'WebRTC IPv6 UDP',
    status: ipv6Udp.length > 0 ? 'pass' : 'warn',
    ok: ipv6Udp.length > 0,
    rttMs: ipv6Udp.length > 0 ? stunGather.firstCandidateMs : null,
    detail: ipv6Udp.length > 0
      ? `IPv6 UDP 候选 ${ipv6Udp.length} 个 (${extractCandidateIp(ipv6Udp[0])})`
      : '当前网络无可用 IPv6 UDP 候选',
    testedAt: Date.now(),
  });

  const relayServers = input.relayIceServers ?? [];
  if (relayServers.length === 0) {
    checks.push({
      id: 'webrtc-turn-relay',
      layer: 'channel',
      label: 'Relay TURN 中继分配',
      status: 'warn',
      ok: false,
      rttMs: null,
      detail: '未获取到 TURN 服务器凭据 (iceServers=0)',
      testedAt: Date.now(),
    });
  } else {
    const turnGather = await gatherFn(relayServers, 'relay', 4000);
    const relayCands = turnGather.candidates.filter((c) => c.includes(' typ relay'));
    checks.push({
      id: 'webrtc-turn-relay',
      layer: 'channel',
      label: 'Relay TURN 中继分配',
      status: relayCands.length > 0 ? 'pass' : 'fail',
      ok: relayCands.length > 0,
      rttMs: turnGather.firstCandidateMs,
      detail: turnGather.error
        ? `错误: ${turnGather.error}`
        : relayCands.length > 0
          ? `中继已分配 ${extractCandidateIp(relayCands[0])} (${turnGather.firstCandidateMs ?? '--'}ms)`
          : 'TURN 分配超时（未返回 typ relay 候选）',
      testedAt: Date.now(),
    });
  }

  // Layer 4: Upper-layer application logic (auth, TURN creds, active stream/telemetry)
  const hasAuth = Boolean(input.hasRelayAccount || input.authToken);
  checks.push({
    id: 'app-auth',
    layer: 'application',
    label: '鉴权与中继凭据',
    status: hasAuth && input.hasTurnCredentials !== false ? 'pass' : 'warn',
    ok: hasAuth,
    rttMs: null,
    detail: hasAuth
      ? (input.hasTurnCredentials ? '账号/Token 有效，TURN 凭据齐全' : '已配置连接 Token（未检测到 TURN 凭据）')
      : '未登录 Relay 账号且未配置认证 Token',
    testedAt: Date.now(),
  });

  const stats = input.latestStats;
  const hasActiveStream = Boolean(input.activeStreamId || input.activePhase === 'streaming');
  const lossPct = typeof stats?.packetLossPct === 'number' ? stats.packetLossPct : null;
  const statsDetail = stats
    ? `通道=${stats.pathLabel ?? '未知'} · ${stats.width ?? '--'}×${stats.height ?? '--'}@${stats.fps ?? '--'}fps · 丢包=${lossPct ?? '--'}% · RTT=${stats.rttMs ?? '--'}ms${stats.diagnosis ? ` · ${stats.diagnosis}` : ''}`
    : hasActiveStream
      ? `会话活跃 (${input.activePhase ?? 'connected'})，等待首帧统计`
      : `当前空闲 (${input.activePhase ?? 'idle'})`;
  checks.push({
    id: 'app-session-telemetry',
    layer: 'application',
    label: '会话与串流上层状态',
    status: lossPct !== null && lossPct >= 5 ? 'warn' : 'pass',
    ok: !(lossPct !== null && lossPct >= 5),
    rttMs: typeof stats?.rttMs === 'number' ? stats.rttMs : null,
    detail: statsDetail,
    testedAt: Date.now(),
  });

  const layers = LAYER_ORDER.map((layer) =>
    summarizeLayer(layer, checks.filter((c) => c.layer === layer)),
  );

  // Build 3-node topology & per-link reachability/latency summary
  const relayHostLabel = parseHostname(relayBaseUrl) || 'Relay 服务器';
  const stunIpv4Check = checks.find((c) => c.id === 'webrtc-stun-ipv4');
  const stunIpv6Check = checks.find((c) => c.id === 'webrtc-stun-ipv6');
  const turnCheck = checks.find((c) => c.id === 'webrtc-turn-relay');
  const publicIpv4 = ipv4Srflx.length > 0 ? extractCandidateIp(ipv4Srflx[0]) : null;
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

  if (relayDaemonObs) {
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
  }

  for (const probe of directDaemonProbes) {
    const labelLower = probe.candidate.label.toLowerCase();
    const isActive = Boolean(
      activePathLower
      && (
        (activePathLower.includes('tailscale') && (labelLower.includes('tailscale') || probe.host.startsWith('100.')))
        || (activePathLower.includes('lan') && (labelLower.includes('lan') || probe.host.startsWith('192.168.') || probe.host.startsWith('10.')))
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
  let relationshipSummary: string;
  if (!relayHttpsOk && reachableDirects.length === 0) {
    relationshipSummary = `本机到 Relay 与 ${daemonDisplayName} 直连均不通，请先检查本机网络或代理设置。`;
  } else if (relayDaemonObs && !relayDaemonObs.relayOnline && reachableDirects.length === 0) {
    relationshipSummary = `本机 → Relay 正常 (${relayHttpsRttMs ?? '--'}ms)，但 Relay ↔ ${daemonDisplayName} 离线且无可用直连，请检查目标机器 Daemon。`;
  } else if (reachableDirects.length > 0) {
    const fastest = reachableDirects.reduce((a, b) => ((a.rttMs ?? 9999) <= (b.rttMs ?? 9999) ? a : b));
    relationshipSummary = `本机 → ${daemonDisplayName} 直连可达 (${fastest.host} · ${fastest.rttMs ?? '--'}ms)，Relay ${relayHttpsOk ? `在线 (${relayHttpsRttMs ?? '--'}ms)` : '不可达'}${relayDaemonObs ? (relayDaemonObs.relayOnline ? ' · 双端已注册' : ' · Daemon 未连 Relay') : ''}。`;
  } else if (p2pReady || turnReady) {
    const avail = [p2pReady ? 'WebRTC P2P 打洞' : null, turnReady ? 'Relay TURN 中继' : null].filter(Boolean).join(' / ');
    relationshipSummary = `本机 → Relay 正常 (${relayHttpsRttMs ?? '--'}ms)，Relay ↔ ${daemonDisplayName} 在线；直连 IP 不可达，可通过 ${avail} 接入。`;
  } else {
    relationshipSummary = `本机 → Relay ${relayHttpsOk ? '通' : '不通'}，但无可用直连或 WebRTC/TURN 通道到达 ${daemonDisplayName}。`;
  }

  const topology: DiagnosticTopologySummary = {
    clientNode: {
      label: input.clientPlatform === 'mac' ? 'Mac 客户端' : input.clientPlatform === 'android' ? 'Android 客户端' : 'Web 客户端',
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

/**
 * Upload a 4-layer diagnostics report directly through the live Relay server's
 * `/ws/devices` WebSocket (`client-debug-snapshot`). Works even when every
 * direct LAN/Tailscale daemon HTTP endpoint is completely unreachable.
 */
export async function uploadDiagnosticsReportViaRelayWs(
  report: FourLayerDiagnosticsReport,
  options: RelayWsDiagnosticsUploadOptions,
): Promise<DiagnosticsUploadResult> {
  const wsBase = (options.wsDevicesUrl || '').trim();
  const token = (options.accessToken || '').trim();
  const deviceId = (options.deviceId || '').trim() || `diag-${report.clientPlatform}`;
  if (!wsBase || !token) {
    return { ok: false, serverUrl: wsBase, error: '未登录 Relay 账号或缺少 wsDevicesUrl' };
  }
  if (typeof WebSocket === 'undefined') {
    return { ok: false, serverUrl: wsBase, error: '当前环境不支持 WebSocket' };
  }
  const sep = wsBase.includes('?') ? '&' : '?';
  const url = `${wsBase}${sep}token=${encodeURIComponent(token)}&deviceId=${encodeURIComponent(deviceId)}&deviceName=${encodeURIComponent(options.deviceName || `${report.clientPlatform}-client`)}&platform=${encodeURIComponent(report.clientPlatform)}`;
  const requestId = `diag-relay-${Date.now()}`;
  const timeoutMs = Math.max(2000, options.timeoutMs ?? 6000);

  return new Promise<DiagnosticsUploadResult>((resolve) => {
    let settled = false;
    let ws: WebSocket | null = null;
    const finish = (result: DiagnosticsUploadResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(ackTimer);
      try {
        ws?.close(1000, 'diagnostics-uploaded');
      } catch {
        // ignore close errors
      }
      resolve(result);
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
          // Relay server stores snapshot synchronously and only replies on relay-error.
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
          if (parsed?.type === 'relay-error') {
            finish({
              ok: false,
              serverUrl: wsBase,
              error: parsed.reason || 'Relay 拒绝诊断上报',
            });
          }
        } catch {
          // ignore non-JSON frames
        }
      };
      ws.onerror = () => {
        finish({ ok: false, serverUrl: wsBase, error: 'Relay WebSocket 连接失败' });
      };
      ws.onclose = (ev) => {
        if (!settled && ev.code !== 1000) {
          finish({ ok: false, serverUrl: wsBase, error: ev.reason || `Relay 连接关闭 (${ev.code})` });
        }
      };
    } catch (err) {
      finish({
        ok: false,
        serverUrl: wsBase,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}

export async function uploadFourLayerDiagnosticsReport(
  report: FourLayerDiagnosticsReport,
  options: {
    serverBaseUrl: string;
    authToken?: string | null;
    /**
     * Optional active WS/Relay/WebRTC transport uploader. Used when direct HTTP
     * is unreachable (e.g. phone on 5G / cross-network where Relay or WebRTC is
     * connected while direct LAN/Tailscale HTTP fails).
     */
    sendViaTransport?: (report: FourLayerDiagnosticsReport) => Promise<DiagnosticsUploadResult | null>;
    /**
     * Optional Relay `/ws/devices` uploader fallback. Guarantees report upload
     * succeeds via Relay even when every direct daemon HTTP endpoint fails.
     */
    relayWs?: RelayWsDiagnosticsUploadOptions | null;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  },
): Promise<DiagnosticsUploadResult> {
  if (options.sendViaTransport) {
    try {
      const viaTransport = await options.sendViaTransport(report);
      if (viaTransport && viaTransport.ok) {
        return viaTransport;
      }
    } catch {
      // Fall through to Relay WS / HTTP upload.
    }
  }
  const base = normalizeBaseUrl(options.serverBaseUrl);
  const tryHttp = async (): Promise<DiagnosticsUploadResult | null> => {
    if (!base) return null;
    const url = `${base}/api/v1/diagnostics/report`;
    const fetchFn = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), options.timeoutMs ?? 4500);
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      const token = options.authToken?.trim();
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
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
      if (!resp.ok) {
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
  };

  // If Relay WS credentials are available and no direct daemon HTTP passed Layer 2,
  // upload via Relay WS immediately without wasting time on unreachable direct HTTP.
  const hasReachableDaemonHttp = report.checks.some((c) => c.layer === 'server' && c.id.startsWith('daemon-') && c.ok);
  if (options.relayWs?.wsDevicesUrl && options.relayWs.accessToken && !hasReachableDaemonHttp) {
    const relayRes = await uploadDiagnosticsReportViaRelayWs(report, options.relayWs);
    if (relayRes.ok) {
      return relayRes;
    }
  }

  const httpRes = await tryHttp();
  if (httpRes?.ok) {
    return httpRes;
  }

  if (options.relayWs?.wsDevicesUrl && options.relayWs.accessToken) {
    const relayRes = await uploadDiagnosticsReportViaRelayWs(report, options.relayWs);
    if (relayRes.ok) {
      return relayRes;
    }
    return relayRes;
  }

  return httpRes ?? {
    ok: false,
    serverUrl: '',
    error: '未配置可上传的服务器或 Relay 地址',
  };
}
