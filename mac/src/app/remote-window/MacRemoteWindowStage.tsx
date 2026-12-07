import { useEffect, useRef, useState } from 'react';
import {
  computeDesktopRemoteWindowResizeSize,
  isDesktopDisplayTarget,
  isRemoteWindowBrowserTarget,
  isRemoteWindowCdpBrowserTarget,
  readAutoVirtualMicEnabled,
  writeAutoRemoteAudioEnabled,
  writeAutoVirtualMicEnabled,
  type BridgeSettings,
  type RemoteWindowDisplayMode,
  type RemoteWindowStreamTargetManifest,
} from '@zterm/shared';
import {
  MacRemoteWindowClient,
  resolveAppFullscreenKey,
  type MacRemoteWindowCodecOption,
  type MacRemoteWindowCursorMode,
  type MacRemoteWindowRoutePolicy,
  type MacRemoteWindowSessionSnapshot,
  type MacRemoteWindowTransportPort,
} from './MacRemoteWindowClient';
import {
  MacFloatingQuickBar,
} from './MacFloatingQuickBar';
import { FileTransferSheet } from '../../components/FileTransferSheet';
import { MacRemoteRightUtilityRail } from './MacRemoteRightUtilityRail';
import {
  MacVirtualMicController,
  type MacVirtualMicSnapshot,
} from './MacVirtualMicController';

import {
  buildClipboardImageSignature,
  buildClipboardTextSignature,
  buildIceServersFromBridgeSettings,
} from './mac-remote-window-stage-helpers';
import { useMacRemoteClipboardSync } from './useMacRemoteClipboardSync';
import { useMacRemoteAudio } from './useMacRemoteAudio';
import { useMacRemoteWindowTelemetry } from './useMacRemoteWindowTelemetry';
import { useMacRemoteWindowInputHandlers } from './useMacRemoteWindowInputHandlers';
import { MacRemoteWindowNetStatsCard } from './MacRemoteWindowNetStatsCard';
import { MacRemoteWindowControlCenter } from './MacRemoteWindowControlCenter';
import { macDiagnosticsStore } from './MacNetworkDiagnostics';

const SPLIT_RATIOS_STORAGE_KEY = 'zterm:mac-rw-split-ratios:v1';

