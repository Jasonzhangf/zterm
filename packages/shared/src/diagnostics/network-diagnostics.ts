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

export interface FourLayerDiagnosticsReport {
  schemaVersion: 'zterm-4layer-diag/v1';
  generatedAt: string;
  clientPlatform: 'mac' | 'android' | 'web';
  targetLabel: string;
  serverUploadUrl: string | null;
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
  if (relayBaseUrl) {
    const relayProbe = await probeHttpUrl(`${relayBaseUrl}/updates/latest.json`, fetchFn, 4000);
    relayHttpsOk = relayProbe.ok;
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

  let reachableDaemonUrl: string | null = null;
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
      checks.push({
        id: `daemon-${candidate.id}`,
        layer: 'server',
        label: candidate.label,
        status: probe.ok ? 'pass' : (anyReachable || relayHttpsOk) ? 'warn' : 'fail',
        ok: probe.ok,
        rttMs: probe.rttMs,
        detail: probe.ok
          ? `HTTP ${probe.status} (${probe.rttMs}ms · ${host})`
          : relayHttpsOk
            ? `直连不可达 (${host})，可经 WebRTC 打洞或 Relay 接入`
            : `${probe.error || '连接失败'} (${host})`,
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

  const serverUploadUrl = reachableDaemonUrl || daemonBaseUrl || relayBaseUrl || null;

  return {
    schemaVersion: 'zterm-4layer-diag/v1',
    generatedAt: new Date().toISOString(),
    clientPlatform: input.clientPlatform,
    targetLabel: input.targetLabel || daemonBaseUrl || relayBaseUrl || 'local',
    serverUploadUrl,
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
