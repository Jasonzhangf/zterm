// @policy-table
import { buildTerminalMuxHello, buildTerminalMuxPing, isTerminalMuxServerFrame } from '../protocol';
import { createMultiPathBackgroundProber, type MultiPathProbeOutcome } from './multi-path-prober';
import type { TraversalPlatform, TraversalWebSocketLike, WebSocketTraversalCandidate } from './types';

// Standby sockets own no terminal channels or streams. Never expose authenticated URLs.
export function monitorStandbyMux(routes: WebSocketTraversalCandidate[], platform: TraversalPlatform, hostId: string) {
  const lanes = routes.map((route, index) => {
    let ws: TraversalWebSocketLike | null = null;
    let ready = false;
    let cancel: (() => void) | undefined;
    let lastReplyAt: number | null = null;
    const close = () => {
      const old = ws;
      ws = null;
      ready = false;
      ((old) ? (() => {
        old.onclose = old.onmessage = old.onopen = null;
        // Closing a still-connecting WebSocket aborts the handshake and emits
        // an error asynchronously; keep a sink so Node/ws cannot crash process.
        old.onerror = () => {};
        old.close();
      })() : undefined);
    };
    const probe = () => new Promise<MultiPathProbeOutcome>((resolve) => {
      const sentAt = Date.now();
      const opening = !ws;
      const finish = (ok: boolean) => {
return (!cancel) ? (() => { return; })() : (() => {
cancel = undefined;
platform.timers.clearTimeout(timeout);
((!ok) ? (() => { close(); })() : (() => {
          lastReplyAt = Date.now();
          ready = true;
        })());
resolve({ ok, rttMs: ok ? Date.now() - sentAt : null });
})();
};
      const timeout = platform.timers.setTimeout(() => finish(false), 3000);
      cancel = () => finish(false);
      const send = (frame: unknown) => {
        try { ws!.send(JSON.stringify(frame)); } catch { finish(false); }
      };
      try { ws ??= platform.createWebSocket(route.url); } catch { finish(false); return; }
      const socket = ws;
      socket.onclose = socket.onerror = () => {
return (ws !== socket) ? (() => { return; })() : (() => {
((cancel) ? (() => { cancel(); })() : (() => { close(); })());
})();
};
      socket.onmessage = ({ data }) => {
return (ws !== socket || typeof data !== 'string') ? (() => { return; })() : (() => {
let frame: unknown;
try { frame = JSON.parse(data); } catch { socket.onerror?.(); return; }
return (!isTerminalMuxServerFrame(frame) || frame.type === 'mux-error') ? (() => { socket.onerror?.(); return; })() : (() => {
((opening && frame.type === 'mux-ready') ? (() => { finish(frame.payload.daemonHostId === hostId); })() : undefined);
((!opening && frame.type === 'mux-pong' && frame.payload.sentAt === sentAt) ? (() => { finish(true); })() : undefined);
})();
})();
};
      ((opening) ? (() => { socket.onopen = () => send(buildTerminalMuxHello(`standby-${index}-${sentAt}`)); })() : (() => { send(buildTerminalMuxPing(sentAt)); })());
    });
    return {
      probe,
      dispose() { cancel?.(); close(); },
      snapshot: () => ({ path: route.path, endpoint: route.endpoint, webSocketOpen: ws?.readyState === 1,
        muxReady: ready && ws?.readyState === 1, lastReplyAt }),
    };
  });
  const service = createMultiPathBackgroundProber({
    candidates: routes.map(({ path, endpoint }, index) => ({ id: String(index), kind: path, label: path, url: endpoint })),
    initialConnected: true,
    probeCandidate: ({ id }) => lanes[Number(id)]!.probe(),
  });
  service.start();
  return {
    snapshot: () => lanes.map((lane) => lane.snapshot()),
    probeNow() { void service.probeOnce(true); },
    stop() { service.stop(); lanes.forEach((lane) => lane.dispose()); },
  };
}
