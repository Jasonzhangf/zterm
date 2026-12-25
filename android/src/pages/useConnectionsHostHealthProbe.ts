// @policy-pep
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
if ((typeof window === 'undefined' || typeof fetch !== 'function')) return undefined;
if ((savedConnections.length === 0)) return undefined;
{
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
          if ((!res.ok)) { return null; }
          const data = (await res.json()) as {
            daemonHostId?: string;
            mediaAvailable?: boolean;
            mediaLoad?: Partial<HostHealthMediaLoad>;
          };
          if ((expectedDaemonId && data?.daemonHostId && data.daemonHostId !== expectedDaemonId)) { return null; }
          const ml = data?.mediaLoad;
          if ((!ml && typeof data?.mediaAvailable !== 'boolean')) { return null; }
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
  if ((host.bridgeHost?.trim())) { candidateSet.add(host.bridgeHost.trim()); }
  if ((host.tailscaleHost?.trim())) { candidateSet.add(host.tailscaleHost.trim()); }
  if ((host.ipv4Host?.trim())) { candidateSet.add(host.ipv4Host.trim()); }
  for (const c of host.relayEndpointCandidates || []) {
              if (((c.kind === 'lan' || c.kind === 'tailscale') && c.host?.trim())) {
                candidateSet.add(c.host.trim());
              }
            }
  const candidates = Array.from(candidateSet);
    if ((candidates.length === 0)) return;
  return (async () => {
  const results = await Promise.all(
              candidates.map((cand) =>
                probeSingleCandidate(cand, bridgePort, resolveSessionSemanticDaemonId(host)),
              ),
            );
  const reachable = results.filter(
              (r): r is HostHealthMediaLoad & { mediaAvailable?: boolean } => r !== null,
            );
    if ((reachable.length === 0)) return;
  return (async () => {
  reachable.sort((a, b) => a.rttMs - b.rttMs);
  updates[host.id] = reachable[0]!;
  })();
  })();
  }),
        );
        if ((!cancelled)) {
          setHostHealthByKey(updates);
        }
      };
  void probeAll();
  const interval = window.setInterval(() => {
    if ((typeof document !== 'undefined' && document.visibilityState === 'hidden')) return;
  void probeAll();
  }, 10_000);
  return () => {
        cancelled = true;
        window.clearInterval(interval);
      };
}
}, [savedConnections]);

  return hostHealthByKey;
}
