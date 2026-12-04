import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  REMOTE_WINDOW_QUALITY_PRESETS,
  RemoteAudioPlaybackController,
  buildRemoteWindowAppTargetGroups,
  computeDesktopRemoteWindowResizeSize,
  isDesktopDisplayTarget,
  isRemoteWindowBrowserTarget,
  isRemoteWindowCdpBrowserTarget,
  readAutoRemoteAudioEnabled,
  readAutoVirtualMicEnabled,
  resolveRemoteWindowDisplaySourceSize,
  resolveRemoteWindowNormalizedPoint,
  resolveRemoteWindowSourceRect,
  resolveRenderedMediaContentRect,
  resolveZoomedContentRect,
  writeAutoRemoteAudioEnabled,
  writeAutoVirtualMicEnabled,
  type BridgeSettings,
  type RemoteWindowDisplayMode,
  type RemoteWindowQualityPreset,
  type RemoteWindowStreamTargetManifest,
  DEFAULT_BRIDGE_PORT,
} from '@zterm/shared';
import {
  MacRemoteWindowClient,
  type MacRemoteWindowNetStats,
  type MacRemoteWindowCodecOption,
  type MacRemoteWindowCursorMode,
  type MacRemoteWindowFpsOption,
  type MacRemoteWindowRoutePolicy,
  type MacRemoteWindowSessionSnapshot,
  type MacRemoteWindowTransportPort,
} from './MacRemoteWindowClient';
import {
  MacFloatingQuickBar,
  type ClipboardHistoryItem,
} from './MacFloatingQuickBar';
import { FileTransferSheet } from '../../components/FileTransferSheet';
import { MinimalIcon } from '../../components/MinimalIcon';
import { writeMacServerThumb } from '../server-directory/MacServerDirectory';
import {
  MacVirtualMicController,
  type MacVirtualMicSnapshot,
} from './MacVirtualMicController';

import {
  CLIPBOARD_SYNC_STORAGE_KEY,
  buildClipboardImageSignature,
  buildClipboardTextSignature,
  buildIceServersFromBridgeSettings,
  isUrlLikeText,
  readClipboardSyncEnabled,
} from './mac-remote-window-stage-helpers';
import { MacRemoteWindowNetStatsCard } from './MacRemoteWindowNetStatsCard';
import { fetchMacHostHealthMediaLoad, type MacHostHealthMediaLoad } from '../server-directory/MacServerDirectory';
import { MacRemoteWindowControlCenter } from './MacRemoteWindowControlCenter';

interface MacRemoteWindowStageProps {
  open: boolean;
  embedded?: boolean;
  persistKey?: string;
  thumbHostKey?: string;
  preferBrowserTarget?: boolean;
  transport: MacRemoteWindowTransportPort | null;
  bridgeSettings?: BridgeSettings;
  onActiveTargetChange?: (target: RemoteWindowStreamTargetManifest | null) => void;
  onStreamSnapshot?: (info: {
    targets: RemoteWindowStreamTargetManifest[];
    activeTarget: RemoteWindowStreamTargetManifest | null;
    getVideoElement: () => HTMLVideoElement | null;
    refreshTargets: () => Promise<RemoteWindowStreamTargetManifest[]>;
    syncImageToRemoteClipboard: (pngBase64: string) => boolean;
  }) => void;
  onOpenFiles?: () => void;
  onSplitPane?: (direction: 'up' | 'down' | 'left' | 'right') => void;
  onClose: () => void;
}

const BACKGROUND_TAB_KEEPALIVE_MS = 5 * 60 * 1000;

const embeddedStreamCache = new Map<string, {
  client: MacRemoteWindowClient;
  mic: MacVirtualMicController;
  transport: MacRemoteWindowTransportPort;
  disposeTimer: number | null;
}>();

