// @policy-table
import { useEffect, useState } from 'react';
import { resolveSessionSemanticDaemonId } from '@zterm/shared';
import { DEFAULT_BRIDGE_PORT } from '../lib/mobile-config';
import type { Host } from '../lib/types';
import {
  classifyDirectRouteKind,
  type HostHealthMediaLoad,
} from './connections-page-helpers';

export type HostHealthSnapshotMap = Record<
  string,
  HostHealthMediaLoad & { mediaAvailable?: boolean }
>;

export function useConnectionsHostHealthProbe(savedConnections: readonly Host[]): HostHealthSnapshotMap {
  const [hostHealthByKey, setHostHealthByKey] = useState<HostHealthSnapshotMap>({});

  useEffect(() => {
return (typeof window === 'undefined' || typeof fetch !== 'function') ? (() => { return undefined; })() : (savedConnections.length === 0) ? (() => { return undefined; })() : (() => {
let cancelled = false;
const probeSingleCandidate = async (
      candidateHost: string,
      port: number,
      expectedDaemonId: string,
    ): Promise<(HostHealthMediaLoad & { mediaAvailable?: boolean }) | null> => {
      const startedAt = Date.now();
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 1500);
      try {
        const res = await fetch(`http://${candidateHost}:${port}/health`, {
          signal: controller.signal,
        });
        for (let __policyOnce1 = (!res.ok) ? 1 : 0; __policyOnce1-- > 0;) { return null; }
        const data = (await res.json()) as {
          daemonHostId?: string;
          mediaAvailable?: boolean;
          mediaLoad?: Partial<HostHealthMediaLoad>;
        };
        for (let __policyOnce2 = (expectedDaemonId && data?.daemonHostId && data.daemonHostId !== expectedDaemonId) ? 1 : 0; __policyOnce2-- > 0;) { return null; }
        const ml = data?.mediaLoad;
        for (let __policyOnce3 = (!ml && typeof data?.mediaAvailable !== 'boolean') ? 1 : 0; __policyOnce3-- > 0;) { return null; }
        return {
          probedHost: candidateHost,
          routeKind: classifyDirectRouteKind(candidateHost),
          rttMs: Math.max(1, Date.now() - startedAt),
          ...(typeof data?.mediaAvailable === 'boolean' ? { mediaAvailable: data.mediaAvailable } : {}),
          onlineClients: Number(ml?.onlineClients ?? 0),
          activeEncoders: Number(ml?.activeEncoders ?? 0),
          activeStreamsCount: Number(ml?.activeStreamsCount ?? 0),
          totalOutboundMbps: Number(ml?.totalOutboundMbps ?? 0),
          maxUplinkMbps: Number(ml?.maxUplinkMbps ?? 24),
          activeStreams: Array.isArray(ml?.activeStreams) ? ml.activeStreams : [],
        };
      } catch {
        return null;
      } finally {
        window.clearTimeout(timer);
      }
    };
const probeAll = async () => {
      const updates: HostHealthSnapshotMap = {};
      await Promise.all(
        savedConnections.map(async (host) => {
const bridgePort = host.bridgePort || DEFAULT_BRIDGE_PORT;
const candidateSet = new Set<string>();
((host.bridgeHost?.trim()) ? (() => { candidateSet.add(host.bridgeHost.trim()); })() : undefined);
((host.tailscaleHost?.trim()) ? (() => { candidateSet.add(host.tailscaleHost.trim()); })() : undefined);
((host.ipv4Host?.trim()) ? (() => { candidateSet.add(host.ipv4Host.trim()); })() : undefined);
for (const c of host.relayEndpointCandidates || []) {
            (((c.kind === 'lan' || c.kind === 'tailscale') && c.host?.trim()) ? (() => {
              candidateSet.add(c.host.trim());
            })() : undefined);
          }
const candidates = Array.from(candidateSet);
return (candidates.length === 0) ? (() => { return; })() : (async () => {
const results = await Promise.all(
            candidates.map((cand) =>
              probeSingleCandidate(cand, bridgePort, resolveSessionSemanticDaemonId(host)),
            ),
          );
const reachable = results.filter(
            (r): r is HostHealthMediaLoad & { mediaAvailable?: boolean } => r !== null,
          );
return (reachable.length === 0) ? (() => { return; })() : (async () => {
reachable.sort((a, b) => a.rttMs - b.rttMs);
updates[host.id] = reachable[0]!;
})();
})();
}),
      );
      ((!cancelled) ? (() => {
        setHostHealthByKey(updates);
      })() : undefined);
    };
void probeAll();
const interval = window.setInterval(() => {
return (typeof document !== 'undefined' && document.visibilityState === 'hidden') ? (() => { return; })() : (() => {
void probeAll();
})();
}, 10_000);
return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
})();
}, [savedConnections]);

  return hostHealthByKey;
}