function readSavedSplitRatios(key: string): number[] | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    const raw = window.localStorage.getItem(`${SPLIT_RATIOS_STORAGE_KEY}:${key}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) && parsed.every((n) => typeof n === 'number' && n > 0) ? parsed : null;
  } catch {
    return null;
  }
}

function writeSavedSplitRatios(key: string, ratios: number[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(`${SPLIT_RATIOS_STORAGE_KEY}:${key}`, JSON.stringify(ratios));
  } catch {
    // ignore
  }
}

export function resolveViewerCropRect(
  snapshot: Pick<MacRemoteWindowSessionSnapshot, 'tiledLayout' | 'selectedTargets' | 'activeTarget'>,
): {
  nx: number;
  ny: number;
  nw: number;
  nh: number;
} | null {
  const slots = snapshot.tiledLayout?.slots;
  if (!slots || slots.length < 2) {
    return null;
  }
  const wantedIds = new Set(
    snapshot.selectedTargets.length > 0
      ? snapshot.selectedTargets.map((t) => t.streamTargetId)
      : (snapshot.activeTarget?.videoTarget.kind === 'app-window'
          ? [snapshot.activeTarget.streamTargetId]
          : []),
  );
  if (wantedIds.size === 0) {
    return null;
  }
  const matched = slots.filter((s) =>
    wantedIds.has(s.targetId)
    || (snapshot.activeTarget?.videoTarget.pid === s.pid
      && snapshot.activeTarget?.videoTarget.windowId === String(s.windowId)),
  );
  if (matched.length === 0 || matched.length >= slots.length) {
    return null;
  }
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  for (const s of matched) {
    minX = Math.min(minX, s.nx);
    minY = Math.min(minY, s.ny);
    maxX = Math.max(maxX, s.nx + s.nw);
    maxY = Math.max(maxY, s.ny + s.nh);
  }
  const nw = maxX - minX;
  const nh = maxY - minY;
  if (nw <= 0.01 || nh <= 0.01 || (nw >= 0.995 && nh >= 0.995)) {
    return null;
  }
  return { nx: minX, ny: minY, nw, nh };
}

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
  useEffect(() => {
    macDiagnosticsStore.maybeRunInitialAutoProbe(bridgeSettings);
  }, [bridgeSettings]);
  const clientRef = useRef<MacRemoteWindowClient | null>(null);
  const micRef = useRef<MacVirtualMicController | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageRootRef = useRef<HTMLDivElement | null>(null);
  const imeInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [screenMode, setScreenMode] = useState<'normal' | 'fullscreen' | 'immersive'>('normal');
  const [autoVirtualMic, setAutoVirtualMic] = useState<boolean>(() => readAutoVirtualMicEnabled());
  const [stageFocused, setStageFocused] = useState(false);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const [displayMode, setDisplayMode] = useState<RemoteWindowDisplayMode>('fit');
  const [appScaleMode, setAppScaleMode] = useState<'actual' | 'fit'>('actual');
  const [videoDims, setVideoDims] = useState<{ width: number; height: number } | null>(null);
  const [splitRatios, setSplitRatios] = useState<number[]>([]);
  const [focusedPanelId, setFocusedPanelId] = useState<string>('');
  const splitterDragRef = useRef<{
    leftIdx: number;
    startX: number;
    containerW: number;
    origRatios: number[];
  } | null>(null);
  const [controlCenterOpen, setControlCenterOpen] = useState(false);
  const [appsMenuOpen, setAppsMenuOpen] = useState(false);
  const [fileTransferOpen, setFileTransferOpen] = useState(false);
  const [netStatsOpen, setNetStatsOpen] = useState(false);
  const [railAnchorRect, setRailAnchorRect] = useState<{ top: number; bottom: number; left: number } | null>(null);
  const [autoResizeWindow, setAutoResizeWindow] = useState<boolean>(true);
  const lastResizedWindowKeyRef = useRef<string>('');
  const lastAutoDesktopUaStreamIdRef = useRef<string>('');
  const autoPickedBrowserRef = useRef<boolean>(false);
  const onActiveTargetChangeRef = useRef(onActiveTargetChange);
  onActiveTargetChangeRef.current = onActiveTargetChange;
  const onStreamSnapshotRef = useRef(onStreamSnapshot);
  onStreamSnapshotRef.current = onStreamSnapshot;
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
    selectedTargets: [],
    tiledLayout: null,
    fullscreenAppNames: [],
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

  const {
    autoSyncClipboard,
    toggleClipboardSync,
    clipboardFeedback,
    setClipboardFeedback,
    clipboardHistory,
    setClipboardHistory,
    lastSyncedClipboardSigRef,
    suppressRemotePullUntilRef,
    syncLocalClipboardOnce,
  } = useMacRemoteClipboardSync({
    open,
    streaming: snapshot.phase === 'streaming',
    transport,
    hasClient: () => Boolean(clientRef.current),
  });

  const {
    autoRemoteAudio,
    setAutoRemoteAudio,
    remoteAudioActive,
    setRemoteAudioActive,
  } = useMacRemoteAudio({
    open,
    streaming: snapshot.phase === 'streaming',
    transport,
    autoVirtualMic,
    micSnapshot,
    micRef,
  });

  const {
    hostLoad,
    netStats,
    localInterfaces,
  } = useMacRemoteWindowTelemetry({
    streaming: snapshot.phase === 'streaming',
    netStatsOpen,
    bridgeSettings,
    thumbHostKey,
    persistKey,
    activeTargetId: snapshot.activeTarget?.streamTargetId,
    clientRef,
    videoRef,
  });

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
  }, [open, snapshot.phase]);

  const autoStartAttemptedKeyRef = useRef<string | null>(null);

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
    const autoKey = `${persistKey ?? 'modal'}:${open}`;
    if (autoStartAttemptedKeyRef.current === autoKey) {
      return;
    }
    autoStartAttemptedKeyRef.current = autoKey;
    const timer = window.setTimeout(() => {
      clientRef.current?.startOrWaitForConnection();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [open, persistKey, transport, snapshot.phase, snapshot.activeTarget]);

  useEffect(() => {
    const onFsChange = () => {
      if (document.fullscreenElement !== stageRootRef.current) {
        setScreenMode('normal');
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const isAppMode = snapshot.activeTarget?.videoTarget.kind === 'app-window' || snapshot.selectedTargets.length > 0;
  const tiledSlots = snapshot.tiledLayout?.slots ?? [];
  const isMultiPanel = isAppMode && tiledSlots.length >= 2;
  const viewerCropRect = resolveViewerCropRect(snapshot);
  const isActual1to1 = isAppMode && appScaleMode === 'actual' && !isMultiPanel && !viewerCropRect;
  const splitKey = persistKey || 'default';

  useEffect(() => {
    if (!isMultiPanel) {
      setSplitRatios([]);
      return;
    }
    const saved = readSavedSplitRatios(splitKey);
    if (saved && saved.length === tiledSlots.length) {
      setSplitRatios(saved);
    } else {
      setSplitRatios(tiledSlots.map(() => 1));
    }
    setFocusedPanelId((prev) => (tiledSlots.some((s) => s.targetId === prev) ? prev : (tiledSlots[0]?.targetId ?? '')));
  }, [isMultiPanel, splitKey, tiledSlots.length]);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const drag = splitterDragRef.current;
      if (!drag || drag.containerW <= 0) return;
      const totalRatio = drag.origRatios.reduce((a, b) => a + b, 0);
      const deltaRatio = ((e.clientX - drag.startX) / drag.containerW) * totalRatio;
      const a = drag.origRatios[drag.leftIdx] ?? 1;
      const b = drag.origRatios[drag.leftIdx + 1] ?? 1;
      const pairSum = a + b;
      const minR = Math.max(0.15, pairSum * 0.15);
      const nextA = Math.max(minR, Math.min(pairSum - minR, a + deltaRatio));
      const nextB = pairSum - nextA;
      setSplitRatios(drag.origRatios.map((r, i) => (i === drag.leftIdx ? nextA : i === drag.leftIdx + 1 ? nextB : r)));
    };
    const onUp = () => {
      if (!splitterDragRef.current) return;
      splitterDragRef.current = null;
      setSplitRatios((prev) => {
        if (prev.length >= 2) writeSavedSplitRatios(splitKey, prev);
        return prev;
      });
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [splitKey]);

  const {
    imeAnchor,
    sendImeText,
    surfaceHandlers,
    imeHandlers,
  } = useMacRemoteWindowInputHandlers({
    phase: snapshot.phase,
    activeTarget: snapshot.activeTarget,
    displayMode,
    centeredVideo: isActual1to1,
    clientRef,
    surfaceRef,
    videoRef,
    imeInputRef,
    onStageFocusedChange: setStageFocused,
  });

  useEffect(() => {
    if (!controlCenterOpen && !netStatsOpen && !appsMenuOpen) return undefined;
    const onPointerDownOutside = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest?.(
        '[data-testid="mac-remote-window-network-menu"],[data-testid="mac-remote-window-net-stats-card"],'
        + '[data-testid="mac-remote-window-apps-menu"],[data-testid="mac-rail-apps-mode"],'
        + '[data-testid="mac-rail-net-stats"],[data-testid="mac-rail-control-center"]',
      )) {
        return;
      }
      if (controlCenterOpen) setControlCenterOpen(false);
      if (netStatsOpen) setNetStatsOpen(false);
      if (appsMenuOpen) setAppsMenuOpen(false);
      setRailAnchorRect(null);
    };
    window.addEventListener('pointerdown', onPointerDownOutside, true);
    return () => window.removeEventListener('pointerdown', onPointerDownOutside, true);
  }, [appsMenuOpen, controlCenterOpen, netStatsOpen]);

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
      {netStatsOpen ? (
        <MacRemoteWindowNetStatsCard
          style={railAnchorRect
            ? {
                position: 'fixed',
                right: Math.max(76, (typeof window !== 'undefined' ? window.innerWidth : 1200) - railAnchorRect.left + 8),
                top: Math.max(12, Math.min(railAnchorRect.top, (typeof window !== 'undefined' ? window.innerHeight : 800) - 290)),
                zIndex: 1380,
              }
            : {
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
          localInterfaces={railAnchorRect ? undefined : localInterfaces}
          onSelectLocalIp={railAnchorRect ? undefined : (ip) => clientRef.current?.setPreferredLocalIp(ip, getSurfaceSize())}
        />
      ) : null}

      {controlCenterOpen ? (
        <MacRemoteWindowControlCenter
          compact={Boolean(railAnchorRect)}
          style={railAnchorRect
            ? {
                position: 'fixed',
                right: Math.max(76, (typeof window !== 'undefined' ? window.innerWidth : 1200) - railAnchorRect.left + 8),
                top: Math.max(12, Math.min(railAnchorRect.top - 120, (typeof window !== 'undefined' ? window.innerHeight : 800) - 430)),
                zIndex: 1380,
              }
            : {
                position: 'absolute',
                top: '100%',
                right: 12,
                marginTop: 6,
                zIndex: 1350,
              }}
          snapshot={snapshot}
          netStats={netStats}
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
              clientRef.current?.startStream(snapshot.activeTarget, getSurfaceSize(), railAnchorRect ? { takeover: true } : undefined);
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
          onSendKeyTap={railAnchorRect ? undefined : (key, mods) => clientRef.current?.sendKeyTap(key, mods)}
          onOpenFileTransfer={railAnchorRect ? undefined : () => { setControlCenterOpen(false); setFileTransferOpen(true); }}
          onRefreshTargets={() => clientRef.current?.requestTargets()}
          onStopStream={() => clientRef.current?.stopStream()}
          onStartStream={() => {
            if (snapshot.activeTarget) clientRef.current?.startStream(snapshot.activeTarget, getSurfaceSize());
          }}
        />
      ) : null}

      {appsMenuOpen ? (
        <div
          data-testid="mac-remote-window-apps-menu"
          onPointerDown={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            right: railAnchorRect ? Math.max(76, (typeof window !== 'undefined' ? window.innerWidth : 1200) - railAnchorRect.left + 8) : 76,
            top: railAnchorRect ? Math.max(12, Math.min(railAnchorRect.top, (typeof window !== 'undefined' ? window.innerHeight : 800) - 420)) : 56,
            zIndex: 80,
            width: 320,
            maxHeight: '72vh',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            padding: 12,
            borderRadius: 12,
            background: 'rgba(11, 15, 25, 0.96)',
            border: '1px solid rgba(148, 163, 184, 0.25)',
            boxShadow: '0 14px 36px rgba(0, 0, 0, 0.55)',
            color: '#e2e8f0',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: '#f8fafc' }}>
              视图模式 · 桌面 / 单应用 / 多应用
            </div>
            <button
              type="button"
              className="mac-secondary-button"
              style={{ fontSize: 11, padding: '2px 8px' }}
              onClick={() => clientRef.current?.requestTargets()}
            >
              刷新
            </button>
          </div>
          <button
            type="button"
            className="mac-secondary-button"
            data-testid="mac-apps-mode-desktop"
            onClick={() => {
              clientRef.current?.selectStreamTargets([], getSurfaceSize());
              setAppsMenuOpen(false);
            }}
            style={{
              width: '100%',
              textAlign: 'left',
              padding: '7px 10px',
              fontSize: 12,
              borderRadius: 8,
              background: snapshot.selectedTargets.length === 0 ? 'rgba(56, 189, 248, 0.16)' : undefined,
              borderColor: snapshot.selectedTargets.length === 0 ? 'rgba(56, 189, 248, 0.45)' : undefined,
              color: snapshot.selectedTargets.length === 0 ? '#7dd3fc' : undefined,
            }}
          >
            全屏桌面（完整显示主屏）
          </button>
          <div style={{ fontSize: 11, color: '#94a3b8' }}>
            点击应用名只传该应用；勾选多个应用按第一排优先并列拼图传输，未选区纯黑：
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, overflowY: 'auto', maxHeight: '44vh', paddingRight: 2 }}>
            {snapshot.targets
              .filter((t) => t.videoTarget.kind === 'app-window' && t.videoTarget.pid > 0)
              .map((t) => {
                const selectedIds = new Set(snapshot.selectedTargets.map((s) => s.streamTargetId));
                const isSelected = selectedIds.has(t.streamTargetId);
                const appKey = resolveAppFullscreenKey(t);
                const isFullscreenPreferred = Boolean(appKey) && snapshot.fullscreenAppNames.includes(appKey);
                const label = t.videoTarget.ownerName || t.videoTarget.title || 'App';
                const subTitle = t.videoTarget.title && t.videoTarget.title !== label ? t.videoTarget.title : '';
                return (
                  <div
                    key={t.streamTargetId}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      padding: '5px 8px',
                      borderRadius: 8,
                      background: isSelected ? 'rgba(56, 189, 248, 0.12)' : 'rgba(30, 41, 59, 0.45)',
                      border: `1px solid ${isSelected ? 'rgba(56, 189, 248, 0.4)' : 'rgba(148, 163, 184, 0.14)'}`,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={isSelected}
                      aria-label={`多选 ${label}`}
                      onChange={() => {
                        const current = snapshot.selectedTargets.filter((s) => s.videoTarget.kind === 'app-window' && s.videoTarget.pid > 0);
                        const next = isSelected
                          ? current.filter((s) => s.streamTargetId !== t.streamTargetId)
                          : [...current, t].slice(0, 6);
                        clientRef.current?.selectStreamTargets(next, getSurfaceSize());
                      }}
                      style={{ cursor: 'pointer', flexShrink: 0 }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        clientRef.current?.selectStreamTargets([t], getSurfaceSize());
                        setAppsMenuOpen(false);
                      }}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        textAlign: 'left',
                        background: 'transparent',
                        border: 'none',
                        padding: 0,
                        color: isSelected ? '#e0f2fe' : '#e2e8f0',
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{ fontSize: 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {label}
                      </div>
                      {subTitle ? (
                        <div style={{ fontSize: 10, color: '#94a3b8', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {subTitle}
                        </div>
                      ) : null}
                    </button>
                    <button
                      type="button"
                      className="mac-secondary-button"
                      title={isFullscreenPreferred ? '已记住该应用全屏串流（点击取消）' : '记住该应用全屏串流（如 Rex / Tmux）'}
                      onClick={() => {
                        clientRef.current?.toggleAppFullscreenPreference(t, getSurfaceSize());
                      }}
                      style={{
                        fontSize: 10,
                        padding: '2px 6px',
                        borderRadius: 6,
                        flexShrink: 0,
                        background: isFullscreenPreferred ? 'rgba(16, 185, 129, 0.18)' : undefined,
                        borderColor: isFullscreenPreferred ? 'rgba(16, 185, 129, 0.5)' : undefined,
                        color: isFullscreenPreferred ? '#6ee7b7' : '#94a3b8',
                      }}
                    >
                      {isFullscreenPreferred ? '全屏✓' : '全屏'}
                    </button>
                  </div>
                );
              })}
          </div>
          <div style={{ fontSize: 10, color: '#64748b' }}>
            点击画面内对应应用自动切换输入焦点；点「全屏」会记住该应用默认全屏串流。
          </div>
        </div>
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
          background: '#000',
          cursor: snapshot.cursorMode === 'remote-only' ? 'none' : 'default',
          ...(isActual1to1 ? { display: 'flex', alignItems: 'center', justifyContent: 'center' } : {}),
          ...(isMultiPanel ? { display: 'flex', flexDirection: 'row', alignItems: 'stretch' } : {}),
        }}
        {...surfaceHandlers}
      >
        <textarea
          ref={imeInputRef}
          aria-label="Remote keyboard and voice input"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          {...imeHandlers}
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
        {isMultiPanel ? (
          <>
            {tiledSlots.map((slot, idx) => {
              const ratio = splitRatios[idx] ?? 1;
              const isFocused = focusedPanelId === slot.targetId || (!focusedPanelId && idx === 0);
              const matchedTarget = snapshot.selectedTargets.find((t) => t.streamTargetId === slot.targetId);
              const panelTitle = matchedTarget?.videoTarget?.ownerName?.trim()
                || matchedTarget?.videoTarget?.title?.trim()
                || slot.targetId;
              const dpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) ? window.devicePixelRatio : 2;
              const bounds = matchedTarget?.videoTarget?.windowBoundsTopLeftPx;
              const naturalW = videoDims && videoDims.width > 0
                ? Math.round((videoDims.width * slot.nw) / dpr)
                : (bounds && bounds.width > 0 ? Math.round(bounds.width) : undefined);
              const naturalH = videoDims && videoDims.height > 0
                ? Math.round((videoDims.height * slot.nh) / dpr)
                : (bounds && bounds.height > 0 ? Math.round(bounds.height) : undefined);
              return (
                <div key={slot.targetId || idx} style={{ display: 'flex', flex: ratio, minWidth: 160, height: '100%' }}>
                  <div
                    data-testid={`mac-app-panel-${idx}`}
                    onPointerDown={() => {
                      setFocusedPanelId(slot.targetId);
                      if (slot.pid > 0 && slot.windowId > 0) {
                        clientRef.current?.focusStreamTarget(slot.targetId, slot.pid, slot.windowId);
                      }
                    }}
                    style={{
                      position: 'relative',
                      flex: 1,
                      minWidth: 0,
                      height: '100%',
                      overflow: 'hidden',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: '#000',
                      boxShadow: isFocused ? 'inset 0 0 0 1.5px rgba(59, 130, 246, 0.8)' : 'none',
                    }}
                  >
                    <div
                      style={{
                        position: 'relative',
                        overflow: 'hidden',
                        ...(appScaleMode === 'actual'
                          ? {
                              width: naturalW ? `${naturalW}px` : '100%',
                              height: naturalH ? `${naturalH}px` : '100%',
                              maxWidth: '100%',
                              maxHeight: '100%',
                            }
                          : {
                              width: '100%',
                              height: '100%',
                            }),
                      }}
                    >
                      <video
                        ref={idx === 0 ? videoRef : (el) => {
                          if (el && snapshot.mediaStream && el.srcObject !== snapshot.mediaStream) {
                            el.srcObject = snapshot.mediaStream;
                            void el.play().catch(() => {});
                          }
                        }}
                        autoPlay
                        playsInline
                        muted={idx > 0}
                        data-panel-video={idx}
                        data-panel-cropped="true"
                        onLoadedMetadata={idx === 0 ? (e) => setVideoDims({ width: e.currentTarget.videoWidth, height: e.currentTarget.videoHeight }) : undefined}
                        onResize={idx === 0 ? (e) => setVideoDims({ width: e.currentTarget.videoWidth, height: e.currentTarget.videoHeight }) : undefined}
                        style={{
                          position: 'absolute',
                          left: `${(-slot.nx / slot.nw) * 100}%`,
                          top: `${(-slot.ny / slot.nh) * 100}%`,
                          width: `${100 / slot.nw}%`,
                          height: `${100 / slot.nh}%`,
                          objectFit: 'fill',
                        }}
                      />
                    </div>
                    <div
                      style={{
                        position: 'absolute',
                        top: 8,
                        left: 10,
                        zIndex: 4,
                        fontSize: 10,
                        padding: '2px 7px',
                        borderRadius: 6,
                        background: isFocused ? 'rgba(30, 58, 138, 0.78)' : 'rgba(15, 23, 42, 0.72)',
                        color: '#e2e8f0',
                        border: '1px solid rgba(148, 163, 184, 0.25)',
                        pointerEvents: 'none',
                      }}
                    >
                      {panelTitle}{isFocused ? ' · ROI 优先' : ''}
                    </div>
                  </div>
                  {idx < tiledSlots.length - 1 ? (
                    <div
                      data-testid={`mac-app-splitter-${idx}`}
                      title="拖拽调整分屏比例"
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        const containerW = surfaceRef.current?.getBoundingClientRect().width || window.innerWidth;
                        splitterDragRef.current = {
                          leftIdx: idx,
                          startX: e.clientX,
                          containerW,
                          origRatios: splitRatios.length === tiledSlots.length
                            ? [...splitRatios]
                            : tiledSlots.map(() => 1),
                        };
                      }}
                      style={{
                        width: 5,
                        flexShrink: 0,
                        cursor: 'col-resize',
                        background: 'rgba(148, 163, 184, 0.22)',
                      }}
                    />
                  ) : null}
                </div>
              );
            })}
          </>
        ) : (
          <video
            ref={videoRef}
            autoPlay
            playsInline
            onLoadedMetadata={(e) => setVideoDims({ width: e.currentTarget.videoWidth, height: e.currentTarget.videoHeight })}
            onResize={(e) => setVideoDims({ width: e.currentTarget.videoWidth, height: e.currentTarget.videoHeight })}
            style={(() => {
              if (viewerCropRect) {
                return {
                  position: 'absolute',
                  left: `${(-viewerCropRect.nx / viewerCropRect.nw) * 100}%`,
                  top: `${(-viewerCropRect.ny / viewerCropRect.nh) * 100}%`,
                  width: `${(100 / viewerCropRect.nw)}%`,
                  height: `${(100 / viewerCropRect.nh)}%`,
                  objectFit: 'fill',
                };
              }
              if (isActual1to1) {
                const dpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) ? window.devicePixelRatio : 2;
                const bounds = snapshot.activeTarget?.videoTarget?.windowBoundsTopLeftPx;
                const logicalW = videoDims && videoDims.width > 0
                  ? Math.round(videoDims.width / dpr)
                  : (bounds && bounds.width > 0 ? Math.round(bounds.width) : undefined);
                const logicalH = videoDims && videoDims.height > 0
                  ? Math.round(videoDims.height / dpr)
                  : (bounds && bounds.height > 0 ? Math.round(bounds.height) : undefined);
                return {
                  width: logicalW ? `${logicalW}px` : 'auto',
                  height: logicalH ? `${logicalH}px` : 'auto',
                  maxWidth: '100%',
                  maxHeight: '100%',
                  objectFit: 'contain',
                };
              }
              return {
                width: '100%',
                height: '100%',
                objectFit: displayMode === 'fill' ? 'cover' : 'contain',
                objectPosition: 'left center',
              };
            })()}
          />
        )}
        {isAppMode && snapshot.phase === 'streaming' ? (
          <button
            type="button"
            data-testid="mac-app-scale-toggle"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              setAppScaleMode((m) => (m === 'actual' ? 'fit' : 'actual'));
            }}
            style={{
              position: 'absolute',
              top: 10,
              right: 12,
              zIndex: 8,
              fontSize: 11,
              padding: '4px 10px',
              borderRadius: 999,
              background: 'rgba(15, 23, 42, 0.84)',
              color: '#e2e8f0',
              border: '1px solid rgba(148, 163, 184, 0.35)',
              cursor: 'pointer',
              backdropFilter: 'blur(6px)',
            }}
          >
            {appScaleMode === 'actual' ? '1:1 原尺寸 · 点击放大' : '已放大 · 切回 1:1'}
          </button>
        ) : null}
        {!isMultiPanel && !isActual1to1 && snapshot.tiledLayout?.maskRects?.length ? (
          <div
            data-testid="mac-tiled-black-masks"
            style={(() => {
              const crop = resolveViewerCropRect(snapshot);
              if (crop) {
                return {
                  position: 'absolute',
                  left: `${(-crop.nx / crop.nw) * 100}%`,
                  top: `${(-crop.ny / crop.nh) * 100}%`,
                  width: `${(100 / crop.nw)}%`,
                  height: `${(100 / crop.nh)}%`,
                  pointerEvents: 'none',
                  zIndex: 2,
                };
              }
              return { position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 2 };
            })()}
          >
            {snapshot.tiledLayout.maskRects.map((rect, idx) => (
              <div
                key={`mask-${idx}`}
                style={{
                  position: 'absolute',
                  left: `${rect.nx * 100}%`,
                  top: `${rect.ny * 100}%`,
                  width: `${rect.nw * 100}%`,
                  height: `${rect.nh * 100}%`,
                  background: '#000',
                }}
              />
            ))}
          </div>
        ) : null}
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
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="mac-primary-button"
                data-testid="mac-remote-window-retry-button"
                onClick={() => clientRef.current?.forceReconnectNow(getSurfaceSize())}
              >
                立即重连
              </button>
              <button
                type="button"
                className="mac-secondary-button"
                onClick={() => clientRef.current?.requestTargets()}
              >
                刷新目标列表
              </button>
            </div>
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
        <MacRemoteRightUtilityRail
          micActive={micSnapshot.active}
          appsMenuOpen={appsMenuOpen}
          selectedAppCount={snapshot.selectedTargets.length}
          netStatsOpen={netStatsOpen}
          netStatsRttMs={netStats?.rttMs ?? null}
          qualityPreset={snapshot.qualityPreset}
          maxBitrateBps={snapshot.maxBitrateBps ?? null}
          maxFrameRateFps={snapshot.maxFrameRateFps}
          routePolicy={snapshot.routePolicy}
          railAnchorRect={railAnchorRect}
          onRailAnchorRectChange={setRailAnchorRect}
          onOpenFileTransfer={() => setFileTransferOpen(true)}
          onToggleAppsMenu={() => {
            setNetStatsOpen(false);
            setControlCenterOpen(false);
            setAppsMenuOpen((v) => {
              if (!v) clientRef.current?.requestTargets();
              return !v;
            });
          }}
          onToggleMic={() => void micRef.current?.toggle()}
          onToggleNetStats={() => {
            setControlCenterOpen(false);
            setAppsMenuOpen(false);
            setNetStatsOpen((v) => !v);
          }}
          onToggleControlCenter={() => {
            setNetStatsOpen(false);
            setAppsMenuOpen(false);
            setControlCenterOpen((v) => !v);
          }}
          onDismissOuterMenus={() => {
            setNetStatsOpen(false);
            setControlCenterOpen(false);
            setAppsMenuOpen(false);
          }}
          onUpdateVideoOptions={(options) => {
            clientRef.current?.updateVideoOptions(options, getSurfaceSize());
          }}
          onSelectRoutePolicy={(policy) => {
            if (snapshot.routePolicy !== policy) {
              clientRef.current?.updateVideoOptions({ routePolicy: policy }, getSurfaceSize());
              if (snapshot.activeTarget) {
                clientRef.current?.startStream(snapshot.activeTarget, getSurfaceSize(), { takeover: true });
              }
            }
          }}
        />
      </div>
    </div>
  );
}
