// @policy-pep
import {
  TAILSCALE_LIVENESS_PROBE_TIMEOUT_MS,
  evaluateTailscaleLivenessVerdict,
  type TailscaleLivenessVerdict,
} from './socket-helpers';

export interface TailscaleLivenessProbeOptions {
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
  readonly webrtcAvailable?: boolean;
}

const HTTP_PROTOCOL_MAP: Readonly<Record<string, string>> = {
  'ws:': 'http:',
  'wss:': 'https:',
  'http:': 'http:',
  'https:': 'https:',
};

export function buildTailscaleHealthUrl(wsOrHttpUrl: string): string {
  const parsed = new URL(wsOrHttpUrl);
  const mappedProtocol = HTTP_PROTOCOL_MAP[parsed.protocol] ?? parsed.protocol;
  const hostPort = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
  const ipv6Bracketed = parsed.hostname.includes(':') && !parsed.hostname.startsWith('[')
    ? `[${parsed.hostname}]${parsed.port ? `:${parsed.port}` : ''}`
    : hostPort;
  return `${mappedProtocol}//${ipv6Bracketed}/health`;
}

export async function probeTailscaleEndpointLiveness(
  wsOrHttpUrl: string,
  options: TailscaleLivenessProbeOptions = {},
): Promise<TailscaleLivenessVerdict> {
  const timeoutMs = Math.max(1, Math.floor(options.timeoutMs ?? TAILSCALE_LIVENESS_PROBE_TIMEOUT_MS));
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const webrtcAvailable = Boolean(options.webrtcAvailable);
  const controller = new AbortController();
  const startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<{ probeResponded: false; probeRttMs: null }>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve({ probeResponded: false, probeRttMs: null });
    }, timeoutMs);
  });

  const fetchPromise = (async (): Promise<{ probeResponded: boolean; probeRttMs: number | null }> => {
    try {
      const healthUrl = buildTailscaleHealthUrl(wsOrHttpUrl);
      const response = await fetchFn(healthUrl, {
        method: 'GET',
        signal: controller.signal,
        cache: 'no-store',
      });
      const rttMs = Math.max(0, Date.now() - startedAt);
      return { probeResponded: response.ok, probeRttMs: response.ok ? rttMs : null };
    } catch {
      return { probeResponded: false, probeRttMs: null };
    }
  })();

  try {
    const result = await Promise.race([fetchPromise, timeoutPromise]);
    return evaluateTailscaleLivenessVerdict({
      hasTailscaleIp: true,
      probeResponded: result.probeResponded,
      probeRttMs: result.probeRttMs,
      probeTimeoutMs: timeoutMs,
      webrtcAvailable,
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
