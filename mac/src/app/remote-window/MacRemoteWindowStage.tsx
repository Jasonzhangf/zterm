import { useEffect, useId, useRef, useState } from 'react';
import { useWorkspaceUiShellMemory } from './useWorkspaceUiShellMemory';
import {
  applyWorkspaceUiShellEvent,
  buildRemoteWindowPreviewSlots,
  computeDesktopRemoteWindowResizeSize,
  createStorageSchemaTable,
  isDesktopDisplayTarget,
  isRemoteWindowBrowserTarget,
  isRemoteWindowCdpBrowserTarget,
  NETWORK_ROUTE_CONSTANTS,
  normalizeSyncedRemoteWindowShortcuts,
  resolveRemoteTiledViewerCropRect,
  writeAutoRemoteAudioEnabled,
  writeAutoVirtualMicEnabled,
  type BridgeSettings,
  type EditableHost,
  type RemoteWindowDisplayMode,
  type RemoteWindowStreamTargetManifest,
  type SyncedRemoteWindowShortcutItem,
  type WorkspaceUiShellMemory,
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
  dispatchSharedAppStreamModeAction,
  getSharedAppStreamModeState,
  isRemoteInputLockedForMode,
  releaseSharedAppStreamModeState,
  subscribeSharedAppStreamModeState,
  type MacAppStreamModeState,
  type MacRemoteTiledSlotSpec,
} from './mac-remote-app-mode-machine';
import {
  buildClipboardImageSignature,
  buildClipboardTextSignature,
  buildIceServersFromBridgeSettings,
  buildMacRemoteClipboardSetPayload,
  resolveDedicatedStreamAutoStart,
  writeMacClipboardItemToLocal,
} from './mac-remote-window-stage-helpers';
import { useMacRemoteClipboardSync } from './useMacRemoteClipboardSync';
import { useMacRemoteAudio } from './useMacRemoteAudio';
import { useMacRemoteWindowTelemetry } from './useMacRemoteWindowTelemetry';
import { useMacRemoteWindowInputHandlers } from './useMacRemoteWindowInputHandlers';
import { MacRemoteWindowNetStatsCard } from './MacRemoteWindowNetStatsCard';
import { MacRemoteWindowControlCenter } from './MacRemoteWindowControlCenter';
import { macDiagnosticsStore } from './MacNetworkDiagnostics';
import type { PanelScreenshotStream } from '../MacPanelScreenshot';
import { intersectScreenshotRects, resolvePanelScreenshotAppRegions } from './panel-screenshot-app-regions';

export function resolveViewerCropRect(
  snapshot: Pick<MacRemoteWindowSessionSnapshot, 'tiledLayout' | 'selectedTargets' | 'activeTarget'>,
): {
  nx: number;
  ny: number;
  nw: number;
  nh: number;
} | null {
  const wantedIds = snapshot.selectedTargets.length > 0
    ? snapshot.selectedTargets.map((t) => t.streamTargetId)
    : (snapshot.activeTarget?.videoTarget.kind === 'app-window'
        ? [snapshot.activeTarget.streamTargetId]
        : []);
  return resolveRemoteTiledViewerCropRect({
    slots: snapshot.tiledLayout?.slots,
    wantedTargetIds: wantedIds,
    activeTarget: snapshot.activeTarget?.videoTarget,
  });
}

export type MacRemoteTiledSlotProp = MacRemoteTiledSlotSpec;

interface MacRemoteWindowStageProps {
  open: boolean;
  active?: boolean;
  embedded?: boolean;
  persistKey?: string;
  sourcePersistKey?: string;
  slotCrop?: MacRemoteTiledSlotProp;
  dedicatedStreamMode?: 'desktop' | 'multi-app' | 'fullscreen-app';
  dedicatedTargetId?: string;
  thumbHostKey?: string;
  hostEndpoint?: Pick<EditableHost, 'bridgeHost' | 'bridgePort'> | null;
  preferBrowserTarget?: boolean;
  transport: MacRemoteWindowTransportPort | null;
  onReconnectTransport?: () => void;
  bridgeSettings?: BridgeSettings;
  onActiveTargetChange?: (target: RemoteWindowStreamTargetManifest | null) => void;
  onTiledSlotsChange?: (slots: MacRemoteTiledSlotProp[]) => void;
  onToggleSplitDirection?: () => void;
  onOpenDedicatedStreamTab?: (
    mode: 'desktop' | 'fullscreen-app',
    appTarget?: { targetId: string; title: string },
  ) => void;
  onAssignPanelAppTarget?: (slot: MacRemoteTiledSlotProp) => void;
  onStreamSnapshot?: (info: PanelScreenshotStream) => void;
  onOpenFiles?: () => void;
  onSplitPane?: (direction: 'up' | 'down' | 'left' | 'right') => void;
  onClose: () => void;
}

const embeddedStreamCache = new Map<string, {
  client: MacRemoteWindowClient;
  mic: MacVirtualMicController;
  transport: MacRemoteWindowTransportPort;
}>();

export function releaseMacRemoteStreamScope(scope: string): void {
  const stream = embeddedStreamCache.get(scope);
  embeddedStreamCache.delete(scope);
  stream?.client.dispose();
  stream?.mic.dispose();
  releaseSharedAppStreamModeState(scope);
}

export const MAC_REMOTE_WINDOW_STAGE_STORAGE_TABLE = createStorageSchemaTable({
  appScaleMode: {
    kind: 'enum',
    key: 'zterm:mac-rw-app-scale:v2',
    fallback: 'fit' as 'actual' | 'fit',
    allowed: ['actual', 'fit'] as const,
  },
});

