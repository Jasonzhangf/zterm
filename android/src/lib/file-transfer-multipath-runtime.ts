import {
  classifyLocalNetworkIp,
  extractNormalizedEndpointHost,
  formatDirectDaemonHttpOrigin,
  rankMultiPathCandidates,
  runMultiPathResumableDownload,
  runMultiPathResumableUpload,
  splitEndpointHostPort,
  type MultiPathEndpoint,
  type MultiPathKind,
  type MultiPathResumableDownloadOptions,
  type MultiPathResumableUploadOptions,
} from '@zterm/shared';

export interface MultiPathCandidateHint {
  readonly endpoint?: string;
  readonly host?: string;
  readonly port?: number;
  readonly kind?: MultiPathKind;
  readonly rttMs?: number;
  readonly goodputBps?: number;
}

export interface MultiPathSessionEndpointInput {
  readonly resolvedPath?: string;
  readonly resolvedEndpoint?: string;
  readonly bridgeHost?: string;
  readonly bridgePort?: number;
  readonly authToken?: string;
  readonly candidateEndpoints?: readonly MultiPathCandidateHint[];
}

function classifyHostToMultiPathKind(rawHost: string, explicitKind?: MultiPathKind): MultiPathKind {
  const host = extractNormalizedEndpointHost(rawHost, true);
  const category = classifyLocalNetworkIp(host);
  const isV6 = host.includes(':');
  return explicitKind !== undefined
    ? explicitKind
    : category === 'tailscale'
      ? 'tailscale'
      : category === 'lan' || host === '127.0.0.1' || host === '::1' || host.toLowerCase() === 'localhost'
        ? 'lan'
        : isV6
          ? 'ipv6'
          : 'ipv4';
}

function parseResolvedPathKind(rawPath?: string): MultiPathKind | undefined {
  const normalized = rawPath?.trim().toLowerCase();
  const known: readonly MultiPathKind[] = ['lan', 'tailscale', 'ipv4', 'ipv6', 'rtc-direct', 'relay'];
  return known.find((k) => k === normalized);
}

function candidateFromHint(
  hint: MultiPathCandidateHint,
  fallbackPort: number | undefined,
  token: string | undefined,
  idPrefix: string,
): MultiPathEndpoint | null {
  const parsed = hint.endpoint ? splitEndpointHostPort(hint.endpoint) : undefined;
  const host = parsed?.valid ? parsed.host : hint.host?.trim();
  const port = parsed?.valid && parsed.port !== null ? parsed.port : hint.port ?? fallbackPort;
  const baseUrl = host ? formatDirectDaemonHttpOrigin(host, port) : undefined;
  const kind = host ? classifyHostToMultiPathKind(host, hint.kind) : undefined;
  return baseUrl && kind
    ? {
        id: `${idPrefix}:${baseUrl}`,
        baseUrl,
        kind,
        token,
        rttMs: hint.rttMs,
        goodputBps: hint.goodputBps,
      }
    : null;
}

export function extractMultiPathTransferEndpoints(
  input: MultiPathSessionEndpointInput | undefined,
): readonly MultiPathEndpoint[] {
  const raw = input ?? {};
  const resolvedKind = parseResolvedPathKind(raw.resolvedPath);
  const primaryCandidate = raw.resolvedEndpoint
    ? candidateFromHint(
        { endpoint: raw.resolvedEndpoint, kind: resolvedKind },
        raw.bridgePort,
        raw.authToken,
        'resolved',
      )
    : null;
  const bridgeCandidate = raw.bridgeHost
    ? candidateFromHint(
        { host: raw.bridgeHost, port: raw.bridgePort },
        raw.bridgePort,
        raw.authToken,
        'bridge',
      )
    : null;
  const extraCandidates = (raw.candidateEndpoints ?? []).map((hint, idx) =>
    candidateFromHint(hint, raw.bridgePort, raw.authToken, `cand-${idx}`),
  );
  const seen = new Set<string>();
  const deduped = [primaryCandidate, bridgeCandidate, ...extraCandidates]
    .filter((item): item is MultiPathEndpoint => item !== null)
    .filter((item) => (seen.has(item.baseUrl) ? false : (seen.add(item.baseUrl), true)));
  return rankMultiPathCandidates(deduped);
}

export function hasDirectMultiPathEndpoints(
  endpoints: readonly MultiPathEndpoint[],
): boolean {
  return endpoints.some((ep) => ep.kind !== 'relay' && ep.kind !== 'rtc-direct');
}

export function createMultiPathFileTransferAdapter(input: {
  readonly session?: MultiPathSessionEndpointInput;
  readonly endpoints?: readonly MultiPathEndpoint[];
  readonly fetch?: typeof fetch;
}) {
  const endpoints = input.endpoints ?? extractMultiPathTransferEndpoints(input.session);
  return {
    endpoints,
    hasDirectMultiPath: hasDirectMultiPathEndpoints(endpoints),
    upload: (
      options: Omit<MultiPathResumableUploadOptions, 'paths' | 'fetch'>,
    ) =>
      runMultiPathResumableUpload({
        ...options,
        paths: endpoints,
        fetch: input.fetch,
      }),
    download: (
      options: Omit<MultiPathResumableDownloadOptions, 'paths' | 'fetch'>,
    ) =>
      runMultiPathResumableDownload({
        ...options,
        paths: endpoints,
        fetch: input.fetch,
      }),
  };
}
