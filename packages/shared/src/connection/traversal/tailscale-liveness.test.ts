import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  TAILSCALE_LIVENESS_PROBE_TIMEOUT_MS,
  TAILSCALE_WS_CANDIDATE_TIMEOUT_MS,
  WEBRTC_PRIORITY_HOLD_MS,
  computeTraversalReconnectDelay,
  evaluateRouteCommitPreference,
  isTailscaleIceCandidate,
  resolveCandidateTimeoutMs,
  resolveRtcDisconnectedGraceMs,
  rtcCandidateAddress,
  rtcCandidateType,
  shouldAcceptIceCandidate,
  shouldSignalIceCandidate,
  stripRtcDirectSdp,
} from './socket-helpers';
import { buildTailscaleHealthUrl, probeTailscaleEndpointLiveness } from './tailscale-liveness';

describe('tailscale-liveness and Wave A2 traversal socket-helpers', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('pins 1500ms Tailscale timeouts and 1200ms WebRTC priority hold', () => {
    expect(TAILSCALE_WS_CANDIDATE_TIMEOUT_MS).toBe(1_500);
    expect(TAILSCALE_LIVENESS_PROBE_TIMEOUT_MS).toBe(1_500);
    expect(WEBRTC_PRIORITY_HOLD_MS).toBe(1_200);
    expect(
      resolveCandidateTimeoutMs(
        { id: 'ts-1', kind: 'ws', path: 'tailscale', endpoint: 'ws://100.64.0.10:3333' },
        null,
      ),
    ).toBe(1_500);
    expect(
      resolveCandidateTimeoutMs(
        { id: 'lan-1', kind: 'ws', path: 'lan', endpoint: 'ws://192.168.1.10:3333' },
        null,
      ),
    ).toBe(1_800);
    expect(
      resolveCandidateTimeoutMs(
        {
          id: 'rtc-1',
          kind: 'rtc',
          path: 'rtc-direct',
          endpoint: 'rtc://direct',
          signalUrl: 'wss://relay.example/signal',
          iceServers: [],
          iceTransportPolicy: 'all',
        },
        null,
      ),
    ).toBe(5_150);
    expect(
      resolveCandidateTimeoutMs(
        {
          id: 'rtc-1',
          kind: 'rtc',
          path: 'rtc-direct',
          endpoint: 'rtc://direct',
          signalUrl: 'wss://relay.example/signal',
          iceServers: [],
          iceTransportPolicy: 'all',
        },
        { status: 'failure', updatedAt: 0, consecutiveFailures: 1, lastReason: 'fail' },
      ),
    ).toBe(3_000);
  });

  it('builds /health probe URLs for ws/wss/http/https including IPv6 hosts', () => {
    expect(buildTailscaleHealthUrl('ws://100.66.1.82:3333/ws')).toBe('http://100.66.1.82:3333/health');
    expect(buildTailscaleHealthUrl('wss://host.ts.net:8443/stream')).toBe('https://host.ts.net:8443/health');
    expect(buildTailscaleHealthUrl('http://[fd7a:115c:a1e0::1]:3333')).toBe('http://[fd7a:115c:a1e0::1]:3333/health');
  });

  it('times out at 1500ms and falls back to WebRTC when Tailscale hangs', async () => {
    vi.useFakeTimers();
    const hangingFetch: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });

    const probePromise = probeTailscaleEndpointLiveness('ws://100.66.1.82:3333/ws', {
      fetchImpl: hangingFetch,
      webrtcAvailable: true,
    });
    await vi.advanceTimersByTimeAsync(1_500);
    const verdict = await probePromise;
    expect(verdict).toEqual({
      tailscaleUsable: false,
      action: 'fallback-to-webrtc',
      recordFailure: true,
      effectiveTimeoutMs: 1_500,
    });
  });

  it('defers for WebRTC when Tailscale responds within 1500ms and webrtcAvailable is true', async () => {
    const okFetch: typeof fetch = async () => new Response('ok', { status: 200 });
    const verdict = await probeTailscaleEndpointLiveness('ws://100.66.1.82:3333/ws', {
      fetchImpl: okFetch,
      webrtcAvailable: true,
    });
    expect(verdict.tailscaleUsable).toBe(true);
    expect(verdict.action).toBe('defer-for-webrtc');
    expect(verdict.recordFailure).toBe(false);
    expect(verdict.effectiveTimeoutMs).toBe(1_500);
  });

  it('uses Tailscale directly when it responds within 1500ms and webrtcAvailable is false', async () => {
    const okFetch: typeof fetch = async () => new Response('ok', { status: 200 });
    const verdict = await probeTailscaleEndpointLiveness('ws://100.66.1.82:3333/ws', {
      fetchImpl: okFetch,
      webrtcAvailable: false,
    });
    expect(verdict.tailscaleUsable).toBe(true);
    expect(verdict.action).toBe('use-tailscale');
    expect(verdict.recordFailure).toBe(false);
    expect(verdict.effectiveTimeoutMs).toBe(1_500);
  });

  it('delegates route commit preference, grace, reconnect delay, and ICE/SDP filtering to WASM', () => {
    expect(
      evaluateRouteCommitPreference({
        candidateRank: 3,
        highestInFlightRank: 4,
        webrtcInFlight: true,
        holdElapsedMs: 200,
      }),
    ).toEqual({ action: 'hold-for-higher-rank', holdMs: 1_000 });
    expect(
      evaluateRouteCommitPreference({
        candidateRank: 3,
        highestInFlightRank: 4,
        webrtcInFlight: true,
        holdElapsedMs: 1_200,
      }),
    ).toEqual({ action: 'commit-now', holdMs: 0 });

    expect(resolveRtcDisconnectedGraceMs(true)).toBe(2_500);
    expect(resolveRtcDisconnectedGraceMs(false)).toBe(1_500);
    expect(computeTraversalReconnectDelay(0)).toBe(300);
    expect(computeTraversalReconnectDelay(10)).toBe(5_000);

    const tsCand = { candidate: 'candidate:1 1 udp 2122260223 100.66.1.82 50000 typ host' };
    const pubCand = { candidate: 'candidate:2 1 udp 2122260223 203.0.113.10 50000 typ srflx' };
    expect(rtcCandidateAddress(tsCand)).toBe('100.66.1.82');
    expect(rtcCandidateType(tsCand)).toBe('host');
    expect(isTailscaleIceCandidate(tsCand)).toBe(true);
    expect(isTailscaleIceCandidate(pubCand)).toBe(false);

    const directPlan = {
      id: 'd1',
      kind: 'rtc' as const,
      path: 'rtc-direct' as const,
      endpoint: 'rtc://direct',
      signalUrl: 'wss://relay.example/signal',
      iceServers: [],
      iceTransportPolicy: 'all' as const,
    };
    expect(shouldSignalIceCandidate(directPlan, tsCand)).toBe(false);
    expect(shouldAcceptIceCandidate(directPlan, pubCand)).toBe(true);

    const sdp = [
      'v=0',
      'a=candidate:1 1 udp 2122260223 100.66.1.82 50000 typ host',
      'a=candidate:2 1 udp 2122260223 203.0.113.10 50000 typ srflx',
      'a=candidate:3 1 udp 2122260223 2001:db8::1 50000 typ host',
    ].join('\r\n');
    expect(stripRtcDirectSdp(sdp)).toBe([
      'v=0',
      'a=candidate:2 1 udp 2122260223 203.0.113.10 50000 typ srflx',
    ].join('\r\n'));
  });
});