export function MacRemoteWindowStage({ open, active = true, embedded = false, persistKey, sourcePersistKey, slotCrop, dedicatedStreamMode, dedicatedTargetId, thumbHostKey, hostEndpoint, preferBrowserTarget = false, transport, onReconnectTransport, bridgeSettings, onActiveTargetChange, onTiledSlotsChange, onToggleSplitDirection, onOpenDedicatedStreamTab, onAssignPanelAppTarget, onStreamSnapshot, onOpenFiles, onSplitPane, onClose }: MacRemoteWindowStageProps) {
  const bridgeSettingsRef = useRef(bridgeSettings);
  bridgeSettingsRef.current = bridgeSettings;
  const onReconnectTransportRef = useRef(onReconnectTransport);
  onReconnectTransportRef.current = onReconnectTransport;
  useEffect(() => {
    const timer = window.setTimeout(() => {
      macDiagnosticsStore.maybeRunInitialAutoProbe(bridgeSettings);
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [bridgeSettings]);
  const clientRef = useRef<MacRemoteWindowClient | null>(null);
  const micRef = useRef<MacVirtualMicController | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageRootRef = useRef<HTMLDivElement | null>(null);
  const imeInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [screenMode, setScreenMode] = useState<'normal' | 'fullscreen' | 'immersive'>('normal');
  // Mac never auto-opens the virtual microphone on startup; user toggles mic manually when needed.
  const [autoVirtualMic, setAutoVirtualMic] = useState<boolean>(false);
  const [syncedShortcuts, setSyncedShortcuts] = useState<SyncedRemoteWindowShortcutItem[] | undefined>(undefined);
  useEffect(() => {
    const unsubShortcuts = transport?.onServerMessage?.((msg) => {
      const typed = msg as { type?: string; payload?: { items?: unknown } };
      if (typed.type === 'remote-window-shortcuts-state') {
        const normalized = normalizeSyncedRemoteWindowShortcuts(typed.payload?.items);
        if (normalized.length > 0) {
          setSyncedShortcuts(normalized);
        }
      }
    });
    if (open && transport) {
      transport.sendRawJson({
        type: 'remote-window-shortcuts-get-request',
        payload: { requestId: `mac-shortcuts-get-${Date.now()}` },
      });
    }
    return () => {
      unsubShortcuts?.();
    };
  }, [open, transport]);

  const [stageFocused, setStageFocused] = useState(false);
  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const [displayMode, setDisplayMode] = useState<RemoteWindowDisplayMode>('fit');
  const [appScaleMode, setAppScaleMode] = useState<'actual' | 'fit'>(() =>
    MAC_REMOTE_WINDOW_STAGE_STORAGE_TABLE.appScaleMode.read(),
  );
  const localViewScope = useId();
  const adjustKey = sourcePersistKey || persistKey || localViewScope;
  const [appModeState, setAppModeState] = useState<MacAppStreamModeState>(() => getSharedAppStreamModeState(adjustKey));
  useEffect(() => {
    const unsubscribe = subscribeSharedAppStreamModeState(adjustKey, setAppModeState);
    return () => {
      unsubscribe();
      if (adjustKey === localViewScope) releaseSharedAppStreamModeState(adjustKey);
    };
  }, [adjustKey, localViewScope]);
  const appsMenuOpen = appModeState.mode === 'AppPickerOpen';
  const isLayoutPreview = appModeState.mode === 'LayoutPreview';
  const isPanelAdjust = appModeState.mode === 'PanelAdjust';
  const inputLockedByMode = isRemoteInputLockedForMode(appModeState.mode);
  const [surfaceBounds, setSurfaceBounds] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [videoDims, setVideoDims] = useState<{ width: number; height: number } | null>(null);
  const [uiShellMemory, setUiShellMemory] = useWorkspaceUiShellMemory();
  const controlCenterOpen = uiShellMemory.activePanel === 'CONTROL_CENTER';
  const netStatsOpen = uiShellMemory.activePanel === 'NETWORK_HUD';
  const [fileTransferOpen, setFileTransferOpen] = useState(false);
  const [activeCornerMenu, setActiveCornerMenu] = useState<'layout' | 'target' | 'tools' | 'input' | null>(null);
  const [railAnchorRect, setRailAnchorRect] = useState<{ top: number; bottom: number; left: number } | null>(null);
  const [targetMenuPosition, setTargetMenuPosition] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);
  const [autoResizeWindow, setAutoResizeWindow] = useState<boolean>(true);
  const lastResizedWindowKeyRef = useRef<string>('');
  const lastAutoDesktopUaStreamIdRef = useRef<string>('');
  const autoPickedBrowserRef = useRef<boolean>(false);
  const hasEverStreamedRef = useRef<boolean>(false);
  const [recoveryOverlayReady, setRecoveryOverlayReady] = useState<boolean>(false);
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
    atlasLayoutRev: 0,
    atlasExpanding: false,
    fullscreenAppNames: [],
    streamId: null,
    mediaStream: null,
    qualityPreset: 'balanced',
    resolutionMode: 'native',
    maxFrameRateFps: 30,
    maxBitrateBps: null,
    keyframeIntervalSec: null,
    preferredCodec: null,
    cursorMode: 'local-only',
    routePolicy: 'auto',
    routeState: 'IDLE',
    routeView: { badgeLabel: '未连接', tone: 'neutral', isFallbackRelay: false },
    recommendedRouteKind: null,
    enabledRouteOps: [],
    streamState: 'IDLE',
    enabledStreamOps: [],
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

  useEffect(() => {
    if (snapshot.phase === 'streaming') {
      hasEverStreamedRef.current = true;
      setRecoveryOverlayReady(false);
      return undefined;
    }
    if (!hasEverStreamedRef.current) {
      setRecoveryOverlayReady(true);
      return undefined;
    }
    // Keep-alive UX: once streaming has started, wait 10s of continuous non-streaming
    // before popping up the recovery overlay so brief blips never block the view.
    setRecoveryOverlayReady(false);
    const timer = window.setTimeout(() => {
      setRecoveryOverlayReady(true);
    }, NETWORK_ROUTE_CONSTANTS.RECOVERY_OVERLAY_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [snapshot.phase]);

  const {
    hostLoad,
    netStats,
    localInterfaces,
  } = useMacRemoteWindowTelemetry({
    streaming: snapshot.phase === 'streaming',
    netStatsOpen,
    hostEndpoint,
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
    if (!active || !stageFocused || snapshot.phase !== 'streaming'
      || inputLockedByMode || !rw?.onInterceptedKey) return undefined;
    rw.setShortcutCapture?.(true);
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
  }, [active, autoSyncClipboard, inputLockedByMode, stageFocused, snapshot.phase, transport]);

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

    if (sourcePersistKey) {
      const sourceEntry = embeddedStreamCache.get(sourcePersistKey);
      if (!sourceEntry || sourceEntry.transport !== transport) return undefined;
      clientRef.current = sourceEntry.client;
      micRef.current = sourceEntry.mic;
      const unsub = sourceEntry.client.subscribe(setSnapshot);
      const unsubMic = sourceEntry.mic.subscribe(setMicSnapshot);
      return () => {
        unsub();
        unsubMic();
        if (clientRef.current === sourceEntry.client) clientRef.current = null;
        if (micRef.current === sourceEntry.mic) micRef.current = null;
      };
    }

    let cached = persistKey ? embeddedStreamCache.get(persistKey) : undefined;
    if (cached && cached.transport !== transport) {
      releaseMacRemoteStreamScope(persistKey!);
      cached = undefined;
    }

    let client: MacRemoteWindowClient;
    let mic: MacVirtualMicController;
    if (cached) {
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
        reconnect: () => {
          if (transport.reconnect) transport.reconnect();
          else onReconnectTransportRef.current?.();
        },
      };
      client = new MacRemoteWindowClient(transportWithIce, !embedded, thumbHostKey || persistKey || 'default');
      mic = new MacVirtualMicController(transport);
      if (persistKey) {
        embeddedStreamCache.set(persistKey, { client, mic, transport });
      }
    }

    clientRef.current = client;
    micRef.current = mic;
    const unsub = client.subscribe(setSnapshot);
    const unsubMic = mic.subscribe(setMicSnapshot);
    const livePhase = client.getSnapshot().phase;
    if (!cached || livePhase === 'error' || (livePhase === 'idle' && !client.getSnapshot().activeTarget)) {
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
      // Hiding or moving an open tab detaches its view. Closing the owning tab
      // releases its stream through the workbench.
      if (!persistKey) {
        client.dispose();
        mic.dispose();
      }
    };
  }, [embedded, open, persistKey, sourcePersistKey, transport]);

  useEffect(() => {
    if (active && open && snapshot.phase === 'streaming') {
      imeInputRef.current?.focus({ preventScroll: true });
    }
  }, [active, open, snapshot.phase]);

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
    if (snapshot.targets.length > 0) return;
    const autoKey = `${persistKey ?? 'modal'}:${open}`;
    if (autoStartAttemptedKeyRef.current === autoKey) {
      return;
    }
    autoStartAttemptedKeyRef.current = autoKey;
    const timer = window.setTimeout(() => {
      clientRef.current?.startOrWaitForConnection();
    }, 150);
    return () => window.clearTimeout(timer);
  }, [open, persistKey, transport, snapshot.phase, snapshot.activeTarget, snapshot.targets.length]);

  useEffect(() => {
    const onFsChange = () => {
      if (document.fullscreenElement !== stageRootRef.current) {
        setScreenMode('normal');
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const onTiledSlotsChangeRef = useRef(onTiledSlotsChange);
  onTiledSlotsChangeRef.current = onTiledSlotsChange;

  const awaitingSourceSelection = embedded && !sourcePersistKey
    && snapshot.phase === 'idle' && snapshot.targets.length > 0 && !snapshot.activeTarget;
  const hasLiveTiledLayout = Boolean(snapshot.tiledLayout && snapshot.tiledLayout.slots.length > 0);
  const isAppMode = (hasLiveTiledLayout && Boolean(slotCrop))
    || (snapshot.activeTarget?.videoTarget.kind === 'app-window' && !isDesktopDisplayTarget(snapshot.activeTarget))
    || snapshot.selectedTargets.length > 0;
  useEffect(() => {
    if (sourcePersistKey) return;
    dispatchSharedAppStreamModeAction(adjustKey, { type: 'SYNC_EXTERNAL_MODE', isAppMode });
  }, [adjustKey, isAppMode, sourcePersistKey]);

  useEffect(() => {
    const el = surfaceRef.current;
    if (!open || !el || typeof ResizeObserver === 'undefined') return undefined;
    const update = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.round(rect.width);
      const h = Math.round(rect.height);
      if (w > 0 && h > 0) {
        setSurfaceBounds((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);

  const tiledSlots = snapshot.tiledLayout?.slots ?? [];
  const activeSameAppPid = snapshot.activeTarget?.videoTarget?.pid ?? 0;
  const allowedSelectedIds = snapshot.selectedTargets.length > 0
    ? new Set(snapshot.selectedTargets.map((t) => t.streamTargetId))
    : null;
  // Strictly exclude slots outside the active transmission page (other unrelated apps).
  const pageScopedTiledSlots = tiledSlots.filter((s) => {
    if (slotCrop && s.targetId === slotCrop.targetId) return true;
    if (allowedSelectedIds && allowedSelectedIds.size > 1) {
      return allowedSelectedIds.has(s.targetId) || (activeSameAppPid > 0 && s.pid === activeSameAppPid);
    }
    if (activeSameAppPid > 0) {
      return s.pid === activeSameAppPid;
    }
    return true;
  });
  const effectiveTiledSlots = pageScopedTiledSlots.length > 0 ? pageScopedTiledSlots : tiledSlots;
  const enrichedTiledSlots: MacRemoteTiledSlotProp[] = effectiveTiledSlots.map((s) => {
    const matched = snapshot.selectedTargets.find((t) => t.streamTargetId === s.targetId)
      ?? snapshot.targets.find((t) => t.streamTargetId === s.targetId);
    const bounds = matched?.videoTarget?.windowBoundsTopLeftPx;
    const origWidth = bounds && Number.isFinite(bounds.width) && bounds.width > 0 ? Math.round(bounds.width) : undefined;
    const origHeight = bounds && Number.isFinite(bounds.height) && bounds.height > 0 ? Math.round(bounds.height) : undefined;
    return {
      targetId: s.targetId,
      pid: s.pid,
      windowId: s.windowId,
      nx: s.nx,
      ny: s.ny,
      nw: s.nw,
      nh: s.nh,
      ...(origWidth ? { origWidth } : {}),
      ...(origHeight ? { origHeight } : {}),
      title: matched?.videoTarget?.ownerName?.trim() || matched?.videoTarget?.title?.trim() || s.targetId,
    };
  });
  const activePreviewSlot: MacRemoteTiledSlotProp | null = isLayoutPreview
    ? (slotCrop ?? appModeState.previewSlots[0] ?? null)
    : null;
  // Only apply a slotCrop when the live stream actually carries a tiledLayout;
  // never crop Fullscreen Desktop with a stale persisted slotCrop after restart.
  const matchedLiveSlotCrop = hasLiveTiledLayout && slotCrop
    ? (enrichedTiledSlots.find((s) => s.targetId === slotCrop.targetId) ?? slotCrop)
    : null;
  const matchedActiveTargetSlot = hasLiveTiledLayout && !slotCrop && snapshot.selectedTargets.length <= 1
    ? (enrichedTiledSlots.find(
        (s) => s.targetId === snapshot.activeTarget?.streamTargetId
          || (activeSameAppPid > 0
              && s.pid === activeSameAppPid
              && String(s.windowId) === snapshot.activeTarget?.videoTarget?.windowId),
      ) ?? (enrichedTiledSlots.length >= 2 ? enrichedTiledSlots[0]! : null))
    : null;
  const rawSlotCrop: MacRemoteTiledSlotProp | null = matchedLiveSlotCrop ?? matchedActiveTargetSlot;
  const activeSlotCrop: MacRemoteTiledSlotProp | null =
    rawSlotCrop && (rawSlotCrop.nw < 0.995 || rawSlotCrop.nh < 0.995 || Boolean(matchedLiveSlotCrop))
      ? rawSlotCrop
      : null;
  const sameAppTiledSlots = activeSameAppPid > 0
    ? enrichedTiledSlots.filter((s) => s.pid === activeSameAppPid)
    : [];
  const sameAppTiledSlotsSig = sameAppTiledSlots
    .map((s) => `${s.targetId}:${s.nx.toFixed(3)},${s.ny.toFixed(3)},${s.nw.toFixed(3)},${s.nh.toFixed(3)}`)
    .join('|');
  const sameAppTiledSlotsRef = useRef(sameAppTiledSlots);
  sameAppTiledSlotsRef.current = sameAppTiledSlots;
  const [sameAppThumbs, setSameAppThumbs] = useState<Record<string, string>>({});
  useEffect(() => {
    if (snapshot.phase !== 'streaming' || sameAppTiledSlotsRef.current.length < 2) {
      setSameAppThumbs((prev) => (Object.keys(prev).length === 0 ? prev : {}));
      return undefined;
    }
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 80;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    const captureThumbs = () => {
      const video = videoRef.current;
      const slots = sameAppTiledSlotsRef.current;
      if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0 || slots.length < 2) {
        return;
      }
      const vw = video.videoWidth;
      const vh = video.videoHeight;
      const next: Record<string, string> = {};
      for (const s of slots) {
        try {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(
            video,
            Math.max(0, Math.round(s.nx * vw)),
            Math.max(0, Math.round(s.ny * vh)),
            Math.max(1, Math.round(s.nw * vw)),
            Math.max(1, Math.round(s.nh * vh)),
            0,
            0,
            canvas.width,
            canvas.height,
          );
          next[s.targetId] = canvas.toDataURL('image/jpeg', 0.72);
        } catch {
          // ignore transient frame capture error
        }
      }
      if (Object.keys(next).length > 0) {
        setSameAppThumbs(next);
      }
    };
    captureThumbs();
    const timer = window.setInterval(captureThumbs, 1200);
    return () => window.clearInterval(timer);
  }, [snapshot.phase, sameAppTiledSlotsSig]);
  const viewerCropRect = (isLayoutPreview || snapshot.atlasExpanding)
    ? null
    : (activeSlotCrop ?? resolveViewerCropRect(snapshot));
  const isFullscreenAppTab = false;
  const isActual1to1 = isAppMode && appScaleMode === 'actual';

  const dedicatedAutoAppliedRef = useRef<string>('');
  useEffect(() => {
    if (!open || sourcePersistKey || !dedicatedStreamMode || snapshot.targets.length === 0) return;
    const key = `${dedicatedStreamMode}:${dedicatedTargetId ?? ''}`;
    if (dedicatedAutoAppliedRef.current === key) return;
    const plan = resolveDedicatedStreamAutoStart({
      mode: dedicatedStreamMode,
      dedicatedTargetId,
      targets: snapshot.targets,
      activeTargetId: snapshot.activeTarget?.streamTargetId ?? null,
    });
    if (plan) {
      dedicatedAutoAppliedRef.current = key;
      if (plan.shouldStartStream) {
        clientRef.current?.startStream(plan.target, getSurfaceSize(), {
          selectedTargets: [],
          fullscreenApp: plan.fullscreenApp,
        });
      }
    }
  }, [open, sourcePersistKey, dedicatedStreamMode, dedicatedTargetId, snapshot.targets, snapshot.activeTarget?.streamTargetId]);

  const lastTiledSigRef = useRef<string>('');
  useEffect(() => {
    if (sourcePersistKey || isLayoutPreview) return;
    const sig = enrichedTiledSlots.map((s) => `${s.targetId}:${s.nx.toFixed(3)},${s.ny.toFixed(3)},${s.nw.toFixed(3)},${s.nh.toFixed(3)}`).join('|');
    if (sig === lastTiledSigRef.current) return;
    lastTiledSigRef.current = sig;
    onTiledSlotsChangeRef.current?.(enrichedTiledSlots);
  }, [sourcePersistKey, isLayoutPreview, enrichedTiledSlots]);

  const exitLayoutPreview = () => {
    const restoreSlots = getSharedAppStreamModeState(adjustKey).returnState.slots;
    dispatchSharedAppStreamModeAction(adjustKey, { type: 'EXIT_LAYOUT_PREVIEW' });
    lastTiledSigRef.current = '';
    onTiledSlotsChangeRef.current?.(restoreSlots);
  };

  const cancelAppPicker = () => {
    const prev = getSharedAppStreamModeState(adjustKey);
    if (prev.mode !== 'AppPickerOpen') return;
    const hadPreview = prev.previewSlots.length > 0;
    const restoreSlots = prev.returnState.slots;
    dispatchSharedAppStreamModeAction(adjustKey, { type: 'CANCEL_PICKER' });
    if (hadPreview) {
      lastTiledSigRef.current = '';
      onTiledSlotsChangeRef.current?.(restoreSlots);
    }
  };

  const openAppPicker = () => {
    setUiShellMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'CLOSE_PANEL' }).memory);
    if (snapshot.targets.length === 0) clientRef.current?.requestTargets();
    dispatchSharedAppStreamModeAction(adjustKey, {
      type: 'OPEN_PICKER',
      currentMode: isAppMode ? 'AppStreaming' : 'DesktopStreaming',
      currentSelectedIds: snapshot.selectedTargets.map((target) => target.streamTargetId),
      currentSlots: enrichedTiledSlots,
    });
  };
  const toggleCornerMenu = (menu: 'layout' | 'target' | 'tools' | 'input') => {
    setActiveCornerMenu((current) => current === menu ? null : menu);
    if (controlCenterOpen || netStatsOpen) {
      setUiShellMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'CLOSE_PANEL' }).memory);
    }
    if (appsMenuOpen) cancelAppPicker();
    setRailAnchorRect(null);
    setTargetMenuPosition(null);
  };
  const openAppPickerRef = useRef(openAppPicker);
  openAppPickerRef.current = openAppPicker;

  const {
    imeAnchor,
    sendImeText,
    surfaceHandlers,
    imeHandlers,
  } = useMacRemoteWindowInputHandlers({
    phase: snapshot.phase,
    streamId: snapshot.streamId,
    transport,
    activeTarget: snapshot.activeTarget,
    displayMode,
    centeredVideo: isActual1to1,
    disabled: inputLockedByMode,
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
      if (controlCenterOpen || netStatsOpen) {
        setUiShellMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'CLOSE_PANEL' }).memory);
      }
      if (appsMenuOpen) {
        cancelAppPicker();
        setActiveCornerMenu(null);
        setTargetMenuPosition(null);
      }
      setRailAnchorRect(null);
    };
    window.addEventListener('pointerdown', onPointerDownOutside, true);
    return () => window.removeEventListener('pointerdown', onPointerDownOutside, true);
  }, [appsMenuOpen, controlCenterOpen, netStatsOpen]);

  const screenshotRegions = useRef<PanelScreenshotStream['getAppRegions']>(() => []);
  screenshotRegions.current = (pane) => {
    const video = videoRef.current;
    const viewport = video?.parentElement;
    const surface = surfaceRef.current;
    const { activeTarget, phase, targets, selectedTargets, tiledLayout, atlasExpanding } = snapshot;
    if (phase !== 'streaming' || atlasExpanding || !activeTarget || !video || !viewport || !surface || video.readyState < 2) return [];
    const relative = (box: DOMRect) => ({
      left: box.left - pane.left, top: box.top - pane.top, width: box.width, height: box.height,
    });
    const visibleStage = intersectScreenshotRects(relative(surface.getBoundingClientRect()), {
      left: 0, top: 0, width: pane.width, height: pane.height,
    });
    if (!visibleStage) return [];
    const visibleBox = intersectScreenshotRects(visibleStage, relative(viewport.getBoundingClientRect()));
    if (!visibleBox) return [];
    const knownTargets = new Map([...selectedTargets, activeTarget, ...targets].map((target) => [target.streamTargetId, target]));
    return resolvePanelScreenshotAppRegions({
      targets: [...knownTargets.values()],
      activeTarget,
      tiledLayout,
      videoBox: relative(video.getBoundingClientRect()),
      visibleBox,
      frameSize: { width: video.videoWidth, height: video.videoHeight },
      fit: viewerCropRect ? 'fill' : !isActual1to1 && displayMode === 'fill' ? 'cover' : 'contain',
    });
  };

  useEffect(() => {
    onActiveTargetChangeRef.current?.(snapshot.activeTarget);
    onStreamSnapshotRef.current?.({
      isDesktop: isDesktopDisplayTarget(snapshot.activeTarget),
      getAppRegions: (pane) => screenshotRegions.current(pane),
      openAppStreamPicker: () => openAppPickerRef.current(),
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
      // HostStage owns fixed 16:9 app window geometry on the host; client only updates
      // its preferred render surface size without fighting HostStage with window-resize.
      clientRef.current?.updateVideoOptions({}, { width: w, height: h });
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
    const nextStream = snapshot.mediaStream ?? null;
    if (video.srcObject !== nextStream) {
      video.srcObject = nextStream;
    }
    if (nextStream) {
      void video.play().catch(() => {});
    }
  }, [snapshot.mediaStream, Boolean(viewerCropRect), isLayoutPreview]);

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
      className="mac-remote-stage"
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
          onOpenFileTransfer={railAnchorRect ? undefined : () => {
            setUiShellMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'CLOSE_PANEL' }).memory);
            setFileTransferOpen(true);
          }}
          onRefreshTargets={() => clientRef.current?.requestTargets()}
          onStageRelayout={() => void clientRef.current?.requestStageRelayout()}
          onStageFontScaleChange={(tier, tiers) => void clientRef.current?.requestStageFontScale(tier, tiers)}
          onStopStream={() => clientRef.current?.stopStream()}
          onStartStream={() => {
            if (snapshot.activeTarget) clientRef.current?.startStream(snapshot.activeTarget, getSurfaceSize());
          }}
        />
      ) : null}

      {appsMenuOpen ? (
        <div
          id="mac-stream-menu-target"
          data-testid="mac-remote-window-apps-menu"
          data-expand-direction="down"
          onPointerDown={(e) => e.stopPropagation()}
          onWheelCapture={(e) => e.stopPropagation()}
          onKeyDownCapture={(e) => e.stopPropagation()}
          onKeyUpCapture={(e) => e.stopPropagation()}
          style={{
            position: 'fixed',
            left: targetMenuPosition?.left ?? (railAnchorRect
              ? Math.max(8, Math.min(railAnchorRect.left, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 328))
              : 8),
            top: targetMenuPosition?.top ?? (railAnchorRect
              ? Math.max(8, Math.min(railAnchorRect.bottom + 8, (typeof window !== 'undefined' ? window.innerHeight : 800) - 428))
              : 56),
            zIndex: 80,
            width: targetMenuPosition?.width ?? 320,
            maxWidth: targetMenuPosition?.width ?? 'calc(100vw - 16px)',
            boxSizing: 'border-box',
            maxHeight: targetMenuPosition?.maxHeight ?? '72vh',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            padding: 12,
            borderRadius: 12,
            background: 'var(--shell-panelSurface)',
            border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
            boxShadow: '0 14px 36px color-mix(in srgb, var(--shell-panelText) 24%, transparent)',
            color: 'var(--shell-panelText)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--shell-panelText)' }}>
              选择显示器或窗口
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
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, overflowY: 'auto', maxHeight: '44vh', paddingRight: 2 }}>
            {snapshot.targets.filter(isDesktopDisplayTarget).map((display) => {
              const selected = snapshot.activeTarget?.streamTargetId === display.streamTargetId;
              return (
                <button
                  key={display.streamTargetId}
                  type="button"
                  className="mac-secondary-button"
                  data-testid={`mac-stream-display-${display.streamTargetId}`}
                  aria-pressed={selected}
                  onClick={() => {
                    dispatchSharedAppStreamModeAction(adjustKey, { type: 'SWITCH_TO_DESKTOP' });
                    lastTiledSigRef.current = '';
                    onTiledSlotsChangeRef.current?.([]);
                    clientRef.current?.startStream(display, getSurfaceSize(), { selectedTargets: [], fullscreenApp: false });
                  }}
                  style={{
                    width: '100%',
                    textAlign: 'left',
                    padding: '7px 10px',
                    fontSize: 12,
                    borderRadius: 8,
                    background: selected ? 'color-mix(in srgb, var(--shell-panelActive) 55%, transparent)' : undefined,
                    borderColor: selected ? 'var(--shell-panelActive)' : undefined,
                    color: selected ? 'var(--shell-panelActiveText)' : undefined,
                  }}
                >
                  {display.videoTarget.title}
                </button>
              );
            })}
            {snapshot.targets.length === 0 && (
              <div role="status" style={{ fontSize: 12, color: 'var(--shell-panelMuted)' }}>暂无可用目标。连接主机后刷新。</div>
            )}
            {snapshot.targets
              .filter((t) => t.videoTarget.kind === 'app-window' && t.videoTarget.pid > 0)
              .map((t) => {
                const isSelected = appModeState.draftAppIds.includes(t.streamTargetId);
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
                      background: isSelected ? 'var(--shell-panelActive)' : 'var(--shell-panelBg)',
                      border: `1px solid color-mix(in srgb, var(--shell-panelMuted) ${isSelected ? '44%' : '24%'}, transparent)`,
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={isSelected}
                      aria-label={`多选 ${label}`}
                      onChange={() => {
                        dispatchSharedAppStreamModeAction(adjustKey, {
                          type: 'TOGGLE_DRAFT_APP',
                          targetId: t.streamTargetId,
                        });
                      }}
                      style={{ cursor: 'pointer', flexShrink: 0 }}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        dispatchSharedAppStreamModeAction(adjustKey, { type: 'COMMIT_APP_STREAM' });
                        clientRef.current?.selectStreamTargets([t], getSurfaceSize());
                      }}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        textAlign: 'left',
                        background: 'transparent',
                        border: 'none',
                        padding: 0,
                        color: isSelected ? 'var(--shell-panelActiveText)' : 'var(--shell-panelText)',
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{ fontSize: 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {label}
                      </div>
                      {subTitle ? (
                        <div style={{ fontSize: 10, color: 'var(--shell-panelMuted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {subTitle}
                        </div>
                      ) : null}
                    </button>
                    <button
                      type="button"
                      className="mac-secondary-button"
                      title="新开 16:9 横屏全屏 Tab 独立串流该应用"
                      onClick={() => {
                        if (onOpenDedicatedStreamTab) {
                          cancelAppPicker();
                          onOpenDedicatedStreamTab('fullscreen-app', {
                            targetId: t.streamTargetId,
                            title: label,
                          });
                          return;
                        }
                        clientRef.current?.toggleAppFullscreenPreference(t, getSurfaceSize());
                      }}
                      style={{
                        fontSize: 10,
                        padding: '2px 6px',
                        borderRadius: 6,
                        flexShrink: 0,
                        background: isFullscreenPreferred ? 'rgba(16, 185, 129, 0.18)' : undefined,
                        borderColor: isFullscreenPreferred ? 'rgba(16, 185, 129, 0.5)' : undefined,
                        color: isFullscreenPreferred ? '#6ee7b7' : 'var(--shell-panelMuted)',
                      }}
                    >
                      全屏 Tab
                    </button>
                  </div>
                );
              })}
          </div>
          {(() => {
            const activeIds = appModeState.draftAppIds;
            const picked = activeIds
              .map((id) => snapshot.targets.find((t) => t.streamTargetId === id))
              .filter((t): t is RemoteWindowStreamTargetManifest => Boolean(t));
            if (picked.length === 0) return null;
            return (
              <div style={{ display: 'flex', gap: 6, paddingTop: 4, borderTop: '1px solid rgba(148, 163, 184, 0.16)' }}>
                <button
                  type="button"
                  className="mac-secondary-button"
                  data-testid="mac-apps-preview-panels"
                  style={{ flex: 1, fontSize: 11, padding: '6px 8px' }}
                  onClick={() => {
                    const previewSlots = buildRemoteWindowPreviewSlots(picked);
                    dispatchSharedAppStreamModeAction(adjustKey, {
                      type: 'ENTER_LAYOUT_PREVIEW',
                      targets: picked,
                      slots: previewSlots,
                    });
                    onTiledSlotsChangeRef.current?.(previewSlots);
                  }}
                >
                  预览布局并调 Panel ({picked.length})
                </button>
                <button
                  type="button"
                  className="mac-primary-button"
                  data-testid="mac-apps-apply-stream"
                  style={{ flex: 1, fontSize: 11, padding: '6px 8px' }}
                  onClick={() => {
                    dispatchSharedAppStreamModeAction(adjustKey, { type: 'COMMIT_APP_STREAM' });
                    clientRef.current?.selectStreamTargets(picked, getSurfaceSize());
                  }}
                >
                  使能并开始串流
                </button>
              </div>
            );
          })()}
          <div style={{ fontSize: 10, color: '#64748b' }}>
            先勾选应用，可「预览布局并调 Panel」（鼠标不透传远端），调好后点「使能显示」即可。
          </div>
        </div>
      ) : null}

      {snapshot.phase === 'streaming' && snapshot.error && (
        <div role="alert" style={{ color: 'var(--shell-panelText)', background: 'var(--shell-panelSurface)',
          padding: '4px 8px', fontSize: 12, overflowWrap: 'anywhere' }}>{snapshot.error}</div>
      )}
      <div className="mac-remote-stage-body" data-layout-contract="four-corners-by-container-width" style={{ display: 'flex', flex: 1, minHeight: 0, overflow: 'hidden', position: 'relative', containerType: 'inline-size' }}>
      <div
        ref={surfaceRef}
        className="mac-remote-stage-surface"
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
        }}
        {...surfaceHandlers}
        onPointerDown={(e) => {
          if (rawSlotCrop && rawSlotCrop.pid > 0 && rawSlotCrop.windowId > 0) {
            clientRef.current?.focusStreamTarget(rawSlotCrop.targetId, rawSlotCrop.pid, rawSlotCrop.windowId);
          }
          surfaceHandlers.onPointerDown?.(e);
        }}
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
        {Boolean(sourcePersistKey) && !slotCrop ? (
          <div
            data-testid="mac-in-panel-app-picker"
            onPointerDown={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 20,
              boxSizing: 'border-box',
              background: '#090e19',
              color: '#e2e8f0',
              gap: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <div style={{ fontSize: 14, fontWeight: 700, color: '#f8fafc' }}>
                选择要在此 Panel 串流的 App
              </div>
              <button
                type="button"
                className="mac-secondary-button"
                style={{ fontSize: 11, padding: '3px 8px' }}
                onClick={() => clientRef.current?.requestTargets()}
              >
                刷新列表
              </button>
            </div>
            <div style={{ fontSize: 11, color: '#94a3b8' }}>
              选中后将按从左到右、从上到下的顺序自动以 16:9 排布并串流到当前 Panel
            </div>
            <div
              style={{
                width: '100%',
                maxWidth: 420,
                maxHeight: '65%',
                overflowY: 'auto',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              {snapshot.targets
                .filter((t) => t.videoTarget.kind === 'app-window' && t.videoTarget.pid > 0)
                .map((t) => {
                  const label = t.videoTarget.ownerName || t.videoTarget.title || 'App';
                  const subTitle = t.videoTarget.title && t.videoTarget.title !== label ? t.videoTarget.title : '';
                  const alreadyUsed = snapshot.selectedTargets.some((s) => s.streamTargetId === t.streamTargetId);
                  return (
                    <button
                      key={t.streamTargetId}
                      type="button"
                      data-testid={`mac-in-panel-pick-app-${t.streamTargetId}`}
                      onClick={() => {
                        const bounds = t.videoTarget.windowBoundsTopLeftPx;
                        onAssignPanelAppTarget?.({
                          targetId: t.streamTargetId,
                          pid: t.videoTarget.pid,
                          windowId: Number(t.videoTarget.windowId) || 0,
                          nx: 0,
                          ny: 0,
                          nw: 1,
                          nh: 1,
                          ...(bounds && bounds.width > 0 ? { origWidth: Math.round(bounds.width) } : {}),
                          ...(bounds && bounds.height > 0 ? { origHeight: Math.round(bounds.height) } : {}),
                          title: label,
                        });
                        const existingApps = snapshot.selectedTargets.filter(
                          (s) => s.videoTarget.kind === 'app-window' && s.videoTarget.pid > 0,
                        );
                        const base = existingApps.length > 0
                          ? existingApps
                          : (snapshot.activeTarget?.videoTarget.kind === 'app-window' && snapshot.activeTarget.videoTarget.pid > 0
                            ? [snapshot.activeTarget]
                            : []);
                        const ordered = base.some((s) => s.streamTargetId === t.streamTargetId)
                          ? base
                          : [...base, t].slice(0, 4);
                        dispatchSharedAppStreamModeAction(adjustKey, { type: 'COMMIT_APP_STREAM' });
                        clientRef.current?.selectStreamTargets(ordered, getSurfaceSize());
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        width: '100%',
                        textAlign: 'left',
                        padding: '8px 12px',
                        borderRadius: 8,
                        background: alreadyUsed ? 'var(--shell-panelActive)' : 'var(--shell-panelBg)',
                        border: `1px solid color-mix(in srgb, var(--shell-panelMuted) ${alreadyUsed ? '44%' : '24%'}, transparent)`,
                        color: alreadyUsed ? 'var(--shell-panelActiveText)' : 'var(--shell-panelText)',
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ fontSize: 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {label}
                        </div>
                        {subTitle ? (
                          <div style={{ fontSize: 10, color: 'var(--shell-panelMuted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {subTitle}
                          </div>
                        ) : null}
                      </div>
                      <span style={{ fontSize: 11, color: alreadyUsed ? 'var(--shell-panelActiveText)' : 'var(--shell-panelMuted)', flexShrink: 0 }}>
                        {alreadyUsed ? '已选' : '选择 →'}
                      </span>
                    </button>
                  );
                })}
            </div>
          </div>
        ) : isLayoutPreview ? (
          (() => {
            const origW = activePreviewSlot?.origWidth || 960;
            const origH = activePreviewSlot?.origHeight || 720;
            const availW = surfaceBounds.width > 40 ? surfaceBounds.width - 24 : origW;
            const availH = surfaceBounds.height > 40 ? surfaceBounds.height - 24 : origH;
            const rawScale = Math.min(availW / origW, availH / origH);
            const scale = appScaleMode === 'actual' ? Math.min(1, rawScale) : rawScale;
            const boxW = Math.max(120, Math.round(origW * scale));
            const boxH = Math.max(90, Math.round(origH * scale));
            return (
              <div
                data-testid="mac-layout-preview-stage"
                onPointerDown={(e) => e.stopPropagation()}
                style={{
                  width: '100%',
                  height: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  background: '#070b13',
                  position: 'relative',
                }}
              >
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  style={{ display: 'none' }}
                />
                <div
                  data-testid="mac-layout-preview-box"
                  style={{
                    width: `${boxW}px`,
                    height: `${boxH}px`,
                    border: '2px dashed rgba(96, 165, 250, 0.85)',
                    borderRadius: 10,
                    background: 'rgba(15, 23, 42, 0.72)',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    gap: 10,
                    padding: 16,
                    boxSizing: 'border-box',
                    textAlign: 'center',
                  }}
                >
                  <div style={{ fontSize: 14, fontWeight: 700, color: '#e0f2fe' }}>
                    {activePreviewSlot?.title || 'App 预览'}
                  </div>
                  <div style={{ fontSize: 11, color: '#94a3b8' }}>
                    原始尺寸 {origW} × {origH}（锁定宽高比 · {Math.round(scale * 100)}%）
                  </div>
                  <div style={{ fontSize: 11, color: '#64748b' }}>
                    预览模式（鼠标不透传远端，可拖拽 Panel 分隔条调整格子大小）
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 8, marginTop: 4 }}>
                    <button
                      type="button"
                      className="mac-primary-button"
                      data-testid="mac-layout-preview-enable"
                      style={{ fontSize: 12, padding: '6px 14px' }}
                      onClick={(e) => {
                        e.stopPropagation();
                        const targets = getSharedAppStreamModeState(adjustKey).previewTargets;
                        dispatchSharedAppStreamModeAction(adjustKey, { type: 'COMMIT_APP_STREAM' });
                        clientRef.current?.selectStreamTargets(targets, getSurfaceSize());
                      }}
                    >
                      使能并开始串流 ({appModeState.previewTargets.length})
                    </button>
                    <button
                      type="button"
                      className="mac-secondary-button"
                      data-testid="mac-layout-preview-repick"
                      style={{ fontSize: 12, padding: '6px 12px' }}
                      onClick={(e) => {
                        e.stopPropagation();
                        dispatchSharedAppStreamModeAction(adjustKey, {
                          type: 'OPEN_PICKER',
                          currentMode: isAppMode ? 'AppStreaming' : 'DesktopStreaming',
                          currentSelectedIds: snapshot.selectedTargets.map((s) => s.streamTargetId),
                          currentSlots: enrichedTiledSlots,
                        });
                      }}
                    >
                      重新选应用
                    </button>
                    <button
                      type="button"
                      className="mac-secondary-button"
                      data-testid="mac-layout-preview-exit"
                      style={{ fontSize: 12, padding: '6px 12px' }}
                      onClick={(e) => {
                        e.stopPropagation();
                        exitLayoutPreview();
                      }}
                    >
                      退出预览
                    </button>
                  </div>
                </div>
              </div>
            );
          })()
        ) : viewerCropRect ? (
          (() => {
            const dpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) ? window.devicePixelRatio : 2;
            const origW = (videoDims && videoDims.width > 0 ? Math.round((videoDims.width * viewerCropRect.nw) / dpr) : 0)
              || activeSlotCrop?.origWidth
              || 1600;
            const origH = (videoDims && videoDims.height > 0 ? Math.round((videoDims.height * viewerCropRect.nh) / dpr) : 0)
              || activeSlotCrop?.origHeight
              || 900;
            const availW = surfaceBounds.width > 0 ? surfaceBounds.width : origW;
            const availH = surfaceBounds.height > 0 ? surfaceBounds.height : origH;
            // Always preserve exact 16:9 / source aspect ratio and scale smoothly with the panel
            const scale = Math.min(availW / origW, availH / origH);
            const boxW = Math.max(1, Math.round(origW * scale));
            const boxH = Math.max(1, Math.round(origH * scale));
            return (
              <div
                style={{
                  width: '100%',
                  height: '100%',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  overflow: 'hidden',
                }}
              >
                <div
                  data-testid="mac-cropped-aspect-box"
                  style={{
                    position: 'relative',
                    overflow: 'hidden',
                    width: `${boxW}px`,
                    height: `${boxH}px`,
                    flexShrink: 0,
                  }}
                >
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted={Boolean(sourcePersistKey)}
                    data-panel-cropped="true"
                    onLoadedMetadata={(e) => setVideoDims({ width: e.currentTarget.videoWidth, height: e.currentTarget.videoHeight })}
                    onResize={(e) => setVideoDims({ width: e.currentTarget.videoWidth, height: e.currentTarget.videoHeight })}
                    style={{
                      position: 'absolute',
                      left: `${(-viewerCropRect.nx / viewerCropRect.nw) * 100}%`,
                      top: `${(-viewerCropRect.ny / viewerCropRect.nh) * 100}%`,
                      width: `${(100 / viewerCropRect.nw)}%`,
                      height: `${(100 / viewerCropRect.nh)}%`,
                      objectFit: 'fill',
                    }}
                  />
                </div>
              </div>
            );
          })()
        ) : (
          <div
            style={{
              width: '100%',
              height: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              overflow: 'hidden',
            }}
          >
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted={Boolean(sourcePersistKey)}
              onLoadedMetadata={(e) => setVideoDims({ width: e.currentTarget.videoWidth, height: e.currentTarget.videoHeight })}
              onResize={(e) => setVideoDims({ width: e.currentTarget.videoWidth, height: e.currentTarget.videoHeight })}
              style={isActual1to1
                ? (() => {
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
                      objectPosition: 'center center',
                    };
                  })()
                : {
                    width: '100%',
                    height: '100%',
                    objectFit: displayMode === 'fill' ? 'cover' : 'contain',
                    objectPosition: 'center center',
                  }}
            />
          </div>
        )}
        {!isLayoutPreview && (isAppMode || snapshot.phase === 'streaming') ? (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            style={{
              position: 'absolute',
              top: 10,
              right: 12,
              zIndex: 8,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            {isAppMode ? (
              <button
                type="button"
                data-testid="mac-panel-adjust-toggle"
                onClick={(e) => {
                  e.stopPropagation();
                  dispatchSharedAppStreamModeAction(adjustKey, {
                    type: isPanelAdjust ? 'EXIT_PANEL_ADJUST' : 'ENTER_PANEL_ADJUST',
                  });
                }}
                style={{
                  fontSize: 11,
                  padding: '4px 10px',
                  borderRadius: 999,
                  background: isPanelAdjust ? 'rgba(37, 99, 235, 0.9)' : 'rgba(15, 23, 42, 0.84)',
                  color: '#f8fafc',
                  border: isPanelAdjust ? '1px solid rgba(147, 197, 253, 0.7)' : '1px solid rgba(148, 163, 184, 0.35)',
                  cursor: 'pointer',
                  backdropFilter: 'blur(6px)',
                }}
              >
                {isPanelAdjust ? '完成调整（恢复透传）' : '调整 Panel（锁鼠标）'}
              </button>
            ) : null}
            {isAppMode ? (
              <button
                type="button"
                data-testid="mac-app-scale-toggle"
                onClick={(e) => {
                  e.stopPropagation();
                  setAppScaleMode((m) => {
                    const next = m === 'actual' ? 'fit' : 'actual';
                    MAC_REMOTE_WINDOW_STAGE_STORAGE_TABLE.appScaleMode.write(next);
                    return next;
                  });
                }}
                style={{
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
          </div>
        ) : null}
        {isPanelAdjust ? (
          <div
            data-testid="mac-panel-adjust-banner"
            onPointerDown={(e) => e.stopPropagation()}
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 6,
              border: '2px dashed rgba(96, 165, 250, 0.75)',
              background: 'rgba(15, 23, 42, 0.28)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 8,
              pointerEvents: 'none',
            }}
          >
            <div style={{ fontSize: 12, fontWeight: 600, color: '#e0f2fe', background: 'rgba(15, 23, 42, 0.85)', padding: '6px 12px', borderRadius: 8 }}>
              {slotCrop ? `${slotCrop.title} · ` : ''}Panel 调整模式（鼠标不透传远端，可直接拖拽分隔条）
            </div>
            <div style={{ display: 'flex', gap: 8, pointerEvents: 'auto' }}>
              {onToggleSplitDirection && viewerCropRect ? (
                <button
                  type="button"
                  className="mac-secondary-button"
                  data-testid="mac-panel-toggle-split-dir"
                  style={{ fontSize: 12, padding: '6px 12px' }}
                  onClick={(e) => {
                    e.stopPropagation();
                    onToggleSplitDirection();
                  }}
                >
                  切换左右 / 上下分屏
                </button>
              ) : null}
              <button
                type="button"
                className="mac-primary-button"
                style={{ fontSize: 12, padding: '6px 14px' }}
                onClick={(e) => {
                  e.stopPropagation();
                  dispatchSharedAppStreamModeAction(adjustKey, { type: 'EXIT_PANEL_ADJUST' });
                }}
              >
                完成调整（恢复透传）
              </button>
            </div>
          </div>
        ) : null}
        {!viewerCropRect && !isActual1to1 && snapshot.tiledLayout?.maskRects?.length ? (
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
        {snapshot.phase === 'streaming' && sameAppTiledSlots.length >= 2 ? (
          <div
            data-testid="mac-same-app-window-thumbs"
            style={{
              position: 'absolute',
              top: 10,
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 6,
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '6px 8px',
              borderRadius: 10,
              background: 'rgba(11, 15, 23, 0.82)',
              border: '1px solid rgba(148, 163, 184, 0.28)',
              backdropFilter: 'blur(8px)',
              pointerEvents: 'auto',
            }}
          >
            {sameAppTiledSlots.map((slot, idx) => {
              const isSelected = slot.targetId === snapshot.activeTarget?.streamTargetId;
              const thumbUrl = sameAppThumbs[slot.targetId];
              return (
                <button
                  key={slot.targetId}
                  type="button"
                  data-testid={`mac-same-app-thumb-${idx}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    const matched = snapshot.targets.find((t) => t.streamTargetId === slot.targetId)
                      ?? (snapshot.activeTarget ? {
                        ...snapshot.activeTarget,
                        streamTargetId: slot.targetId,
                        videoTarget: {
                          ...snapshot.activeTarget.videoTarget,
                          pid: slot.pid,
                          windowId: String(slot.windowId),
                          title: slot.title || `窗口 ${idx + 1}`,
                        },
                      } : null);
                    if (matched) {
                      clientRef.current?.startStream(matched, getSurfaceSize());
                    }
                  }}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 3,
                    padding: 3,
                    borderRadius: 7,
                    border: isSelected ? '2px solid #38bdf8' : '1px solid rgba(148, 163, 184, 0.3)',
                    background: isSelected ? 'rgba(56, 189, 248, 0.16)' : 'rgba(15, 23, 42, 0.72)',
                    cursor: 'pointer',
                  }}
                >
                  {thumbUrl ? (
                    <img
                      src={thumbUrl}
                      alt={slot.title || `窗口 ${idx + 1}`}
                      style={{ width: 96, height: 60, objectFit: 'cover', borderRadius: 4, display: 'block' }}
                    />
                  ) : (
                    <div
                      style={{
                        width: 96,
                        height: 60,
                        borderRadius: 4,
                        background: 'rgba(30, 41, 59, 0.9)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 11,
                        color: '#94a3b8',
                      }}
                    >
                      窗口 {idx + 1}
                    </div>
                  )}
                  <span style={{ fontSize: 10, color: isSelected ? '#e0f2fe' : '#cbd5e1', maxWidth: 96, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {slot.title || `窗口 ${idx + 1}`}
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}
        {snapshot.phase !== 'streaming' && !awaitingSourceSelection && recoveryOverlayReady ? (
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
      </div>
        <div
          className="mac-remote-stage-corner mac-remote-stage-corner--bottom-right"
          data-testid="mac-stream-corner-bottom-right"
          data-expand-direction="up"
          role="group"
          aria-label="输入"
        >
          <button
            type="button"
            className="mac-secondary-button mac-remote-stage-corner-entry"
            aria-expanded={activeCornerMenu === 'input'}
            aria-controls={activeCornerMenu === 'input' ? 'mac-stream-menu-input' : undefined}
            onClick={() => toggleCornerMenu('input')}
          >输入</button>
          <div className="mac-remote-stage-menu" id="mac-stream-menu-input" data-testid="mac-stream-menu-input" role="region" aria-label="输入" hidden={activeCornerMenu !== 'input'}>
        <MacFloatingQuickBar
          micActive={micSnapshot.active}
          micPending={micSnapshot.pending}
          clipboardHistory={clipboardHistory}
          cornerInputOnly
          fileTransferOpen={fileTransferOpen}
          onOpenWindowPicker={openAppPicker}
          onToggleFileTransfer={() => setFileTransferOpen((v) => !v)}
          onPasteLocalClipboard={() => {
            const macClip = (window as unknown as { ztermMac?: { clipboard?: { readText?: () => Promise<string> } } }).ztermMac?.clipboard;
            const read = macClip?.readText ? macClip.readText() : navigator.clipboard?.readText?.();
            void Promise.resolve(read).then((txt) => {
              if (txt) sendImeText(txt);
            }).catch(() => {});
          }}
          onUploadImage={(file) => {
            if (!transport) {
              setClipboardFeedback('远端控制通道未连接，无法粘贴图片');
              window.setTimeout(() => setClipboardFeedback(''), 2500);
              return;
            }
            const reader = new FileReader();
            reader.onload = () => {
              const result = typeof reader.result === 'string' ? reader.result : '';
              const base64 = result.includes(',') ? result.split(',')[1] : result;
              if (!base64) return;
              lastSyncedClipboardSigRef.current = buildClipboardImageSignature(base64);
              suppressRemotePullUntilRef.current = Date.now() + 4000;
              const targetId = snapshot.activeTarget?.streamTargetId || snapshot.selectedTargets[0]?.streamTargetId;
              const sent = transport.sendRawJson({
                type: 'remote-clipboard-paste',
                payload: {
                  ...(snapshot.streamId ? { streamId: snapshot.streamId } : {}),
                  ...(targetId ? { targetId } : {}),
                  imagePngBase64: base64,
                },
              });
              if (!sent) {
                setClipboardFeedback('远端控制通道未就绪，图片粘贴发送失败');
                window.setTimeout(() => setClipboardFeedback(''), 2500);
              }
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
          onSendText={(sequence) => {
            const hasEnter = sequence.endsWith('\r') || sequence.endsWith('\n');
            const body = sequence.replace(/[\r\n]+$/, '');
            if (body) {
              sendImeText(body);
            }
            if (hasEnter) {
              window.setTimeout(() => clientRef.current?.sendKeyTap('Enter', { code: 'Enter' }), 40);
            }
          }}
          syncedShortcuts={syncedShortcuts}
          onSyncShortcuts={(items) => {
            setSyncedShortcuts(items);
            transport?.sendRawJson({
              type: 'remote-window-shortcuts-sync-request',
              payload: {
                requestId: `mac-shortcuts-sync-${Date.now()}`,
                items,
                updatedAt: Date.now(),
              },
            });
          }}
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
            writeMacClipboardItemToLocal(
              item,
              macClip,
              navigator.clipboard?.writeText ? (t) => navigator.clipboard.writeText(t) : undefined,
            );
            setClipboardFeedback('已写入本机剪贴板');
            window.setTimeout(() => setClipboardFeedback(''), 2000);
          }}
          onPasteToRemote={(item) => {
            if (!transport) {
              setClipboardFeedback('远端控制通道未连接，无法粘贴');
              window.setTimeout(() => setClipboardFeedback(''), 2500);
              return;
            }
            const remotePayload = buildMacRemoteClipboardSetPayload(item);
            if (!remotePayload) {
              setClipboardFeedback('剪贴板条目为空，未发送粘贴');
              window.setTimeout(() => setClipboardFeedback(''), 2500);
              return;
            }
            lastSyncedClipboardSigRef.current = item.signature;
            suppressRemotePullUntilRef.current = Date.now() + 4000;
            const sent = transport.sendRawJson({
              type: 'remote-clipboard-paste',
              payload: {
                ...remotePayload,
                streamId: snapshot.streamId || undefined,
                targetId: snapshot.activeTarget?.streamTargetId || snapshot.selectedTargets[0]?.streamTargetId || undefined,
                pasteShortcut: 'cmd+v',
              },
            });
            if (!sent) {
              setClipboardFeedback('远端控制通道未就绪，粘贴发送失败');
              window.setTimeout(() => setClipboardFeedback(''), 2500);
            }
          }}
        />
          </div>
        </div>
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
        <div
          className="mac-remote-stage-corner mac-remote-stage-corner--top-left"
          data-testid="mac-stream-corner-top-left"
          data-expand-direction="down"
          role="group"
          aria-label="布局"
        >
          <button
            type="button"
            className="mac-secondary-button mac-remote-stage-corner-entry"
            aria-expanded={activeCornerMenu === 'layout'}
            aria-controls={activeCornerMenu === 'layout' ? 'mac-stream-menu-layout' : undefined}
            onClick={() => toggleCornerMenu('layout')}
          >布局</button>
          {activeCornerMenu === 'layout' ? <div className="mac-remote-stage-menu" id="mac-stream-menu-layout" data-testid="mac-stream-menu-layout" role="region" aria-label="布局">
            <button type="button" className="mac-secondary-button" data-testid="mac-rail-stage-relayout" aria-label="恢复远端窗口布局" title="按优先级与 10:12 比例恢复远端窗口布局" onClick={() => void clientRef.current?.requestStageRelayout()}>恢复布局</button>
            <button type="button" className="mac-secondary-button" aria-label="关闭串流标签" onClick={onClose}>关闭串流标签</button>
          </div> : null}
        </div>
        <div
          className="mac-remote-stage-corner mac-remote-stage-corner--top-right"
          data-testid="mac-stream-corner-top-right"
          data-expand-direction="down"
          role="group"
          aria-label="目标"
        >
          <button
            type="button"
            className="mac-secondary-button mac-remote-stage-corner-entry"
            data-testid="mac-stream-menu-entry-target"
            aria-expanded={activeCornerMenu === 'target'}
            aria-controls={appsMenuOpen ? 'mac-stream-menu-target' : undefined}
            onClick={(event) => {
              if (activeCornerMenu === 'target' && appsMenuOpen) {
                cancelAppPicker();
                setActiveCornerMenu(null);
                setRailAnchorRect(null);
                setTargetMenuPosition(null);
                return;
              }
              toggleCornerMenu('target');
              const rect = event.currentTarget.getBoundingClientRect();
              setRailAnchorRect({ top: rect.top, bottom: rect.bottom, left: rect.left });
              const body = stageRootRef.current?.querySelector<HTMLElement>('[data-layout-contract="four-corners-by-container-width"]');
              const bounds = body?.getBoundingClientRect();
              const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1200;
              const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 800;
              const containerLeft = bounds && bounds.width > 0 ? bounds.left : 0;
              const containerTop = bounds && bounds.height > 0 ? bounds.top : 0;
              const containerWidth = bounds && bounds.width > 0 ? bounds.width : viewportWidth;
              const containerHeight = bounds && bounds.height > 0 ? bounds.height : viewportHeight;
              const width = Math.max(0, Math.min(320, containerWidth - 16));
              const maxHeight = Math.max(0, Math.min(viewportHeight * 0.72, containerHeight - 16));
              const minLeft = containerLeft + 8;
              const maxLeft = Math.max(minLeft, containerLeft + containerWidth - width - 8);
              const minTop = containerTop + 8;
              const maxTop = Math.max(minTop, containerTop + containerHeight - maxHeight - 8);
              setTargetMenuPosition({
                left: Math.max(minLeft, Math.min(rect.right - width, maxLeft)),
                top: Math.max(minTop, Math.min(rect.bottom + 8, maxTop)),
                width,
                maxHeight,
              });
              openAppPicker();
            }}
          >目标</button>
        </div>
        <div
          className="mac-remote-stage-corner mac-remote-stage-corner--bottom-left"
          data-testid="mac-stream-corner-bottom-left"
          data-expand-direction="up"
          role="group"
          aria-label="工具"
        >
          <button
            type="button"
            className="mac-secondary-button mac-remote-stage-corner-entry"
            aria-expanded={activeCornerMenu === 'tools'}
            aria-controls={activeCornerMenu === 'tools' ? 'mac-stream-menu-tools' : undefined}
            onClick={() => toggleCornerMenu('tools')}
          >工具</button>
          {activeCornerMenu === 'tools' ? <div className="mac-remote-stage-menu mac-remote-stage-menu--tools" id="mac-stream-menu-tools" data-testid="mac-stream-menu-tools" role="region" aria-label="工具">
          <button type="button" className="mac-secondary-button" data-testid="mac-rail-file-transfer" aria-label="打开文件传输" onClick={() => setFileTransferOpen((value) => !value)}>文件传输</button>
          <button type="button" className="mac-secondary-button" aria-label="语音虚拟麦克风" aria-pressed={micSnapshot.active} onClick={() => void micRef.current?.toggle()}>{micSnapshot.pending ? '麦克风…' : micSnapshot.active ? '麦克风开' : '语音麦克风'}</button>
        <MacRemoteRightUtilityRail
          cornerLayout
          micActive={micSnapshot.active}
          appsMenuOpen={appsMenuOpen}
          selectedAppCount={snapshot.selectedTargets.length}
          netStatsOpen={netStatsOpen}
          netStatsRttMs={netStats?.rttMs ?? null}
          qualityPreset={snapshot.qualityPreset}
          resolutionMode={snapshot.resolutionMode}
          maxBitrateBps={snapshot.maxBitrateBps ?? null}
          maxFrameRateFps={snapshot.maxFrameRateFps}
          routePolicy={snapshot.routePolicy}
          railAnchorRect={railAnchorRect}
          onRailAnchorRectChange={setRailAnchorRect}
          onOpenFileTransfer={() => setFileTransferOpen(true)}
          onToggleAppsMenu={() => {
            if (appsMenuOpen) {
              setUiShellMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'CLOSE_PANEL' }).memory);
              cancelAppPicker();
            } else {
              openAppPicker();
            }
          }}
          onStageRelayout={() => void clientRef.current?.requestStageRelayout()}
          onToggleMic={() => void micRef.current?.toggle()}
          onToggleNetStats={() => {
            cancelAppPicker();
            setUiShellMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'TOGGLE_PANEL', panel: 'NETWORK_HUD' }).memory);
          }}
          onToggleControlCenter={() => {
            cancelAppPicker();
            setUiShellMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'TOGGLE_PANEL', panel: 'CONTROL_CENTER' }).memory);
          }}
          onDismissOuterMenus={() => {
            setUiShellMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'CLOSE_PANEL' }).memory);
            cancelAppPicker();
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
          </div> : null}
        </div>
    </div>
  );
}
