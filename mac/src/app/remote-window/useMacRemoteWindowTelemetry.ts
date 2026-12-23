// @policy-table
import { useEffect, useState, type MutableRefObject } from 'react';
import type { EditableHost } from '@zterm/shared';
import type { MacRemoteWindowClient, MacRemoteWindowNetStats } from './MacRemoteWindowClient';
import {
  fetchMacHostHealthMediaLoad,
  writeMacServerThumb,
  type MacHostHealthMediaLoad,
} from '../server-directory/MacServerDirectory';

export interface LocalNetworkInterface {
  name: string;
  address: string;
  kind: 'wifi' | 'ethernet' | 'tailscale' | 'other';
}

export interface UseMacRemoteWindowTelemetryOptions {
  streaming: boolean;
  netStatsOpen: boolean;
  hostEndpoint?: Pick<EditableHost, 'bridgeHost' | 'bridgePort'> | null;
  thumbHostKey?: string;
  persistKey?: string;
  activeTargetId?: string;
  clientRef: MutableRefObject<MacRemoteWindowClient | null>;
  videoRef: MutableRefObject<HTMLVideoElement | null>;
}

export function useMacRemoteWindowTelemetry({
  streaming,
  netStatsOpen,
  hostEndpoint,
  thumbHostKey,
  persistKey,
  activeTargetId,
  clientRef,
  videoRef,
}: UseMacRemoteWindowTelemetryOptions) {
  const [hostLoad, setHostLoad] = useState<MacHostHealthMediaLoad | null>(null);
  const [netStats, setNetStats] = useState<MacRemoteWindowNetStats | null>(null);
  const [localInterfaces, setLocalInterfaces] = useState<LocalNetworkInterface[]>([]);

  useEffect(() => {
const netApi = (window as unknown as {
      ztermMac?: { network?: { listInterfaces?: () => Promise<LocalNetworkInterface[]> } };
    }).ztermMac?.network;
return (!netApi?.listInterfaces) ? (() => { return; })() : (() => {
void netApi.listInterfaces().then((list) => {
      ((Array.isArray(list)) ? (() => { setLocalInterfaces(list); })() : undefined);
    }).catch(() => {});
})();
}, [netStatsOpen]);

  useEffect(() => {
return (!netStatsOpen) ? (() => {
      return undefined;
    })() : (() => {
const host = hostEndpoint?.bridgeHost.trim();
const port = hostEndpoint?.bridgePort;
return (!host || !port) ? (() => {
      setHostLoad(null);
      return undefined;
    })() : (() => {
let cancelled = false;
const pollLoad = () => {
      void fetchMacHostHealthMediaLoad(host, port, 1500).then((load) => {
        ((!cancelled && load) ? (() => { setHostLoad(load); })() : undefined);
      });
    };
pollLoad();
const timer = window.setInterval(pollLoad, 3000);
return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
})();
})();
}, [netStatsOpen, hostEndpoint?.bridgeHost, hostEndpoint?.bridgePort]);

  useEffect(() => {
return (!streaming) ? (() => {
      setNetStats((prev) => (prev === null ? prev : null));
      return;
    })() : (() => {
let cancelled = false;
const poll = () => {
      void clientRef.current?.getNetworkStats().then((s) => {
        ((!cancelled && s) ? (() => { setNetStats(s); })() : undefined);
      });
    };
poll();
const timer = window.setInterval(poll, netStatsOpen ? 1000 : 2500);
return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
})();
}, [clientRef, streaming, netStatsOpen]);

  useEffect(() => {
return (!streaming) ? (() => { return; })() : (() => {
const canvas = document.createElement('canvas');
canvas.width = 240;
canvas.height = 135;
const ctx = canvas.getContext('2d');
return (!ctx) ? (() => { return undefined; })() : (() => {
const captureThumb = () => {
const video = videoRef.current;
return (!video || video.videoWidth <= 0 || video.videoHeight <= 0) ? (() => { return; })() : (() => {
try {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.6);
        const key = thumbHostKey || persistKey || activeTargetId || 'default';
        writeMacServerThumb(key, dataUrl);
      } catch {
        // ignore tainted canvas errors
      }
})();
};
const first = window.setTimeout(captureThumb, 1500);
const interval = window.setInterval(captureThumb, 20_000);
return () => {
      window.clearTimeout(first);
      window.clearInterval(interval);
    };
})();
})();
}, [streaming, activeTargetId, persistKey, thumbHostKey, videoRef]);

  return {
    hostLoad,
    netStats,
    localInterfaces,
  };
}