export function MacRemoteWindowStage({ open, embedded = false, persistKey, thumbHostKey, preferBrowserTarget = false, transport, bridgeSettings, onActiveTargetChange, onStreamSnapshot, onOpenFiles, onSplitPane, onClose }: MacRemoteWindowStageProps) {
  const bridgeSettingsRef = useRef(bridgeSettings);
  bridgeSettingsRef.current = bridgeSettings;
  const clientRef = useRef<MacRemoteWindowClient | null>(null);
  const micRef = useRef<MacVirtualMicController | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageRootRef = useRef<HTMLDivElement | null>(null);
  const imeInputRef = useRef<HTMLTextAreaElement | null>(null);
  const isComposingRef = useRef(false);
  const lastCompositionCommitRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });
  const sentKeyDownCodesRef = useRef<Set<string>>(new Set());
  const [imeAnchor, setImeAnchor] = useState<{ left: number; top: number }>({ left: 24, top: 24 });
  const [screenMode, setScreenMode] = useState<'normal' | 'fullscreen' | 'immersive'>('normal');
  const remoteAudioPlayerRef = useRef<RemoteAudioPlaybackController | null>(null);
  const [autoVirtualMic, setAutoVirtualMic] = useState<boolean>(() => readAutoVirtualMicEnabled());
  const [autoRemoteAudio, setAutoRemoteAudio] = useState<boolean>(() => readAutoRemoteAudioEnabled());
  const [remoteAudioActive, setRemoteAudioActive] = useState<boolean>(false);
  const [hostLoad, setHostLoad] = useState<MacHostHealthMediaLoad | null>(null);
  const lastPointerMoveSentRef = useRef(0);
  const activeRemotePointerRef = useRef<{
    pointerId: number;
    button: 'left' | 'middle' | 'right';
    point: NonNullable<ReturnType<typeof resolveRemoteWindowNormalizedPoint>>;
  } | null>(null);
  const wheelGestureRef = useRef<{ id: string; timer: number | null }>({ id: '', timer: null });
  const [stageFocused, setStageFocused] = useState(false);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const lastSyncedClipboardSigRef = useRef<string>('');
  const suppressRemotePullUntilRef = useRef<number>(0);
  const [displayMode, setDisplayMode] = useState<RemoteWindowDisplayMode>('fit');
  const [controlCenterOpen, setControlCenterOpen] = useState(false);
  const [fileTransferOpen, setFileTransferOpen] = useState(false);
  const [netStatsOpen, setNetStatsOpen] = useState(false);
  const [routeMenuOpen, setRouteMenuOpen] = useState(false);
  const [qualityMenuOpen, setQualityMenuOpen] = useState(false);
  const [railAnchorRect, setRailAnchorRect] = useState<{ top: number; bottom: number; left: number } | null>(null);
  const [netStats, setNetStats] = useState<MacRemoteWindowNetStats | null>(null);
  const [localInterfaces, setLocalInterfaces] = useState<Array<{ name: string; address: string; kind: 'wifi' | 'ethernet' | 'tailscale' | 'other' }>>([]);
  const [splitMenuOpen, setSplitMenuOpen] = useState(false);
  const [autoSyncClipboard, setAutoSyncClipboard] = useState<boolean>(() => readClipboardSyncEnabled());
  const [autoResizeWindow, setAutoResizeWindow] = useState<boolean>(true);
  const lastResizedWindowKeyRef = useRef<string>('');
  const lastAutoDesktopUaStreamIdRef = useRef<string>('');
  const autoPickedBrowserRef = useRef<boolean>(false);
  const onActiveTargetChangeRef = useRef(onActiveTargetChange);
  onActiveTargetChangeRef.current = onActiveTargetChange;
  const onStreamSnapshotRef = useRef(onStreamSnapshot);
  onStreamSnapshotRef.current = onStreamSnapshot;
  const [clipboardFeedback, setClipboardFeedback] = useState('');
  const [clipboardHistory, setClipboardHistory] = useState<ClipboardHistoryItem[]>([]);
  const [micSnapshot, setMicSnapshot] = useState<MacVirtualMicSnapshot>({
    active: false,
    pending: false,
    deviceName: '',
    error: '',
  });
  const [snapshot, setSnapshot] = useState<MacRemoteWindowSessionSnapshot>({
    phase: 'idle',
    targets: [],
    activeTarget: null,
    streamId: null,
    mediaStream: null,
    qualityPreset: 'balanced',
    maxFrameRateFps: 30,
    maxBitrateBps: null,
    keyframeIntervalSec: null,
    preferredCodec: null,
    cursorMode: 'local-only',
    routePolicy: 'auto',
    preferredLocalIp: null,
    occupied: false,
    error: '',
  });

  useEffect(() => {
    const netApi = (window as unknown as {
      ztermMac?: { network?: { listInterfaces?: () => Promise<Array<{ name: string; address: string; kind: 'wifi' | 'ethernet' | 'tailscale' | 'other' }>> } };
    }).ztermMac?.network;
    if (!netApi?.listInterfaces) return;
    void netApi.listInterfaces().then((list) => {
      if (Array.isArray(list)) setLocalInterfaces(list);
    }).catch(() => {});
  }, [netStatsOpen]);

  useEffect(() => {
    if (!netStatsOpen) {
      return undefined;
    }
    const host = bridgeSettings?.targetHost?.trim() || netStats?.remoteIp?.trim() || '';
    const port = bridgeSettings?.targetPort || DEFAULT_BRIDGE_PORT;
    if (!host) {
      return undefined;
    }
    let cancelled = false;
    const pollLoad = () => {
      void fetchMacHostHealthMediaLoad(host, port, 1500).then((load) => {
        if (!cancelled && load) setHostLoad(load);
      });
    };
    pollLoad();
    const timer = window.setInterval(pollLoad, 3000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [netStatsOpen, bridgeSettings?.targetHost, bridgeSettings?.targetPort, netStats?.remoteIp]);

  useEffect(() => {
    if (snapshot.phase !== 'streaming') {
      setNetStats(null);
      return;
    }
    let cancelled = false;
    const poll = () => {
      void clientRef.current?.getNetworkStats().then((s) => {
        if (!cancelled && s) setNetStats(s);
      });
    };
    poll();
    const timer = window.setInterval(poll, netStatsOpen ? 1000 : 2500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [snapshot.phase, netStatsOpen]);

  useEffect(() => {
    if (snapshot.phase !== 'streaming') return;
    const captureThumb = () => {
      const video = videoRef.current;
      if (!video || video.videoWidth <= 0 || video.videoHeight <= 0) return;
      try {
        const canvas = document.createElement('canvas');
        canvas.width = 240;
        canvas.height = 135;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.6);
        const key = thumbHostKey || persistKey || snapshot.activeTarget?.streamTargetId || 'default';
        writeMacServerThumb(key, dataUrl);
      } catch {
        // ignore tainted canvas errors
      }
    };
    const first = window.setTimeout(captureThumb, 1500);
    const interval = window.setInterval(captureThumb, 20_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(interval);
    };
  }, [snapshot.phase, snapshot.activeTarget?.streamTargetId, persistKey, thumbHostKey]);

  useEffect(() => {
    const rw = (window as unknown as { ztermMac?: { remoteWindow?: {
      setShortcutCapture?: (active: boolean) => void;
      onInterceptedKey?: (cb: (p: { phase: 'down' | 'up'; key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; clipboardText?: string }) => void) => () => void;
    } } }).ztermMac?.remoteWindow;
    const active = stageFocused && snapshot.phase === 'streaming';
    rw?.setShortcutCapture?.(active);
    if (!active || !rw?.onInterceptedKey) {
      return () => { rw?.setShortcutCapture?.(false); };
    }
    let suppressedCmdVUp = false;
    const off = rw.onInterceptedKey((p) => {
      const isCmdV = p.metaKey && !p.ctrlKey && !p.altKey && !p.shiftKey && (p.code === 'KeyV' || p.key.toLowerCase() === 'v');
      if (isCmdV) {
        if (p.phase === 'down' && autoSyncClipboard && transport && p.clipboardText) {
          const sig = buildClipboardTextSignature(p.clipboardText);
          if (sig !== lastSyncedClipboardSigRef.current) {
            suppressedCmdVUp = true;
            suppressRemotePullUntilRef.current = Date.now() + 2000;
            transport.sendRawJson({
              type: 'remote-clipboard-paste',
              payload: { text: p.clipboardText },
            });
            return;
          }
        }
        if (p.phase === 'up' && suppressedCmdVUp) {
          suppressedCmdVUp = false;
          return;
        }
      }
      clientRef.current?.sendInput({
        kind: 'key',
        phase: p.phase,
        key: p.key,
        code: p.code,
        metaKey: p.metaKey,
        ctrlKey: p.ctrlKey,
        altKey: p.altKey,
        shiftKey: p.shiftKey,
      }, 'reliable');
      if (p.phase === 'up' && p.metaKey && (p.key === 'c' || p.key === 'C' || p.key === 'x' || p.key === 'X')) {
        window.setTimeout(() => {
          transport?.sendRawJson({
            type: 'remote-clipboard-get',
            payload: {
              requestId: `mac-clip-copy-${Date.now()}`,
              lastSignature: lastSyncedClipboardSigRef.current || undefined,
            },
          });
        }, 250);
      }
    });
    return () => {
      off();
      rw.setShortcutCapture?.(false);
    };
  }, [autoSyncClipboard, stageFocused, snapshot.phase, transport]);

  useEffect(() => {
    if (!open || !transport) {
      if (!persistKey) {
        clientRef.current?.dispose();
        micRef.current?.dispose();
      }
      clientRef.current = null;
      micRef.current = null;
      return;
    }

    let cached = persistKey ? embeddedStreamCache.get(persistKey) : undefined;
    if (cached && cached.transport !== transport) {
      if (cached.disposeTimer !== null) window.clearTimeout(cached.disposeTimer);
      cached.client.dispose();
      cached.mic.dispose();
      embeddedStreamCache.delete(persistKey!);
      cached = undefined;
    }

    let client: MacRemoteWindowClient;
    let mic: MacVirtualMicController;
    if (cached) {
      if (cached.disposeTimer !== null) {
        window.clearTimeout(cached.disposeTimer);
        cached.disposeTimer = null;
      }
      client = cached.client;
      mic = cached.mic;
    } else {
      const transportWithIce: MacRemoteWindowTransportPort = {
        sendRawJson: (msg) => transport.sendRawJson(msg),
        onServerMessage: transport.onServerMessage ? (h) => transport.onServerMessage!(h) : undefined,
        getState: transport.getState ? () => transport.getState!() : undefined,
        subscribe: transport.subscribe ? (l) => transport.subscribe!(l) : undefined,
        getIceServers: (routePolicy) =>
          transport.getIceServers?.(routePolicy)
          ?? buildIceServersFromBridgeSettings(bridgeSettingsRef.current, routePolicy),
      };
      client = new MacRemoteWindowClient(transportWithIce);
      mic = new MacVirtualMicController(transport);
      if (persistKey) {
        embeddedStreamCache.set(persistKey, { client, mic, transport, disposeTimer: null });
      }
    }

    clientRef.current = client;
    micRef.current = mic;
    const unsub = client.subscribe(setSnapshot);
    const unsubMic = mic.subscribe(setMicSnapshot);
    if (!cached) {
      client.startOrWaitForConnection();
    }

    return () => {
      unsub();
      unsubMic();
      if (clientRef.current === client) {
        clientRef.current = null;
      }
      if (micRef.current === mic) {
        micRef.current = null;
      }
      if (persistKey) {
        const entry = embeddedStreamCache.get(persistKey);
        if (entry && entry.client === client) {
          entry.disposeTimer = window.setTimeout(() => {
            const latest = embeddedStreamCache.get(persistKey);
            if (latest && latest.client === client) {
              embeddedStreamCache.delete(persistKey);
              client.dispose();
              mic.dispose();
            }
          }, BACKGROUND_TAB_KEEPALIVE_MS);
        }
      } else {
        client.dispose();
        mic.dispose();
      }
    };
  }, [open, persistKey, transport]);

  useEffect(() => {
    if (open && snapshot.phase === 'streaming') {
      imeInputRef.current?.focus({ preventScroll: true });
    }
    if (snapshot.phase !== 'streaming') activeRemotePointerRef.current = null;
  }, [open, snapshot.phase]);

  useEffect(() => {
    const livePhase = clientRef.current?.getSnapshot().phase ?? snapshot.phase;
    if (!open || !transport || livePhase !== 'idle') {
      return;
    }
    if (snapshot.activeTarget) {
      const rect = surfaceRef.current?.getBoundingClientRect();
      clientRef.current?.startStream(snapshot.activeTarget, {
        width: rect && rect.width > 100 ? Math.round(rect.width) : 1920,
        height: rect && rect.height > 100 ? Math.round(rect.height) : 1080,
      });
      return;
    }
    const timer = window.setTimeout(() => {
      clientRef.current?.startOrWaitForConnection();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [open, transport, snapshot.phase, snapshot.activeTarget]);

  useEffect(() => {
    const onFsChange = () => {
      if (document.fullscreenElement !== stageRootRef.current) {
        setScreenMode('normal');
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleScreenMode = useCallback((target: 'fullscreen' | 'immersive') => {
    if (screenMode === target) {
      setScreenMode('normal');
      if (document.fullscreenElement) {
        void document.exitFullscreen?.().catch(() => {});
      }
      return;
    }
    setScreenMode(target);
    if (stageRootRef.current && document.fullscreenElement !== stageRootRef.current) {
      void stageRootRef.current.requestFullscreen?.().catch(() => {});
    }
  }, [screenMode]);

  const releaseAllRemoteModifiers = useCallback(() => {
    sentKeyDownCodesRef.current.clear();
    clientRef.current?.sendInput({
      kind: 'key',
      phase: 'up',
      key: 'ReleaseAll',
      code: 'ReleaseAll',
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
    }, 'reliable');
  }, []);

  useEffect(() => {
    if (!controlCenterOpen && !splitMenuOpen && !netStatsOpen && !routeMenuOpen && !qualityMenuOpen) return undefined;
    const onPointerDownOutside = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.(
        '[data-testid="mac-remote-window-network-menu"],[data-testid="mac-remote-window-network-menu-toggle"],'
        + '[data-testid="mac-remote-window-split-menu"],[data-testid="mac-remote-window-split-toggle"],'
        + '[data-testid="mac-remote-window-net-stats-card"],[data-testid="mac-remote-window-net-stats-pill"],'
        + '[data-testid="mac-rail-net-stats"],[data-testid="mac-rail-route-policy"],[data-testid="mac-rail-route-menu"],'
        + '[data-testid="mac-rail-quality-preset"],[data-testid="mac-rail-quality-menu"],[data-testid="mac-rail-control-center"]',
      )) {
        return;
      }
      if (controlCenterOpen) setControlCenterOpen(false);
      if (splitMenuOpen) setSplitMenuOpen(false);
      if (netStatsOpen) setNetStatsOpen(false);
      if (routeMenuOpen) setRouteMenuOpen(false);
      if (qualityMenuOpen) setQualityMenuOpen(false);
      setRailAnchorRect(null);
    };
    window.addEventListener('pointerdown', onPointerDownOutside, true);
    return () => window.removeEventListener('pointerdown', onPointerDownOutside, true);
  }, [controlCenterOpen, netStatsOpen, qualityMenuOpen, routeMenuOpen, splitMenuOpen]);

  useEffect(() => {
    const onWinBlur = () => releaseAllRemoteModifiers();
    const onVisChange = () => {
      if (document.hidden) releaseAllRemoteModifiers();
    };
    window.addEventListener('blur', onWinBlur);
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      window.removeEventListener('blur', onWinBlur);
      document.removeEventListener('visibilitychange', onVisChange);
    };
  }, [releaseAllRemoteModifiers]);

  const sendImeText = useCallback((text: string) => {
    if (!text) return;
    clientRef.current?.sendInput({
      kind: 'key',
      phase: 'down',
      key: text,
      code: '',
      text,
    }, 'reliable');
  }, []);

  useEffect(() => {
    onActiveTargetChangeRef.current?.(snapshot.activeTarget);
    onStreamSnapshotRef.current?.({
      targets: snapshot.targets,
      activeTarget: snapshot.activeTarget,
      getVideoElement: () => videoRef.current,
      refreshTargets: async () => {
        const client = clientRef.current;
        if (!client) return snapshot.targets;
        try {
          return await client.refreshTargetsAsync();
        } catch {
          return client.getSnapshot().targets;
        }
      },
      syncImageToRemoteClipboard: (pngBase64: string) => {
        if (!transport || !pngBase64) return false;
        const sig = buildClipboardImageSignature(pngBase64);
        lastSyncedClipboardSigRef.current = sig;
        suppressRemotePullUntilRef.current = Date.now() + 4000;
        const ok = transport.sendRawJson({
          type: 'remote-clipboard-set',
          payload: { imagePngBase64: pngBase64 },
        });
        if (ok) {
          setClipboardHistory((prev) => [
            {
              id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
              createdAt: Date.now(),
              signature: sig,
              kind: 'image' as const,
              source: 'local' as const,
              imagePngBase64: pngBase64,
            },
            ...prev.filter((entry) => entry.signature !== sig),
          ].slice(0, 20));
        }
        return ok;
      },
    });
  }, [snapshot.activeTarget, snapshot.targets, transport]);

  useEffect(() => {
    if (!preferBrowserTarget || autoPickedBrowserRef.current || snapshot.targets.length === 0) {
      return;
    }
    const browserTarget = snapshot.targets.find((t) => isRemoteWindowBrowserTarget(t));
    if (browserTarget && snapshot.activeTarget?.streamTargetId !== browserTarget.streamTargetId) {
      autoPickedBrowserRef.current = true;
      clientRef.current?.startStream(browserTarget, getSurfaceSize());
    }
  }, [preferBrowserTarget, snapshot.activeTarget?.streamTargetId, snapshot.targets]);

  useEffect(() => {
    if (
      !open
      || snapshot.phase !== 'streaming'
      || !snapshot.streamId
      || !isRemoteWindowCdpBrowserTarget(snapshot.activeTarget)
    ) {
      return;
    }
    if (lastAutoDesktopUaStreamIdRef.current === snapshot.streamId) {
      return;
    }
    lastAutoDesktopUaStreamIdRef.current = snapshot.streamId;
    if (snapshot.activeTarget) {
      clientRef.current?.setBrowserUserAgent(snapshot.activeTarget, 'desktop');
    }
  }, [open, snapshot.activeTarget, snapshot.phase, snapshot.streamId]);

  useEffect(() => {
    const surface = surfaceRef.current;
    if (!open || snapshot.phase !== 'streaming' || !surface || typeof ResizeObserver === 'undefined') {
      return;
    }
    const syncSurfaceAndRemoteWindow = (w: number, h: number) => {
      if (w < 100 || h < 100) return;
      clientRef.current?.updateVideoOptions({}, { width: w, height: h });
      if (autoResizeWindow && snapshot.activeTarget?.videoTarget.kind === 'app-window') {
        const nextSize = computeDesktopRemoteWindowResizeSize({
          target: snapshot.activeTarget,
          surfaceSize: { width: w, height: h },
        });
        if (nextSize) {
          const resizeKey = `${snapshot.streamId ?? ''}:${snapshot.activeTarget.streamTargetId}:${nextSize.width}x${nextSize.height}`;
          if (lastResizedWindowKeyRef.current !== resizeKey) {
            lastResizedWindowKeyRef.current = resizeKey;
            clientRef.current?.sendInput({
              kind: 'window-resize',
              width: nextSize.width,
              height: nextSize.height,
            }, 'reliable');
            window.setTimeout(() => {
              clientRef.current?.requestTargets();
            }, 400);
          }
        }
      }
    };
    const initialRect = surface.getBoundingClientRect();
    let timer: number | null = window.setTimeout(() => {
      syncSurfaceAndRemoteWindow(Math.round(initialRect.width), Math.round(initialRect.height));
    }, 120);
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = Math.round(entry.contentRect.width);
      const h = Math.round(entry.contentRect.height);
      if (w < 100 || h < 100) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        syncSurfaceAndRemoteWindow(w, h);
      }, 250);
    });
    ro.observe(surface);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      ro.disconnect();
    };
  }, [autoResizeWindow, open, snapshot.activeTarget, snapshot.phase, snapshot.streamId]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    video.srcObject = snapshot.mediaStream ?? null;
    if (snapshot.mediaStream) {
      void video.play().catch(() => {});
    }
  }, [snapshot.mediaStream]);

  const recordClipboardHistory = useCallback((item: Omit<ClipboardHistoryItem, 'id' | 'createdAt'>) => {
    setClipboardHistory((prev) => {
      if (prev[0]?.signature === item.signature) {
        return prev;
      }
      const filtered = prev.filter((x) => x.signature !== item.signature);
      return [
        { ...item, id: `clip-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, createdAt: Date.now() },
        ...filtered,
      ].slice(0, 20);
    });
  }, []);

  const syncLocalClipboardOnce = useCallback(async (force = false) => {
    if (!clientRef.current || !transport || snapshot.phase !== 'streaming') {
      return;
    }
    try {
      const macClip = (window as unknown as {
        ztermMac?: {
          clipboard?: {
            readText?: () => Promise<string>;
            writeText?: (text: string) => Promise<void>;
            readImagePngBase64?: () => Promise<string | null>;
            writeImagePngBase64?: (base64: string) => Promise<void>;
          };
        };
      }).ztermMac?.clipboard;

      // Prefer Electron native clipboard IPC (zero browser permission prompts on file://)
      if (macClip?.readImagePngBase64) {
        const pngBase64 = await macClip.readImagePngBase64();
        if (pngBase64 && pngBase64.length > 0) {
          const sig = buildClipboardImageSignature(pngBase64);
          if (!force && lastSyncedClipboardSigRef.current === sig) return;
          lastSyncedClipboardSigRef.current = sig;
          suppressRemotePullUntilRef.current = Date.now() + 4000;
          transport.sendRawJson({
            type: 'remote-clipboard-set',
            payload: { imagePngBase64: pngBase64 },
          });
          recordClipboardHistory({ signature: sig, kind: 'image', source: 'local', imagePngBase64: pngBase64 });
          setClipboardFeedback('已同步图片到远端剪贴板');
          window.setTimeout(() => setClipboardFeedback(''), 2000);
          return;
        }
      }
      const text = macClip?.readText
        ? await macClip.readText()
        : (await navigator.clipboard?.readText?.()) || '';
      if (text) {
        const sig = buildClipboardTextSignature(text);
        if (!force && lastSyncedClipboardSigRef.current === sig) return;
        lastSyncedClipboardSigRef.current = sig;
        suppressRemotePullUntilRef.current = Date.now() + 4000;
        transport.sendRawJson({
          type: 'remote-clipboard-set',
          payload: { text },
        });
        recordClipboardHistory({
          signature: sig,
          kind: isUrlLikeText(text) ? 'link' : 'text',
          source: 'local',
          text,
        });
        setClipboardFeedback(`已同步剪贴板 (${text.length} 字)`);
        window.setTimeout(() => setClipboardFeedback(''), 2000);
      }
    } catch {
      // ignore transient clipboard read errors
    }
  }, [recordClipboardHistory, snapshot.phase, transport]);

  const pullRemoteClipboardOnce = useCallback(() => {
    if (!transport || snapshot.phase !== 'streaming') return;
    if (Date.now() < suppressRemotePullUntilRef.current) return;
    transport.sendRawJson({
      type: 'remote-clipboard-get',
      payload: {
        requestId: `mac-clip-get-${Date.now()}`,
        lastSignature: lastSyncedClipboardSigRef.current || undefined,
      },
    });
  }, [snapshot.phase, transport]);

  useEffect(() => {
    if (!open || !transport || !autoSyncClipboard) return;
    const unsub = transport.onServerMessage?.((msg) => {
      const typed = msg as {
        type: string;
        payload?: { signature?: string; text?: string; imagePngBase64?: string; unchanged?: boolean };
      };
      if (typed.type !== 'remote-clipboard-data' || !typed.payload || typed.payload.unchanged) {
        return;
      }
      if (Date.now() < suppressRemotePullUntilRef.current) {
        return;
      }
      const { signature, text, imagePngBase64 } = typed.payload;
      if (!signature || signature === lastSyncedClipboardSigRef.current) {
        return;
      }
      const macClip = (window as unknown as {
        ztermMac?: {
          clipboard?: {
            writeText?: (t: string) => Promise<void>;
            writeImagePngBase64?: (b64: string) => Promise<void>;
          };
        };
      }).ztermMac?.clipboard;

      if (imagePngBase64) {
        lastSyncedClipboardSigRef.current = signature;
        if (macClip?.writeImagePngBase64) {
          void macClip.writeImagePngBase64(imagePngBase64);
        }
        recordClipboardHistory({ signature, kind: 'image', source: 'remote', imagePngBase64 });
        setClipboardFeedback('已从远端同步图片剪贴板');
        window.setTimeout(() => setClipboardFeedback(''), 2000);
        return;
      }
      if (!text) return;
      lastSyncedClipboardSigRef.current = signature;
      if (macClip?.writeText) {
        void macClip.writeText(text);
      } else {
        void navigator.clipboard?.writeText?.(text).catch(() => {});
      }
      recordClipboardHistory({
        signature,
        kind: isUrlLikeText(text) ? 'link' : 'text',
        source: 'remote',
        text,
      });
      setClipboardFeedback(`已从远端同步剪贴板 (${text.length} 字)`);
      window.setTimeout(() => setClipboardFeedback(''), 2000);
    });
    return () => { unsub?.(); };
  }, [autoSyncClipboard, open, transport]);

  useEffect(() => {
    if (!open || !transport) {
      remoteAudioPlayerRef.current?.dispose();
      remoteAudioPlayerRef.current = null;
      setRemoteAudioActive(false);
      return;
    }
    const player = new RemoteAudioPlaybackController();
    remoteAudioPlayerRef.current = player;
    const unsub = transport.onServerMessage?.((msg) => {
      const typed = msg as { type?: string; payload?: { active?: boolean; sampleRate?: number; dataBase64?: string } };
      if (typed.type === 'remote-audio-state') {
        setRemoteAudioActive(Boolean(typed.payload?.active));
        return;
      }
      if (typed.type === 'remote-audio-data' && typed.payload?.dataBase64) {
        player.pushPcm16Base64(typed.payload.dataBase64, typed.payload.sampleRate || 24000);
      }
    });
    return () => {
      unsub?.();
      player.dispose();
      if (remoteAudioPlayerRef.current === player) {
        remoteAudioPlayerRef.current = null;
      }
    };
  }, [open, transport]);

  useEffect(() => {
    if (!open || !transport || snapshot.phase !== 'streaming') {
      return;
    }
    if (autoVirtualMic && !micSnapshot.active && !micSnapshot.pending) {
      void micRef.current?.start();
    }
    if (autoRemoteAudio && !remoteAudioActive) {
      transport.sendRawJson({ type: 'remote-audio-start' });
    }
  }, [autoRemoteAudio, autoVirtualMic, micSnapshot.active, micSnapshot.pending, open, remoteAudioActive, snapshot.phase, transport]);

  useEffect(() => {
    if (!open || !autoSyncClipboard || snapshot.phase !== 'streaming') {
      return;
    }
    const onFocus = () => {
      void syncLocalClipboardOnce(false);
    };
    window.addEventListener('focus', onFocus);
    // Initial local->remote sync on stream ready, then bidirectional polling while focused
    void syncLocalClipboardOnce(false);
    const timer = window.setInterval(() => {
      if (document.hasFocus()) {
        void syncLocalClipboardOnce(false);
        pullRemoteClipboardOnce();
      }
    }, 1500);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.clearInterval(timer);
    };
  }, [autoSyncClipboard, open, pullRemoteClipboardOnce, snapshot.phase, syncLocalClipboardOnce]);

  const desktopTargets = useMemo(
    () => snapshot.targets.filter((t) => isDesktopDisplayTarget(t)),
    [snapshot.targets],
  );
  const appGroups = useMemo(
    () => buildRemoteWindowAppTargetGroups(snapshot.targets),
    [snapshot.targets],
  );

  if (!open) {
    return null;
  }

  const getSurfaceSize = () => {
    const rect = surfaceRef.current?.getBoundingClientRect();
    return {
      width: rect?.width && rect.width > 0 ? rect.width : 1920,
      height: rect?.height && rect.height > 0 ? rect.height : 1080,
    };
  };

  const mapPointerPoint = (clientX: number, clientY: number) => {
    const surface = surfaceRef.current;
    const target = snapshot.activeTarget;
    if (!surface || !target) {
      return null;
    }
    const surfaceRect = surface.getBoundingClientRect();
    const video = videoRef.current;
    const intrinsicWidth = video?.videoWidth || 0;
    const intrinsicHeight = video?.videoHeight || 0;
    const sourceSize = resolveRemoteWindowDisplaySourceSize(
      target,
      intrinsicWidth > 0 && intrinsicHeight > 0 ? { width: intrinsicWidth, height: intrinsicHeight } : null,
    );
    const rendered = video
      ? resolveRenderedMediaContentRect(surfaceRect, video.getBoundingClientRect(), sourceSize.width, sourceSize.height)
      : null;
    const baseRect = rendered ?? resolveZoomedContentRect(
      { width: surfaceRect.width, height: surfaceRect.height },
      sourceSize,
      { scale: 1, panX: 0, panY: 0 },
      displayMode,
    ).content;
    // Video uses objectPosition: 'left center' so there is no left black bar.
    const contentRect = displayMode === 'fit' && baseRect.width < surfaceRect.width
      ? { ...baseRect, left: 0 }
      : baseRect;
    return resolveRemoteWindowNormalizedPoint(
      { left: surfaceRect.left, top: surfaceRect.top, width: surfaceRect.width, height: surfaceRect.height },
      contentRect,
      resolveRemoteWindowSourceRect(target),
      clientX,
      clientY,
    );
  };

  const releaseRemotePointer = (event: ReactPointerEvent<HTMLDivElement>) => {
    const pointer = activeRemotePointerRef.current;
    if (!pointer || pointer.pointerId !== event.pointerId) return;
    activeRemotePointerRef.current = null;
    clientRef.current?.sendInput({
      kind: 'pointer',
      phase: 'up',
      pointerId: pointer.pointerId,
      button: pointer.button,
      buttons: 0,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      ...(event.type === 'pointerup' ? mapPointerPoint(event.clientX, event.clientY) ?? pointer.point : pointer.point),
    }, 'reliable');
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleSelectTarget = (target: RemoteWindowStreamTargetManifest) => {
    clientRef.current?.startStream(target, getSurfaceSize());
  };

  const toggleClipboardSync = () => {
    setAutoSyncClipboard((prev) => {
      const next = !prev;
      try {
        window.localStorage?.setItem(CLIPBOARD_SYNC_STORAGE_KEY, String(next));
      } catch {}
      return next;
    });
  };

  return (
    <div
      ref={stageRootRef}
      data-testid="mac-remote-window-stage"
      data-screen-mode={screenMode}
      style={embedded && screenMode === 'normal'
        ? {
            position: 'relative',
            width: '100%',
            height: '100%',
            minHeight: 0,
            background: '#0b0f17',
            color: '#e6edf7',
            display: 'flex',
            flexDirection: 'column',
          }
        : {
            position: 'fixed',
            inset: 0,
            zIndex: 1200,
            background: '#0b0f17',
            color: '#e6edf7',
            display: 'flex',
            flexDirection: 'column',
          }}
    >
      {(screenMode === 'immersive' || embedded) ? null : null}
      {false && (controlCenterOpen && !railAnchorRect) ? (
      <div
        onMouseLeave={() => {
        }}
        style={{
          position: (screenMode === 'immersive' || embedded) ? 'absolute' : 'relative',
          top: 0,
          left: 0,
          right: 0,
          zIndex: 1240,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '6px 12px',
          borderBottom: '1px solid rgba(255,255,255,0.1)',
          background: 'rgba(17, 24, 39, 0.94)',
          backdropFilter: 'blur(12px)',
        }}
      >
        <span style={{ width: 8, height: 8, borderRadius: 999, background: snapshot.phase === 'streaming' ? '#22c55e' : '#f59e0b' }} />
        <select
          data-testid="mac-remote-window-target-select"
          value={snapshot.activeTarget?.streamTargetId ?? ''}
          onChange={(e) => {
            const next = snapshot.targets.find((t) => t.streamTargetId === e.target.value);
            if (next) handleSelectTarget(next);
          }}
          style={{ background: '#1f2937', color: '#f3f4f6', border: '1px solid #374151', borderRadius: 8, padding: '4px 8px', maxWidth: 280, fontSize: 12 }}
        >
          {desktopTargets.map((t) => (
            <option key={t.streamTargetId} value={t.streamTargetId}>
              全屏桌面 · {t.videoTarget.title || t.streamTargetId}
            </option>
          ))}
          {appGroups.map((group) => (
            <optgroup key={group.groupId} label={group.label}>
              {group.targets.map((t) => (
                <option key={t.streamTargetId} value={t.streamTargetId}>
                  {t.videoTarget.title || group.label}
                </option>
              ))}
            </optgroup>
          ))}
        </select>

        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }} data-testid="mac-remote-window-quick-presets">
          {(['balanced', 'sharp', 'smooth'] as RemoteWindowQualityPreset[]).map((presetKey) => {
            const active = snapshot.qualityPreset === presetKey
              && !snapshot.maxBitrateBps
              && !snapshot.keyframeIntervalSec
              && !snapshot.preferredCodec;
            return (
              <button
                key={presetKey}
                type="button"
                className="mac-secondary-button"
                style={{
                  padding: '2px 8px',
                  fontSize: 11,
                  background: active ? 'rgba(226, 232, 240, 0.09)' : undefined,
                  color: active ? '#f1f5f9' : undefined,
                  borderColor: active ? 'rgba(226, 232, 240, 0.34)' : undefined,
                }}
                onClick={() =>
                  clientRef.current?.updateVideoOptions(
                    {
                      qualityPreset: presetKey,
                      maxBitrateBps: null,
                      keyframeIntervalSec: null,
                      preferredCodec: null,
                      maxFrameRateFps: REMOTE_WINDOW_QUALITY_PRESETS[presetKey].targetFps as MacRemoteWindowFpsOption,
                    },
                    getSurfaceSize(),
                  )
                }
              >
                {REMOTE_WINDOW_QUALITY_PRESETS[presetKey].label}
              </button>
            );
          })}
        </div>

        <span style={{ fontSize: 12, opacity: 0.75 }}>
          {snapshot.phase === 'streaming'
            ? `${REMOTE_WINDOW_QUALITY_PRESETS[snapshot.qualityPreset].label} · ${snapshot.maxFrameRateFps}fps · ${Math.round((snapshot.maxBitrateBps ?? REMOTE_WINDOW_QUALITY_PRESETS[snapshot.qualityPreset].maxBitrateBps) / 1_000_000)}M · GOP ${snapshot.keyframeIntervalSec ?? REMOTE_WINDOW_QUALITY_PRESETS[snapshot.qualityPreset].keyframeIntervalSec}s`
            : snapshot.phase === 'error'
              ? snapshot.error
              : snapshot.phase}
        </span>

        <div style={{ flex: 1 }} />
        {micSnapshot.error ? <span style={{ fontSize: 12, color: '#f87171' }}>{micSnapshot.error}</span> : null}
        {clipboardFeedback ? <span style={{ fontSize: 12, color: '#60a5fa' }}>{clipboardFeedback}</span> : null}

        <button
          type="button"
          className="mac-secondary-button"
          data-testid="mac-remote-window-mic-toggle"
          title={micSnapshot.active ? `麦克风透传中 (${micSnapshot.deviceName || 'Virtual Mic'})` : '将本机麦克风透传到远端主机'}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            background: micSnapshot.active ? 'rgba(244, 63, 94, 0.08)' : undefined,
            color: micSnapshot.active ? '#fda4af' : undefined,
            borderColor: micSnapshot.active ? 'rgba(244, 63, 94, 0.42)' : undefined,
          }}
          onClick={() => void micRef.current?.toggle()}
        >
          <MinimalIcon name="mic" size={14} />
          <span>{micSnapshot.pending ? '启动中…' : micSnapshot.active ? '麦克风开' : '麦克风'}</span>
        </button>

        {onSplitPane ? (
          <div style={{ position: 'relative' }}>
            <button
              type="button"
              className="mac-secondary-button"
              data-testid="mac-remote-window-split-toggle"
              onClick={() => setSplitMenuOpen((v) => !v)}
            >
              ⊞ 分屏
            </button>
            {splitMenuOpen ? (
              <div
                data-testid="mac-remote-window-split-menu"
                style={{
                  position: 'absolute',
                  top: '100%',
                  right: 0,
                  marginTop: 6,
                  minWidth: 150,
                  background: 'rgba(17, 24, 39, 0.98)',
                  border: '1px solid rgba(255,255,255,0.16)',
                  borderRadius: 10,
                  padding: 6,
                  zIndex: 1350,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                  boxShadow: '0 12px 32px rgba(0,0,0,0.55)',
                }}
              >
                {([
                  ['up', '向上分屏'],
                  ['down', '向下分屏'],
                  ['left', '向左分屏'],
                  ['right', '向右分屏'],
                ] as const).map(([dir, label]) => (
                  <button
                    key={dir}
                    type="button"
                    className="mac-secondary-button"
                    data-testid={`mac-remote-window-split-${dir}`}
                    style={{ textAlign: 'left', width: '100%' }}
                    onClick={() => {
                      setSplitMenuOpen(false);
                      onSplitPane?.(dir);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        <button
          type="button"
          className="mac-secondary-button"
          data-testid="mac-remote-audio-toggle"
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            background: remoteAudioActive ? 'rgba(226, 232, 240, 0.09)' : undefined,
            color: remoteAudioActive ? '#f1f5f9' : undefined,
            borderColor: remoteAudioActive ? 'rgba(226, 232, 240, 0.34)' : undefined,
          }}
          onClick={() => {
            if (!transport) return;
            const next = !remoteAudioActive;
            setRemoteAudioActive(next);
            transport.sendRawJson({ type: next ? 'remote-audio-start' : 'remote-audio-stop' });
          }}
        >
          <MinimalIcon name={remoteAudioActive ? 'volume-on' : 'volume-off'} size={14} />
          <span>{remoteAudioActive ? '远端声音开' : '远端声音'}</span>
        </button>

        <button
          type="button"
          className="mac-secondary-button"
          data-testid="mac-remote-window-fullscreen-btn"
          onClick={() => toggleScreenMode('fullscreen')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            ...(screenMode === 'fullscreen'
              ? { background: 'rgba(226, 232, 240, 0.09)', color: '#f1f5f9', borderColor: 'rgba(226, 232, 240, 0.34)' }
              : {}),
          }}
        >
          <MinimalIcon name="fullscreen" size={14} />
          <span>{screenMode === 'fullscreen' ? '退出全屏' : '全屏'}</span>
        </button>
        <button
          type="button"
          className="mac-secondary-button"
          data-testid="mac-remote-window-immersive-btn"
          onClick={() => toggleScreenMode('immersive')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            ...(screenMode === 'immersive'
              ? { background: 'rgba(226, 232, 240, 0.09)', color: '#f1f5f9', borderColor: 'rgba(226, 232, 240, 0.34)' }
              : {}),
          }}
        >
          <MinimalIcon name="display" size={14} />
          <span>{screenMode === 'immersive' ? '退出沉浸' : '沉浸全屏'}</span>
        </button>

        <button
          type="button"
          className="mac-secondary-button"
          data-testid="mac-remote-window-net-stats-pill"
          onClick={() => {
            setRailAnchorRect(null);
            setNetStatsOpen((v) => !v);
          }}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            ...(netStatsOpen
              ? { background: 'rgba(226, 232, 240, 0.09)', color: '#f1f5f9', borderColor: 'rgba(226, 232, 240, 0.34)' }
              : {}),
          }}
        >
          <MinimalIcon name="network" size={14} />
          <span>
            {netStats
              ? `${netStats?.rttMs ?? '--'}ms · ${((netStats?.downlinkBps ?? 0) / 1_000_000).toFixed(1)}M`
              : '网络状态'}
          </span>
        </button>

        <button
          type="button"
          className="mac-secondary-button"
          data-testid="mac-remote-window-network-menu-toggle"
          style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
          onClick={() => {
            setRailAnchorRect(null);
            setControlCenterOpen((v) => !v);
          }}
        >
          <MinimalIcon name="settings" size={14} />
          <span>控制中心</span>
        </button>
        <button type="button" className="mac-secondary-button" onClick={onClose}>
          退出远程
        </button>
      </div>
      ) : null}

      {netStatsOpen && railAnchorRect ? (
        <MacRemoteWindowNetStatsCard
          style={{
            position: 'fixed',
            right: Math.max(76, (typeof window !== 'undefined' ? window.innerWidth : 1200) - railAnchorRect.left + 8),
            top: Math.max(12, Math.min(railAnchorRect.top, (typeof window !== 'undefined' ? window.innerHeight : 800) - 290)),
            zIndex: 1380,
          }}
          netStats={netStats}
          hostLoad={hostLoad}
          qualityPreset={snapshot.qualityPreset}
          maxBitrateBps={snapshot.maxBitrateBps}
          preferredLocalIp={snapshot.preferredLocalIp}
          history={clientRef.current?.getConnectionHistory().slice(0, 6) ?? []}
        />
      ) : null}

      {controlCenterOpen && railAnchorRect ? (
        <MacRemoteWindowControlCenter
          compact
          style={{
            position: 'fixed',
            right: Math.max(76, (typeof window !== 'undefined' ? window.innerWidth : 1200) - railAnchorRect.left + 8),
            top: Math.max(12, Math.min(railAnchorRect.top - 120, (typeof window !== 'undefined' ? window.innerHeight : 800) - 430)),
            zIndex: 1380,
          }}
          snapshot={snapshot}
          displayMode={displayMode}
          autoResizeWindow={autoResizeWindow}
          autoSyncClipboard={autoSyncClipboard}
          autoVirtualMic={autoVirtualMic}
          autoRemoteAudio={autoRemoteAudio}
          hasTransport={Boolean(transport)}
          onUpdateVideoOptions={(opts) => clientRef.current?.updateVideoOptions(opts, getSurfaceSize())}
          onRoutePolicyChange={(nextPolicy) => {
            clientRef.current?.updateVideoOptions({ routePolicy: nextPolicy }, getSurfaceSize());
            if (snapshot.activeTarget) {
              clientRef.current?.startStream(snapshot.activeTarget, getSurfaceSize(), { takeover: true });
            }
          }}
          onToggleDisplayMode={() => setDisplayMode((m) => (m === 'fit' ? 'fill' : 'fit'))}
          onToggleAutoResizeWindow={() => { lastResizedWindowKeyRef.current = ''; setAutoResizeWindow((v) => !v); }}
          onToggleClipboardSync={toggleClipboardSync}
          onToggleAutoVirtualMic={() => {
            const next = !autoVirtualMic;
            setAutoVirtualMic(next);
            writeAutoVirtualMicEnabled(next);
            if (next && snapshot.phase === 'streaming' && !micSnapshot.active) void micRef.current?.start();
          }}
          onToggleAutoRemoteAudio={() => {
            const next = !autoRemoteAudio;
            setAutoRemoteAudio(next);
            writeAutoRemoteAudioEnabled(next);
            if (next && snapshot.phase === 'streaming' && !remoteAudioActive) transport?.sendRawJson({ type: 'remote-audio-start' });
          }}
          onSyncClipboardNow={() => void syncLocalClipboardOnce(true)}
          onRefreshTargets={() => clientRef.current?.requestTargets()}
          onStopStream={() => clientRef.current?.stopStream()}
          onStartStream={() => {
            if (snapshot.activeTarget) clientRef.current?.startStream(snapshot.activeTarget, getSurfaceSize());
          }}
        />
      ) : null}

        {netStatsOpen && !railAnchorRect ? (
          <MacRemoteWindowNetStatsCard
            style={{
              position: 'absolute',
              top: '100%',
              right: 120,
              marginTop: 6,
              zIndex: 1360,
            }}
            netStats={netStats}
            hostLoad={hostLoad}
            qualityPreset={snapshot.qualityPreset}
            maxBitrateBps={snapshot.maxBitrateBps}
            preferredLocalIp={snapshot.preferredLocalIp}
            history={clientRef.current?.getConnectionHistory().slice(0, 6) ?? []}
            localInterfaces={localInterfaces}
            onSelectLocalIp={(ip) => clientRef.current?.setPreferredLocalIp(ip, getSurfaceSize())}
          />
        ) : null}

        {/* UUDesk-style Control Center Menu */}
        {controlCenterOpen && !railAnchorRect ? (
          <MacRemoteWindowControlCenter
            style={{
              position: 'absolute',
              top: '100%',
              right: 12,
              marginTop: 6,
              zIndex: 1350,
            }}
            snapshot={snapshot}
            displayMode={displayMode}
            autoResizeWindow={autoResizeWindow}
            autoSyncClipboard={autoSyncClipboard}
            autoVirtualMic={autoVirtualMic}
            autoRemoteAudio={autoRemoteAudio}
            hasTransport={Boolean(transport)}
            onUpdateVideoOptions={(opts) => clientRef.current?.updateVideoOptions(opts, getSurfaceSize())}
            onRoutePolicyChange={(nextPolicy) => {
              clientRef.current?.updateVideoOptions({ routePolicy: nextPolicy }, getSurfaceSize());
              if (snapshot.activeTarget) {
                clientRef.current?.startStream(snapshot.activeTarget, getSurfaceSize());
              }
            }}
            onToggleDisplayMode={() => setDisplayMode((m) => (m === 'fit' ? 'fill' : 'fit'))}
            onToggleAutoResizeWindow={() => { lastResizedWindowKeyRef.current = ''; setAutoResizeWindow((v) => !v); }}
            onToggleClipboardSync={toggleClipboardSync}
            onToggleAutoVirtualMic={() => {
              const next = !autoVirtualMic;
              setAutoVirtualMic(next);
              writeAutoVirtualMicEnabled(next);
              if (next && snapshot.phase === 'streaming' && !micSnapshot.active) void micRef.current?.start();
            }}
            onToggleAutoRemoteAudio={() => {
              const next = !autoRemoteAudio;
              setAutoRemoteAudio(next);
              writeAutoRemoteAudioEnabled(next);
              if (next && snapshot.phase === 'streaming' && !remoteAudioActive) transport?.sendRawJson({ type: 'remote-audio-start' });
            }}
            onSyncClipboardNow={() => void syncLocalClipboardOnce(true)}
            onSendKeyTap={(key, mods) => clientRef.current?.sendKeyTap(key, mods)}
            onOpenFileTransfer={() => { setControlCenterOpen(false); setFileTransferOpen(true); }}
            onRefreshTargets={() => clientRef.current?.requestTargets()}
            onStopStream={() => clientRef.current?.stopStream()}
            onStartStream={() => {
              if (snapshot.activeTarget) clientRef.current?.startStream(snapshot.activeTarget, getSurfaceSize());
            }}
          />
        ) : null}

      <div style={{ display: 'flex', flex: 1, minHeight: 0, overflow: 'hidden' }}>
      <div
        ref={surfaceRef}
        tabIndex={0}
        data-testid="mac-remote-window-surface"
        style={{
          position: 'relative',
          zIndex: 1,
          flex: 1,
          overflow: 'hidden',
          outline: 'none',
          cursor: snapshot.cursorMode === 'remote-only' ? 'none' : 'default',
        }}
        onFocus={(e) => {
          setStageFocused(true);
          if (e.target === surfaceRef.current) {
            imeInputRef.current?.focus({ preventScroll: true });
          }
        }}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setStageFocused(false);
            releaseAllRemoteModifiers();
          }
        }}
        onPointerDown={(e) => {
          if (snapshot.phase !== 'streaming' || activeRemotePointerRef.current) return;
          e.preventDefault();
          const rect = e.currentTarget.getBoundingClientRect();
          const anchorLeft = Math.max(8, Math.min(Math.max(8, rect.width - 24), Math.round(e.clientX - rect.left)));
          const anchorTop = Math.max(8, Math.min(Math.max(8, rect.height - 24), Math.round(e.clientY - rect.top)));
          setImeAnchor({ left: anchorLeft, top: anchorTop });
          if (imeInputRef.current) {
            imeInputRef.current.style.left = `${anchorLeft}px`;
            imeInputRef.current.style.top = `${anchorTop}px`;
          }
          imeInputRef.current?.focus({ preventScroll: true });
          const pt = mapPointerPoint(e.clientX, e.clientY);
          if (!pt) return;
          const button = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
          activeRemotePointerRef.current = { pointerId: e.pointerId, button, point: pt };
          try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* ignore */ }
          if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey) {
            for (const modCode of ['ControlLeft', 'ControlRight', 'MetaLeft', 'MetaRight', 'ShiftLeft', 'ShiftRight', 'AltLeft', 'AltRight']) {
              sentKeyDownCodesRef.current.delete(modCode);
            }
          }
          clientRef.current?.sendInput({
            kind: 'pointer',
            phase: 'down',
            pointerId: e.pointerId || 1,
            button,
            buttons: e.buttons || (e.button === 2 ? 2 : e.button === 1 ? 4 : 1),
            shiftKey: e.shiftKey,
            altKey: e.altKey,
            ctrlKey: e.ctrlKey,
            metaKey: e.metaKey,
            ...pt,
          }, 'reliable');
        }}
        onPointerMove={(e) => {
          if (snapshot.phase !== 'streaming') return;
          const now = performance.now();
          if (now - lastPointerMoveSentRef.current < 16) return;
          const pt = mapPointerPoint(e.clientX, e.clientY);
          if (!pt) return;
          const active = activeRemotePointerRef.current;
          if (active?.pointerId === e.pointerId) active.point = pt;
          lastPointerMoveSentRef.current = now;
          const button = (e.buttons & 2) ? 'right' : (e.buttons & 4) ? 'middle' : 'left';
          clientRef.current?.sendInput({
            kind: 'pointer',
            phase: 'move',
            pointerId: e.pointerId || 1,
            button,
            buttons: e.buttons,
            shiftKey: e.shiftKey,
            altKey: e.altKey,
            ctrlKey: e.ctrlKey,
            metaKey: e.metaKey,
            ...pt,
          }, 'continuous');
        }}
        onPointerUp={releaseRemotePointer}
        onPointerCancel={releaseRemotePointer}
        onLostPointerCapture={releaseRemotePointer}
        onContextMenu={(e) => {
          if (e.shiftKey) {
            return;
          }
          const surface = surfaceRef.current;
          const video = videoRef.current;
          if (surface && video && video.videoWidth > 0 && video.videoHeight > 0) {
            const contentRect = resolveRenderedMediaContentRect(
              surface.getBoundingClientRect(),
              video.getBoundingClientRect(),
              video.videoWidth,
              video.videoHeight,
            );
            if (contentRect) {
              const insideVideo = (
                e.clientX >= contentRect.left
                && e.clientX <= contentRect.left + contentRect.width
                && e.clientY >= contentRect.top
                && e.clientY <= contentRect.top + contentRect.height
              );
              if (!insideVideo) {
                return;
              }
            }
          }
          e.preventDefault();
        }}
        onWheel={(e) => {
          if (snapshot.phase !== 'streaming') return;
          const pt = mapPointerPoint(e.clientX, e.clientY);
          if (!pt) return;
          let gestureId = wheelGestureRef.current.id;
          let phase: 'start' | 'update' = 'update';
          if (!gestureId) {
            gestureId = `mac-wheel-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            wheelGestureRef.current.id = gestureId;
            phase = 'start';
          }
          if (wheelGestureRef.current.timer !== null) {
            window.clearTimeout(wheelGestureRef.current.timer);
          }
          wheelGestureRef.current.timer = window.setTimeout(() => {
            const activeId = wheelGestureRef.current.id;
            wheelGestureRef.current.id = '';
            wheelGestureRef.current.timer = null;
            if (activeId) {
              clientRef.current?.sendInput({
                kind: 'scroll',
                phase: 'end',
                gestureId: activeId,
                unit: 'pixel',
                deltaX: 0,
                deltaY: 0,
                moveCursor: false,
                ...pt,
              }, 'continuous');
            }
          }, 180);
          clientRef.current?.sendInput({
            kind: 'scroll',
            phase,
            gestureId,
            unit: 'pixel',
            deltaX: e.deltaX,
            deltaY: e.deltaY,
            moveCursor: true,
            ...pt,
          }, 'continuous');
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || isComposingRef.current || e.key === 'Process' || e.keyCode === 229) {
            return;
          }
          // Let plain printable characters flow into the hidden <textarea> so
          // macOS IME, dead keys, reflow re-editing, and Voice Input work natively.
          const isPlainPrintable = e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey;
          if (isPlainPrintable) {
            return;
          }
          e.preventDefault();
          sentKeyDownCodesRef.current.add(e.code || e.key);
          clientRef.current?.sendInput({
            kind: 'key',
            phase: 'down',
            key: e.key,
            code: e.code,
            metaKey: e.metaKey,
            ctrlKey: e.ctrlKey,
            altKey: e.altKey,
            shiftKey: e.shiftKey,
          }, 'reliable');
        }}
        onKeyUp={(e) => {
          const keyToken = e.code || e.key;
          if (!sentKeyDownCodesRef.current.has(keyToken)) {
            return;
          }
          sentKeyDownCodesRef.current.delete(keyToken);
          if (e.nativeEvent.isComposing || isComposingRef.current || e.key === 'Process' || e.keyCode === 229) {
            return;
          }
          const isPlainPrintable = e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey;
          if (isPlainPrintable) {
            return;
          }
          e.preventDefault();
          clientRef.current?.sendInput({
            kind: 'key',
            phase: 'up',
            key: e.key,
            code: e.code,
            metaKey: e.metaKey,
            ctrlKey: e.ctrlKey,
            altKey: e.altKey,
            shiftKey: e.shiftKey,
          }, 'reliable');
        }}
      >
        <textarea
          ref={imeInputRef}
          aria-label="Remote keyboard and voice input"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          onPaste={(e) => {
            const text = e.clipboardData?.getData('text/plain');
            if (text) {
              e.preventDefault();
              clientRef.current?.sendInput({
                kind: 'key',
                phase: 'down',
                key: text,
                code: '',
                text,
              }, 'reliable');
              clientRef.current?.sendInput({
                kind: 'key',
                phase: 'up',
                key: text,
                code: '',
                text,
              }, 'reliable');
            }
          }}
          onInput={(e) => {
            if (isComposingRef.current) return;
            const inputType = (e.nativeEvent as InputEvent | undefined)?.inputType || '';
            if (inputType === 'insertFromComposition' || inputType === 'insertCompositionText') {
              return;
            }
            const el = e.currentTarget;
            const text = el.value;
            el.value = '';
            if (
              text
              && text === lastCompositionCommitRef.current.text
              && performance.now() - lastCompositionCommitRef.current.at < 80
            ) {
              return;
            }
            sendImeText(text);
          }}
          onCompositionStart={(e) => {
            isComposingRef.current = true;
            e.currentTarget.value = '';
          }}
          onCompositionEnd={(e) => {
            isComposingRef.current = false;
            const text = e.data || e.currentTarget.value || '';
            e.currentTarget.value = '';
            if (text) {
              lastCompositionCommitRef.current = { text, at: performance.now() };
            }
            sendImeText(text);
          }}
          style={{
            position: 'absolute',
            left: imeAnchor.left,
            top: imeAnchor.top,
            width: 1,
            height: 1,
            opacity: 0,
            pointerEvents: 'none',
            border: 'none',
            padding: 0,
          }}
        />
        <video
          ref={videoRef}
          autoPlay
          playsInline
          style={{
            width: '100%',
            height: '100%',
            objectFit: displayMode === 'fill' ? 'cover' : 'contain',
            objectPosition: 'left center',
          }}
        />
        {snapshot.phase !== 'streaming' ? (
          <div
            style={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 10,
              background: 'rgba(11, 15, 23, 0.72)',
              pointerEvents: 'auto',
            }}
          >
            <div style={{ fontSize: 14, fontWeight: 600 }}>
              {snapshot.phase === 'loading-targets'
                ? '正在获取可串流窗口与桌面…'
                : snapshot.phase === 'connecting'
                  ? '正在建立/恢复远程视频流…'
                  : snapshot.phase === 'error'
                    ? (snapshot.error || '无法恢复连接，请检查网络')
                    : '正在连接默认全屏桌面…'}
            </div>
            {snapshot.phase === 'error' ? (
              <div style={{ display: 'flex', gap: 8 }}>
                {snapshot.activeTarget ? (
                  <button
                    type="button"
                    className="mac-primary-button"
                    data-testid="mac-remote-window-retry-button"
                    onClick={() => clientRef.current?.startStream(snapshot.activeTarget!, getSurfaceSize(), { takeover: true })}
                  >
                    重新连接
                  </button>
                ) : null}
                <button
                  type="button"
                  className="mac-secondary-button"
                  onClick={() => clientRef.current?.requestTargets()}
                >
                  刷新目标列表
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
        <MacFloatingQuickBar
          micActive={micSnapshot.active}
          micPending={micSnapshot.pending}
          clipboardHistory={clipboardHistory}
          fileTransferOpen={fileTransferOpen}
          onToggleFileTransfer={() => setFileTransferOpen((v) => !v)}
          onPasteLocalClipboard={() => {
            const macClip = (window as unknown as { ztermMac?: { clipboard?: { readText?: () => Promise<string> } } }).ztermMac?.clipboard;
            const read = macClip?.readText ? macClip.readText() : navigator.clipboard?.readText?.();
            void Promise.resolve(read).then((txt) => {
              if (txt) sendImeText(txt);
            }).catch(() => {});
          }}
          onUploadImage={(file) => {
            if (!transport) return;
            const reader = new FileReader();
            reader.onload = () => {
              const result = typeof reader.result === 'string' ? reader.result : '';
              const base64 = result.includes(',') ? result.split(',')[1] : result;
              if (!base64) return;
              lastSyncedClipboardSigRef.current = buildClipboardImageSignature(base64);
              suppressRemotePullUntilRef.current = Date.now() + 4000;
              transport.sendRawJson({ type: 'remote-clipboard-set', payload: { imagePngBase64: base64 } });
              window.setTimeout(() => clientRef.current?.sendKeyTap('v', { metaKey: true }), 120);
            };
            reader.readAsDataURL(file);
          }}
          onSendFileReveal={(file) => {
            if (!transport) return;
            void file.arrayBuffer().then((buf) => {
              const bytes = new Uint8Array(buf);
              const chunkSize = 16 * 1024;
              const chunkCount = Math.max(1, Math.ceil(bytes.byteLength / chunkSize));
              const requestId = `mac-reveal-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
              transport.sendRawJson({
                type: 'file-upload-start',
                payload: {
                  requestId,
                  targetDir: '',
                  fileName: file.name || 'attachment',
                  fileSize: bytes.byteLength,
                  chunkCount,
                  revealInFileManager: true,
                },
              });
              for (let i = 0; i < chunkCount; i += 1) {
                const slice = bytes.subarray(i * chunkSize, Math.min(bytes.byteLength, (i + 1) * chunkSize));
                let binary = '';
                for (let j = 0; j < slice.length; j += 1) {
                  binary += String.fromCharCode(slice[j]);
                }
                transport.sendRawJson({
                  type: 'file-upload-chunk',
                  payload: { requestId, chunkIndex: i, dataBase64: btoa(binary) },
                });
              }
              transport.sendRawJson({ type: 'file-upload-end', payload: { requestId } });
              setClipboardFeedback(`已发送 ${file.name} 到远端下载目录并定位`);
              window.setTimeout(() => setClipboardFeedback(''), 3000);
            }).catch(() => {});
          }}
          onSendKey={(key, mods) => clientRef.current?.sendKeyTap(key, mods)}
          onToggleMic={() => void micRef.current?.toggle()}
          onSyncNow={() => void syncLocalClipboardOnce(true)}
          onCopyToLocal={(item) => {
            const macClip = (window as unknown as {
              ztermMac?: {
                clipboard?: {
                  writeText?: (t: string) => Promise<void>;
                  writeImagePngBase64?: (b: string) => Promise<void>;
                };
              };
            }).ztermMac?.clipboard;
            lastSyncedClipboardSigRef.current = item.signature;
            if (item.imagePngBase64 && macClip?.writeImagePngBase64) {
              void macClip.writeImagePngBase64(item.imagePngBase64);
            } else if (item.text) {
              if (macClip?.writeText) void macClip.writeText(item.text);
              else void navigator.clipboard?.writeText?.(item.text).catch(() => {});
            }
            setClipboardFeedback('已写入本机剪贴板');
            window.setTimeout(() => setClipboardFeedback(''), 2000);
          }}
          onPasteToRemote={(item) => {
            if (!transport) return;
            lastSyncedClipboardSigRef.current = item.signature;
            suppressRemotePullUntilRef.current = Date.now() + 4000;
            if (item.imagePngBase64) {
              transport.sendRawJson({ type: 'remote-clipboard-set', payload: { imagePngBase64: item.imagePngBase64 } });
            } else if (item.text) {
              transport.sendRawJson({ type: 'remote-clipboard-set', payload: { text: item.text } });
            }
            window.setTimeout(() => clientRef.current?.sendKeyTap('v', { metaKey: true }), 80);
          }}
        />
      </div>
      {fileTransferOpen && transport ? (
        <FileTransferSheet
          open
          remoteCwd=""
          onClose={() => setFileTransferOpen(false)}
          sendJson={(msg) => transport.sendRawJson(msg)}
          onFileTransferMessage={(handler) => transport.onServerMessage?.((msg) => handler(msg)) ?? (() => {})}
          onSendPathToAgent={(fullPath) => {
            sendImeText(fullPath);
            setClipboardFeedback(`已发送路径给 Agent: ${fullPath}`);
            window.setTimeout(() => setClipboardFeedback(''), 2000);
          }}
        />
      ) : null}
        <aside
          data-testid="mac-remote-right-utility-rail"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            width: 68,
            flexShrink: 0,
            borderLeft: '1px solid rgba(255,255,255,0.1)',
            background: 'rgba(11, 15, 25, 0.92)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            padding: '10px 4px',
            gap: 8,
            overflowY: 'auto',
            userSelect: 'none',
          }}
        >
          <div style={{ fontSize: 10, color: '#64748b', fontWeight: 700, letterSpacing: 0.5 }}>文件</div>
          <button
            type="button"
            className="mac-secondary-button"
            data-testid="mac-rail-file-transfer"
            onClick={() => setFileTransferOpen(true)}
            title="统一文件传输窗口（上方远端 / 下方本地 / 双向断点续传）"
            style={{ width: 58, padding: '8px 2px', fontSize: 10, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4, borderRadius: 8 }}
          >
            <MinimalIcon name="file-transfer" size={16} />
            <span>文件传输</span>
          </button>

          <div style={{ width: '80%', height: 1, background: 'rgba(255,255,255,0.1)', margin: '2px 0' }} />
          <div style={{ fontSize: 10, color: '#64748b', fontWeight: 700, letterSpacing: 0.5 }}>快捷区</div>
          <button
            type="button"
            className="mac-secondary-button"
            onClick={() => void micRef.current?.toggle()}
            title="语音虚拟麦克风"
            style={{
              width: 58,
              padding: '6px 2px',
              fontSize: 10,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 3,
              borderRadius: 8,
              background: micSnapshot.active ? 'rgba(244, 63, 94, 0.08)' : undefined,
              color: micSnapshot.active ? '#fda4af' : undefined,
              borderColor: micSnapshot.active ? 'rgba(244, 63, 94, 0.42)' : undefined,
            }}
          >
            <MinimalIcon name="mic" size={15} />
            <span>{micSnapshot.active ? '麦·开' : '语音麦'}</span>
          </button>
          <button
            type="button"
            className="mac-secondary-button"
            data-testid="mac-rail-net-stats"
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              setRailAnchorRect({ top: rect.top, bottom: rect.bottom, left: rect.left });
              setRouteMenuOpen(false);
              setQualityMenuOpen(false);
              setControlCenterOpen(false);
              setNetStatsOpen((v) => !v);
            }}
            title="实时网络状态与通道切换"
            style={{
              width: 58,
              padding: '6px 2px',
              fontSize: 10,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 3,
              borderRadius: 8,
              background: netStatsOpen ? 'rgba(226, 232, 240, 0.09)' : undefined,
              color: netStatsOpen ? '#f1f5f9' : undefined,
              borderColor: netStatsOpen ? 'rgba(226, 232, 240, 0.34)' : undefined,
            }}
          >
            <MinimalIcon name="network" size={15} />
            <span>{netStats?.rttMs != null ? `${netStats.rttMs}ms` : '网络'}</span>
          </button>
          <button
            type="button"
            className="mac-secondary-button"
            data-testid="mac-rail-quality-preset"
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              setRailAnchorRect({ top: rect.top, bottom: rect.bottom, left: rect.left });
              setRouteMenuOpen(false);
              setNetStatsOpen(false);
              setControlCenterOpen(false);
              setQualityMenuOpen((v) => !v);
            }}
            title="画质模式（自适应 / 流畅优先 / 画质优先）与码率调节"
            style={{
              width: 58,
              padding: '6px 2px',
              fontSize: 10,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 3,
              borderRadius: 8,
              background: qualityMenuOpen ? 'rgba(226, 232, 240, 0.09)' : undefined,
              color: qualityMenuOpen ? '#f1f5f9' : undefined,
              borderColor: qualityMenuOpen ? 'rgba(226, 232, 240, 0.34)' : undefined,
            }}
          >
            <MinimalIcon name="display" size={15} />
            <span>{REMOTE_WINDOW_QUALITY_PRESETS[snapshot.qualityPreset].label.slice(0, 4)}</span>
          </button>
          {qualityMenuOpen && railAnchorRect ? (
            <div
              data-testid="mac-rail-quality-menu"
              style={{
                position: 'fixed',
                right: Math.max(76, (typeof window !== 'undefined' ? window.innerWidth : 1200) - railAnchorRect.left + 8),
                top: Math.max(12, Math.min(railAnchorRect.top - 40, (typeof window !== 'undefined' ? window.innerHeight : 800) - 270)),
                width: 240,
                background: 'rgba(15, 23, 36, 0.98)',
                border: '1px solid rgba(255,255,255,0.16)',
                borderRadius: 10,
                padding: 10,
                zIndex: 1380,
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
                boxShadow: '0 14px 36px rgba(0,0,0,0.55)',
              }}
            >
              <div style={{ fontSize: 11, color: '#94a3b8', fontWeight: 600 }}>画质模式</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {(Object.keys(REMOTE_WINDOW_QUALITY_PRESETS) as RemoteWindowQualityPreset[]).map((presetKey) => {
                  const active = snapshot.qualityPreset === presetKey;
                  return (
                    <button
                      key={presetKey}
                      type="button"
                      className="mac-secondary-button"
                      data-testid={`mac-rail-quality-option-${presetKey}`}
                      onClick={() => {
                        clientRef.current?.updateVideoOptions(
                          {
                            qualityPreset: presetKey,
                            maxBitrateBps: null,
                            keyframeIntervalSec: null,
                            preferredCodec: null,
                            maxFrameRateFps: REMOTE_WINDOW_QUALITY_PRESETS[presetKey].targetFps as MacRemoteWindowFpsOption,
                          },
                          getSurfaceSize(),
                        );
                      }}
                      style={{
                        fontSize: 11,
                        padding: '4px 8px',
                        borderRadius: 6,
                        background: active ? 'rgba(226, 232, 240, 0.09)' : undefined,
                        color: active ? '#f1f5f9' : undefined,
                        borderColor: active ? 'rgba(226, 232, 240, 0.34)' : undefined,
                      }}
                    >
                      {REMOTE_WINDOW_QUALITY_PRESETS[presetKey].label}
                    </button>
                  );
                })}
              </div>
              <div style={{ fontSize: 11, color: '#94a3b8', fontWeight: 600, borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 6 }}>码率上限</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {([
                  [0, '预设'],
                  [4_000_000, '4M'],
                  [6_000_000, '6M'],
                  [10_000_000, '10M'],
                  [16_000_000, '16M'],
                  [22_000_000, '22M'],
                  [30_000_000, '30M'],
                ] as const).map(([bps, label]) => {
                  const active = (snapshot.maxBitrateBps ?? 0) === bps;
                  return (
                    <button
                      key={bps}
                      type="button"
                      className="mac-secondary-button"
                      onClick={() =>
                        clientRef.current?.updateVideoOptions(
                          { maxBitrateBps: bps > 0 ? bps : null },
                          getSurfaceSize(),
                        )
                      }
                      style={{
                        fontSize: 11,
                        padding: '3px 7px',
                        borderRadius: 6,
                        background: active ? 'rgba(226, 232, 240, 0.09)' : undefined,
                        color: active ? '#f1f5f9' : undefined,
                        borderColor: active ? 'rgba(226, 232, 240, 0.34)' : undefined,
                      }}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
              <div style={{ fontSize: 11, color: '#94a3b8', fontWeight: 600, borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 6 }}>帧率 (FPS)</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                {([15, 24, 30, 60] as const).map((fps) => {
                  const active = snapshot.maxFrameRateFps === fps;
                  return (
                    <button
                      key={fps}
                      type="button"
                      className="mac-secondary-button"
                      onClick={() =>
                        clientRef.current?.updateVideoOptions(
                          { maxFrameRateFps: fps },
                          getSurfaceSize(),
                        )
                      }
                      style={{
                        fontSize: 11,
                        padding: '3px 8px',
                        borderRadius: 6,
                        background: active ? 'rgba(226, 232, 240, 0.09)' : undefined,
                        color: active ? '#f1f5f9' : undefined,
                        borderColor: active ? 'rgba(226, 232, 240, 0.34)' : undefined,
                      }}
                    >
                      {fps} fps
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}
          <button
            type="button"
            className="mac-secondary-button"
            data-testid="mac-rail-route-policy"
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              setRailAnchorRect({ top: rect.top, bottom: rect.bottom, left: rect.left });
              setNetStatsOpen(false);
              setQualityMenuOpen(false);
              setControlCenterOpen(false);
              setRouteMenuOpen((v) => !v);
            }}
            title="快速切换网络模式（自动 / 仅直连 / 仅中继）"
            style={{
              width: 58,
              padding: '6px 2px',
              fontSize: 10,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 3,
              borderRadius: 8,
              background: routeMenuOpen || snapshot.routePolicy !== 'auto' ? 'rgba(226, 232, 240, 0.09)' : undefined,
              color: routeMenuOpen || snapshot.routePolicy !== 'auto' ? '#f1f5f9' : undefined,
              borderColor: routeMenuOpen || snapshot.routePolicy !== 'auto' ? 'rgba(226, 232, 240, 0.34)' : undefined,
            }}
          >
            <MinimalIcon
              name={snapshot.routePolicy === 'direct-only' ? 'bolt' : snapshot.routePolicy === 'relay-only' ? 'relay' : 'globe'}
              size={15}
            />
            <span>
              {snapshot.routePolicy === 'direct-only' ? '仅直连' : snapshot.routePolicy === 'relay-only' ? '仅中继' : '自动'}
            </span>
          </button>
          {routeMenuOpen && railAnchorRect ? (
            <div
              data-testid="mac-rail-route-menu"
              style={{
                position: 'fixed',
                right: Math.max(76, (typeof window !== 'undefined' ? window.innerWidth : 1200) - railAnchorRect.left + 8),
                top: Math.max(12, Math.min(railAnchorRect.top, (typeof window !== 'undefined' ? window.innerHeight : 800) - 150)),
                width: 192,
                background: 'rgba(15, 23, 36, 0.98)',
                border: '1px solid rgba(255,255,255,0.16)',
                borderRadius: 10,
                padding: 8,
                zIndex: 1380,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                boxShadow: '0 14px 36px rgba(0,0,0,0.55)',
              }}
            >
              <div style={{ fontSize: 11, color: '#94a3b8', padding: '2px 4px', fontWeight: 600 }}>网络模式切换</div>
              {([
                ['auto', 'globe', '自动（直连优先）'],
                ['direct-only', 'bolt', '仅直连（LAN/Tailscale）'],
                ['relay-only', 'relay', '仅 Relay 中继'],
              ] as const).map(([policy, iconName, label]) => (
                <button
                  key={policy}
                  type="button"
                  className="mac-secondary-button"
                  data-testid={`mac-rail-route-option-${policy}`}
                  onClick={() => {
                    setRouteMenuOpen(false);
                    if (snapshot.routePolicy !== policy) {
                      clientRef.current?.updateVideoOptions({ routePolicy: policy }, getSurfaceSize());
                      if (snapshot.activeTarget) {
                        clientRef.current?.startStream(snapshot.activeTarget, getSurfaceSize(), { takeover: true });
                      }
                    }
                  }}
                  style={{
                    textAlign: 'left',
                    fontSize: 11,
                    padding: '6px 8px',
                    borderRadius: 6,
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    background: snapshot.routePolicy === policy ? 'rgba(226, 232, 240, 0.09)' : undefined,
                    color: snapshot.routePolicy === policy ? '#f1f5f9' : undefined,
                    borderColor: snapshot.routePolicy === policy ? 'rgba(226, 232, 240, 0.34)' : undefined,
                  }}
                >
                  <MinimalIcon name={iconName} size={13} />
                  <span>{label}</span>
                </button>
              ))}
            </div>
          ) : null}
          <button
            type="button"
            className="mac-secondary-button"
            data-testid="mac-rail-control-center"
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              setRailAnchorRect({ top: rect.top, bottom: rect.bottom, left: rect.left });
              setNetStatsOpen(false);
              setQualityMenuOpen(false);
              setRouteMenuOpen(false);
              setControlCenterOpen((v) => !v);
            }}
            title="画质与控制中心"
            style={{ width: 58, padding: '6px 2px', fontSize: 10, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3, borderRadius: 8 }}
          >
            <MinimalIcon name="settings" size={15} />
            <span>控制中心</span>
          </button>
        </aside>
      </div>
    </div>
  );
}
