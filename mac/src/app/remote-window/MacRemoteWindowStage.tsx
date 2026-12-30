import { MAC_STAGE_FOCUS_CLAIM_RULES, MAC_TARGET_ACTIVE_STATUS_RULES } from './MacRemoteWindowStage.tables.generated';
// @policy-pep
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useWorkspaceUiShellMemory } from './useWorkspaceUiShellMemory';
import {
  formatDirectDaemonHttpOrigin,
  applyWorkspaceUiShellEvent,
  buildRemoteWindowPreviewSlots,
  createDefaultRemoteAppLaunchShortcuts,
  createStorageSchemaTable,
  createTypedSignalChannel,
  decideAtlasFrameCommitGate,
  decomposeAtlasBandwidthStrategy,
  extractCanonicalAppName,
  formatSupportedGroupMembers,
  HOST_MAX_ATLAS_SLOTS,
  isDesktopDisplayTarget,
  isAndroidRemoteTarget,
  resolveAndroidStageAspectRatio,
  listMovableHostApps,
  orderSupportedGroupsForPrompt,
  resolveDisplayAppMoverMode,
  isRemoteWindowBrowserTarget,
  isRemoteWindowCdpBrowserTarget,
  NETWORK_ROUTE_CONSTANTS,
  normalizeAtlasPolicyOverride,
  normalizeRemoteAppLaunchShortcuts,
  normalizeSyncedRemoteWindowShortcuts,
  projectTopRemoteAppLaunchShortcuts,
  readAtlasBandwidthStrategy,
  readRemoteWindowKeyboardMode,
  readSavedVirtualDisplayDimensions,
  readSelectedStageFontTier,
  readStageFontTierConfig,
  recordRemoteAppLaunchUse,
  resolveHostStreamControlDescriptor,
  resolveUiSurfaceLayout,
  readRemoteAppLaunchShortcuts,
  writeRemoteAppLaunchShortcuts,
  REMOTE_WINDOW_STAGE_FONT_TIERS,
  removeRemoteAppLaunchShortcut,
  resolveAtlasBandwidthStrategySpec,
  resolveRemoteTiledViewerCropRect,
  upsertRemoteAppLaunchShortcut,
  validateVirtualDisplayDimensions,
  VIRTUAL_DISPLAY_RESOLUTION_PRESETS,
  VIRTUAL_DISPLAY_SIZE_BOUNDS,
  writeAtlasBandwidthStrategy,
  writeAtlasPrimarySecondaryScaling,
  writeAutoRemoteAudioEnabled,
  writeAutoVirtualMicEnabled,
  writeRemoteWindowKeyboardMode,
  writeSavedVirtualDisplayDimensions,
  writeSelectedStageFontTier,
  writeStageFontTierConfig,
  type AtlasBandwidthStrategy,
  type BridgeSettings,
  type EditableHost,
  type HostStreamControlDescriptor,
  type HostStreamControlField,
  type HostVirtualDisplayPreset,
  type RemoteAppLaunchShortcut,
  type RemoteWindowActiveEncoderGroup,
  type RemoteWindowDisplayMode,
  type RemoteWindowKeyboardMode,
  type RemoteWindowQualityPreset,
  type RemoteWindowResolutionMode,
  type RemoteWindowStageFontTierConfig,
  type RemoteWindowStageFontTierId,
  type RemoteWindowStreamTargetManifest,
  type SyncedRemoteWindowShortcutItem,
  type VirtualDisplayResolutionPreset,
} from '@zterm/shared';
import { decideMacExactStrictNull, decideWorkspaceExact, decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';
import {
  MacRemoteWindowClient,
  resolveAppFullscreenKey,
  type MacRemoteWindowCodecOption,
  type MacRemoteWindowFpsOption,
  type MacRemoteWindowRoutePolicy,
  type MacRemoteWindowSessionSnapshot,
  type MacRemoteWindowTransportPort,
} from './MacRemoteWindowClient';
import {
  resolveMacPanelGroupMembershipAction,
  resolveMacTopRightStreamConfigSpec,
} from '../operators/mac-pane-header-policy';
import {
  MacFloatingQuickBar,
} from './MacFloatingQuickBar';
import { dispatchMacQuickBarTextSequence } from './mac-quickbar-text-dispatch';
import {
  applyRemoteMacShortcutCatalog,
  MAC_SHORTCUT_DEVICE_ID,
} from './mac-shortcut-catalog-store';
import {
  MacAndroidHostStageOverlay,
  applyMacAndroidPrivacyState,
  applyMacAndroidUnlockMessage,
  buildMacAndroidStageFrameStyle,
  dispatchMacAndroidAction,
  handleMacAndroidStageWheel,
  resolveMacAndroidPrivacySupported,
  type MacAndroidUnlockStatus,
} from './MacAndroidHostQuickBar';
import {
  buildSizedVirtualDisplayTarget,
  isVirtualDisplayTarget,
} from '../../operators/mac-virtual-display-policy';
import { FileTransferSheet } from '../../components/FileTransferSheet';
import { MacRemoteRightUtilityRail } from './MacRemoteRightUtilityRail';
import type { MacRemoteStreamAppDescriptor } from '../workbench';
import {
  DEFAULT_MAC_STAGE_FOUR_CORNER_POLICY,
  MAC_STAGE_FOUR_CORNER_CAPSULE_CHIPS,
  MAC_STAGE_INPUT_CORNER_TAB_CHIPS,
  MAC_STAGE_INPUT_CORNER_TAB_TABLE,
  type MacStageCornerId,
  type MacStageInputCornerTab,
} from '../../operators/mac-ui-hierarchy-chips';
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
  computeRightRailPopoverFrame,
  resolveDedicatedStreamAutoStart,
  uploadFileRevealChunks,
  uploadFileToRemoteDownloads,
  writeMacClipboardItemToLocal,
} from './mac-remote-window-stage-helpers';
import { PanelDropOverlay } from '../../components/PanelDropOverlay';
import { usePanelDropAndPaste } from './usePanelDropAndPaste';
import {
  clampTargetCornerMenuPosition,
  DEFAULT_MAC_STAGE_MENU_ANCHOR_POLICY,
  DEFAULT_MAC_STAGE_VIEWPORT_POLICY,
  MAC_STAGE_INTERCEPTED_KEY_CHIPS,
  MAC_STAGE_INTERCEPTED_KEY_TABLE,
  MAC_STAGE_MENU_ANCHOR_CHIPS,
  MAC_STAGE_VIEWPORT_GEOMETRY_CHIPS,
  resolveMacStageRecoveryBanner, resolveMacStageSlotCrop,
} from '../../operators/mac-remote-window-stage-chips';
import { useMacRemoteClipboardSync } from './useMacRemoteClipboardSync';
import { useMacRemoteAudio } from './useMacRemoteAudio';
import { useMacRemoteWindowTelemetry } from './useMacRemoteWindowTelemetry';
import { useMacRemoteWindowInputHandlers } from './useMacRemoteWindowInputHandlers';
import { MacRemoteWindowNetStatsCard } from './MacRemoteWindowNetStatsCard';
import { MacRemoteWindowControlCenter, MacStreamPlaybackControls } from './MacRemoteWindowControlCenter';
import { macDiagnosticsStore } from './MacNetworkDiagnostics';
import type { PanelScreenshotStream } from '../MacPanelScreenshot';
import { intersectScreenshotRects, resolvePanelScreenshotAppRegions } from './panel-screenshot-app-regions';
import { isYuvZeroGreenRgbaSample } from './video-first-frame-guard';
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

export type MacStageActiveElementKind = 'self-ime' | 'other-remote-ime' | 'local-editable' | 'other';

export function classifyMacStageActiveElement(
  el: Element | null,
  selfIme: HTMLTextAreaElement | null,
): MacStageActiveElementKind {
if ((!(el instanceof HTMLElement))) return 'other' as MacStageActiveElementKind;
if ((selfIme && el === selfIme)) return 'self-ime' as MacStageActiveElementKind;
if ((el.dataset?.remoteImeInput === 'true')) return 'other-remote-ime' as MacStageActiveElementKind;
{
  const tag = el.tagName;
  return (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable) ? ('local-editable' as MacStageActiveElementKind) : ('other' as MacStageActiveElementKind);
}
}


export function decideMacStageFocusClaim(
  isActiveStage: boolean,
  activeElementKind: MacStageActiveElementKind,
) {
  return decideWorkspaceOrdered(MAC_STAGE_FOCUS_CLAIM_RULES, {
    isActiveStage,
    activeElementKind,
  });
}

const activeShortcutClaimScopes = new Set<string>();

export interface MacPanelTargetMenuNetStatsSummary {
  routeLabel: string;
  rttMs: number | null;
  fps: number | null;
  bitrateKbps: number | null;
  resolutionLabel: string | null;
  codec: string | null;
  statusLabel: string | null;
}

export interface MacPanelTargetMenuState {
  activeTarget: RemoteWindowStreamTargetManifest | null;
  displays: RemoteWindowStreamTargetManifest[];
  appTargets: RemoteWindowStreamTargetManifest[];
  activeGroups: RemoteWindowActiveEncoderGroup[];
  qualityPreset?: RemoteWindowQualityPreset;
  onChangeQualityPreset?: (preset: RemoteWindowQualityPreset) => void;
  resolutionMode?: RemoteWindowResolutionMode;
  onChangeResolutionMode?: (mode: RemoteWindowResolutionMode) => void;
  stageFontTier?: RemoteWindowStageFontTierId;
  stageFontTiers?: RemoteWindowStageFontTierConfig;
  onChangeStageFontScale?: (
    tier: RemoteWindowStageFontTierId,
    tiers: RemoteWindowStageFontTierConfig,
  ) => void;
  onStageRelayout?: () => void;
  activeVirtualDisplayDims?: { width: number; height: number } | null;
  routePolicy?: MacRemoteWindowRoutePolicy;
  onChangeRoutePolicy?: (policy: MacRemoteWindowRoutePolicy) => void;
  streamPhase?: MacRemoteWindowSessionSnapshot['phase'];
  streamError?: string | null;
  netStatsSummary?: MacPanelTargetMenuNetStatsSummary | null;
  hostControlStatus?: 'host-authoritative' | 'awaiting-host' | 'unsupported';
  hostStreamControls?: readonly HostStreamControlField[];
  hostGroupControls?: readonly HostStreamControlField[];
  readHostControlValue?: (field: HostStreamControlField) => string;
  applyHostControlField?: (field: HostStreamControlField, value: string) => void;
  onReconnectStream?: () => void;
  onStopStream?: () => void;
  onStartStream?: () => void;
  globalNetworkPriority?: 'lan' | 'wan' | null;
  onGlobalNetworkPriorityChange?: (priority: 'lan' | 'wan') => void;
  atlasBandwidthStrategy?: AtlasBandwidthStrategy;
  onChangeAtlasBandwidthStrategy?: (strategy: AtlasBandwidthStrategy) => void;
  isCombinedGroup?: boolean;
  hasVirtualDisplaySupport?: boolean;
  virtualDisplayPresets?: readonly (VirtualDisplayResolutionPreset | HostVirtualDisplayPreset)[];
  launchVirtualDisplay?: (width: number, height: number, adaptTargetId?: string, launchInFloating?: boolean) => void;
  editCurrentGroup?: () => void;
  canDetachStandalone?: boolean;
  onDetachStandalone?: () => void;
  canRejoinCombinedGroup?: boolean;
  onRejoinCombinedGroup?: () => void;
  selectDisplay: (display: RemoteWindowStreamTargetManifest) => void;
  selectAppTarget: (target: RemoteWindowStreamTargetManifest, merge?: boolean) => void;
  joinGroup: (group: RemoteWindowActiveEncoderGroup, focusTargetId?: string) => void;
  editGroup: (group: RemoteWindowActiveEncoderGroup) => void;
  startStandaloneApp: (target: RemoteWindowStreamTargetManifest) => void;
  refreshTargets: () => void;
}


export function resolveTargetActiveGroupStatus(
  targetId: string,
  activeGroups: readonly RemoteWindowActiveEncoderGroup[],
): {
  kind: 'app-group' | 'standalone-app' | 'display' | 'idle';
  label: string;
  group: RemoteWindowActiveEncoderGroup | null;
} {
  const matched = activeGroups.find((g) => g.members.some((m) => m.targetId === targetId)) ?? null;
  const rule = decideMacExactStrictNull(MAC_TARGET_ACTIVE_STATUS_RULES, {
    groupKind: matched?.kind ?? null,
  });
  return { kind: rule.statusKind, label: rule.label, group: matched };
}

function toMacRemoteStreamAppDescriptor(
  target: RemoteWindowStreamTargetManifest,
): MacRemoteStreamAppDescriptor {
  const appName = extractCanonicalAppName(
    target.videoTarget.ownerName || target.videoTarget.title,
    target.videoTarget.appBundleId,
  ) || undefined;
  const appBundleId = target.videoTarget.appBundleId?.trim() || undefined;
  return {
    targetId: target.streamTargetId,
    ...(appName ? { appName } : {}),
    ...(appBundleId ? { appBundleId } : {}),
    ...(target.videoTarget.title ? { title: target.videoTarget.title } : {}),
  };
}

import {
  resolveMacStageEffectiveSourceKind,
  resolveMacStreamSourceBehavior,
  resolveMacTargetSourceKind,
  type MacRemoteStreamSourceKind,
} from '../../operators/mac-source-policy';

function buildRemoteTargetChangeInfo(
  activeTarget: RemoteWindowStreamTargetManifest,
  selectedTargets: readonly RemoteWindowStreamTargetManifest[],
  isolation?: 'merged' | 'standalone',
  currentSourceKind?: MacRemoteStreamSourceKind,
) {
  const primary = toMacRemoteStreamAppDescriptor(activeTarget);
  const selected = selectedTargets.length > 0 ? selectedTargets : [activeTarget];
  const isDisplay = isDesktopDisplayTarget(activeTarget);
  const isBrowser = !isDisplay && isRemoteWindowBrowserTarget(activeTarget) && selected.length <= 1;
  const sourceKind = resolveMacTargetSourceKind({
    isDisplay,
    currentGroupMerged: currentSourceKind === 'group' && isolation === 'merged',
    isBrowser,
    multiOrMerged: selected.length >= 2 || isolation === 'merged',
    isStandalone: isolation === 'standalone',
  });
  const resolvedIsolation: 'merged' | 'standalone' = sourceKind === 'group' ? 'merged' : 'standalone';
  return {
    targetId: activeTarget.streamTargetId,
    ...(primary.appName ? { appName: primary.appName } : {}),
    ...(primary.appBundleId ? { appBundleId: primary.appBundleId } : {}),
    sourceKind,
    mode: sourceKind === 'fullscreen' ? ('desktop' as const) : null,
    isolation: resolvedIsolation,
    selectedTargetIds: sourceKind === 'group' ? selected.map((t) => t.streamTargetId) : [],
    selectedApps: sourceKind === 'group' ? selected.map(toMacRemoteStreamAppDescriptor) : [],
  };
}

export interface MacQuickDropRequest {
  readonly files: readonly File[];
  readonly targetTitle: string;
  readonly hostId?: string;
  readonly executePanelAction: (action: 'open-remote' | 'paste-path-remote') => Promise<void>;
}

export interface MacPanelDeliveryHandler {
  readonly targetTitle: string;
  readonly canDeliverImage?: boolean;
  readonly deliverText: (text: string) => void;
  readonly deliverImage: (pngBase64: string) => void;
  readonly deliverFile: (item: { itemId: string; fileName?: string; mimeType?: string; bytesBase64?: string }) => Promise<void> | void;
}

export interface MacPreStreamFloatingLaunchRequest {
  target: RemoteWindowStreamTargetManifest;
  selectedTargets?: readonly RemoteWindowStreamTargetManifest[];
  title: string;
  contentWidth: number;
  contentHeight: number;
  aspectRatio: number;
  sourceKind: MacRemoteStreamSourceKind;
}

interface MacRemoteWindowStageProps {
  open: boolean;
  active?: boolean;
  embedded?: boolean;
  isFloatingWindow?: boolean;
  persistKey?: string;
  preferSharedGroupRestore?: boolean;
  streamSourceKind?: MacRemoteStreamSourceKind;
  sourcePersistKey?: string;
  slotCrop?: MacRemoteTiledSlotProp;
  dedicatedStreamMode?: 'desktop' | 'multi-app' | 'fullscreen-app';
  dedicatedTargetId?: string;
  preferredAppName?: string;
  preferredAppBundleId?: string;
  preferredSelectedTargetIds?: readonly string[];
  preferredSelectedApps?: readonly MacRemoteStreamAppDescriptor[];
  thumbHostKey?: string;
  hostEndpoint?: (Pick<EditableHost, 'bridgeHost' | 'bridgePort'> & { authToken?: string; hostCapabilities?: readonly string[]; hostPlatform?: string; streamControl?: HostStreamControlDescriptor }) | null;
  preferBrowserTarget?: boolean;
  transport: MacRemoteWindowTransportPort | null;
  onReconnectTransport?: () => void;
  bridgeSettings?: BridgeSettings;
  onActiveTargetChange?: (target: RemoteWindowStreamTargetManifest | null) => void;
  onRemoteStreamTargetChange?: (info: {
    targetId: string;
    appName?: string;
    appBundleId?: string;
    sourceKind?: MacRemoteStreamSourceKind;
    mode?: 'desktop' | 'multi-app' | 'fullscreen-app' | null;
    isolation?: 'merged' | 'standalone';
    selectedTargetIds?: string[];
    selectedApps?: MacRemoteStreamAppDescriptor[];
  }) => void;
  onTiledSlotsChange?: (slots: MacRemoteTiledSlotProp[]) => void;
  onToggleSplitDirection?: () => void;
  onOpenDedicatedStreamTab?: (
    mode: 'desktop' | 'fullscreen-app',
    appTarget?: { targetId: string; title: string },
  ) => void;
  onOpenStandaloneAppPanels?: (apps: ReadonlyArray<{ targetId: string; title: string; appName?: string; appBundleId?: string }>) => void;
  onDetachPanelStandaloneApp?: (target: RemoteWindowStreamTargetManifest) => void;
  onRejoinPanelCombinedGroup?: (target: RemoteWindowStreamTargetManifest) => void;
  onAssignPanelAppTarget?: (slot: MacRemoteTiledSlotProp) => void;
  onStreamSnapshot?: (info: PanelScreenshotStream) => void;
  onContentAspectRatioChange?: (dims: {
    width: number;
    height: number;
    source: 'video' | 'slot' | 'target';
    isSmallAppTarget?: boolean;
    appScaleMode?: 'actual' | 'fit';
  }) => void;
  onPanelTargetMenuStateChange?: (state: MacPanelTargetMenuState | null) => void;
  onOpenFiles?: () => void;
  onOpenTransferHub?: () => void;
  globalNetworkPriority?: { primaryNetwork: 'lan' | 'wan'; updatedAtMs: number } | null;
  onGlobalNetworkPriorityChange?: (primaryNetwork: 'lan' | 'wan', updatedAtMs: number) => void;
  onRegisterDeliveryHandler?: (handler: MacPanelDeliveryHandler | null) => void;
  onRequestExternalDrop?: (req: MacQuickDropRequest) => void;
  onNonRenderedContextMenu?: (anchor: { left: number; top: number }) => void;
  onSwitchHost?: () => void;
  onSplitPane?: (direction: 'up' | 'down' | 'left' | 'right') => void;
  onLaunchTargetInFloatingWindow?: (request: MacPreStreamFloatingLaunchRequest) => void;
  onClose: () => void;
}
const embeddedStreamCache = new Map<string, {
  client: MacRemoteWindowClient;
  mic: MacVirtualMicController;
  transport: MacRemoteWindowTransportPort;
}>();
const embeddedStreamCacheSignal = createTypedSignalChannel<string>();
export function releaseMacRemoteStreamScope(scope: string): void {
  const stream = embeddedStreamCache.get(scope);
  embeddedStreamCache.delete(scope);
  embeddedStreamCacheSignal.publish(scope);
  stream?.client.dispose();
  stream?.mic.dispose();
  releaseSharedAppStreamModeState(scope);
}
export const MAC_REMOTE_WINDOW_STAGE_STORAGE_TABLE = createStorageSchemaTable({
  appScaleMode: {
    kind: 'enum',
    key: 'zterm:mac-rw-app-scale:v3',
    fallback: 'actual' as 'actual' | 'fit',
    allowed: ['actual', 'fit'] as const,
  },
  virtualAppLaunchSurface: {
    kind: 'enum',
    key: 'zterm:mac-rw-launch-surface:v1',
    fallback: 'tab' as 'tab' | 'floating',
    allowed: ['tab', 'floating'] as const,
  },
});

const MAC_STOP_STATUS_TEXT_TABLE: Readonly<Partial<Record<MacRemoteWindowSessionSnapshot['phase'], string>>> = {
  stopping: '正在停止串流并释放远端资源…',
  'cleanup-pending': '远端尚未确认释放串流资源。',
  stopped: '串流已停止',
};

function deduplicateDesktopDisplayTargets(
  targets: readonly RemoteWindowStreamTargetManifest[],
): RemoteWindowStreamTargetManifest[] {
  const seenDisplayKeys = new Set<string>();
  return targets.filter((display) => (!isDesktopDisplayTarget(display)) ? (false) : (isVirtualDisplayTarget(display)) ? (false) : (() => {
const key = display.videoTarget.windowId || display.streamTargetId;
if ((seenDisplayKeys.has(key))) return false;
seenDisplayKeys.add(key);
return true;
})());
}

export function MacRemoteWindowStage({ open, active = true, embedded = false, isFloatingWindow = false, persistKey, preferSharedGroupRestore = false, streamSourceKind, sourcePersistKey, slotCrop, dedicatedStreamMode, dedicatedTargetId, preferredAppName, preferredAppBundleId, preferredSelectedTargetIds, preferredSelectedApps, thumbHostKey, hostEndpoint, preferBrowserTarget = false, transport, onReconnectTransport, bridgeSettings, onActiveTargetChange, onRemoteStreamTargetChange, onTiledSlotsChange, onToggleSplitDirection, onOpenDedicatedStreamTab, onOpenStandaloneAppPanels, onDetachPanelStandaloneApp, onRejoinPanelCombinedGroup, onAssignPanelAppTarget, onStreamSnapshot, onContentAspectRatioChange, onPanelTargetMenuStateChange, onOpenFiles, onOpenTransferHub, globalNetworkPriority, onGlobalNetworkPriorityChange, onRegisterDeliveryHandler, onRequestExternalDrop, onNonRenderedContextMenu, onSwitchHost, onSplitPane, onLaunchTargetInFloatingWindow, onClose }: MacRemoteWindowStageProps) {
const stageLayout = resolveUiSurfaceLayout({
  platform: 'mac',
  surface: 'remote-stream',
  presentation: isFloatingWindow ? 'floating' : 'normal',
});
const effectiveSourceKind: MacRemoteStreamSourceKind = resolveMacStageEffectiveSourceKind({
  explicitSourceKind: streamSourceKind,
  preferBrowserTarget,
  dedicatedStreamMode,
  preferSharedGroupRestore,
  hasSourcePersistKey: Boolean(sourcePersistKey),
});
const hostEndpointRef = useRef(hostEndpoint);
hostEndpointRef.current = hostEndpoint;
const onPanelTargetMenuStateChangeRef = useRef(onPanelTargetMenuStateChange);
onPanelTargetMenuStateChangeRef.current = onPanelTargetMenuStateChange;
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
const streamConfigBtnRef = useRef<HTMLButtonElement | null>(null);
const inputCornerBtnRef = useRef<HTMLButtonElement | null>(null);
const displayMoverBtnRef = useRef<HTMLButtonElement | null>(null);
const [screenMode, setScreenMode] = useState<'normal' | 'fullscreen' | 'immersive'>('normal');
const [autoVirtualMic, setAutoVirtualMic] = useState<boolean>(false);
const [syncedShortcuts, setSyncedShortcuts] = useState<SyncedRemoteWindowShortcutItem[] | undefined>(undefined);
const pendingQuickBarEnterCleanupsRef = useRef<Set<() => void>>(new Set());
useEffect(() => () => {
  for (const cleanup of pendingQuickBarEnterCleanupsRef.current) cleanup();
  pendingQuickBarEnterCleanupsRef.current.clear();
}, []);
useEffect(() => {
    const unsubShortcuts = transport?.onServerMessage?.((msg) => {
      const typed = msg as {
        type?: string;
        payload?: { items?: unknown; updatedAt?: unknown; ok?: boolean; fullscreen?: boolean; error?: string };
      };
            if ((typed.type === 'remote-window-shortcuts-state')) {
      const normalized = normalizeSyncedRemoteWindowShortcuts(typed.payload?.items);
      const updatedAt = typeof typed.payload?.updatedAt === 'number' && Number.isFinite(typed.payload.updatedAt)
        ? typed.payload.updatedAt
        : 0;
      if (normalized.length > 0 || updatedAt > 0) {
        const applied = applyRemoteMacShortcutCatalog({
          items: normalized,
          updatedAt,
        });
        setSyncedShortcuts(applied.items);
      }
      } else if ((typed.type === 'remote-window-move-app-to-display-result')) {
      const pending = displayMoverPendingRef.current;
      displayMoverPendingRef.current = null;
            if ((typed.payload?.ok)) {
      const full = typed.payload.fullscreen ?? pending?.fullscreen ?? false;
      const label = pending?.appName || 'App';
      setDisplayMoverFeedback(full ? `已移入并全屏：${label}` : `已移到此屏：${label}`);
      } else setDisplayMoverFeedback(typed.payload?.error?.trim() || '移入失败');
      }
    });
        if ((open && transport)) transport.sendRawJson({
      type: 'remote-window-shortcuts-get-request',
      payload: { requestId: `mac-shortcuts-get-${Date.now()}` },
    });
    return () => {
      unsubShortcuts?.();
    };
  }, [open, transport]);
const [stageFocused, setStageFocused] = useState(false);
const [macLaunchAppName, setMacLaunchAppName] = useState('');
const [macLaunchShortcutKey, setMacLaunchShortcutKey] = useState('');
const [macShowAllLaunchShortcuts, setMacShowAllLaunchShortcuts] = useState(false);
const [macAppLaunchShortcuts, setMacAppLaunchShortcuts] = useState<RemoteAppLaunchShortcut[]>(() =>
    readRemoteAppLaunchShortcuts());
const persistMacAppLaunchShortcuts = (next: RemoteAppLaunchShortcut[]) => {
    setMacAppLaunchShortcuts(next);
    writeRemoteAppLaunchShortcuts(next);
  };
const triggerMacLaunchApp = (appName: string) => {
const trimmed = appName.trim();
if ((!trimmed)) return undefined;
persistMacAppLaunchShortcuts(recordRemoteAppLaunchUse(macAppLaunchShortcuts, trimmed));
clientRef.current?.launchRemoteApp({ kind: 'app', appName: trimmed });
};
const { top: macTopLaunchShortcuts, rest: macRestLaunchShortcuts } = projectTopRemoteAppLaunchShortcuts(
    macAppLaunchShortcuts,
    3,
  );
const macVisibleLaunchShortcuts = macShowAllLaunchShortcuts
    ? [...macTopLaunchShortcuts, ...macRestLaunchShortcuts]
    : macTopLaunchShortcuts;
const surfaceRef = useRef<HTMLDivElement | null>(null);
const croppedBoxRef = useRef<HTMLDivElement | null>(null);
const [displayMode, setDisplayMode] = useState<RemoteWindowDisplayMode>('fit');
const [appScaleMode, setAppScaleMode] = useState<'actual' | 'fit'>(() =>
    MAC_REMOTE_WINDOW_STAGE_STORAGE_TABLE.appScaleMode.read(),
  );
const [virtualAppLaunchSurface, setVirtualAppLaunchSurface] = useState<'tab' | 'floating'>(() =>
    MAC_REMOTE_WINDOW_STAGE_STORAGE_TABLE.virtualAppLaunchSurface.read(),
  );
const setLaunchSurface = useCallback((next: 'tab' | 'floating') => {
    setVirtualAppLaunchSurface(next);
    MAC_REMOTE_WINDOW_STAGE_STORAGE_TABLE.virtualAppLaunchSurface.write(next);
  }, []);
const localViewScope = useId();
const adjustKey = sourcePersistKey || persistKey || localViewScope;
const [appModeState, setAppModeState] = useState<MacAppStreamModeState>(() => getSharedAppStreamModeState(adjustKey));
useEffect(() => {
    const unsubscribe = subscribeSharedAppStreamModeState(adjustKey, setAppModeState);
    return () => {
      unsubscribe();
      if ((adjustKey === localViewScope)) { releaseSharedAppStreamModeState(adjustKey); }
    };
  }, [adjustKey, localViewScope]);
const appsMenuOpen = appModeState.mode === 'AppPickerOpen';
const isLayoutPreview = appModeState.mode === 'LayoutPreview';
const isPanelAdjust = appModeState.mode === 'PanelAdjust';
const inputLockedByMode = isRemoteInputLockedForMode(appModeState.mode);
const [surfaceBounds, setSurfaceBounds] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
const [videoDims, setVideoDims] = useState<{ width: number; height: number } | null>(null);
const [awaitingFirstValidFrame, setAwaitingFirstValidFrame] = useState(false);
const [uiShellMemory, setUiShellMemory] = useWorkspaceUiShellMemory();
const controlCenterOpen = uiShellMemory.activePanel === 'CONTROL_CENTER';
const netStatsOpen = uiShellMemory.activePanel === 'NETWORK_HUD';
const [fileTransferOpen, setFileTransferOpen] = useState(false);
const [activeCornerMenu, setActiveCornerMenu] = useState<MacStageCornerId | null>(null);
const [inputCornerTab, setInputCornerTab] = useState<MacStageInputCornerTab>('keys');
const [displayMoverOpen, setDisplayMoverOpen] = useState(false);
const anyLocalOverlayOpen = Boolean(
    appsMenuOpen
    || controlCenterOpen
    || netStatsOpen
    || fileTransferOpen
    || activeCornerMenu
    || displayMoverOpen,
  );
const [mergeAppsStream, setMergeAppsStream] = useState<boolean>(true);
const [pickerCardSelectedIds, setPickerCardSelectedIds] = useState<string[]>([]);
const [localNonImeEditableFocused, setLocalNonImeEditableFocused] = useState(false);
useEffect(() => {
    const syncLocalEditable = () => {
      const kind = classifyMacStageActiveElement(document.activeElement, imeInputRef.current);
      setLocalNonImeEditableFocused(decideMacStageFocusClaim(active, kind).localEditableFocused);
    };
    syncLocalEditable();
    window.addEventListener('focusin', syncLocalEditable, true);
    window.addEventListener('focusout', syncLocalEditable, true);
    return () => {
      window.removeEventListener('focusin', syncLocalEditable, true);
      window.removeEventListener('focusout', syncLocalEditable, true);
    };
  }, [active]);
const [displayMoverFeedback, setDisplayMoverFeedback] = useState('');
const displayMoverPendingRef = useRef<{ appName: string; fullscreen: boolean } | null>(null);
useEffect(() => (!displayMoverFeedback) ? (undefined) : (() => {
const timer = window.setTimeout(() => {
      displayMoverPendingRef.current = null;
      setDisplayMoverFeedback('');
    }, displayMoverPendingRef.current ? 5000 : 2500);
return () => window.clearTimeout(timer);
})(), [displayMoverFeedback]);
const [railAnchorRect, setRailAnchorRect] = useState<{ top: number; bottom: number; left: number } | null>(null);
const [keyboardMode, setKeyboardMode] = useState<RemoteWindowKeyboardMode>(() =>
    readRemoteWindowKeyboardMode(),
  );
const keyboardModeRef = useRef(keyboardMode);
keyboardModeRef.current = keyboardMode;
const handleToggleKeyboardMode = () => {
    setKeyboardMode((prev) => {
      const next: RemoteWindowKeyboardMode = prev === 'hardware' ? 'auto' : 'hardware';
      writeRemoteWindowKeyboardMode(next);
      return next;
    });
  };
const [autoResizeWindow, setAutoResizeWindow] = useState<boolean>(true);
const lastAutoDesktopUaStreamIdRef = useRef<string>('');
const autoPickedBrowserRef = useRef<boolean>(false);
const hasEverStreamedRef = useRef<boolean>(false);
const [recoveryOverlayReady, setRecoveryOverlayReady] = useState<boolean>(false);
const [fullscreenError, setFullscreenError] = useState('');
const [unlockPassword, setUnlockPassword] = useState('');
const [unlockRemember, setUnlockRemember] = useState(true);
const [stageFontTier, setStageFontTier] = useState<RemoteWindowStageFontTierId>(() => {
    try {
      return readSelectedStageFontTier();
    } catch {
      return 'small';
    }
  });
const [stageFontTiers, setStageFontTiers] = useState<RemoteWindowStageFontTierConfig>(() => readStageFontTierConfig());
const [atlasStrategyState, setAtlasStrategyState] = useState<AtlasBandwidthStrategy>(() => {
    try {
      return readAtlasBandwidthStrategy();
    } catch {
      return 'uniform-native';
    }
  });
const [atlasPolicyOverrideState, setAtlasPolicyOverrideState] = useState<import('@zterm/shared').AtlasPolicyOverride>('auto');
const [virtualAdaptAppId, setVirtualAdaptAppId] = useState('');
const [virtualWidth, setVirtualWidth] = useState(() =>
    String(readSavedVirtualDisplayDimensions()?.width ?? VIRTUAL_DISPLAY_SIZE_BOUNDS.defaultWidth),
  );
const [virtualHeight, setVirtualHeight] = useState(() =>
    String(readSavedVirtualDisplayDimensions()?.height ?? VIRTUAL_DISPLAY_SIZE_BOUNDS.defaultHeight),
  );
const [virtualSizeError, setVirtualSizeError] = useState<string | null>(null);
const onActiveTargetChangeRef = useRef(onActiveTargetChange);
onActiveTargetChangeRef.current = onActiveTargetChange;
const onRemoteStreamTargetChangeRef = useRef(onRemoteStreamTargetChange);
onRemoteStreamTargetChangeRef.current = onRemoteStreamTargetChange;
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
    activeGroups: [],
    activeTarget: null,
    selectedTargets: [],
    tiledLayout: null,
    atlasBounds: null,
    atlasLayoutRev: 0,
    atlasExpanding: false,
    fullscreenAppNames: [],
    streamId: null,
    mediaStream: null,
    audioTrack: null,
    qualityPreset: 'balanced',
    resolutionMode: 'native',
    maxFrameRateFps: 60,
    maxBitrateBps: null,
    keyframeIntervalSec: null,
    preferredCodec: null,
    cursorMode: 'local-only',
    gameMode: false,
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
    hostUnlock: null,
    encoderConflict: null,
  });
const remoteCopyUnresolvedSigRef = useRef<string | null>(null);
const snapshotStreamIdRef = useRef<string | null>(null);
snapshotStreamIdRef.current = snapshot.streamId;
const snapshotActiveTargetRef = useRef<RemoteWindowStreamTargetManifest | null>(null);
snapshotActiveTargetRef.current = snapshot.activeTarget;
const sendImeTextRef = useRef<(text: string) => void>(() => {});
const recordImeVerificationEchoRef = useRef<(text: string) => void>(() => {});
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
    onClipboardSignatureUpdated: (sig, source) => {
            if ((source === 'remote' || (remoteCopyUnresolvedSigRef.current && sig !== remoteCopyUnresolvedSigRef.current))) remoteCopyUnresolvedSigRef.current = null;
    },
  });
const flashClipboardFeedback = (msg: string, ms = 2500) => {
    setClipboardFeedback(msg);
    window.setTimeout(() => setClipboardFeedback(''), ms);
  };
const remoteAudioElRef = useRef<HTMLAudioElement | null>(null);
const {
    autoRemoteAudio,
    setAutoRemoteAudio,
    remoteAudioActive,
    setRemoteAudioActive,
  } = useMacRemoteAudio({
    open,
    streaming: snapshot.phase === 'streaming',
    transport,
    audioTrack: snapshot.audioTrack ?? null,
    audioElRef: remoteAudioElRef,
    autoVirtualMic,
    micSnapshot,
    micRef,
  });
const [hostPrivacyScreen, setHostPrivacyScreen] = useState<boolean>(true);
const [hostMuteLocalAudio, setHostMuteLocalAudio] = useState<boolean>(true);
const [androidPrivacySupportedOverride, setAndroidPrivacySupportedOverride] = useState<boolean | null>(null);
const [androidPrivacyActive, setAndroidPrivacyActive] = useState<boolean>(false);
const [androidUnlockOpen, setAndroidUnlockOpen] = useState<boolean>(false);
const [androidPrivacyMode, setAndroidPrivacyMode] = useState<'power-off' | 'dim' | 'none'>('none');
const [androidUnlockStatus, setAndroidUnlockStatus] = useState<MacAndroidUnlockStatus | null>(null);
useEffect(() => {
    setAndroidPrivacySupportedOverride(null);
    setAndroidPrivacyActive(false);
    setAndroidPrivacyMode('none');
    setAndroidUnlockOpen(false);
    setAndroidUnlockStatus(null);
  }, [snapshot.activeTarget?.streamTargetId]);
useEffect(() => {
    const cs = snapshot.hostStreamControl?.currentState ?? hostEndpoint?.streamControl?.currentState;
        if ((cs && typeof cs.privacyScreen === 'boolean')) setHostPrivacyScreen(cs.privacyScreen);
        if ((cs && typeof cs.muteLocalAudio === 'boolean')) setHostMuteLocalAudio(cs.muteLocalAudio);
  }, [snapshot.hostStreamControl?.currentState, hostEndpoint?.streamControl?.currentState]);
useEffect(() => (!transport?.onServerMessage) ? (undefined) : (transport.onServerMessage((msg) => {
const typed = msg as {
  type?: string;
  payload?: { privacyScreen?: boolean; muteLocalAudio?: boolean; supported?: boolean; active?: boolean; mode?: 'power-off' | 'dim' | 'none' };
};
applyMacAndroidUnlockMessage(typed as { type?: string; payload?: Record<string, unknown> }, setAndroidUnlockStatus);
if ((typed.type !== 'remote-window-host-privacy-state' || !typed.payload)) return undefined;
if ((typeof typed.payload.privacyScreen === 'boolean')) setHostPrivacyScreen(typed.payload.privacyScreen);
if ((typeof typed.payload.muteLocalAudio === 'boolean')) setHostMuteLocalAudio(typed.payload.muteLocalAudio);
applyMacAndroidPrivacyState(typed.payload, {
  setSupported: setAndroidPrivacySupportedOverride,
  setActive: setAndroidPrivacyActive,
  setMode: setAndroidPrivacyMode,
});
})), [transport]);
useEffect(() => (snapshot.phase === 'streaming') ? (() => {
      hasEverStreamedRef.current = true;
      setRecoveryOverlayReady(false);
      return undefined;
    })() : (!hasEverStreamedRef.current) ? (() => {
      setRecoveryOverlayReady(true);
      return undefined;
    })() : (() => {
setRecoveryOverlayReady(false);
const timer = window.setTimeout(() => {
      setRecoveryOverlayReady(true);
    }, NETWORK_ROUTE_CONSTANTS.RECOVERY_OVERLAY_DELAY_MS);
return () => window.clearTimeout(timer);
})(), [snapshot.phase]);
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
      logInputDiag?: (entry: { src: string; phase?: string; code?: string; metaKey?: boolean; textLen?: number; action?: string; active?: boolean }) => void;
      onInterceptedKey?: (cb: (p: { phase: 'down' | 'up'; key: string; code: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; clipboardText?: string }) => void) => () => void;
    } } }).ztermMac?.remoteWindow;
if ((!open || !active || snapshot.phase !== 'streaming'
      || inputLockedByMode || anyLocalOverlayOpen || localNonImeEditableFocused || !rw?.onInterceptedKey)) return undefined;
{
  const claimKey = `${persistKey ?? sourcePersistKey ?? localViewScope}`;
  activeShortcutClaimScopes.add(claimKey);
  rw.setShortcutCapture?.(true);
  let suppressedCmdVUp = false;
  const off = rw.onInterceptedKey((p) => {
  const hasDocFocus = typeof document === 'undefined' || document.hasFocus();
  const isPriorityShortcut =
          hasDocFocus
          && p.phase === 'down'
          && (p.metaKey || p.ctrlKey || p.altKey)
          && p.shiftKey
          && (p.code === 'KeyN' || p.key.toLowerCase() === 'n');
  hasDocFocus && (()=>{
    if ((isPriorityShortcut)) {
    const rect = videoRef.current?.getBoundingClientRect();
    clientRef.current?.toggleEncoderNetworkPriority({
      width: Math.max(320, Math.round(rect?.width || window.innerWidth || 1280)),
      height: Math.max(240, Math.round(rect?.height || window.innerHeight || 720)),
    });
    return;
  }
  {
    const hardwareKeycode = keyboardModeRef.current === 'hardware' || Boolean(snapshot.gameMode);
    const isCmdV = p.metaKey && !p.ctrlKey && !p.altKey && !p.shiftKey && (p.code === 'KeyV' || p.key.toLowerCase() === 'v');
        if ((isCmdV && p.phase === 'down' && p.clipboardText && hardwareKeycode)) {
      suppressedCmdVUp = true;
      clientRef.current?.sendInput({
        kind: 'key',
        phase: 'down',
        key: p.clipboardText,
        code: '',
        text: p.clipboardText,
        hardwareKeycode: true,
      }, 'reliable');
      recordImeVerificationEchoRef.current(p.clipboardText);
      rw.logInputDiag?.({ src: 'intercepted-key', phase: p.phase, code: 'KeyV', metaKey: true, textLen: p.clipboardText.length, action: 'hw-paste', active });
      return;
    }
    {
      const clipSig = p.clipboardText ? buildClipboardTextSignature(p.clipboardText) : '';
      const unresolvedSig = remoteCopyUnresolvedSigRef.current;
      const isStaleAfterRemoteCopy = Boolean(
        unresolvedSig && (clipSig === unresolvedSig || (!clipSig && unresolvedSig === '__empty__')),
      );
      const keyAction = MAC_STAGE_INTERCEPTED_KEY_CHIPS.run(MAC_STAGE_INTERCEPTED_KEY_TABLE, {
              phase: p.phase,
              key: p.key,
              code: p.code,
              metaKey: p.metaKey,
              ctrlKey: p.ctrlKey,
              altKey: p.altKey,
              shiftKey: p.shiftKey,
              autoSyncClipboard,
              hasTransport: Boolean(transport),
              hasClipboardText: Boolean(p.clipboardText),
              clipboardDiffersFromLastSig: Boolean(clipSig && !isStaleAfterRemoteCopy),
              suppressedCmdVUp,
            });
            if ((keyAction === 'paste-remote-and-suppress-up' && transport && p.clipboardText)) {
        suppressedCmdVUp = true;
        suppressRemotePullUntilRef.current = Date.now() + 2000;
        lastSyncedClipboardSigRef.current = clipSig;
        remoteCopyUnresolvedSigRef.current = null;
        const activeTarget = snapshotActiveTargetRef.current;
        const targetForPaste = activeTarget && !isDesktopDisplayTarget(activeTarget) ? activeTarget : null;
        const sent = transport.sendRawJson({
          type: 'remote-clipboard-paste',
          payload: {
            ...(targetForPaste && snapshotStreamIdRef.current ? { streamId: snapshotStreamIdRef.current } : {}),
            ...(targetForPaste ? { targetId: targetForPaste.streamTargetId } : {}),
            text: p.clipboardText,
            pasteShortcut: 'cmd+v',
          },
        });
        rw.logInputDiag?.({
          src: 'intercepted-key',
          phase: p.phase,
          code: 'KeyV',
          metaKey: true,
          textLen: p.clipboardText.length,
          action: sent ? 'paste-remote' : 'paste-fallback-ime',
          active,
        });
                if ((!sent)) sendImeTextRef.current(p.clipboardText!);
        recordImeVerificationEchoRef.current(p.clipboardText);
        return;
      }
      if ((keyAction === 'swallow-suppressed-cmd-v-up')) {
        suppressedCmdVUp = false;
        return;
      }
            if ((isCmdV)) rw.logInputDiag?.({
        src: 'intercepted-key',
        phase: p.phase,
        code: 'KeyV',
        metaKey: true,
        textLen: p.clipboardText ? p.clipboardText.length : 0,
        action: `${keyAction}:sync=${autoSyncClipboard ? 1 : 0}`,
        active,
      });
      clientRef.current?.sendKeyboardInput({
              kind: 'key', phase: p.phase, key: p.key, code: p.code,
              metaKey: p.metaKey, ctrlKey: p.ctrlKey, altKey: p.altKey, shiftKey: p.shiftKey,
              ...(hardwareKeycode ? { hardwareKeycode: true } : {}),
            }, 'reliable');
            if ((keyAction === 'forward-key-and-pull-clipboard')) {
      remoteCopyUnresolvedSigRef.current = lastSyncedClipboardSigRef.current || '__empty__';
      window.setTimeout(() => {
        transport?.sendRawJson({
          type: 'remote-clipboard-get',
          payload: { requestId: `mac-clip-copy-${Date.now()}`, lastSignature: lastSyncedClipboardSigRef.current || undefined },
        });
      }, 250);
      }
    }
  }
  })();
  });
  return () => {
        off();
        activeShortcutClaimScopes.delete(claimKey);
                if ((activeShortcutClaimScopes.size === 0)) rw.setShortcutCapture?.(false);
      };
}
}, [active, anyLocalOverlayOpen, autoSyncClipboard, inputLockedByMode, localNonImeEditableFocused, localViewScope, open, persistKey, snapshot.phase, sourcePersistKey, transport]);
useEffect(() => (!open || !transport) ? (() => {
            if ((!persistKey)) {
      clientRef.current?.dispose();
      micRef.current?.dispose();
      }
      clientRef.current = null;
      micRef.current = null;
      return;
    })() : (sourcePersistKey) ? (() => {
      let unsubClient: (() => void) | null = null;
      let unsubMic: (() => void) | null = null;
      let attachedClient: MacRemoteWindowClient | null = null;
      let attachedMic: MacVirtualMicController | null = null;
      const detach = () => {
        unsubClient?.();
        unsubClient = null;
        unsubMic?.();
        unsubMic = null;
        if ((attachedClient && clientRef.current === attachedClient)) { clientRef.current = null; }
        if ((attachedMic && micRef.current === attachedMic)) { micRef.current = null; }
        attachedClient = null;
        attachedMic = null;
      };
      const attach = () => {
const sourceEntry = embeddedStreamCache.get(sourcePersistKey);
if ((!sourceEntry || sourceEntry.transport !== transport)) {
  detach();
  return;
}
if ((attachedClient === sourceEntry.client)) return undefined;
detach();
attachedClient = sourceEntry.client;
attachedMic = sourceEntry.mic;
clientRef.current = sourceEntry.client;
micRef.current = sourceEntry.mic;
unsubClient = sourceEntry.client.subscribe(setSnapshot);
unsubMic = sourceEntry.mic.subscribe(setMicSnapshot);
};
      attach();
      const unsubCache = embeddedStreamCacheSignal.subscribe((changedScope) => {
                if ((changedScope === sourcePersistKey)) attach();
      });
      return () => {
        unsubCache();
        detach();
      };
    })() : (() => {
let cached = persistKey ? embeddedStreamCache.get(persistKey) : undefined;
if ((cached && cached.transport !== transport)) {
  releaseMacRemoteStreamScope(persistKey!);
  cached = undefined;
}
let client: MacRemoteWindowClient;
let mic: MacVirtualMicController;
if ((cached)) {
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
    getConnectedHostIp: () => hostEndpointRef.current?.bridgeHost ?? null,
    getHostCapabilities: () => hostEndpointRef.current?.hostCapabilities,
    reconnect: () => {
      if ((transport.reconnect)) { transport.reconnect(); } else { onReconnectTransportRef.current?.(); }
    },
  };
  client = new MacRemoteWindowClient(
    transportWithIce,
    !embedded,
    persistKey || thumbHostKey || 'default',
    dedicatedTargetId,
    preferredSelectedTargetIds,
    preferredAppName || preferredAppBundleId
      ? {
          targetRef: dedicatedTargetId,
          appName: preferredAppName,
          appBundleId: preferredAppBundleId,
        }
      : undefined,
    preferredSelectedApps?.map((app) => ({
      targetRef: app.targetId,
      appName: app.appName,
      appBundleId: app.appBundleId,
      title: app.title,
    })),
    effectiveSourceKind,
    hostEndpointRef.current?.hostCapabilities,
    hostEndpointRef.current?.hostPlatform,
  );
  mic = new MacVirtualMicController(
    transport,
    (pcm16, sampleRate) => client.sendVirtualMicPcm(pcm16, sampleRate),
  );
    if ((persistKey)) {
  embeddedStreamCache.set(persistKey, { client, mic, transport });
  embeddedStreamCacheSignal.publish(persistKey);
  }
}
clientRef.current = client;
micRef.current = mic;
const unsub = client.subscribe(setSnapshot);
const unsubMic = mic.subscribe(setMicSnapshot);
const livePhase = client.getSnapshot().phase;
if ((!cached || livePhase === 'error' || (livePhase === 'idle' && !client.getSnapshot().activeTarget))) client.startOrWaitForConnection();
return () => {
      unsub();
      unsubMic();
            if ((clientRef.current === client)) clientRef.current = null;
            if ((micRef.current === mic)) micRef.current = null;
            if ((!persistKey)) {
      client.dispose();
      mic.dispose();
      }
    };
})(), [embedded, open, persistKey, sourcePersistKey, transport]);
const hostCapsSig = (hostEndpoint?.hostCapabilities ?? []).join('|');
const hostPlatformSig = hostEndpoint?.hostPlatform ?? '';
const hostStreamControlSig = `${hostEndpoint?.streamControl?.digest ?? ''}:${hostEndpoint?.streamControl?.revision ?? 0}`;
useEffect(() => {
        if ((!sourcePersistKey)) {
    clientRef.current?.setStreamSourceKind(effectiveSourceKind);
    clientRef.current?.setHostCapabilities(hostEndpointRef.current?.hostCapabilities);
    clientRef.current?.setHostPlatform(hostEndpointRef.current?.hostPlatform);
    clientRef.current?.setHostStreamControl(hostEndpointRef.current?.streamControl ?? null);
    clientRef.current?.setPreferredTarget(
      dedicatedTargetId,
      preferredSelectedTargetIds,
      preferredAppName || preferredAppBundleId
        ? {
            targetRef: dedicatedTargetId,
            appName: preferredAppName,
            appBundleId: preferredAppBundleId,
          }
        : undefined,
      preferredSelectedApps?.map((app) => ({
        targetRef: app.targetId,
        appName: app.appName,
        appBundleId: app.appBundleId,
        title: app.title,
      })),
    );
    }
  }, [effectiveSourceKind, hostCapsSig, hostPlatformSig, hostStreamControlSig, dedicatedTargetId, preferredAppName, preferredAppBundleId, preferredSelectedTargetIds, preferredSelectedApps, sourcePersistKey]);
const autoStartAttemptedKeyRef = useRef<string | null>(null);
useEffect(() => {
const livePhase = clientRef.current?.getSnapshot().phase ?? snapshot.phase;
if ((!open || !transport || livePhase !== 'idle')) return undefined;
if ((snapshot.activeTarget)) {
  const rect = surfaceRef.current?.getBoundingClientRect();
  clientRef.current?.startStream(snapshot.activeTarget, {
    width: rect && rect.width > 100 ? Math.round(rect.width) : 1920,
    height: rect && rect.height > 100 ? Math.round(rect.height) : 1080,
  });
  return;
}
if ((snapshot.targets.length > 0)) return undefined;
{
  const autoKey = `${persistKey ?? 'modal'}:${open}`;
    if ((autoStartAttemptedKeyRef.current === autoKey)) return undefined;
  {
    autoStartAttemptedKeyRef.current = autoKey;
    const timer = window.setTimeout(() => {
          clientRef.current?.startOrWaitForConnection();
        }, 150);
    return () => window.clearTimeout(timer);
  }
}
}, [open, persistKey, transport, snapshot.phase, snapshot.activeTarget, snapshot.targets.length]);
useEffect(() => {
    const onFsChange = () => {
            if ((document.fullscreenElement !== stageRootRef.current)) setScreenMode('normal');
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
useEffect(() => (sourcePersistKey) ? undefined : (() => {
dispatchSharedAppStreamModeAction(adjustKey, { type: 'SYNC_EXTERNAL_MODE', isAppMode });
})(), [adjustKey, isAppMode, sourcePersistKey]);
useEffect(() => {
const el = surfaceRef.current;
if ((!open || !el || typeof ResizeObserver === 'undefined')) return undefined;
{
  const update = () => {
        const rect = el.getBoundingClientRect();
        const w = Math.round(rect.width);
        const h = Math.round(rect.height);
                if ((w > 0 && h > 0)) setSurfaceBounds((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
      };
  update();
  const ro = new ResizeObserver(update);
  ro.observe(el);
  return () => ro.disconnect();
}
}, [open]);
const tiledSlots = snapshot.tiledLayout?.slots ?? [];
const activeSameAppPid = snapshot.activeTarget?.videoTarget?.pid ?? 0;
const allowedSelectedIds = snapshot.selectedTargets.length > 0
    ? new Set(snapshot.selectedTargets.map((t) => t.streamTargetId))
    : null;
const pageScopedTiledSlots = tiledSlots.filter((s) => (slotCrop && s.targetId === slotCrop.targetId) ? (true) : (allowedSelectedIds && allowedSelectedIds.size > 1) ? (allowedSelectedIds.has(s.targetId) || (activeSameAppPid > 0 && s.pid === activeSameAppPid)) : (activeSameAppPid > 0) ? (s.pid === activeSameAppPid) : (true));
const effectiveTiledSlots = pageScopedTiledSlots.length > 0 ? pageScopedTiledSlots : tiledSlots;
const enrichedTiledSlots: MacRemoteTiledSlotProp[] = effectiveTiledSlots.map((s) => {
    const matched = snapshot.selectedTargets.find((t) => t.streamTargetId === s.targetId)
      ?? snapshot.targets.find((t) => t.streamTargetId === s.targetId);
    const bounds = matched?.videoTarget?.windowBoundsTopLeftPx;
    const localDpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0 ? window.devicePixelRatio : 2;
    const origWidth = (bounds && Number.isFinite(bounds.width) && bounds.width > 0 ? Math.round(bounds.width) : undefined)
      ?? (matched?.sourcePixelWidth && matched.sourcePixelWidth > 0 ? Math.round(matched.sourcePixelWidth / localDpr) : undefined);
    const origHeight = (bounds && Number.isFinite(bounds.height) && bounds.height > 0 ? Math.round(bounds.height) : undefined)
      ?? (matched?.sourcePixelHeight && matched.sourcePixelHeight > 0 ? Math.round(matched.sourcePixelHeight / localDpr) : undefined);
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
useEffect(() => {
        if ((active && open && snapshot.phase === 'streaming')) {
    const kind = classifyMacStageActiveElement(document.activeElement, imeInputRef.current);
        if ((decideMacStageFocusClaim(active, kind).shouldClaimImeFocus)) imeInputRef.current?.focus({ preventScroll: true });
        if ((rawSlotCrop && rawSlotCrop.pid > 0 && rawSlotCrop.windowId > 0)) clientRef.current?.focusStreamTarget(rawSlotCrop.targetId, rawSlotCrop.pid, rawSlotCrop.windowId); else clientRef.current?.focusCurrentStream();
    }
  }, [active, open, rawSlotCrop?.targetId, rawSlotCrop?.pid, rawSlotCrop?.windowId, snapshot.phase]);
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
useEffect(() => (!active || snapshot.phase !== 'streaming' || sameAppTiledSlotsRef.current.length < 2) ? (() => {
      setSameAppThumbs((prev) => (Object.keys(prev).length === 0 ? prev : {}));
      return undefined;
    })() : (() => {
const canvas = document.createElement('canvas');
canvas.width = 128;
canvas.height = 80;
const ctx = canvas.getContext('2d');
if ((!ctx)) return undefined;
{
  let cancelled = false;
  let captureGen = 0;
  let inFlight = false;
  let prevUrls: string[] = [];
  const revokeUrls = (urls: string[]) => {
        for (const url of urls) URL.revokeObjectURL(url);
      };
  const encodeSlotBlob = () => new Promise<Blob | null>((resolve) => (typeof canvas.toBlob !== 'function') ? (() => {
          resolve(null);
          return;
        })() : (() => {
  try {
          canvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.72);
        } catch {
          resolve(null);
        }
  })());
  const captureThumbs = () => (cancelled || inFlight || (typeof document !== 'undefined' && document.hidden)) ? undefined : (() => {
  const video = videoRef.current;
  const slots = sameAppTiledSlotsRef.current;
    if ((!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0 || slots.length < 2)) return undefined;
  {
    const gen = ++captureGen;
    inFlight = true;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    void (async () => {
            const next: Record<string, string> = {};
            const nextUrls: string[] = [];
            try {
              flowLabel1: for (const s of slots) {
                                if ((cancelled || gen !== captureGen)) break flowLabel1;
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
                  const blob = await encodeSlotBlob();
                                    if ((!blob)) continue flowLabel1;
                                    if ((cancelled || gen !== captureGen)) break flowLabel1;
                  const url = URL.createObjectURL(blob!);
                  next[s.targetId] = url;
                  nextUrls.push(url);
                } catch {
                }
              }
                            if ((cancelled || gen !== captureGen)) {
                revokeUrls(nextUrls);
                return;
              }
                            if ((nextUrls.length > 0)) {
              const urlsToRevoke = prevUrls;
              prevUrls = nextUrls;
              setSameAppThumbs(next);
              revokeUrls(urlsToRevoke);
              }
            } finally {
                            if ((gen === captureGen)) inFlight = false;
            }
          })();
  }
  })();
  const initialTimer = window.setTimeout(captureThumbs, 600);
  return () => {
        cancelled = true;
        captureGen += 1;
        window.clearTimeout(initialTimer);
        revokeUrls(prevUrls);
        prevUrls = [];
      };
}
})(), [active, snapshot.phase, sameAppTiledSlotsSig]);
const rawViewerCropRect = (isLayoutPreview || snapshot.atlasExpanding)
    ? null
    : (activeSlotCrop ?? resolveViewerCropRect(snapshot));
const macAtlasBoundsKnown = Boolean(
    snapshot.tiledLayout
    && snapshot.atlasBounds
    && snapshot.atlasBounds.w > 0
    && snapshot.atlasBounds.h > 0,
  );
const macAtlasHolding = Boolean(
    !isLayoutPreview
    && snapshot.tiledLayout
    && (snapshot.atlasExpanding || macAtlasBoundsKnown)
    && decideAtlasFrameCommitGate({
      videoWidth: videoDims?.width ?? 0,
      videoHeight: videoDims?.height ?? 0,
      layoutWidth: snapshot.atlasBounds?.w ?? 0,
      layoutHeight: snapshot.atlasBounds?.h ?? 0,
      atlasBoundsKnown: macAtlasBoundsKnown,
      switchPending: snapshot.atlasExpanding,
      awaitingFreshFrame: false,
      hasFreshFrame: true,
      freshFrameTimedOut: false,
    }).action === 'hold-frozen-frame',
  );
const lastCommittedCropRectRef = useRef(rawViewerCropRect);
if ((!snapshot.tiledLayout)) lastCommittedCropRectRef.current = rawViewerCropRect; else if ((!macAtlasHolding && rawViewerCropRect)) lastCommittedCropRectRef.current = rawViewerCropRect;
const macFrozenCanvasRef = useRef<HTMLCanvasElement | null>(null);
const macCachedFrameRef = useRef<{ canvas: HTMLCanvasElement; width: number; height: number } | null>(null);
const prevMacAtlasHoldingRef = useRef<boolean>(false);
useEffect(() => {
const wasHolding = prevMacAtlasHoldingRef.current;
prevMacAtlasHoldingRef.current = macAtlasHolding;
if ((!snapshot.tiledLayout)) {
  macCachedFrameRef.current = null;
  return;
}
if ((!macAtlasHolding || wasHolding)) return undefined;
{
  const video = videoRef.current;
  const target = macFrozenCanvasRef.current;
  const crop = lastCommittedCropRectRef.current ?? rawViewerCropRect;
    if ((video && crop && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0)) {
  const sx = Math.max(0, Math.round(crop.nx * video.videoWidth));
  const sy = Math.max(0, Math.round(crop.ny * video.videoHeight));
  const sw = Math.max(1, Math.round(crop.nw * video.videoWidth));
  const sh = Math.max(1, Math.round(crop.nh * video.videoHeight));
  const offscreen = macCachedFrameRef.current?.canvas ?? document.createElement('canvas');
  if ((offscreen.width !== sw)) { offscreen.width = sw; }
  if ((offscreen.height !== sh)) { offscreen.height = sh; }
  const offCtx = offscreen.getContext('2d');
    if ((offCtx)) {
  try {
    offCtx.drawImage(video, sx, sy, sw, sh, 0, 0, sw, sh);
    macCachedFrameRef.current = { canvas: offscreen, width: sw, height: sh };
  } catch {
    // Retain previous clean snapshot if transient draw fails.
  }
  }
  }
  const cached = macCachedFrameRef.current;
    if ((target && cached)) {
  if ((target.width !== cached.width)) { target.width = cached.width; }
  if ((target.height !== cached.height)) { target.height = cached.height; }
  const ctx = target.getContext('2d');
    if ((ctx)) {
  ctx.clearRect(0, 0, target.width, target.height);
  ctx.drawImage(cached.canvas, 0, 0);
  }
  }
}
}, [macAtlasHolding, snapshot.tiledLayout]);
const viewerCropRect = macAtlasHolding
    ? (lastCommittedCropRectRef.current ?? rawViewerCropRect)
    : rawViewerCropRect;
const isActual1to1 = appScaleMode === 'actual' && displayMode !== 'fill';
const activeBounds = snapshot.activeTarget?.videoTarget?.windowBoundsTopLeftPx;
const isAndroidTarget = isAndroidRemoteTarget(snapshot.activeTarget);
const androidAspectRatio = isAndroidTarget
  ? resolveAndroidStageAspectRatio(snapshot.activeTarget)
  : null;
const androidPrivacySupported = resolveMacAndroidPrivacySupported(
  snapshot.activeTarget,
  hostEndpoint?.hostCapabilities,
  androidPrivacySupportedOverride,
);
const stageViewport = MAC_STAGE_VIEWPORT_GEOMETRY_CHIPS.run(DEFAULT_MAC_STAGE_VIEWPORT_POLICY, {
    hasSourcePersistKey: Boolean(sourcePersistKey),
    hasSlotCropProp: Boolean(slotCrop),
    isLayoutPreview,
    isActual1to1,
    appScaleMode,
    displayMode,
    dpr: typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) ? window.devicePixelRatio : 2,
    surfaceWidth: surfaceBounds.width,
    surfaceHeight: surfaceBounds.height,
    videoWidth: videoDims?.width ?? 0,
    videoHeight: videoDims?.height ?? 0,
    previewOrigWidth: activePreviewSlot?.origWidth,
    previewOrigHeight: activePreviewSlot?.origHeight,
    activeSlotOrigWidth: activeSlotCrop?.origWidth,
    activeSlotOrigHeight: activeSlotCrop?.origHeight,
    activeWindowWidth: activeBounds?.width,
    activeWindowHeight: activeBounds?.height,
    viewerCropRect,
    fallbackMaskCropRect: !viewerCropRect && !isActual1to1 ? resolveViewerCropRect(snapshot) : null,
  });
const menuAnchorStyles = MAC_STAGE_MENU_ANCHOR_CHIPS.run(DEFAULT_MAC_STAGE_MENU_ANCHOR_POLICY, {
    viewportWidth: typeof window !== 'undefined' ? window.innerWidth : 1200,
    viewportHeight: typeof window !== 'undefined' ? window.innerHeight : 800,
    railAnchorRect,
    targetMenuPosition: null,
  });
const dedicatedAutoAppliedRef = useRef<string>('');
useEffect(() => (!open || sourcePersistKey || !dedicatedStreamMode || snapshot.targets.length === 0) ? undefined : (() => {
const key = `${dedicatedStreamMode}:${dedicatedTargetId ?? ''}`;
if ((dedicatedAutoAppliedRef.current === key)) return undefined;
{
  const plan = resolveDedicatedStreamAutoStart({
        mode: dedicatedStreamMode,
        dedicatedTargetId,
        targets: snapshot.targets,
        activeTargetId: snapshot.activeTarget?.streamTargetId ?? null,
      });
    if ((plan)) {
  dedicatedAutoAppliedRef.current = key;
    if ((plan.shouldStartStream)) clientRef.current?.startStream(plan.target, getSurfaceSize(), {
    selectedTargets: [],
    fullscreenApp: plan.fullscreenApp,
  });
  }
}
})(), [open, sourcePersistKey, dedicatedStreamMode, dedicatedTargetId, snapshot.targets, snapshot.activeTarget?.streamTargetId]);
const lastTiledSigRef = useRef<string>('');
useEffect(() => (sourcePersistKey
      || isLayoutPreview
      || !resolveMacStreamSourceBehavior(effectiveSourceKind).allowTiledFollowerSync) ? undefined : (() => {
const sig = enrichedTiledSlots.map((s) => `${s.targetId}:${s.nx.toFixed(3)},${s.ny.toFixed(3)},${s.nw.toFixed(3)},${s.nh.toFixed(3)}`).join('|');
if ((sig === lastTiledSigRef.current)) return undefined;
lastTiledSigRef.current = sig;
onTiledSlotsChangeRef.current?.(enrichedTiledSlots);
})(), [effectiveSourceKind, sourcePersistKey, isLayoutPreview, enrichedTiledSlots]);
const onDetachPanelStandaloneAppRef = useRef(onDetachPanelStandaloneApp);
onDetachPanelStandaloneAppRef.current = onDetachPanelStandaloneApp;
const onRejoinPanelCombinedGroupRef = useRef(onRejoinPanelCombinedGroup);
onRejoinPanelCombinedGroupRef.current = onRejoinPanelCombinedGroup;
const onAssignPanelAppTargetRef = useRef(onAssignPanelAppTarget);
onAssignPanelAppTargetRef.current = onAssignPanelAppTarget;
const canDetachStandaloneFlag = Boolean(onDetachPanelStandaloneApp);
const canRejoinCombinedGroupFlag = Boolean(onRejoinPanelCombinedGroup);
const resolvedHostControl = resolveHostStreamControlDescriptor(
    snapshot.hostStreamControl ?? null,
    hostEndpoint?.streamControl ?? null,
  );
const hostVirtualDisplayPresets = resolvedHostControl.status === 'host-authoritative'
    ? (resolvedHostControl.descriptor?.virtualDisplayPresets ?? [])
    : VIRTUAL_DISPLAY_RESOLUTION_PRESETS;
const resolvePanelOwnTarget = (
    explicitTarget?: RemoteWindowStreamTargetManifest | null,
  ): RemoteWindowStreamTargetManifest | null => (explicitTarget) ? (explicitTarget!) : (() => {
if ((slotCrop?.targetId)) {
  const crop = slotCrop!;
  const matched = snapshot.targets.find((t) => t.streamTargetId === crop.targetId)
    ?? snapshot.selectedTargets.find((t) => t.streamTargetId === crop.targetId);
    if ((matched)) return matched!;
    if ((snapshot.activeTarget)) {
    const active = snapshot.activeTarget!;
    return {
      ...active,
      streamTargetId: crop.targetId,
      videoTarget: {
        ...active.videoTarget,
        pid: crop.pid || active.videoTarget.pid,
        windowId: crop.windowId ? String(crop.windowId) : active.videoTarget.windowId,
        title: crop.title || active.videoTarget.title,
      },
    };
  }
}
return snapshot.activeTarget ?? null;
})();
const detachOwnPanelFromGroup = (explicitTarget?: RemoteWindowStreamTargetManifest | null) => {
const panelTarget = resolvePanelOwnTarget(explicitTarget);
if ((!panelTarget)) return undefined;
{
  const readSurfaceSize = () => {
        const rect = surfaceRef.current?.getBoundingClientRect();
        return {
          width: rect?.width && rect.width > 0 ? rect.width : 1920,
          height: rect?.height && rect.height > 0 ? rect.height : 1080,
        };
      };
  const remainingTargets = snapshot.selectedTargets.filter(
        (t) => t.streamTargetId !== panelTarget.streamTargetId,
      );
    if ((remainingTargets.length > 0)) clientRef.current?.selectStreamTargets(remainingTargets, readSurfaceSize());
  onDetachPanelStandaloneAppRef.current?.(panelTarget);
}
};
const rejoinTargetToHostGroup = (target: RemoteWindowStreamTargetManifest) => {
    const readSurfaceSize = () => {
      const rect = surfaceRef.current?.getBoundingClientRect();
      return {
        width: rect?.width && rect.width > 0 ? rect.width : 1920,
        height: rect?.height && rect.height > 0 ? rect.height : 1080,
      };
    };
    const existingAppGroup = snapshot.activeGroups.find((g) => g.kind === 'app-group') ?? null;
    const merged: RemoteWindowStreamTargetManifest[] = [];
    const seenIds = new Set<string>();
        if ((existingAppGroup)) for (const member of existingAppGroup.members) {
      const matched = snapshot.targets.find((t) => t.streamTargetId === member.targetId);
            if ((matched && !seenIds.has(matched.streamTargetId))) {
      seenIds.add(matched.streamTargetId);
      merged.push(matched);
      }
    }
        if ((!seenIds.has(target.streamTargetId))) merged.push(target);
    const bounded = merged.slice(0, HOST_MAX_ATLAS_SLOTS);
    clientRef.current?.setStreamSourceKind('group');
    dispatchSharedAppStreamModeAction(adjustKey, { type: 'COMMIT_APP_STREAM' });
    onRejoinPanelCombinedGroupRef.current?.(target);
    clientRef.current?.selectStreamTargets(bounded, readSurfaceSize());
  };
const onGlobalNetworkPriorityChangeRef = useRef(onGlobalNetworkPriorityChange);
onGlobalNetworkPriorityChangeRef.current = onGlobalNetworkPriorityChange;
const buildHostControlTables = (readSurfaceSize: () => { width: number; height: number }) => {
  const applyTable: Readonly<Record<string, (rawValue: string) => void>> = {
    atlasBandwidthStrategy: (rawValue) => {
      const saved = writeAtlasBandwidthStrategy(rawValue as AtlasBandwidthStrategy);
      const spec = resolveAtlasBandwidthStrategySpec(saved);
      setAtlasStrategyState(saved);
      writeAtlasPrimarySecondaryScaling(spec.primarySecondaryScaling);
      void clientRef.current?.requestStageFontScale(
        stageFontTier,
        readStageFontTierConfig(),
        spec.primarySecondaryScaling,
        saved,
        atlasPolicyOverrideState,
      );
    },
    atlasPolicyOverride: (rawValue) => {
      const normalized = normalizeAtlasPolicyOverride(rawValue);
      setAtlasPolicyOverrideState(normalized);
      const spec = resolveAtlasBandwidthStrategySpec(atlasStrategyState);
      void clientRef.current?.requestStageFontScale(
        stageFontTier,
        readStageFontTierConfig(),
        spec.primarySecondaryScaling,
        atlasStrategyState,
        normalized,
      );
    },
    stageFontTier: (rawValue) => {
      const tierId = rawValue as RemoteWindowStageFontTierId;
      setStageFontTier(tierId);
      writeSelectedStageFontTier(tierId);
      const spec = resolveAtlasBandwidthStrategySpec(atlasStrategyState);
      void clientRef.current?.requestStageFontScale(
        tierId,
        readStageFontTierConfig(),
        spec.primarySecondaryScaling,
        atlasStrategyState,
      );
    },
    qualityPreset: (rawValue) => {
      clientRef.current?.updateVideoOptions(
        {
          qualityPreset: rawValue as RemoteWindowQualityPreset,
          maxBitrateBps: null,
          keyframeIntervalSec: null,
          preferredCodec: null,
        },
        readSurfaceSize(),
      );
    },
    maxBitrateBps: (rawValue) => {
      const val = Number(rawValue);
      clientRef.current?.updateVideoOptions(
        { maxBitrateBps: Number.isFinite(val) && val > 0 ? val : null },
        readSurfaceSize(),
      );
    },
    maxFrameRateFps: (rawValue) => {
      const val = Number(rawValue);
      if ((Number.isFinite(val) && val > 0)) clientRef.current?.updateVideoOptions(
        { maxFrameRateFps: val as MacRemoteWindowFpsOption },
        readSurfaceSize(),
      );
    },
    resolutionMode: (rawValue) => {
      clientRef.current?.updateVideoOptions(
        { resolutionMode: rawValue as RemoteWindowResolutionMode },
        readSurfaceSize(),
      );
    },
    preferredCodec: (rawValue) => {
      clientRef.current?.updateVideoOptions(
        { preferredCodec: rawValue === 'preset' ? null : (rawValue as MacRemoteWindowCodecOption) },
        readSurfaceSize(),
      );
    },
    keyframeIntervalSec: (rawValue) => {
      const val = Number(rawValue);
      clientRef.current?.updateVideoOptions(
        { keyframeIntervalSec: Number.isFinite(val) && val > 0 ? val : null },
        readSurfaceSize(),
      );
    },
  };
  const valueTable: Readonly<Record<string, () => string>> = {
    atlasBandwidthStrategy: () => atlasStrategyState,
    atlasPolicyOverride: () => atlasPolicyOverrideState,
    stageFontTier: () => stageFontTier,
    qualityPreset: () => snapshot.qualityPreset,
    maxBitrateBps: () => String(snapshot.maxBitrateBps ?? 0),
    maxFrameRateFps: () => String(snapshot.maxFrameRateFps),
    resolutionMode: () => snapshot.resolutionMode,
    preferredCodec: () => snapshot.preferredCodec ?? 'preset',
    keyframeIntervalSec: () => String(snapshot.keyframeIntervalSec ?? 0),
  };
  return {
    applyHostControlField: (field: HostStreamControlField, rawValue: string) => {
      applyTable[field.key]?.(rawValue);
    },
    readLiveFieldValue: (field: HostStreamControlField): string => {
      const reader = valueTable[field.key];
      return (reader) ? (reader()) : (field.currentValue === null || field.currentValue === undefined ? '' : String(field.currentValue));
    },
  };
};
useEffect(() => (!open) ? (() => {
      onPanelTargetMenuStateChangeRef.current?.(null);
      return;
    })() : (() => {
const readSurfaceSize = () => {
      const rect = surfaceRef.current?.getBoundingClientRect();
      return {
        width: rect?.width && rect.width > 0 ? rect.width : 1920,
        height: rect?.height && rect.height > 0 ? rect.height : 1080,
      };
    };
const { applyHostControlField, readLiveFieldValue } = buildHostControlTables(readSurfaceSize);
const activeVirtualBounds = snapshot.activeTarget && isVirtualDisplayTarget(snapshot.activeTarget)
  ? (snapshot.activeTarget.videoTarget.cropRectTopLeftPx ?? snapshot.activeTarget.videoTarget.windowBoundsTopLeftPx)
  : null;
const activeVirtualDisplayDims = activeVirtualBounds && activeVirtualBounds.width > 0 && activeVirtualBounds.height > 0
  ? { width: Math.round(activeVirtualBounds.width), height: Math.round(activeVirtualBounds.height) }
  : readSavedVirtualDisplayDimensions();
const netStatsSummary: MacPanelTargetMenuNetStatsSummary | null = netStats
  ? {
      routeLabel: netStats.pathLabel || netStats.candidateType || '自动',
      rttMs: typeof netStats.rttMs === 'number' && Number.isFinite(netStats.rttMs) ? Math.round(netStats.rttMs) : null,
      fps: typeof netStats.fps === 'number' && Number.isFinite(netStats.fps) ? Math.round(netStats.fps) : null,
      bitrateKbps: typeof netStats.downlinkBps === 'number' && Number.isFinite(netStats.downlinkBps) ? Math.round(netStats.downlinkBps / 1000) : null,
      resolutionLabel: netStats.width && netStats.height ? `${Math.round(netStats.width)}×${Math.round(netStats.height)}` : null,
      codec: snapshot.preferredCodec ?? 'auto',
      statusLabel: netStats.statusLabel ?? null,
    }
  : null;
const hostControlStatus: MacPanelTargetMenuState['hostControlStatus'] =
  resolvedHostControl.status === 'host-authoritative'
    ? 'host-authoritative'
    : 'awaiting-host';
const displays = deduplicateDesktopDisplayTargets(snapshot.targets);
const appTargets = snapshot.targets.filter(
      (t) => t.videoTarget.kind === 'app-window' && t.videoTarget.pid > 0 && !isDesktopDisplayTarget(t),
    );
const virtualTemplate = snapshot.targets.find(
      (t) =>
        t.videoTarget.appBundleId === 'com.zterm.virtual-display'
        || t.videoTarget.windowId?.startsWith('display:virtual:'),
    ) ?? null;
const isCombinedGroup = Boolean(
      slotCrop
      || effectiveTiledSlots.length > 1
      || snapshot.selectedTargets.length > 1
      || (snapshot.activeTarget && snapshot.activeGroups.some(
        (g) => g.kind === 'app-group' && g.members.some((m) => m.targetId === snapshot.activeTarget!.streamTargetId),
      )),
    );
const membershipAction = resolveMacPanelGroupMembershipAction({
      isStreaming: snapshot.phase === 'streaming',
      isAppWindow: Boolean(snapshot.activeTarget && !isDesktopDisplayTarget(snapshot.activeTarget)),
      isInCombinedGroup: effectiveTiledSlots.length > 1 || Boolean(slotCrop),
      hasDetachHandler: canDetachStandaloneFlag,
      hasRejoinHandler: canRejoinCombinedGroupFlag,
    });
const canDetachStandalone = membershipAction.mode === 'detach';
const canRejoinCombinedGroup = membershipAction.mode === 'rejoin';
const activeMatchedGroup = snapshot.activeTarget
      ? snapshot.activeGroups.find(
        (g) => g.kind === 'app-group' && g.members.some((m) => m.targetId === snapshot.activeTarget!.streamTargetId),
      ) ?? null
      : null;
onPanelTargetMenuStateChangeRef.current?.({
      activeTarget: snapshot.activeTarget ?? null,
      displays,
      appTargets,
      activeGroups: snapshot.activeGroups,
      isCombinedGroup,
      hasVirtualDisplaySupport: Boolean(virtualTemplate),
      virtualDisplayPresets: hostVirtualDisplayPresets,
      launchVirtualDisplay: virtualTemplate
        ? (w: number, h: number, adaptTargetId?: string, launchInFloating?: boolean) => (validateVirtualDisplayDimensions(w, h)) ? undefined : (() => {
setVirtualWidth(String(w));
setVirtualHeight(String(h));
writeSavedVirtualDisplayDimensions(w, h);
const adaptedApp = adaptTargetId
              ? appTargets.find((t) => t.streamTargetId === adaptTargetId) ?? null
              : null;
const sized = buildSizedVirtualDisplayTarget(virtualTemplate, w, h, adaptedApp);
const shouldLaunchFloating = Boolean((launchInFloating ?? (virtualAppLaunchSurface === 'floating')) && !isFloatingWindow && onLaunchTargetInFloatingWindowRef.current);
shouldLaunchFloating
  ? onLaunchTargetInFloatingWindowRef.current?.({
      target: sized,
      ...(adaptedApp ? { selectedTargets: [adaptedApp] } : {}),
      title: sized.videoTarget.title || `虚拟屏 ${w}×${h}`,
      contentWidth: Math.round(w),
      contentHeight: Math.round(h),
      aspectRatio: w / Math.max(1, h),
      sourceKind: 'standalone',
    })
  : (() => {
      dispatchSharedAppStreamModeAction(adjustKey, { type: 'SWITCH_TO_DESKTOP' });
      lastTiledSigRef.current = '';
      clientRef.current?.setStreamSourceKind('fullscreen');
      onRemoteStreamTargetChangeRef.current?.(
        buildRemoteTargetChangeInfo(sized, [sized], 'standalone', 'fullscreen'),
      );
      clientRef.current?.startStream(sized, { width: w, height: h }, {
        selectedTargets: adaptedApp ? [adaptedApp] : [],
        fullscreenApp: false,
        manualConnect: true,
      });
    })();
})()
        : undefined,
      editCurrentGroup: () => {
                if ((activeMatchedGroup)) openGroupEditorRef.current(activeMatchedGroup); else openAppPickerRef.current();
      },
      qualityPreset: snapshot.qualityPreset,
      onChangeQualityPreset: (preset) => {
        clientRef.current?.setQualityPreset(preset, readSurfaceSize());
      },
      resolutionMode: snapshot.resolutionMode,
      onChangeResolutionMode: (resolutionMode) => {
        clientRef.current?.updateVideoOptions({ resolutionMode }, readSurfaceSize());
      },
      stageFontTier,
      stageFontTiers,
      onChangeStageFontScale: (tier, tiers) => {
        const saved = writeStageFontTierConfig(tiers);
        setStageFontTier(tier);
        setStageFontTiers(saved);
        writeSelectedStageFontTier(tier);
        const spec = resolveAtlasBandwidthStrategySpec(atlasStrategyState);
        void clientRef.current?.requestStageFontScale(
          tier,
          saved,
          spec.primarySecondaryScaling,
          atlasStrategyState,
          atlasPolicyOverrideState,
        );
      },
      onStageRelayout: () => {
        void clientRef.current?.requestStageRelayout();
      },
      activeVirtualDisplayDims,
      routePolicy: snapshot.routePolicy,
      onChangeRoutePolicy: (routePolicy) => {
        clientRef.current?.updateVideoOptions({ routePolicy }, readSurfaceSize());
      },
      streamPhase: snapshot.phase,
      streamError: snapshot.error || null,
      netStatsSummary,
      hostControlStatus,
      hostStreamControls: resolvedHostControl.descriptor?.streamControls ?? [],
      hostGroupControls: resolvedHostControl.descriptor?.groupControls ?? [],
      readHostControlValue: readLiveFieldValue,
      applyHostControlField,
      onReconnectStream: onReconnectTransportRef.current
        ? () => {
            onReconnectTransportRef.current?.();
          }
        : undefined,
      onStopStream: () => {
        clientRef.current?.stopStream();
      },
      onStartStream: () => {
        snapshot.activeTarget && clientRef.current?.startStream(snapshot.activeTarget, readSurfaceSize(), { retry: true, manualConnect: true });
      },
      globalNetworkPriority: globalNetworkPriority?.primaryNetwork ?? null,
      onGlobalNetworkPriorityChange: onGlobalNetworkPriorityChangeRef.current
        ? (next) => {
            onGlobalNetworkPriorityChangeRef.current?.(next, Date.now());
          }
        : undefined,
      atlasBandwidthStrategy: atlasStrategyState,
      onChangeAtlasBandwidthStrategy: (strategy) => {
        const saved = writeAtlasBandwidthStrategy(strategy);
        const spec = resolveAtlasBandwidthStrategySpec(saved);
        setAtlasStrategyState(saved);
        writeAtlasPrimarySecondaryScaling(spec.primarySecondaryScaling);
        clientRef.current?.requestStageFontScale(
          readSelectedStageFontTier(),
          readStageFontTierConfig(),
          spec.primarySecondaryScaling,
          saved,
        );
      },
      canDetachStandalone,
      onDetachStandalone: canDetachStandalone && (slotCrop?.targetId || snapshot.activeTarget)
        ? () => detachOwnPanelFromGroup()
        : undefined,
      canRejoinCombinedGroup,
      onRejoinCombinedGroup: canRejoinCombinedGroup && snapshot.activeTarget
        ? () => rejoinTargetToHostGroup(snapshot.activeTarget!)
        : undefined,
      selectDisplay: (display) => {
        clientRef.current?.setStreamSourceKind('fullscreen');
        onRemoteStreamTargetChangeRef.current?.(
          buildRemoteTargetChangeInfo(display, [display], 'standalone', 'fullscreen'),
        );
        dispatchSharedAppStreamModeAction(adjustKey, { type: 'SWITCH_TO_DESKTOP' });
        lastTiledSigRef.current = '';
        clientRef.current?.startStream(display, readSurfaceSize(), { selectedTargets: [], fullscreenApp: false, manualConnect: true });
      },
      selectAppTarget: (target, merge = true) => (!merge && onDetachPanelStandaloneAppRef.current) ? (() => {
          onDetachPanelStandaloneAppRef.current(target);
          return;
        })() : (sourcePersistKey && merge) ? (() => {
          const bounds = target.videoTarget.windowBoundsTopLeftPx;
          onAssignPanelAppTargetRef.current?.({
            targetId: target.streamTargetId,
            pid: target.videoTarget.pid,
            windowId: Number(target.videoTarget.windowId) || 0,
            nx: 0,
            ny: 0,
            nw: 1,
            nh: 1,
            ...(bounds && bounds.width > 0 ? { origWidth: Math.round(bounds.width) } : {}),
            ...(bounds && bounds.height > 0 ? { origHeight: Math.round(bounds.height) } : {}),
            title: target.videoTarget.ownerName || target.videoTarget.title || target.streamTargetId,
          });
          const existingApps = snapshot.selectedTargets.filter(
            (s) => s.videoTarget.kind === 'app-window' && s.videoTarget.pid > 0,
          );
          const replacedId = slotCrop?.targetId;
          const withoutCurrent = replacedId
            ? existingApps.filter((s) => s.streamTargetId !== replacedId)
            : existingApps;
          const ordered = withoutCurrent.some((s) => s.streamTargetId === target.streamTargetId)
            ? withoutCurrent
            : [...withoutCurrent, target].slice(0, HOST_MAX_ATLAS_SLOTS);
          dispatchSharedAppStreamModeAction(adjustKey, { type: 'COMMIT_APP_STREAM' });
          clientRef.current?.selectStreamTargets(ordered, readSurfaceSize());
          return;
        })() : (() => {
if ((merge)) clientRef.current?.setStreamSourceKind('group'); else clientRef.current?.setStreamSourceKind(isDesktopDisplayTarget(target) ? 'fullscreen' : 'standalone');
onRemoteStreamTargetChangeRef.current?.(
          buildRemoteTargetChangeInfo(target, [target], merge ? 'merged' : 'standalone'),
        );
clientRef.current?.selectStreamTargets([target], readSurfaceSize());
})(),
      joinGroup: (group, focusTargetId) => {
                if ((group.kind === 'display')) {
        clientRef.current?.setStreamSourceKind('fullscreen');
        dispatchSharedAppStreamModeAction(adjustKey, { type: 'SWITCH_TO_DESKTOP' });
        lastTiledSigRef.current = '';
        } else {
        clientRef.current?.setStreamSourceKind('group');
        dispatchSharedAppStreamModeAction(adjustKey, { type: 'COMMIT_APP_STREAM' });
        }
        clientRef.current?.joinActiveGroup(group, focusTargetId ?? null, readSurfaceSize());
      },
      editGroup: (group) => {
        openGroupEditorRef.current(group);
      },
      startStandaloneApp: (target) => (onDetachPanelStandaloneAppRef.current) ? (() => {
          onDetachPanelStandaloneAppRef.current(target);
          return;
        })() : (() => {
clientRef.current?.setStreamSourceKind('standalone');
onRemoteStreamTargetChangeRef.current?.(
          buildRemoteTargetChangeInfo(target, [target], 'standalone', 'standalone'),
        );
dispatchSharedAppStreamModeAction(adjustKey, { type: 'COMMIT_APP_STREAM' });
clientRef.current?.selectStreamTargets([target], readSurfaceSize());
})(),
      refreshTargets: () => {
        clientRef.current?.requestTargets();
      },
    });
})(), [open, adjustKey, atlasStrategyState, atlasPolicyOverrideState, stageFontTier, stageFontTiers, snapshot.activeTarget, snapshot.selectedTargets, snapshot.targets, snapshot.activeGroups, snapshot.phase, snapshot.error, snapshot.qualityPreset, snapshot.resolutionMode, snapshot.routePolicy, snapshot.preferredCodec, snapshot.maxBitrateBps, snapshot.maxFrameRateFps, snapshot.keyframeIntervalSec, netStats, resolvedHostControl.status, globalNetworkPriority?.primaryNetwork, effectiveTiledSlots.length, slotCrop, canDetachStandaloneFlag, canRejoinCombinedGroupFlag, hostStreamControlSig]);
useEffect(() => () => {
    onPanelTargetMenuStateChangeRef.current?.(null);
  }, []);
const exitLayoutPreview = () => {
    dispatchSharedAppStreamModeAction(adjustKey, { type: 'EXIT_LAYOUT_PREVIEW' });
    lastTiledSigRef.current = '';
  };
const cancelAppPicker = () => {
const prev = getSharedAppStreamModeState(adjustKey);
if ((prev.mode !== 'AppPickerOpen')) return undefined;
{
  const hadPreview = prev.previewSlots.length > 0;
  dispatchSharedAppStreamModeAction(adjustKey, { type: 'CANCEL_PICKER' });
    if ((hadPreview)) lastTiledSigRef.current = '';
}
};
const openAppPicker = () => {
    setActiveCornerMenu(null);
    setUiShellMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'CLOSE_PANEL' }).memory);
    clientRef.current?.requestTargets();
    dispatchSharedAppStreamModeAction(adjustKey, {
      type: 'OPEN_PICKER',
      currentMode: isAppMode ? 'AppStreaming' : 'DesktopStreaming',
      currentSelectedIds: snapshot.selectedTargets.map((target) => target.streamTargetId),
      currentSlots: enrichedTiledSlots,
    });
  };
const openGroupEditor = (group: RemoteWindowActiveEncoderGroup) => {
    setActiveCornerMenu(null);
    setUiShellMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'CLOSE_PANEL' }).memory);
    setMergeAppsStream(true);
    clientRef.current?.requestTargets();
    dispatchSharedAppStreamModeAction(adjustKey, {
      type: 'OPEN_PICKER',
      currentMode: isAppMode ? 'AppStreaming' : 'DesktopStreaming',
      currentSelectedIds: group.members.map((m) => m.targetId).slice(0, 8),
      currentSlots: enrichedTiledSlots,
    });
  };
const openGroupEditorRef = useRef(openGroupEditor);
openGroupEditorRef.current = openGroupEditor;
const renderActiveGroupsSection = (
    groups: readonly RemoteWindowActiveEncoderGroup[],
    testId: string,
  ) => {
const liveGroups = groups.filter((group) => !group.suggested);
if ((liveGroups.length === 0)) return null;
return <div
        data-testid={testId}
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 6,
          padding: 8,
          borderRadius: 8,
          background: 'var(--shell-panelBg)',
          border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 28%, transparent)',
        }}
      >
        <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--shell-panelText)' }}>
          正在串流的编码组 ({liveGroups.length})
        </div>
        {liveGroups.map((group) => {
          const isAppGroup = group.kind === 'app-group';
          const isDisplayGroup = group.kind === 'display';
          const badge = isDisplayGroup ? '全屏' : isAppGroup ? 'App 组合' : '独立流';
          return (
            <div
              key={group.groupId}
              data-testid={`mac-active-group-${group.groupId}`}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 5,
                padding: '6px 8px',
                borderRadius: 7,
                border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)',
                background: 'var(--shell-panelSurface)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
                  <span style={{ fontSize: 11, padding: '1px 5px', borderRadius: 4, background: 'rgba(99, 102, 241, 0.2)', color: '#c7d2fe', flexShrink: 0 }}>
                    {badge}
                  </span>
                  <span style={{ fontSize: 11, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {group.title}
                  </span>
                </div>
                <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)', flexShrink: 0 }}>
                  {group.subscriberCount} 端 · {group.width}×{group.height}
                </span>
              </div>
              {isAppGroup && group.members.length > 0 ? (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {group.members.map((member) => (
                    <button
                      key={`${group.groupId}:${member.targetId}`}
                      type="button"
                      className="mac-secondary-button"
                      style={{ fontSize: 11, padding: '2px 6px', borderRadius: 5 }}
                      onClick={() => {
                        dispatchSharedAppStreamModeAction(adjustKey, { type: 'COMMIT_APP_STREAM' });
                        clientRef.current?.joinActiveGroup(group, member.targetId, getSurfaceSize());
                      }}
                    >
                      {member.title}
                    </button>
                  ))}
                </div>
              ) : null}
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className="mac-primary-button"
                  data-testid={`mac-join-group-${group.groupId}`}
                  style={{ fontSize: 11, padding: '3px 8px', flex: 1 }}
                  onClick={() => {
                                        if ((isDisplayGroup)) {
                    dispatchSharedAppStreamModeAction(adjustKey, { type: 'SWITCH_TO_DESKTOP' });
                    lastTiledSigRef.current = '';
                    onTiledSlotsChangeRef.current?.([]);
                    } else dispatchSharedAppStreamModeAction(adjustKey, { type: 'COMMIT_APP_STREAM' });
                    clientRef.current?.joinActiveGroup(group, null, getSurfaceSize());
                  }}
                >
                  {isDisplayGroup ? `加入全屏 · ${group.title}` : isAppGroup ? '加入组合' : '加入此流'}
                </button>
                {isAppGroup ? (
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid={`mac-edit-group-${group.groupId}`}
                    style={{ fontSize: 11, padding: '3px 8px' }}
                    onClick={() => openGroupEditor(group)}
                  >
                    修改组合
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>;
};
const activeCornerPlan = MAC_STAGE_FOUR_CORNER_CAPSULE_CHIPS.run(
    DEFAULT_MAC_STAGE_FOUR_CORNER_POLICY,
    {
      currentOpenCorner: activeCornerMenu,
      clickedCorner: null,
      containerWidth: surfaceBounds.width,
      containerHeight: surfaceBounds.height,
    },
  );
const inputCornerTabPlan = MAC_STAGE_INPUT_CORNER_TAB_CHIPS.run(
    MAC_STAGE_INPUT_CORNER_TAB_TABLE,
    {
      requestedTab: inputCornerTab,
      hasTransport: Boolean(transport),
    },
  );
const toggleCornerMenu = (corner: MacStageCornerId) => {
    const plan = MAC_STAGE_FOUR_CORNER_CAPSULE_CHIPS.run(
      DEFAULT_MAC_STAGE_FOUR_CORNER_POLICY,
      {
        currentOpenCorner: activeCornerMenu,
        clickedCorner: corner,
        containerWidth: surfaceBounds.width,
        containerHeight: surfaceBounds.height,
      },
    );
    setActiveCornerMenu(plan.nextOpenCorner);
        if ((plan.dismissOuterPanels)) {
        if ((controlCenterOpen || netStatsOpen)) setUiShellMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'CLOSE_PANEL' }).memory);
    if ((appsMenuOpen)) { cancelAppPicker(); }
    setDisplayMoverOpen(false);
    setRailAnchorRect(null);
    }
  };
const openAppPickerRef = useRef(openAppPicker);
openAppPickerRef.current = openAppPicker;
const {
    imeAnchor,
    focusImeInput,
    sendImeText,
    recordImeVerificationEcho,
    surfaceHandlers,
    imeHandlers,
  } = useMacRemoteWindowInputHandlers({
    phase: snapshot.phase,
    active,
    streamId: snapshot.streamId,
    transport,
    activeTarget: snapshot.activeTarget,
    displayMode,
    keyboardMode,
    centeredVideo: isActual1to1,
    disabled: inputLockedByMode,
    clientRef,
    surfaceRef,
    videoRef,
    croppedBoxRef,
    stageMode: stageViewport.mode,
    imeInputRef,
    onStageFocusedChange: setStageFocused,
    onNonRenderedContextMenu,
  });
sendImeTextRef.current = sendImeText;
recordImeVerificationEchoRef.current = recordImeVerificationEcho;
useEffect(() => (!controlCenterOpen && !netStatsOpen && !appsMenuOpen && !activeCornerMenu && !displayMoverOpen) ? (undefined) : (() => {
const onPointerDownOutside = (event: PointerEvent) => {
const target = event.target as HTMLElement | null;
if ((target?.closest?.('[data-mac-stage-popover-root="true"]'))) return undefined;
if ((controlCenterOpen || netStatsOpen)) setUiShellMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'CLOSE_PANEL' }).memory);
if ((appsMenuOpen)) cancelAppPicker();
if ((activeCornerMenu)) setActiveCornerMenu(null);
if ((displayMoverOpen)) setDisplayMoverOpen(false);
setRailAnchorRect(null);
};
window.addEventListener('pointerdown', onPointerDownOutside, true);
return () => window.removeEventListener('pointerdown', onPointerDownOutside, true);
})(), [activeCornerMenu, appsMenuOpen, controlCenterOpen, displayMoverOpen, netStatsOpen]);
const activeDropTargetTitle = (
    slotCrop?.title
    || snapshot.activeTarget?.videoTarget.ownerName
    || snapshot.activeTarget?.videoTarget.title
    || hostEndpoint?.bridgeHost
    || '当前 APP'
  );
const focusActiveDropTarget = useCallback(() => {
        if ((rawSlotCrop && rawSlotCrop.pid > 0 && rawSlotCrop.windowId > 0)) clientRef.current?.focusStreamTarget(rawSlotCrop.targetId, rawSlotCrop.pid, rawSlotCrop.windowId); else clientRef.current?.focusCurrentStream();
  }, [rawSlotCrop]);
const deliverTextToActiveTarget = useCallback((text: string) => (!text) ? undefined : (() => {
focusActiveDropTarget();
if ((!transport)) {
  sendImeText(text);
  return;
}
{
  const targetId = snapshot.activeTarget?.streamTargetId || snapshot.selectedTargets[0]?.streamTargetId;
  lastSyncedClipboardSigRef.current = buildClipboardTextSignature(text);
  suppressRemotePullUntilRef.current = Date.now() + 4000;
  const sent = transport.sendRawJson({
        type: 'remote-clipboard-paste',
        payload: {
          ...(snapshot.streamId ? { streamId: snapshot.streamId } : {}),
          ...(targetId ? { targetId } : {}),
          text,
          pasteShortcut: 'cmd+v',
        },
      });
    if ((!sent)) {
    sendImeText(text);
    flashClipboardFeedback('已通过输入通道发送文字', 2000);
    return;
  }
  flashClipboardFeedback(`已贴入文字到 ${activeDropTargetTitle}`, 2000);
}
})(), [activeDropTargetTitle, focusActiveDropTarget, sendImeText, snapshot.activeTarget?.streamTargetId, snapshot.selectedTargets, snapshot.streamId, transport]);
const deliverImageToActiveTarget = useCallback((base64: string) => (!base64) ? undefined : (!transport) ? (() => {
      flashClipboardFeedback('远端控制通道未连接，无法粘贴图片');
      return;
    })() : (() => {
focusActiveDropTarget();
const targetId = snapshot.activeTarget?.streamTargetId || snapshot.selectedTargets[0]?.streamTargetId;
lastSyncedClipboardSigRef.current = buildClipboardImageSignature(base64);
suppressRemotePullUntilRef.current = Date.now() + 4000;
const sent = transport.sendRawJson({
      type: 'remote-clipboard-paste',
      payload: {
        ...(snapshot.streamId ? { streamId: snapshot.streamId } : {}),
        ...(targetId ? { targetId } : {}),
        imagePngBase64: base64,
        pasteShortcut: 'cmd+v',
      },
    });
if ((!sent)) {
  flashClipboardFeedback('远端控制通道未就绪，图片粘贴发送失败');
  return;
}
flashClipboardFeedback(`已贴入图片到 ${activeDropTargetTitle}`, 2000);
})(), [activeDropTargetTitle, focusActiveDropTarget, snapshot.activeTarget?.streamTargetId, snapshot.selectedTargets, snapshot.streamId, transport]);
const deliverExternalFileToActiveTarget = useCallback((file: File) => {
if ((!transport)) {
  flashClipboardFeedback('远端控制通道未连接，无法投递文件');
  return;
}
{
  focusActiveDropTarget();
  const rawHost = hostEndpoint?.bridgeHost?.trim() || '';
  const rawPort = hostEndpoint?.bridgePort;
  const httpBaseUrl = formatDirectDaemonHttpOrigin(rawHost, rawPort);
  const httpToken = hostEndpoint?.authToken?.trim() || bridgeSettings?.targetAuthToken?.trim() || undefined;
  flashClipboardFeedback(`正在投递 ${file.name || '文件'} 到远端 Downloads…`, 2500);
  void uploadFileToRemoteDownloads((m) => transport.sendRawJson(m), file, { httpBaseUrl, httpToken })
        .then(({ fileName, remotePath }) => {
          deliverTextToActiveTarget(remotePath);
          flashClipboardFeedback(`已下载 ${fileName} 并贴入路径`, 3000);
        })
        .catch((err) => {
          flashClipboardFeedback(`投递失败：${err instanceof Error ? err.message : String(err)}`, 3500);
        });
}
}, [bridgeSettings?.targetAuthToken, deliverTextToActiveTarget, focusActiveDropTarget, hostEndpoint?.authToken, hostEndpoint?.bridgeHost, hostEndpoint?.bridgePort, transport]);
const deliverHubFileToActiveTarget = useCallback(async (item: { itemId: string; fileName?: string; mimeType?: string; bytesBase64?: string }) => {
const deliverBase64 = (bytesBase64: string, fileName?: string, mimeType?: string) => {
  const binary = atob(bytesBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  deliverExternalFileToActiveTarget(new File([bytes], fileName || item.fileName || 'transfer-file', { type: mimeType || item.mimeType || 'application/octet-stream' }));
};
if ((item.bytesBase64)) {
  deliverBase64(item.bytesBase64, item.fileName, item.mimeType);
  return;
}
{
  const fileHubApi = (typeof window !== 'undefined'
        ? (window as unknown as {
            ztermMac?: {
              fileHub?: {
                fetchForDelivery?: (payload: { itemId: string; fileName?: string }) => Promise<{
                  ok: boolean;
                  fileName?: string;
                  mimeType?: string;
                  bytesBase64?: string;
                  error?: string;
                }>;
              };
            };
          }).ztermMac?.fileHub
        : undefined);
    if ((!fileHubApi?.fetchForDelivery)) {
    flashClipboardFeedback('当前环境未启用中转站文件取回能力');
    return;
  }
  return (async () => {
  const fetched = await fileHubApi.fetchForDelivery!({ itemId: item.itemId, fileName: item.fileName });
    if ((!fetched.ok || !fetched.bytesBase64)) {
    flashClipboardFeedback(`拉取中转文件失败：${fetched.error || '未知错误'}`);
    return;
  }
  return (async () => {
  deliverBase64(fetched.bytesBase64!, fetched.fileName, fetched.mimeType);
  })();
  })();
}
}, [deliverExternalFileToActiveTarget]);
const executePanelExternalDropAction = useCallback(async (files: readonly File[], action: 'open-remote' | 'paste-path-remote') => {
  if (!transport || files.length === 0) {
    flashClipboardFeedback('远端控制通道未连接，无法投递文件');
    return;
  }
  focusActiveDropTarget();
  const rawHost = hostEndpoint?.bridgeHost?.trim() || '';
  const rawPort = hostEndpoint?.bridgePort;
  const bracketedHost = rawHost.includes(':') && !rawHost.startsWith('[') ? `[${rawHost}]` : rawHost;
  const httpBaseUrl = bracketedHost && typeof rawPort === 'number' && rawPort > 0
    ? `http://${bracketedHost}:${rawPort}`
    : undefined;
  const httpToken = hostEndpoint?.authToken?.trim() || bridgeSettings?.targetAuthToken?.trim() || undefined;
  const uploadedPaths: string[] = [];
  for (const file of files) {
    flashClipboardFeedback(`正在上传 ${file.name || '文件'} 到远端 inbox…`, 2500);
    const { remotePath } = await uploadFileToRemoteDownloads((m) => transport.sendRawJson(m), file, {
      httpBaseUrl,
      httpToken,
      targetDir: '~/Downloads/zterm-inbox',
      avoidOverwrite: true,
      onFileTransferMessage: transport.onServerMessage
        ? (handler) => transport.onServerMessage!((msg) => handler(msg))
        : undefined,
    });
    uploadedPaths.push(remotePath);
    if (action === 'open-remote') {
      transport.sendRawJson({
        type: 'file-open-request',
        payload: {
          requestId: `fopen-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          path: remotePath,
        },
      });
    }
  }
  if (action === 'paste-path-remote' && uploadedPaths.length > 0) {
    deliverTextToActiveTarget(uploadedPaths.join(' '));
    flashClipboardFeedback(`已上传并贴入路径 (${uploadedPaths.length})`, 3000);
  } else {
    flashClipboardFeedback(`已上传并请求远端打开 (${uploadedPaths.length})`, 3000);
  }
}, [bridgeSettings?.targetAuthToken, deliverTextToActiveTarget, focusActiveDropTarget, hostEndpoint?.authToken, hostEndpoint?.bridgeHost, hostEndpoint?.bridgePort, transport]);
const panelDnD = usePanelDropAndPaste({
    targetTitle: activeDropTargetTitle,
    disabled: !open,
    onFocusTarget: focusActiveDropTarget,
    onDeliverText: deliverTextToActiveTarget,
    onDeliverImage: deliverImageToActiveTarget,
    onDeliverHubFile: (itemId, fileName) => {
      void deliverHubFileToActiveTarget({ itemId, fileName });
    },
    onDeliverExternalFile: deliverExternalFileToActiveTarget,
    onDeliverExternalFiles: onRequestExternalDrop
      ? (files) => {
          onRequestExternalDrop({
            files,
            targetTitle: activeDropTargetTitle,
            executePanelAction: (action) => executePanelExternalDropAction(files, action),
          });
        }
      : undefined,
  });
const onRegisterDeliveryHandlerRef = useRef(onRegisterDeliveryHandler);
onRegisterDeliveryHandlerRef.current = onRegisterDeliveryHandler;
useEffect(() => (!open || snapshot.phase !== 'streaming') ? (() => {
      onRegisterDeliveryHandlerRef.current?.(null);
      return undefined;
    })() : (() => {
onRegisterDeliveryHandlerRef.current?.({
      targetTitle: activeDropTargetTitle,
      deliverText: deliverTextToActiveTarget,
      deliverImage: deliverImageToActiveTarget,
      deliverFile: deliverHubFileToActiveTarget,
    });
return undefined;
})(), [activeDropTargetTitle, deliverHubFileToActiveTarget, deliverImageToActiveTarget, deliverTextToActiveTarget, open, snapshot.phase]);
useEffect(() => () => {
    onRegisterDeliveryHandlerRef.current?.(null);
  }, []);
const prevOverlayOpenRef = useRef(anyLocalOverlayOpen);
useEffect(() => {
    const restoreImeFocusIfStageIdle = () => (!active || !open || snapshot.phase !== 'streaming' || inputLockedByMode || anyLocalOverlayOpen) ? undefined : (document.querySelector('[role="dialog"],[role="menu"],[data-testid="mac-local-connection-hub-popover"]')) ? undefined : (() => {
const kind = classifyMacStageActiveElement(document.activeElement, imeInputRef.current);
if ((!decideMacStageFocusClaim(active, kind).shouldClaimImeFocus)) return undefined;
focusImeInput();
})();
    prevOverlayOpenRef.current = anyLocalOverlayOpen;
        if ((active && open && snapshot.phase === 'streaming' && !inputLockedByMode && !anyLocalOverlayOpen)) restoreImeFocusIfStageIdle();
    let rafId: number | null = null;
    const restoreAfterPointerUp = () => {
      if ((rafId !== null)) { window.cancelAnimationFrame(rafId); }
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        restoreImeFocusIfStageIdle();
      });
    };
    const handleVisibilityRestore = () => {
            if ((!document.hidden)) restoreImeFocusIfStageIdle();
    };
    window.addEventListener('focus', restoreImeFocusIfStageIdle);
    window.addEventListener('pointerup', restoreAfterPointerUp, true);
    document.addEventListener('visibilitychange', handleVisibilityRestore);
    return () => {
      if ((rafId !== null)) { window.cancelAnimationFrame(rafId); }
      window.removeEventListener('focus', restoreImeFocusIfStageIdle);
      window.removeEventListener('pointerup', restoreAfterPointerUp, true);
      document.removeEventListener('visibilitychange', handleVisibilityRestore);
    };
  }, [active, anyLocalOverlayOpen, focusImeInput, inputLockedByMode, open, snapshot.phase]);
useEffect(() => (!active || !open || snapshot.phase !== 'streaming' || inputLockedByMode || anyLocalOverlayOpen) ? (undefined) : (() => {
const onStrandedKeyDown = (e: KeyboardEvent) => (typeof document !== 'undefined' && !document.hasFocus()) ? undefined : (() => {
const target = (e.target instanceof Element ? e.target : document.activeElement) as Element | null;
if ((target && surfaceRef.current?.contains(target))) return undefined;
if ((classifyMacStageActiveElement(target, imeInputRef.current) === 'local-editable')) return undefined;
if ((target?.closest?.(
          '[role="dialog"],[role="menu"],[data-testid="mac-local-connection-hub-popover"],'
          + '[data-testid="mac-remote-window-network-menu"],'
          + '[data-testid="mac-remote-window-net-stats-card"],[data-testid="mac-remote-window-apps-menu"]',
        )
        || document.querySelector('[role="dialog"],[role="menu"],[data-testid="mac-local-connection-hub-popover"]'))) return undefined;
if ((e.isComposing || e.key === 'Process' || e.keyCode === 229)) {
  focusImeInput();
  return;
}
if ((e.defaultPrevented)) return undefined;
if ((e.key === 'Escape')) {
if ((screenMode === 'immersive' || isLayoutPreview || isPanelAdjust || anyLocalOverlayOpen)) return undefined;
{
  e.preventDefault();
  focusImeInput();
  const hardwareKeycode = keyboardModeRef.current === 'hardware' || Boolean(snapshot.gameMode);
  clientRef.current?.sendKeyboardInput({
            kind: 'key',
            phase: 'down',
            key: e.key,
            code: e.code,
            metaKey: e.metaKey,
            ctrlKey: e.ctrlKey,
            altKey: e.altKey,
            shiftKey: e.shiftKey,
            ...(hardwareKeycode ? { hardwareKeycode: true } : {}),
          }, 'reliable');
  return;
}
}
if ((e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'q')) return undefined;
if ((snapshot.phase === 'streaming'
        && (e.metaKey || e.ctrlKey || e.altKey)
        && e.shiftKey
        && (e.code === 'KeyN' || e.key.toLowerCase() === 'n'))) {
  e.preventDefault();
  e.stopPropagation();
  const rect = videoRef.current?.getBoundingClientRect();
  clientRef.current?.toggleEncoderNetworkPriority({
    width: Math.max(320, Math.round(rect?.width || window.innerWidth || 1280)),
    height: Math.max(240, Math.round(rect?.height || window.innerHeight || 720)),
  });
  return;
}
if ((e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta' || e.key === 'CapsLock')) {
  focusImeInput();
  return;
}
{
  e.preventDefault();
  focusImeInput();
  const hardwareKeycode = keyboardModeRef.current === 'hardware' || Boolean(snapshot.gameMode);
  const isPlainPrintable = e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey;
    if ((isPlainPrintable && !(hardwareKeycode && Boolean(e.code)))) {
    sendImeText(e.key);
    return;
  }
  clientRef.current?.sendKeyboardInput({
          kind: 'key',
          phase: 'down',
          key: e.key,
          code: e.code,
          metaKey: e.metaKey,
          ctrlKey: e.ctrlKey,
          altKey: e.altKey,
          shiftKey: e.shiftKey,
          ...(hardwareKeycode ? { hardwareKeycode: true } : {}),
        }, 'reliable');
}
})();
window.addEventListener('keydown', onStrandedKeyDown, true);
return () => window.removeEventListener('keydown', onStrandedKeyDown, true);
})(), [active, anyLocalOverlayOpen, focusImeInput, inputLockedByMode, isLayoutPreview, isPanelAdjust, open, screenMode, sendImeText, snapshot.gameMode, snapshot.phase]);
const screenshotRegions = useRef<PanelScreenshotStream['getAppRegions']>(() => []);
screenshotRegions.current = (pane) => {
const video = videoRef.current;
const viewport = video?.parentElement;
const surface = surfaceRef.current;
const { activeTarget, phase, targets, selectedTargets, tiledLayout, atlasExpanding } = snapshot;
if ((phase !== 'streaming' || atlasExpanding || !activeTarget || !video || !viewport || !surface || video.readyState < 2)) return [];
{
  const relative = (box: DOMRect) => ({
        left: box.left - pane.left, top: box.top - pane.top, width: box.width, height: box.height,
      });
  const visibleStage = intersectScreenshotRects(relative(surface.getBoundingClientRect()), {
        left: 0, top: 0, width: pane.width, height: pane.height,
      });
    if ((!visibleStage)) return [];
  {
    const visibleBox = intersectScreenshotRects(visibleStage, relative(viewport.getBoundingClientRect()));
        if ((!visibleBox)) return [];
    {
      const knownTargets = new Map([...selectedTargets, activeTarget, ...targets].map((target) => [target.streamTargetId, target]));
      return resolvePanelScreenshotAppRegions({
            targets: [...knownTargets.values()],
            activeTarget,
            tiledLayout,
            videoBox: relative(video.getBoundingClientRect()),
            visibleBox,
            frameSize: { width: video.videoWidth, height: video.videoHeight },
            fit: stageViewport.screenshotFit,
          });
    }
  }
}
};
const lastRemoteTargetChangeSigRef = useRef<string>('');
useEffect(() => {
        if ((!slotCrop)) onActiveTargetChangeRef.current?.(snapshot.activeTarget);
        if ((!sourcePersistKey && snapshot.activeTarget)) {
    const behavior = resolveMacStreamSourceBehavior(effectiveSourceKind);
    const nextInfo = buildRemoteTargetChangeInfo(
      snapshot.activeTarget,
      behavior.allowTiledFollowerSync ? snapshot.selectedTargets : [snapshot.activeTarget],
      behavior.isolation,
      effectiveSourceKind,
    );
    const nextSig = JSON.stringify([
      nextInfo.targetId,
      nextInfo.sourceKind,
      nextInfo.mode,
      nextInfo.isolation,
      nextInfo.appName ?? '',
      nextInfo.appBundleId ?? '',
      nextInfo.selectedTargetIds,
    ]);
        if ((nextSig !== lastRemoteTargetChangeSigRef.current)) {
    lastRemoteTargetChangeSigRef.current = nextSig;
    onRemoteStreamTargetChangeRef.current?.(nextInfo);
    }
    }
    onStreamSnapshotRef.current?.({
      isDesktop: isDesktopDisplayTarget(snapshot.activeTarget),
      getAppRegions: (pane) => screenshotRegions.current(pane),
      openAppStreamPicker: () => openAppPickerRef.current(),
      syncImageToRemoteClipboard: (pngBase64: string) => (!transport || !pngBase64) ? (false) : (() => {
const sig = buildClipboardImageSignature(pngBase64);
lastSyncedClipboardSigRef.current = sig;
suppressRemotePullUntilRef.current = Date.now() + 4000;
const ok = transport.sendRawJson({
          type: 'remote-clipboard-set',
          payload: { imagePngBase64: pngBase64 },
        });
if ((ok)) setClipboardHistory((prev) => [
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
return ok;
})(),
    });
  }, [snapshot.activeTarget, snapshot.selectedTargets, snapshot.targets, effectiveSourceKind, transport]);
useEffect(() => (!preferBrowserTarget || autoPickedBrowserRef.current || snapshot.targets.length === 0) ? undefined : (() => {
const browserTarget = snapshot.targets.find((t) => isRemoteWindowBrowserTarget(t));
if ((browserTarget && snapshot.activeTarget?.streamTargetId !== browserTarget.streamTargetId)) {
  autoPickedBrowserRef.current = true;
  clientRef.current?.startStream(browserTarget, getSurfaceSize());
}
})(), [preferBrowserTarget, snapshot.activeTarget?.streamTargetId, snapshot.targets]);
useEffect(() => (!open
      || snapshot.phase !== 'streaming'
      || !snapshot.streamId
      || !isRemoteWindowCdpBrowserTarget(snapshot.activeTarget)) ? undefined : (lastAutoDesktopUaStreamIdRef.current === snapshot.streamId) ? undefined : (() => {
lastAutoDesktopUaStreamIdRef.current = snapshot.streamId;
if ((snapshot.activeTarget)) clientRef.current?.setBrowserUserAgent(snapshot.activeTarget, 'desktop');
})(), [open, snapshot.activeTarget, snapshot.phase, snapshot.streamId]);
useEffect(() => {
const surface = surfaceRef.current;
if ((!open || snapshot.phase !== 'streaming' || !surface || typeof ResizeObserver === 'undefined')) return undefined;
{
  const syncSurfaceAndRemoteWindow = (w: number, h: number) => (w < 100 || h < 100) ? undefined : (() => {
  clientRef.current?.updateVideoOptions({}, { width: w, height: h });
  })();
  const initialRect = surface.getBoundingClientRect();
  let timer: number | null = window.setTimeout(() => {
        syncSurfaceAndRemoteWindow(Math.round(initialRect.width), Math.round(initialRect.height));
      }, 120);
  const ro = new ResizeObserver((entries) => {
  const entry = entries[0];
    if ((!entry)) return undefined;
  {
    const w = Math.round(entry.contentRect.width);
    const h = Math.round(entry.contentRect.height);
        if ((w < 100 || h < 100)) return undefined;
    if ((timer !== null)) { window.clearTimeout(timer); }
    timer = window.setTimeout(() => {
            syncSurfaceAndRemoteWindow(w, h);
          }, 250);
  }
  });
  ro.observe(surface);
  return () => {
        if ((timer !== null)) { window.clearTimeout(timer); }
        ro.disconnect();
      };
}
}, [autoResizeWindow, open, snapshot.activeTarget, snapshot.phase, snapshot.streamId]);
useEffect(() => {
const video = videoRef.current;
if ((!video)) return undefined;
{
  const nextStream = snapshot.mediaStream ?? null;
    if ((video.srcObject !== nextStream)) video.srcObject = nextStream;
    if ((video.videoWidth > 0 && video.videoHeight > 0)) setVideoDims((prev) => (prev && prev.width === video.videoWidth && prev.height === video.videoHeight
    ? prev
    : { width: video.videoWidth, height: video.videoHeight }));
    if ((nextStream)) void video.play().catch(() => {});
}
}, [snapshot.mediaStream, Boolean(viewerCropRect), isLayoutPreview]);
useEffect(() => {
  const nextStream = snapshot.mediaStream ?? null;
  if (!nextStream || isLayoutPreview) {
    setAwaitingFirstValidFrame(false);
    return undefined;
  }
  const video = videoRef.current as (HTMLVideoElement & {
    requestVideoFrameCallback?: (cb: () => void) => number;
    cancelVideoFrameCallback?: (id: number) => void;
  }) | null;
  if (!video || typeof video.requestVideoFrameCallback !== 'function') {
    setAwaitingFirstValidFrame(false);
    return undefined;
  }
  let cancelled = false;
  let frameHandle: number | null = null;
  let lastKeyframeRequestAt = 0;
  setAwaitingFirstValidFrame(true);
  const safetyTimer = window.setTimeout(() => {
    if (!cancelled) setAwaitingFirstValidFrame(false);
  }, 2500);
  const probeCanvas = document.createElement('canvas');
  probeCanvas.width = 4;
  probeCanvas.height = 4;
  const ctx = probeCanvas.getContext('2d', { willReadFrequently: true });
  const schedule = () => {
    if (cancelled) return;
    frameHandle = video.requestVideoFrameCallback!(onFrame);
  };
  const onFrame = () => {
    frameHandle = null;
    if (cancelled) return;
    if (video.videoWidth <= 0 || video.videoHeight <= 0) {
      schedule();
      return;
    }
    if (ctx) {
      try {
        ctx.drawImage(video, 0, 0, 4, 4);
        const sample = ctx.getImageData(0, 0, 4, 4).data;
        if (isYuvZeroGreenRgbaSample(sample)) {
          const now = Date.now();
          if (now - lastKeyframeRequestAt >= 250) {
            lastKeyframeRequestAt = now;
            clientRef.current?.requestKeyframe();
          }
          schedule();
          return;
        }
      } catch {
        // Fall through and reveal the decoded video frame.
      }
    }
    window.clearTimeout(safetyTimer);
    setAwaitingFirstValidFrame(false);
  };
  schedule();
  return () => {
    cancelled = true;
    window.clearTimeout(safetyTimer);
    if (frameHandle !== null && typeof video.cancelVideoFrameCallback === 'function') {
      video.cancelVideoFrameCallback(frameHandle);
    }
  };
}, [snapshot.mediaStream, isLayoutPreview]);
const onContentAspectRatioChangeRef = useRef(onContentAspectRatioChange);
onContentAspectRatioChangeRef.current = onContentAspectRatioChange;
const onLaunchTargetInFloatingWindowRef = useRef(onLaunchTargetInFloatingWindow);
onLaunchTargetInFloatingWindowRef.current = onLaunchTargetInFloatingWindow;
useEffect(() => {
  setVideoDims(null);
}, [snapshot.activeTarget?.streamTargetId]);
useEffect(() => {
const cb = onContentAspectRatioChangeRef.current;
if ((!cb)) return undefined;
const localDpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0
  ? window.devicePixelRatio
  : 1;
const targetBounds = snapshot.activeTarget?.videoTarget?.cropRectTopLeftPx ?? snapshot.activeTarget?.videoTarget?.windowBoundsTopLeftPx;
const hasLogicalTargetBounds = Boolean(targetBounds && targetBounds.width > 0 && targetBounds.height > 0);
const hasLogicalSlotOrig = Boolean(slotCrop?.origWidth && slotCrop?.origHeight && slotCrop.origWidth > 0 && slotCrop.origHeight > 0);
const hasVideoDims = Boolean(videoDims && videoDims.width > 0 && videoDims.height > 0);
const hasSlotCropRatio = Boolean(slotCrop && slotCrop.nw > 0 && slotCrop.nh > 0 && hasVideoDims);
const isSmallAppTarget = Boolean(
  (slotCrop && slotCrop.targetId)
  || (snapshot.activeTarget && (!isDesktopDisplayTarget(snapshot.activeTarget) || isVirtualDisplayTarget(snapshot.activeTarget))),
);
hasLogicalSlotOrig
  ? cb({ width: Math.round(slotCrop!.origWidth!), height: Math.round(slotCrop!.origHeight!), source: 'slot', isSmallAppTarget, appScaleMode })
  : hasLogicalTargetBounds
    ? cb({ width: Math.round(targetBounds!.width), height: Math.round(targetBounds!.height), source: 'target', isSmallAppTarget, appScaleMode })
    : hasSlotCropRatio
      ? cb({
          width: Math.max(1, Math.round((videoDims!.width * slotCrop!.nw) / localDpr)),
          height: Math.max(1, Math.round((videoDims!.height * slotCrop!.nh) / localDpr)),
          source: 'slot',
          isSmallAppTarget,
          appScaleMode,
        })
      : hasVideoDims
        ? cb({
            width: Math.max(1, Math.round(videoDims!.width / localDpr)),
            height: Math.max(1, Math.round(videoDims!.height / localDpr)),
            source: 'video',
            isSmallAppTarget,
            appScaleMode,
          })
        : undefined;
}, [appScaleMode, slotCrop, snapshot.activeTarget, videoDims]);
const getSurfaceSize = () => {
    const rect = surfaceRef.current?.getBoundingClientRect();
    return {
      width: rect?.width && rect.width > 0 ? rect.width : 1920,
      height: rect?.height && rect.height > 0 ? rect.height : 1080,
    };
  };
if ((!open)) return null;
{
  const toggleFullscreen = useCallback(async () => {
  const el = stageRootRef.current;
  return (!el) ? undefined : (async () => {
  setFullscreenError('');
  try {
                if ((document.fullscreenElement === el)) {
          await document.exitFullscreen?.();
          setScreenMode('normal');
        } else if ((typeof el.requestFullscreen === 'function')) {
            await el.requestFullscreen();
            setScreenMode('fullscreen');
          } else setScreenMode((prev) => (prev === 'normal' ? 'immersive' : 'normal'));
      } catch (err) {
        setScreenMode('normal');
        setFullscreenError(err instanceof Error ? err.message : '全屏切换失败');
      }
  })();
  }, []);
  const handleToggleAndroidPrivacyScreenOff = () => {
    const next = !androidPrivacyActive;
    setAndroidPrivacyActive(next);
    transport?.sendRawJson({
      type: 'remote-window-host-privacy-set',
      payload: {
        requestId: `mac-android-privacy-${Date.now()}`,
        enabled: next,
        active: next,
        privacyScreen: next,
      },
    });
  };
  const renderAndroidQuickBar = () => (
    <MacAndroidHostStageOverlay
      disabled={snapshot.phase !== 'streaming' || inputLockedByMode}
      privacyScreenOffSupported={androidPrivacySupported}
      privacyScreenOffActive={androidPrivacyActive}
      privacyMode={androidPrivacyMode}
      transport={transport}
      unlockOpen={androidUnlockOpen}
      unlockStatus={androidUnlockStatus}
      onUnlockOpenChange={setAndroidUnlockOpen}
      onSendAndroidAction={(action) =>
        dispatchMacAndroidAction(
          isAndroidTarget,
          snapshot.phase === 'streaming' && !inputLockedByMode,
          clientRef.current,
          action,
        )
      }
      onTogglePrivacyScreenOff={handleToggleAndroidPrivacyScreenOff}
    />
  );
  const renderQuickBar = () => (
          <MacFloatingQuickBar
            micActive={micSnapshot.active}
            micPending={micSnapshot.pending}
            keysEnabled={snapshot.phase === 'streaming' && !inputLockedByMode}
            clipboardHistory={clipboardHistory}
            fileTransferOpen={fileTransferOpen}
            onStageRelayout={() => void clientRef.current?.requestStageRelayout()}
            onPasteLocalClipboard={() => {
              const macClip = (window as unknown as { ztermMac?: { clipboard?: { readText?: () => Promise<string> } } }).ztermMac?.clipboard;
              const read = macClip?.readText ? macClip.readText() : navigator.clipboard?.readText?.();
              void Promise.resolve(read).then((txt) => {
                if ((txt)) { sendImeText(txt); }
              }).catch(() => {});
            }}
            onUploadImage={(file) => (!transport) ? (() => {
                flashClipboardFeedback('远端控制通道未连接，无法粘贴图片');
                return;
              })() : (() => {
  const reader = new FileReader();
  reader.onload = () => {
  const result = typeof reader.result === 'string' ? reader.result : '';
  const base64 = result.includes(',') ? result.split(',')[1] : result;
    if ((!base64)) return undefined;
  {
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
        if ((!sent)) flashClipboardFeedback('远端控制通道未就绪，图片粘贴发送失败');
  }
  };
  reader.readAsDataURL(file);
  })()}
            onSendFileReveal={(file) => {
    if ((!transport)) return undefined;
  {
    const rawHost = hostEndpoint?.bridgeHost?.trim() || '';
    const rawPort = hostEndpoint?.bridgePort;
    const httpBaseUrl = formatDirectDaemonHttpOrigin(rawHost, rawPort);
    const httpToken = hostEndpoint?.authToken?.trim() || bridgeSettings?.targetAuthToken?.trim() || undefined;
    void uploadFileRevealChunks((m) => transport.sendRawJson(m), file, { httpBaseUrl, httpToken })
                  .then((name) => flashClipboardFeedback(`已发送 ${name} 到远端下载目录并定位`, 3000))
                  .catch(() => {});
  }
  }}
            onSendKey={(key, mods) => clientRef.current?.sendKeyTap(key, mods)}
            onSendText={(sequence) => {
              let cleanupRef: (() => void) | null = null;
              const cleanup = dispatchMacQuickBarTextSequence({
                sequence,
                streamId: snapshot.streamId,
                transport,
                sendImeText,
                sendEnter: () => {
                  if (cleanupRef) pendingQuickBarEnterCleanupsRef.current.delete(cleanupRef);
                  clientRef.current?.sendKeyTap('Enter', { code: 'Enter' });
                },
              });
              cleanupRef = cleanup;
              pendingQuickBarEnterCleanupsRef.current.add(cleanup);
            }}
            syncedShortcuts={syncedShortcuts}
            onSyncShortcuts={(items, updatedAt) => {
              setSyncedShortcuts(items);
              transport?.sendRawJson({
                type: 'remote-window-shortcuts-sync-request',
                payload: {
                  requestId: `mac-shortcuts-sync-${Date.now()}`,
                  items,
                  updatedAt: updatedAt ?? Date.now(),
                  updatedByDeviceId: MAC_SHORTCUT_DEVICE_ID,
                },
              });
            }}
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
              flashClipboardFeedback('已写入本机剪贴板', 2000);
            }}
            onPasteToRemote={(item) => (!transport) ? (() => {
                flashClipboardFeedback('远端控制通道未连接，无法粘贴');
                return;
              })() : (() => {
  const remotePayload = buildMacRemoteClipboardSetPayload(item);
    if ((!remotePayload)) {
    flashClipboardFeedback('剪贴板条目为空，未发送粘贴');
    return;
  }
  {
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
        if ((!sent)) flashClipboardFeedback('远端控制通道未就绪，粘贴发送失败');
  }
  })()}
          />
  );
  return (
      <div
        ref={stageRootRef}
        className="mac-remote-stage"
        data-testid="mac-remote-window-stage"
        data-screen-mode={screenMode}
        onKeyDownCapture={(e) => (e.key !== 'Escape' || e.defaultPrevented) ? undefined : (appsMenuOpen) ? (() => {
            cancelAppPicker();
            setActiveCornerMenu(null);
            setRailAnchorRect(null);
            e.preventDefault();
            e.stopPropagation();
            return;
          })() : (controlCenterOpen || netStatsOpen) ? (() => {
            setUiShellMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'CLOSE_PANEL' }).memory);
            setRailAnchorRect(null);
            e.preventDefault();
            e.stopPropagation();
            return;
          })() : (fileTransferOpen) ? (() => {
            setFileTransferOpen(false);
            e.preventDefault();
            e.stopPropagation();
            return;
          })() : (activeCornerMenu) ? (() => {
            setActiveCornerMenu(null);
            e.preventDefault();
            e.stopPropagation();
            return;
          })() : (isLayoutPreview) ? (() => {
            exitLayoutPreview();
            e.preventDefault();
            e.stopPropagation();
            return;
          })() : (isPanelAdjust) ? (() => {
            dispatchSharedAppStreamModeAction(adjustKey, { type: 'EXIT_PANEL_ADJUST' });
            e.preventDefault();
            e.stopPropagation();
            return;
          })() : (() => {
    if ((screenMode === 'immersive')) {
  setScreenMode('normal');
  e.preventDefault();
  e.stopPropagation();
  }
  })()}
        style={embedded && screenMode === 'normal'
          ? {
              position: 'relative',
              width: '100%',
              height: '100%',
              minHeight: 0,
              background: 'var(--shell-panelBg)',
              color: 'var(--shell-panelText)',
              display: 'flex',
              flexDirection: 'column',
            }
          : {
              position: 'fixed',
              inset: 0,
              zIndex: 1200,
              background: 'var(--shell-panelBg)',
              color: 'var(--shell-panelText)',
              display: 'flex',
              flexDirection: 'column',
            }}
      >
        {(() => {
          const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1200;
          const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 800;
          const netStatsFrame = railAnchorRect
            ? computeRightRailPopoverFrame({
                anchorRect: railAnchorRect,
                preferredWidth: 280,
                estimatedHeight: 340,
                viewportWidth,
                viewportHeight,
              })
            : null;
          const controlCenterFrame = railAnchorRect
            ? computeRightRailPopoverFrame({
                anchorRect: railAnchorRect,
                preferredWidth: 320,
                estimatedHeight: 430,
                viewportWidth,
                viewportHeight,
              })
            : null;
          const appsMenuFrame = railAnchorRect
            ? computeRightRailPopoverFrame({
                anchorRect: railAnchorRect,
                preferredWidth: 320,
                estimatedHeight: 428,
                viewportWidth,
                viewportHeight,
              })
            : null;
          return (
            <>
              {netStatsOpen ? (
                <MacRemoteWindowNetStatsCard
                  style={netStatsFrame
                    ? {
                        position: 'fixed',
                        left: netStatsFrame.left,
                        top: netStatsFrame.top,
                        width: netStatsFrame.width,
                        maxHeight: netStatsFrame.maxHeight,
                        overflowY: 'auto',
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
                  localInterfaces={localInterfaces}
                  onSelectLocalIp={(ip) => clientRef.current?.setPreferredLocalIp(ip, getSurfaceSize())}
                  activeNetworkPriority={snapshot.activeNetworkPriority ?? 'wan'}
                  onSelectNetworkPriority={(next) => clientRef.current?.chooseEncoderNetworkPriority(next, getSurfaceSize())}
                />
              ) : null}
  
              {controlCenterOpen ? (
                <MacRemoteWindowControlCenter
                  compact={Boolean(railAnchorRect)}
                  style={controlCenterFrame
                    ? {
                        position: 'fixed',
                        left: controlCenterFrame.left,
                        top: controlCenterFrame.top,
                        width: controlCenterFrame.width,
                        maxHeight: controlCenterFrame.maxHeight,
                        overflowY: 'auto',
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
                  appScaleMode={appScaleMode}
                  autoResizeWindow={autoResizeWindow}
                  autoSyncClipboard={autoSyncClipboard}
                  autoVirtualMic={autoVirtualMic}
                  autoRemoteAudio={autoRemoteAudio}
                  hostPrivacyScreen={hostPrivacyScreen}
                  hostMuteLocalAudio={hostMuteLocalAudio}
                  hasTransport={Boolean(transport)}
                  onUpdateVideoOptions={(opts) => clientRef.current?.updateVideoOptions(opts, getSurfaceSize())}
                  onRoutePolicyChange={(nextPolicy) => {
                    clientRef.current?.updateVideoOptions({ routePolicy: nextPolicy }, getSurfaceSize());
                                        if ((snapshot.activeTarget)) clientRef.current?.startStream(snapshot.activeTarget, getSurfaceSize(), railAnchorRect ? { takeover: true } : undefined);
                  }}
                  onToggleDisplayMode={() => setDisplayMode((m) => (m === 'fit' ? 'fill' : 'fit'))}
                  onToggleAppScaleMode={() => {
                    setAppScaleMode((prev) => {
                      const next = prev === 'actual' ? 'fit' : 'actual';
                      MAC_REMOTE_WINDOW_STAGE_STORAGE_TABLE.appScaleMode.write(next);
                      return next;
                    });
                  }}
                  onToggleAutoResizeWindow={() => setAutoResizeWindow((v) => !v)}
                  onToggleClipboardSync={toggleClipboardSync}
                  onToggleAutoVirtualMic={() => {
                    const next = !autoVirtualMic;
                    setAutoVirtualMic(next);
                    writeAutoVirtualMicEnabled(next);
                    if ((next && snapshot.phase === 'streaming' && !micSnapshot.active)) { void micRef.current?.start(); }
                  }}
                  onToggleAutoRemoteAudio={() => {
                    const next = !autoRemoteAudio;
                    setAutoRemoteAudio(next);
                    writeAutoRemoteAudioEnabled(next);
                  }}
                  onToggleHostPrivacyScreen={() => {
                    const next = !hostPrivacyScreen;
                    setHostPrivacyScreen(next);
                    transport?.sendRawJson({ type: 'remote-window-host-privacy-set', payload: { privacyScreen: next } });
                  }}
                  onToggleHostMuteLocalAudio={() => {
                    const next = !hostMuteLocalAudio;
                    setHostMuteLocalAudio(next);
                    transport?.sendRawJson({ type: 'remote-window-host-privacy-set', payload: { muteLocalAudio: next } });
                  }}
                  onSyncClipboardNow={() => void syncLocalClipboardOnce(true)}
                  onSendKeyTap={railAnchorRect ? undefined : (key, mods) => clientRef.current?.sendKeyTap(key, mods)}
                  onOpenFileTransfer={railAnchorRect ? undefined : () => {
                    setUiShellMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'CLOSE_PANEL' }).memory);
                    setFileTransferOpen(true);
                  }}
                  onRefreshTargets={() => clientRef.current?.requestTargets()}
                  onStageRelayout={railAnchorRect ? undefined : () => void clientRef.current?.requestStageRelayout()}
                  onStageFontScaleChange={(tier, tiers, atlasPrimarySecondaryScaling, atlasBandwidthStrategy) =>
                    void clientRef.current?.requestStageFontScale(tier, tiers, atlasPrimarySecondaryScaling, atlasBandwidthStrategy)}
                  onStopStream={railAnchorRect ? undefined : () => clientRef.current?.stopStream()}
                  onStartStream={railAnchorRect ? undefined : () => {
                                        if ((snapshot.activeTarget)) clientRef.current?.startStream(snapshot.activeTarget, getSurfaceSize(), { retry: true, manualConnect: true });
                  }}
                />
              ) : null}
  
              {appsMenuOpen ? (
                <div
                  id="mac-stream-menu-target"
                  data-mac-stage-popover-root="true"
                  data-testid="mac-remote-window-apps-menu"
                  data-expand-direction="down"
                  onPointerDown={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                  onWheelCapture={(e) => e.stopPropagation()}
                  onKeyDownCapture={(e) => e.stopPropagation()}
                  onKeyUpCapture={(e) => e.stopPropagation()}
                  style={{
                    position: 'fixed',
                    left: appsMenuFrame?.left ?? menuAnchorStyles.appsMenuPositionStyle.left ?? 8,
                    top: appsMenuFrame?.top ?? menuAnchorStyles.appsMenuPositionStyle.top ?? 56,
                    zIndex: 80,
                    width: appsMenuFrame?.width ?? Math.max(0, Math.min(320, viewportWidth - 16)),
                    maxWidth: appsMenuFrame?.width ?? Math.max(0, Math.min(320, viewportWidth - 16)),
                    boxSizing: 'border-box',
                    maxHeight: appsMenuFrame?.maxHeight ?? '72vh',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    padding: 12,
                    borderRadius: 10,
                    background: 'var(--shell-panelSurface)',
                    border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
                    color: 'var(--shell-panelText)',
                  }}
                >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--shell-panelText)' }}>
                选择显示器或窗口
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {onSwitchHost ? (
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid="mac-stream-switch-host-button"
                    style={{ fontSize: 11, padding: '2px 8px' }}
                    onClick={() => {
                      dispatchSharedAppStreamModeAction(adjustKey, { type: 'SWITCH_TO_DESKTOP' });
                      setUiShellMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'CLOSE_PANEL' }).memory);
                      clientRef.current?.stopStream();
                      onSwitchHost();
                    }}
                  >
                    切换主机
                  </button>
                ) : null}
                <button
                  type="button"
                  className="mac-secondary-button"
                  style={{ fontSize: 11, padding: '2px 8px' }}
                  onClick={() => clientRef.current?.requestTargets()}
                >
                  刷新
                </button>
              </div>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5, overflowY: 'auto', maxHeight: '44vh', paddingRight: 2 }}>
              {renderActiveGroupsSection(snapshot.activeGroups, 'mac-apps-menu-active-groups')}
              {deduplicateDesktopDisplayTargets(snapshot.targets).map((display) => {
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
                      clientRef.current?.startStream(display, getSurfaceSize(), { selectedTargets: [], fullscreenApp: false, manualConnect: true });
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
              {(() => {
  const virtualTemplate = snapshot.targets.find(
                  (t) =>
                    t.videoTarget.appBundleId === 'com.zterm.virtual-display'
                    || t.videoTarget.windowId?.startsWith('display:virtual:'),
                );
    if ((!virtualTemplate)) return null;
  {
    const appCandidates = snapshot.targets.filter(
                    (t) => t.videoTarget.kind === 'app-window' && t.videoTarget.pid > 0,
                  );
    const adaptedApp = virtualAdaptAppId
                    ? appCandidates.find((t) => t.streamTargetId === virtualAdaptAppId) ?? null
                    : null;
    const launchVirtual = (w: number, h: number) => {
    const err = validateVirtualDisplayDimensions(w, h);
        if ((err)) {
      setVirtualSizeError(err);
      return;
    }
    {
      setVirtualSizeError(null);
      setVirtualWidth(String(w));
      setVirtualHeight(String(h));
      writeSavedVirtualDisplayDimensions(w, h);
      const sized = buildSizedVirtualDisplayTarget(virtualTemplate, w, h, adaptedApp);
      const launchInFloating = Boolean(virtualAppLaunchSurface === 'floating' && !isFloatingWindow && onLaunchTargetInFloatingWindow);
      launchInFloating
        ? onLaunchTargetInFloatingWindow?.({
            target: sized,
            ...(adaptedApp ? { selectedTargets: [adaptedApp] } : {}),
            title: sized.videoTarget.title || `虚拟屏 ${w}×${h}`,
            contentWidth: Math.round(w),
            contentHeight: Math.round(h),
            aspectRatio: w / Math.max(1, h),
            sourceKind: 'standalone',
          })
        : (() => {
            dispatchSharedAppStreamModeAction(adjustKey, { type: 'SWITCH_TO_DESKTOP' });
            lastTiledSigRef.current = '';
            onTiledSlotsChangeRef.current?.([]);
            clientRef.current?.setStreamSourceKind('fullscreen');
            onRemoteStreamTargetChangeRef.current?.(
              buildRemoteTargetChangeInfo(sized, [sized], 'standalone', 'fullscreen'),
            );
            clientRef.current?.startStream(sized, { width: w, height: h }, {
              selectedTargets: adaptedApp ? [adaptedApp] : [],
              fullscreenApp: false,
              manualConnect: true,
            });
          })();
    }
    };
    const launchCustomVirtual = () => {
                    launchVirtual(Number(virtualWidth), Number(virtualHeight));
                  };
    return (
                    <div
                      data-testid="mac-virtual-display-section"
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 5,
                        padding: '6px 8px',
                        borderRadius: 8,
                        background: 'var(--shell-panelBg)',
                        border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 26%, transparent)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--shell-panelText)' }}>
                          虚拟适配屏
                        </span>
                        {!isFloatingWindow && onLaunchTargetInFloatingWindow ? (
                          <div style={{ display: 'inline-flex', gap: 4 }}>
                            <button
                              type="button"
                              data-testid="mac-virtual-launch-mode-tab"
                              className={virtualAppLaunchSurface === 'tab' ? 'mac-primary-button' : 'mac-secondary-button'}
                              aria-pressed={virtualAppLaunchSurface === 'tab'}
                              style={{ fontSize: 11, minHeight: 22, padding: '2px 6px' }}
                              onClick={() => setLaunchSurface('tab')}
                            >
                              当前标签页
                            </button>
                            <button
                              type="button"
                              data-testid="mac-virtual-launch-mode-floating"
                              className={virtualAppLaunchSurface === 'floating' ? 'mac-primary-button' : 'mac-secondary-button'}
                              aria-pressed={virtualAppLaunchSurface === 'floating'}
                              style={{ fontSize: 11, minHeight: 22, padding: '2px 6px' }}
                              onClick={() => setLaunchSurface('floating')}
                            >
                              独立浮窗串流
                            </button>
                          </div>
                        ) : null}
                      </div>
                      {appCandidates.length > 0 && (
                        <select
                          aria-label="虚拟屏适配应用"
                          value={virtualAdaptAppId}
                          onChange={(e) => setVirtualAdaptAppId(e.currentTarget.value)}
                          style={{
                            fontSize: 11,
                            padding: '4px 6px',
                            borderRadius: 6,
                            background: 'var(--shell-surface)',
                            color: 'var(--shell-text)',
                            border: '1px solid var(--shell-border)',
                          }}
                        >
                          <option value="">独立虚拟桌面（全屏使用）</option>
                          {appCandidates.map((app) => (
                            <option key={app.streamTargetId} value={app.streamTargetId}>
                              {app.videoTarget.ownerName || app.videoTarget.title || app.streamTargetId}
                            </option>
                          ))}
                        </select>
                      )}
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {VIRTUAL_DISPLAY_RESOLUTION_PRESETS.map((preset) => {
                          const testId = `mac-virtual-preset-${preset.id}`;
                          const active =
                            String(preset.width) === virtualWidth
                            && String(preset.height) === virtualHeight;
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              className="mac-secondary-button"
                              data-testid={testId}
                              onClick={() => launchVirtual(preset.width, preset.height)}
                              style={{
                                fontSize: 11,
                                padding: '4px 8px',
                                borderRadius: 6,
                                borderColor: active ? 'rgba(96, 165, 250, 0.85)' : undefined,
                              }}
                            >
                              {preset.label}
                            </button>
                          );
                        })}
                        <button
                          type="button"
                          className="mac-secondary-button"
                          data-testid="mac-virtual-preset-phone"
                          onClick={() => launchVirtual(900, 1950)}
                          style={{ fontSize: 11, padding: '4px 8px', borderRadius: 6 }}
                        >
                          手机竖屏 900×1950
                        </button>
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
                        <input
                          aria-label="虚拟屏宽度"
                          data-testid="mac-virtual-width-input"
                          type="number"
                          min={VIRTUAL_DISPLAY_SIZE_BOUNDS.minWidth}
                          max={VIRTUAL_DISPLAY_SIZE_BOUNDS.maxWidth}
                          step={2}
                          value={virtualWidth}
                          onChange={(e) => {
                            setVirtualWidth(e.currentTarget.value);
                            setVirtualSizeError(null);
                          }}
                          style={{
                            width: 68,
                            fontSize: 11,
                            padding: '3px 6px',
                            borderRadius: 6,
                            background: 'var(--shell-surface)',
                            color: 'var(--shell-text)',
                            border: '1px solid var(--shell-border)',
                          }}
                        />
                        <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>×</span>
                        <input
                          aria-label="虚拟屏高度"
                          data-testid="mac-virtual-height-input"
                          type="number"
                          min={VIRTUAL_DISPLAY_SIZE_BOUNDS.minHeight}
                          max={VIRTUAL_DISPLAY_SIZE_BOUNDS.maxHeight}
                          step={2}
                          value={virtualHeight}
                          onChange={(e) => {
                            setVirtualHeight(e.currentTarget.value);
                            setVirtualSizeError(null);
                          }}
                          style={{
                            width: 68,
                            fontSize: 11,
                            padding: '3px 6px',
                            borderRadius: 6,
                            background: 'var(--shell-surface)',
                            color: 'var(--shell-text)',
                            border: '1px solid var(--shell-border)',
                          }}
                        />
                        <button
                          type="button"
                          className="mac-secondary-button"
                          data-testid="mac-virtual-launch-custom"
                          onClick={launchCustomVirtual}
                          style={{ fontSize: 11, padding: '4px 8px', borderRadius: 6 }}
                        >
                          启动 {virtualWidth}×{virtualHeight}
                        </button>
                      </div>
                      {virtualSizeError ? (
                        <div role="alert" style={{ fontSize: 11, color: '#f87171' }}>
                          {virtualSizeError}
                        </div>
                      ) : null}
                    </div>
                  );
  }
  })()}
              {snapshot.targets
                .filter((t) => t.videoTarget.kind === 'app-window' && t.videoTarget.pid > 0)
                .map((t) => {
                  const isSelected = appModeState.draftAppIds.includes(t.streamTargetId);
                  const appKey = resolveAppFullscreenKey(t);
                  const isFullscreenPreferred = Boolean(appKey) && snapshot.fullscreenAppNames.includes(appKey);
                  const label = t.videoTarget.ownerName || t.videoTarget.title || 'App';
                  const subTitle = t.videoTarget.title && t.videoTarget.title !== label ? t.videoTarget.title : '';
                  const activeStatus = resolveTargetActiveGroupStatus(t.streamTargetId, snapshot.activeGroups);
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
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 12, fontWeight: 600 }}>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {label}
                          </span>
                          {activeStatus.label ? (
                            <span style={{ fontSize: 11, padding: '1px 4px', borderRadius: 4, background: 'rgba(16, 185, 129, 0.18)', color: '#6ee7b7', flexShrink: 0 }}>
                              {activeStatus.label}
                            </span>
                          ) : null}
                        </div>
                        {subTitle ? (
                          <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {subTitle}
                          </div>
                        ) : null}
                      </button>
                      <button
                        type="button"
                        className="mac-secondary-button"
                        title="单独起一路独立串流（不并入共享组合）"
                        onClick={() => {
                          onRemoteStreamTargetChangeRef.current?.(
                            buildRemoteTargetChangeInfo(t, [t], 'standalone'),
                          );
                          dispatchSharedAppStreamModeAction(adjustKey, { type: 'COMMIT_APP_STREAM' });
                          clientRef.current?.selectStreamTargets([t], getSurfaceSize());
                        }}
                        style={{
                          fontSize: 11,
                          padding: '2px 6px',
                          borderRadius: 6,
                          flexShrink: 0,
                          color: 'var(--shell-panelMuted)',
                        }}
                      >
                        独立流
                      </button>
                      <button
                        type="button"
                        className="mac-secondary-button"
                        title="新开 16:9 横屏全屏 Tab 独立串流该应用"
                        onClick={() => (onOpenDedicatedStreamTab) ? (() => {
                            cancelAppPicker();
                            onOpenDedicatedStreamTab('fullscreen-app', {
                              targetId: t.streamTargetId,
                              title: label,
                            });
                            return;
                          })() : (() => {
  clientRef.current?.toggleAppFullscreenPreference(t, getSurfaceSize());
  })()}
                        style={{
                          fontSize: 11,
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
                      <button
                        type="button"
                        className="mac-secondary-button"
                        data-testid={`mac-stream-close-app-${t.streamTargetId}`}
                        aria-label={`关闭 ${label}`}
                        title="关闭远端应用"
                        onClick={() => clientRef.current?.closeRemoteTarget(t.streamTargetId)}
                        style={{
                          fontSize: 11,
                          padding: '2px 6px',
                          borderRadius: 6,
                          flexShrink: 0,
                          color: 'var(--shell-panelMuted)',
                        }}
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
              <div
                data-testid="mac-apps-menu-launch-section"
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  padding: '6px 8px',
                  borderRadius: 8,
                  background: 'var(--shell-panelBg)',
                  border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--shell-panelMuted)' }}>
                    新开应用（按频率 Top 3）
                  </span>
                  {macRestLaunchShortcuts.length > 0 ? (
                    <button
                      type="button"
                      className="mac-secondary-button"
                      data-testid="mac-apps-menu-launch-shortcuts-toggle"
                      onClick={() => setMacShowAllLaunchShortcuts((prev) => !prev)}
                      style={{ fontSize: 11, padding: '1px 6px', borderRadius: 6 }}
                    >
                      {macShowAllLaunchShortcuts ? '收起' : `更多 (${macRestLaunchShortcuts.length})`}
                    </button>
                  ) : null}
                </div>
                <div data-testid="mac-apps-menu-launch-shortcuts" style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                  {macVisibleLaunchShortcuts.map((shortcut) => (
                    <div key={shortcut.id} style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
                      <button
                        type="button"
                        className="mac-secondary-button"
                        data-testid={`mac-apps-menu-launch-shortcut-${shortcut.id}`}
                        onClick={() => triggerMacLaunchApp(shortcut.appName)}
                        style={{
                          fontSize: 11,
                          padding: '3px 8px',
                          borderRadius: 6,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                        }}
                      >
                        <span>＋ {shortcut.label}</span>
                        {shortcut.shortcutKey ? (
                          <span style={{ fontSize: 11, opacity: 0.75 }}>{shortcut.shortcutKey}</span>
                        ) : null}
                      </button>
                      {!shortcut.builtIn ? (
                        <button
                          type="button"
                          aria-label={`删除快捷应用 ${shortcut.label}`}
                          onClick={() => persistMacAppLaunchShortcuts(
                            removeRemoteAppLaunchShortcut(macAppLaunchShortcuts, shortcut.id),
                          )}
                          style={{
                            border: 'none',
                            background: 'transparent',
                            color: 'var(--shell-panelMuted)',
                            fontSize: 11,
                            padding: '0 3px',
                            cursor: 'pointer',
                          }}
                        >
                          ×
                        </button>
                      ) : null}
                    </div>
                  ))}
                </div>
                <div style={{ display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
                  <input
                    type="text"
                    value={macLaunchAppName}
                    data-testid="mac-apps-menu-launch-input"
                    placeholder="应用名（如 Safari）"
                    onChange={(e) => setMacLaunchAppName(e.currentTarget.value)}
                    onKeyDown={(e) => {
                                            if ((e.key === 'Enter' && macLaunchAppName.trim())) {
                      triggerMacLaunchApp(macLaunchAppName);
                      setMacLaunchAppName('');
                      }
                    }}
                    style={{
                      flex: '1 1 110px',
                      minWidth: 0,
                      fontSize: 11,
                      padding: '4px 6px',
                      borderRadius: 6,
                      background: 'var(--shell-surface)',
                      color: 'var(--shell-text)',
                      border: '1px solid var(--shell-border)',
                    }}
                  />
                  <input
                    type="text"
                    value={macLaunchShortcutKey}
                    data-testid="mac-apps-menu-launch-shortcut-key-input"
                    placeholder="快捷键"
                    onChange={(e) => setMacLaunchShortcutKey(e.currentTarget.value)}
                    style={{
                      width: 60,
                      fontSize: 11,
                      padding: '4px 6px',
                      borderRadius: 6,
                      background: 'var(--shell-surface)',
                      color: 'var(--shell-text)',
                      border: '1px solid var(--shell-border)',
                    }}
                  />
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid="mac-apps-menu-launch-submit"
                    disabled={!macLaunchAppName.trim()}
                    onClick={() => {
  const name = macLaunchAppName.trim();
    if ((!name)) return undefined;
  triggerMacLaunchApp(name);
  setMacLaunchAppName('');
  }}
                    style={{ fontSize: 11, padding: '4px 8px', borderRadius: 6 }}
                  >
                    ＋ 打开
                  </button>
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid="mac-apps-menu-save-shortcut"
                    disabled={!macLaunchAppName.trim()}
                    onClick={() => {
  const name = macLaunchAppName.trim();
    if ((!name)) return undefined;
  persistMacAppLaunchShortcuts(
                        upsertRemoteAppLaunchShortcut(macAppLaunchShortcuts, {
                          appName: name,
                          label: name,
                          shortcutKey: macLaunchShortcutKey,
                        }),
                      );
  setMacLaunchAppName('');
  setMacLaunchShortcutKey('');
  }}
                    style={{ fontSize: 11, padding: '4px 8px', borderRadius: 6 }}
                  >
                    + 快捷键
                  </button>
                </div>
              </div>
            </div>
            {(() => {
  const activeIds = appModeState.draftAppIds;
  const picked = activeIds
                .map((id) => snapshot.targets.find((t) => t.streamTargetId === id))
                .filter((t): t is RemoteWindowStreamTargetManifest => Boolean(t));
    if ((picked.length === 0)) return null;
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 4, borderTop: '1px solid rgba(148, 163, 184, 0.16)' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: 'var(--shell-panelText)', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      data-testid="mac-apps-merge-toggle"
                      checked={mergeAppsStream}
                      onChange={(e) => setMergeAppsStream(e.currentTarget.checked)}
                    />
                    <span>合并一起串流（默认拼接，取消则各自独立串流）</span>
                  </label>
                  <div style={{ display: 'flex', gap: 6 }}>
                    {mergeAppsStream ? (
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
                    ) : null}
                    <button
                      type="button"
                      className="mac-primary-button"
                      data-testid="mac-apps-apply-stream"
                      style={{ flex: 1, fontSize: 11, padding: '6px 8px' }}
                      onClick={() => {
  dispatchSharedAppStreamModeAction(adjustKey, { type: 'COMMIT_APP_STREAM' });
    if ((!mergeAppsStream && picked.length > 1 && onOpenStandaloneAppPanels)) {
    onOpenStandaloneAppPanels(picked.map((t) => ({
      targetId: t.streamTargetId,
      title: t.videoTarget.ownerName || t.videoTarget.title || t.streamTargetId,
      appName: extractCanonicalAppName(t.videoTarget.ownerName || t.videoTarget.title, t.videoTarget.appBundleId) || undefined,
      appBundleId: t.videoTarget.appBundleId || undefined,
    })));
    return;
  }
    if ((!mergeAppsStream && picked.length === 1)) onRemoteStreamTargetChangeRef.current?.(
    buildRemoteTargetChangeInfo(picked[0]!, [picked[0]!], 'standalone'),
  );
  clientRef.current?.selectStreamTargets(picked, getSurfaceSize());
  }}
                    >
                      {!mergeAppsStream && picked.length > 1 ? `各自独立串流 (${picked.length})` : '使能并开始串流'}
                    </button>
                  </div>
                </div>;
  })()}
            <div style={{ fontSize: 11, color: '#64748b' }}>
              先勾选应用，可「预览布局并调 Panel」（鼠标不透传远端），调好后点「使能显示」即可。
            </div>
          </div>
        ) : null}
            </>
          );
        })()}
  
        {(fullscreenError || (snapshot.phase === 'streaming' && snapshot.error)) && (
          <div role="alert" style={{ color: 'var(--shell-panelText)', background: 'var(--shell-panelSurface)',
            padding: '4px 8px', fontSize: 12, overflowWrap: 'anywhere' }}>{fullscreenError || snapshot.error}</div>
        )}
        <div className="mac-remote-stage-body" data-layout-contract="four-corners-by-container-width" style={{ display: 'flex', flex: 1, minHeight: 0, overflow: 'hidden', position: 'relative' }}>
        <div className="mac-remote-stage-column" style={{ position: 'relative', display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0, overflow: 'hidden' }}>
        <div
          ref={surfaceRef}
          className="mac-remote-stage-surface"
          tabIndex={-1}
          data-testid="mac-remote-window-surface"
          style={{
            position: 'relative',
            zIndex: 1,
            flex: 1,
            minHeight: 0,
            overflow: 'hidden',
            outline: 'none',
            background: 'var(--shell-panelBg)',
            cursor: snapshot.cursorMode === 'remote-only' ? 'none' : 'default',
            touchAction: 'none',
            ...(isActual1to1 ? { display: 'flex', alignItems: 'center', justifyContent: 'center' } : {}),
          }}
          {...surfaceHandlers}
          {...panelDnD.dropHandlers}
          {...panelDnD.pasteHandler}
          onWheel={(e) => {
            const consumed = handleMacAndroidStageWheel(e, {
              isAndroidTarget,
              streaming: snapshot.phase === 'streaming' && !inputLockedByMode,
              client: clientRef.current,
              videoEl: videoRef.current,
              surfaceEl: surfaceRef.current,
              surfaceBounds,
            });
            return consumed ? undefined : surfaceHandlers.onWheel?.(e);
          }}
          onMouseDown={() => focusImeInput()}
          onPointerDown={(e) => {
                        if ((rawSlotCrop && rawSlotCrop.pid > 0 && rawSlotCrop.windowId > 0)) clientRef.current?.focusStreamTarget(rawSlotCrop.targetId, rawSlotCrop.pid, rawSlotCrop.windowId); else clientRef.current?.focusCurrentStream();
            surfaceHandlers.onPointerDown?.(e);
          }}
        >
          <PanelDropOverlay
            active={panelDnD.dragActive}
            action={panelDnD.dragAction}
            label={panelDnD.dropLabel}
            targetTitle={activeDropTargetTitle}
          />
          <textarea
            ref={imeInputRef}
            data-remote-ime-input="true"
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
              width: 16,
              height: 20,
              fontSize: 14,
              lineHeight: '20px',
              opacity: 0.01,
              color: 'transparent',
              background: 'transparent',
              caretColor: 'transparent',
              resize: 'none',
              overflow: 'hidden',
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
                background: 'var(--shell-panelBg)',
                color: 'var(--shell-panelText)',
                gap: 12,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--shell-panelText)' }}>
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
              <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>
                {mergeAppsStream
                  ? '选中后将按从左到右、从上到下的顺序自动以 16:9 排布并合并串流'
                  : '选中后将在当前 Panel 独立开启一条单独的串流'}
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--shell-panelText)', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  data-testid="mac-in-panel-merge-toggle"
                  checked={mergeAppsStream}
                  onChange={(e) => setMergeAppsStream(e.currentTarget.checked)}
                />
                <span>合并一起串流</span>
              </label>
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
                        onClick={() => (!mergeAppsStream && onDetachPanelStandaloneApp) ? (() => {
                            onDetachPanelStandaloneApp(t);
                            return;
                          })() : (() => {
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
                            : [...base, t].slice(0, 8);
  dispatchSharedAppStreamModeAction(adjustKey, { type: 'COMMIT_APP_STREAM' });
  clientRef.current?.selectStreamTargets(ordered, getSurfaceSize());
  })()}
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
                            <div style={{ fontSize: 11, color: 'var(--shell-panelMuted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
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
          ) : stageViewport.mode === 'layout-preview' ? (
            (() => {
              const { previewOrigW: origW, previewOrigH: origH, boxW, boxH, scale } = stageViewport;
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
                    <div style={{ fontSize: 14, fontWeight: 600, color: '#e0f2fe' }}>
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
          ) : stageViewport.mode === 'cropped-aspect-box' ? (
            <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', background: '#070b13' }}>
              <div ref={croppedBoxRef} data-testid="mac-cropped-aspect-box" style={{ position: 'relative', overflow: 'hidden', width: `${stageViewport.boxW}px`, height: `${stageViewport.boxH}px`, flexShrink: 0, background: '#070b13' }}>
                <video
                  ref={videoRef}
                  autoPlay
                  playsInline
                  muted
                  data-panel-cropped="true"
                  onLoadedMetadata={(e) => setVideoDims({ width: e.currentTarget.videoWidth, height: e.currentTarget.videoHeight })}
                  onResize={(e) => setVideoDims({ width: e.currentTarget.videoWidth, height: e.currentTarget.videoHeight })}
                  style={(macAtlasHolding || awaitingFirstValidFrame) ? { ...stageViewport.croppedVideoStyle, opacity: 0 } : stageViewport.croppedVideoStyle}
                />
                {macAtlasHolding ? (
                  <canvas
                    ref={macFrozenCanvasRef}
                    data-testid="mac-atlas-frozen-overlay"
                    aria-hidden="true"
                    style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', pointerEvents: 'none', zIndex: 2 }}
                  />
                ) : null}
              </div>
            </div>
          ) : (
            <div style={{ width: '100%', height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden', position: 'relative', background: '#070b13' }}>
              {isAndroidTarget && androidAspectRatio !== null ? (
                <div
                  data-testid="mac-android-stage-frame"
                  style={buildMacAndroidStageFrameStyle(androidAspectRatio, surfaceBounds)}
                >
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    onLoadedMetadata={(e) => setVideoDims({ width: e.currentTarget.videoWidth, height: e.currentTarget.videoHeight })}
                    onResize={(e) => setVideoDims({ width: e.currentTarget.videoWidth, height: e.currentTarget.videoHeight })}
                    style={(macAtlasHolding || awaitingFirstValidFrame) ? { ...stageViewport.uncroppedVideoStyle, opacity: 0 } : stageViewport.uncroppedVideoStyle}
                  />
                  {macAtlasHolding ? (
                    <canvas
                      ref={macFrozenCanvasRef}
                      data-testid="mac-atlas-frozen-overlay"
                      aria-hidden="true"
                      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', pointerEvents: 'none', zIndex: 2 }}
                    />
                  ) : null}
                </div>
              ) : (
                <>
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    onLoadedMetadata={(e) => setVideoDims({ width: e.currentTarget.videoWidth, height: e.currentTarget.videoHeight })}
                    onResize={(e) => setVideoDims({ width: e.currentTarget.videoWidth, height: e.currentTarget.videoHeight })}
                    style={(macAtlasHolding || awaitingFirstValidFrame) ? { ...stageViewport.uncroppedVideoStyle, opacity: 0 } : stageViewport.uncroppedVideoStyle}
                  />
                  {macAtlasHolding ? (
                    <canvas
                      ref={macFrozenCanvasRef}
                      data-testid="mac-atlas-frozen-overlay"
                      aria-hidden="true"
                      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', pointerEvents: 'none', zIndex: 2 }}
                    />
                  ) : null}
                </>
              )}
              <audio
                ref={remoteAudioElRef}
                autoPlay
                playsInline
                data-testid="mac-remote-audio-element"
                style={{ display: 'none' }}
              />
            </div>
          )}
          {isPanelAdjust ? (
            <div
              data-testid="mac-panel-adjust-banner"
              onPointerDown={(e) => e.stopPropagation()}
              style={{
                position: 'absolute',
                inset: 0,
                zIndex: 6,
                border: '2px dashed color-mix(in srgb, var(--shell-panelText) 45%, transparent)',
                background: 'color-mix(in srgb, var(--shell-panelBg) 42%, transparent)',
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 8,
                pointerEvents: 'none',
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--shell-panelText)', background: 'var(--shell-panelSurface)', border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)', padding: '6px 12px', borderRadius: 8 }}>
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
            <div data-testid="mac-tiled-black-masks" style={stageViewport.maskOverlayStyle}>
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
          {(() => {
  const stopStatusText = MAC_STOP_STATUS_TEXT_TABLE[snapshot.phase];
    if ((stopStatusText)) return <div className="mac-stream-stop-status" data-testid="mac-stream-stop-status" role="status">
                  <div style={{ fontSize: 14, fontWeight: 600 }}>
                    {snapshot.phase === 'cleanup-pending' && snapshot.error ? snapshot.error : stopStatusText}
                  </div>
                  <div className="mac-stream-stop-status__actions">
                    <MacStreamPlaybackControls
                      phase={snapshot.phase}
                      streamId={snapshot.streamId}
                      hasActiveTarget={Boolean(snapshot.activeTarget)}
                      error=""
                      onStopStream={() => clientRef.current?.stopStream()}
                      onStartStream={() => {
                                                if ((snapshot.activeTarget)) clientRef.current?.startStream(snapshot.activeTarget, getSurfaceSize(), { retry: true, manualConnect: true });
                      }}
                    />
                    {onSwitchHost ? (
                      <button
                        type="button"
                        className="mac-secondary-button"
                        data-testid="mac-stream-switch-host-button"
                        onClick={() => {
                          clientRef.current?.stopStream();
                          onSwitchHost();
                        }}
                      >
                        切换主机
                      </button>
                    ) : null}
                    <button type="button" className="mac-secondary-button" onClick={onClose}>关闭串流标签</button>
                  </div>
                </div>;
  if ((awaitingSourceSelection && !appsMenuOpen)) {
    const uniqueDisplays = deduplicateDesktopDisplayTargets(snapshot.targets);
    const virtualDisplayTemplate = snapshot.targets.find(
      (t) => isDesktopDisplayTarget(t)
        && (t.videoTarget.appBundleId === 'com.zterm.virtual-display' || t.videoTarget.windowId?.startsWith('display:virtual:')),
    );
    const selectableWindows = snapshot.targets
      .filter((t) => t.videoTarget.kind === 'app-window' && t.videoTarget.pid > 0);
    const pickedWindows = pickerCardSelectedIds
      .map((id) => selectableWindows.find((w) => w.streamTargetId === id))
      .filter((w): w is RemoteWindowStreamTargetManifest => Boolean(w));
    const resolveTargetLogicalDims = (target: RemoteWindowStreamTargetManifest): { width: number; height: number } => {
      const localDpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) && window.devicePixelRatio > 0 ? window.devicePixelRatio : 2;
      const bounds = target.videoTarget.windowBoundsTopLeftPx;
      const w = bounds && Number.isFinite(bounds.width) && bounds.width > 0
        ? Math.round(bounds.width)
        : target.sourcePixelWidth && target.sourcePixelWidth > 0
          ? Math.round(target.sourcePixelWidth / localDpr)
          : 760;
      const h = bounds && Number.isFinite(bounds.height) && bounds.height > 0
        ? Math.round(bounds.height)
        : target.sourcePixelHeight && target.sourcePixelHeight > 0
          ? Math.round(target.sourcePixelHeight / localDpr)
          : 540;
      return { width: Math.max(160, w), height: Math.max(120, h) };
    };
    const launchInFloatingSurface = Boolean(
      !isFloatingWindow && onLaunchTargetInFloatingWindow && virtualAppLaunchSurface === 'floating',
    );
                return (
                  <div
                    data-testid="mac-stream-source-picker-card"
                    onPointerDown={(e) => e.stopPropagation()}
                    style={{
                      position: 'absolute',
                      inset: 0,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      background: 'color-mix(in srgb, var(--shell-panelBg) 88%, transparent)',
                      color: 'var(--shell-panelText)',
                      pointerEvents: 'auto',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 10,
                        width: 'min(480px, calc(100% - 32px))',
                        maxHeight: '86%',
                        overflowY: 'auto',
                        padding: 16,
                        borderRadius: 10,
                        background: 'var(--shell-panelSurface)',
                        border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
                      }}
                    >
                      <div style={{ fontSize: 14, fontWeight: 600 }}>
                        {effectiveSourceKind === 'standalone' ? '选择独立串流内容（显示器 / 窗口）' : '选择要串流的显示器或窗口'}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--shell-panelMuted)' }}>
                        {effectiveSourceKind === 'standalone'
                          ? '默认推荐全屏桌面；选择任意显示器或应用窗口仅在当前面板独立渲染：'
                          : '可加入正在串流的编码组，或勾选多个 App 合并为组合 / 独立起流：'}
                      </div>
                      {effectiveSourceKind !== 'standalone'
                        ? renderActiveGroupsSection(snapshot.activeGroups, 'mac-active-encoder-groups')
                        : null}
                      {uniqueDisplays.length > 0 ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {uniqueDisplays.map((display) => (
                            <button
                              key={display.streamTargetId}
                              type="button"
                              className="mac-primary-button"
                              style={{ width: '100%', textAlign: 'left', padding: '7px 10px', fontSize: 12 }}
                              onClick={() => {
                                clientRef.current?.setStreamSourceKind('fullscreen');
                                onRemoteStreamTargetChangeRef.current?.(
                                  buildRemoteTargetChangeInfo(display, [display], 'standalone', 'fullscreen'),
                                );
                                dispatchSharedAppStreamModeAction(adjustKey, { type: 'SWITCH_TO_DESKTOP' });
                                lastTiledSigRef.current = '';
                                onTiledSlotsChangeRef.current?.([]);
                                clientRef.current?.startStream(display, getSurfaceSize(), { selectedTargets: [], fullscreenApp: false, manualConnect: true });
                              }}
                            >
                              全屏桌面 · {display.videoTarget.title}
                            </button>
                          ))}
                        </div>
                      ) : null}
                      {!isFloatingWindow && onLaunchTargetInFloatingWindow ? (
                        <div
                          data-testid="mac-picker-launch-mode-bar"
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            padding: '6px 8px',
                            borderRadius: 8,
                            background: 'var(--shell-panelBg)',
                            border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 26%, transparent)',
                          }}
                        >
                          <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--shell-panelText)' }}>
                            虚拟屏 / 应用串流方式
                          </span>
                          <div style={{ display: 'inline-flex', gap: 4 }}>
                            <button
                              type="button"
                              data-testid="mac-picker-launch-mode-tab"
                              className={virtualAppLaunchSurface === 'tab' ? 'mac-primary-button' : 'mac-secondary-button'}
                              aria-pressed={virtualAppLaunchSurface === 'tab'}
                              style={{ fontSize: 11, minHeight: 24, padding: '2px 8px' }}
                              onClick={() => setLaunchSurface('tab')}
                            >
                              当前标签页
                            </button>
                            <button
                              type="button"
                              data-testid="mac-picker-launch-mode-floating"
                              className={virtualAppLaunchSurface === 'floating' ? 'mac-primary-button' : 'mac-secondary-button'}
                              aria-pressed={virtualAppLaunchSurface === 'floating'}
                              style={{ fontSize: 11, minHeight: 24, padding: '2px 8px' }}
                              onClick={() => setLaunchSurface('floating')}
                            >
                              独立浮窗串流
                            </button>
                          </div>
                        </div>
                      ) : null}
                      {virtualDisplayTemplate && hostVirtualDisplayPresets.length > 0 ? (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                          {hostVirtualDisplayPresets.slice(0, 4).map((preset) => (
                            <button
                              key={`${preset.width}x${preset.height}`}
                              type="button"
                              data-testid={`mac-picker-virtual-${preset.width}x${preset.height}`}
                              className="mac-secondary-button"
                              style={{ fontSize: 11, padding: '4px 8px' }}
                              onClick={() => {
                                const w = preset.width;
                                const h = preset.height;
                                writeSavedVirtualDisplayDimensions(w, h);
                                const sized = buildSizedVirtualDisplayTarget(virtualDisplayTemplate, w, h, null);
                                launchInFloatingSurface
                                  ? onLaunchTargetInFloatingWindow?.({
                                      target: sized,
                                      title: sized.videoTarget.title || `虚拟屏 ${w}×${h}`,
                                      contentWidth: Math.round(w),
                                      contentHeight: Math.round(h),
                                      aspectRatio: w / Math.max(1, h),
                                      sourceKind: 'standalone',
                                    })
                                  : (() => {
                                      clientRef.current?.setStreamSourceKind('fullscreen');
                                      onRemoteStreamTargetChangeRef.current?.(
                                        buildRemoteTargetChangeInfo(sized, [sized], 'standalone', 'fullscreen'),
                                      );
                                      dispatchSharedAppStreamModeAction(adjustKey, { type: 'SWITCH_TO_DESKTOP' });
                                      lastTiledSigRef.current = '';
                                      onTiledSlotsChangeRef.current?.([]);
                                      clientRef.current?.startStream(sized, { width: w, height: h }, { selectedTargets: [], fullscreenApp: false, manualConnect: true });
                                    })();
                              }}
                            >
                              虚拟屏 {preset.width}×{preset.height}
                            </button>
                          ))}
                        </div>
                      ) : null}
                      {selectableWindows.length > 0 ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                          <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--shell-panelMuted)' }}>
                            全部应用窗口 ({selectableWindows.length})
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 5, maxHeight: 280, overflowY: 'auto', paddingRight: 2 }}>
                            {selectableWindows.map((win) => {
                              const winLabel = win.videoTarget.ownerName || win.videoTarget.title || win.streamTargetId;
                              const winSubTitle = win.videoTarget.title && win.videoTarget.title !== winLabel ? win.videoTarget.title : '';
                              const checked = pickerCardSelectedIds.includes(win.streamTargetId);
                              const activeStatus = resolveTargetActiveGroupStatus(win.streamTargetId, snapshot.activeGroups);
                              return (
                                <div
                                  key={win.streamTargetId}
                                  style={{
                                    display: 'flex',
                                    alignItems: 'center',
                                    gap: 6,
                                    padding: '4px 8px',
                                    borderRadius: 7,
                                    border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)',
                                    background: checked ? 'var(--shell-panelActive)' : 'var(--shell-panelBg)',
                                  }}
                                >
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    aria-label={`勾选 ${winLabel}${winSubTitle ? ` ${winSubTitle}` : ''}`}
                                    onChange={() => {
                                      setPickerCardSelectedIds((prev) => (
                                        prev.includes(win.streamTargetId)
                                          ? prev.filter((id) => id !== win.streamTargetId)
                                          : [...prev, win.streamTargetId].slice(0, 8)
                                      ));
                                    }}
                                    style={{ cursor: 'pointer', flexShrink: 0 }}
                                  />
                                  <button
                                    type="button"
                                    className="mac-secondary-button"
                                    style={{
                                      flex: 1,
                                      minWidth: 0,
                                      textAlign: 'left',
                                      padding: '4px 6px',
                                      fontSize: 12,
                                      background: 'transparent',
                                      border: 'none',
                                      justifyContent: 'space-between',
                                      display: 'flex',
                                      alignItems: 'center',
                                      gap: 6,
                                    }}
                                    onClick={() => {
    const surface = getSurfaceSize();
    const isAutoBrowser = win.videoTarget.windowId === 'browser:auto';
    const winDims = resolveTargetLogicalDims(win);
    const launchFloatingApp = () => {
      onLaunchTargetInFloatingWindow?.({
        target: win,
        selectedTargets: [win],
        title: winLabel,
        contentWidth: winDims.width,
        contentHeight: winDims.height,
        aspectRatio: winDims.width / Math.max(1, winDims.height),
        sourceKind: 'standalone',
      });
    };
    const launchFloatingAutoBrowser = () => {
      const dpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
        ? Math.min(2, Math.max(1, window.devicePixelRatio))
        : 1;
      const rawW = Math.max(320, Math.round(Math.max(surface.width, 320) * dpr));
      const rawH = Math.max(320, Math.round(Math.max(surface.height, 320) * dpr));
      const longSide = Math.max(rawW, rawH);
      const scale = longSide > 1280 ? 1280 / longSide : 1;
      const w = Math.max(320, Math.round(rawW * scale)) & ~1;
      const h = Math.max(320, Math.round(rawH * scale)) & ~1;
      const sized = buildSizedVirtualDisplayTarget(virtualDisplayTemplate!, w, h, win);
      onLaunchTargetInFloatingWindow?.({
        target: sized,
        selectedTargets: [win],
        title: sized.videoTarget.title || winLabel,
        contentWidth: w,
        contentHeight: h,
        aspectRatio: w / Math.max(1, h),
        sourceKind: 'standalone',
      });
    };
    if ((launchInFloatingSurface && isAutoBrowser && virtualDisplayTemplate)) {
      launchFloatingAutoBrowser();
      return;
    }
    if ((launchInFloatingSurface)) {
      launchFloatingApp();
      return;
    }
        if ((isAutoBrowser && virtualDisplayTemplate)) {
      const dpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio)
        ? Math.min(2, Math.max(1, window.devicePixelRatio))
        : 1;
      const rawW = Math.max(320, Math.round(Math.max(surface.width, 320) * dpr));
      const rawH = Math.max(320, Math.round(Math.max(surface.height, 320) * dpr));
      const longSide = Math.max(rawW, rawH);
      const scale = longSide > 1280 ? 1280 / longSide : 1;
      const w = Math.max(320, Math.round(rawW * scale)) & ~1;
      const h = Math.max(320, Math.round(rawH * scale)) & ~1;
      const sized = buildSizedVirtualDisplayTarget(virtualDisplayTemplate, w, h, win);
      clientRef.current?.setStreamSourceKind('standalone');
      onRemoteStreamTargetChangeRef.current?.(
        buildRemoteTargetChangeInfo(sized, [sized], 'standalone', 'standalone'),
      );
      clientRef.current?.startStream(sized, { width: w, height: h }, { selectedTargets: [win], fullscreenApp: false, manualConnect: true });
      return;
    }
    if ((effectiveSourceKind === 'standalone')) {
      clientRef.current?.setStreamSourceKind('standalone');
      onRemoteStreamTargetChangeRef.current?.(
        buildRemoteTargetChangeInfo(win, [win], 'standalone', 'standalone'),
      );
      clientRef.current?.selectStreamTargets([win], surface);
      return;
    }
    if ((activeStatus.kind === 'app-group' && activeStatus.group && !activeStatus.group.suggested)) {
      dispatchSharedAppStreamModeAction(adjustKey, { type: 'COMMIT_APP_STREAM' });
      clientRef.current?.joinActiveGroup(activeStatus.group, win.streamTargetId, surface);
      return;
    }
    clientRef.current?.selectStreamTargets([win], surface);
    }}
                                  >
                                    <span style={{ minWidth: 0, flex: 1 }}>
                                      <span style={{ display: 'block', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                        {winLabel}
                                      </span>
                                      {winSubTitle ? (
                                        <span style={{ display: 'block', fontSize: 11, color: 'var(--shell-panelMuted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                          {winSubTitle}
                                        </span>
                                      ) : null}
                                    </span>
                                    {activeStatus.label ? (
                                      <span style={{ fontSize: 11, padding: '1px 5px', borderRadius: 4, background: 'rgba(16, 185, 129, 0.18)', color: '#6ee7b7', flexShrink: 0 }}>
                                        {activeStatus.label}
                                      </span>
                                    ) : null}
                                  </button>
                                  <button
                                    type="button"
                                    className="mac-secondary-button"
                                    data-testid={`mac-picker-standalone-${win.streamTargetId}`}
                                    title="单独起一路独立串流"
                                    style={{ fontSize: 11, padding: '3px 7px', flexShrink: 0 }}
                                    onClick={() => {
                                      const winDims = resolveTargetLogicalDims(win);
                                      launchInFloatingSurface
                                        ? onLaunchTargetInFloatingWindow?.({
                                            target: win,
                                            selectedTargets: [win],
                                            title: winLabel,
                                            contentWidth: winDims.width,
                                            contentHeight: winDims.height,
                                            aspectRatio: winDims.width / Math.max(1, winDims.height),
                                            sourceKind: 'standalone',
                                          })
                                        : (() => {
                                            onRemoteStreamTargetChangeRef.current?.(
                                              buildRemoteTargetChangeInfo(win, [win], 'standalone'),
                                            );
                                            clientRef.current?.selectStreamTargets([win], getSurfaceSize());
                                          })();
                                    }}
                                  >
                                    独立流
                                  </button>
                                </div>
                              );
                            })}
                          </div>
                          {pickedWindows.length > 0 ? (
                            <div style={{ display: 'flex', gap: 6, paddingTop: 4 }}>
                              <button
                                type="button"
                                className="mac-primary-button"
                                data-testid="mac-picker-start-group"
                                style={{ flex: 1, fontSize: 11, padding: '6px 8px' }}
                                onClick={() => {
                                  const first = pickedWindows[0]!;
                                  const firstDims = resolveTargetLogicalDims(first);
                                  setPickerCardSelectedIds([]);
                                  launchInFloatingSurface
                                    ? onLaunchTargetInFloatingWindow?.({
                                        target: first,
                                        selectedTargets: pickedWindows,
                                        title: pickedWindows.length > 1
                                          ? `App 组合 (${pickedWindows.length})`
                                          : (first.videoTarget.ownerName || first.videoTarget.title || first.streamTargetId),
                                        contentWidth: firstDims.width,
                                        contentHeight: firstDims.height,
                                        aspectRatio: firstDims.width / Math.max(1, firstDims.height),
                                        sourceKind: pickedWindows.length > 1 ? 'group' : 'standalone',
                                      })
                                    : (() => {
                                        dispatchSharedAppStreamModeAction(adjustKey, { type: 'COMMIT_APP_STREAM' });
                                        clientRef.current?.selectStreamTargets(pickedWindows, getSurfaceSize());
                                      })();
                                }}
                              >
                                {pickedWindows.length > 1 ? `合并为 App 组合 (${pickedWindows.length})` : `串流所选窗口 (${pickedWindows.length})`}
                              </button>
                              <button
                                type="button"
                                className="mac-secondary-button"
                                data-testid="mac-picker-start-standalone"
                                style={{ fontSize: 11, padding: '6px 8px' }}
                                onClick={() => {
    const first = pickedWindows[0]!;
    setPickerCardSelectedIds([]);
    if ((launchInFloatingSurface)) {
      pickedWindows.forEach((w) => {
        const wDims = resolveTargetLogicalDims(w);
        onLaunchTargetInFloatingWindow?.({
          target: w,
          selectedTargets: [w],
          title: w.videoTarget.ownerName || w.videoTarget.title || w.streamTargetId,
          contentWidth: wDims.width,
          contentHeight: wDims.height,
          aspectRatio: wDims.width / Math.max(1, wDims.height),
          sourceKind: 'standalone',
        });
      });
      return;
    }
    dispatchSharedAppStreamModeAction(adjustKey, { type: 'COMMIT_APP_STREAM' });
        if ((pickedWindows.length > 1 && onOpenStandaloneAppPanels)) {
      onOpenStandaloneAppPanels(pickedWindows.map((w) => ({
        targetId: w.streamTargetId,
        title: w.videoTarget.ownerName || w.videoTarget.title || w.streamTargetId,
        appName: extractCanonicalAppName(w.videoTarget.ownerName || w.videoTarget.title, w.videoTarget.appBundleId) || undefined,
        appBundleId: w.videoTarget.appBundleId || undefined,
      })));
      return;
    }
    onRemoteStreamTargetChangeRef.current?.(
                                    buildRemoteTargetChangeInfo(first, [first], 'standalone'),
                                  );
    clientRef.current?.selectStreamTargets([first], getSurfaceSize());
    }}
                              >
                                {pickedWindows.length > 1 ? `分别独立起流 (${pickedWindows.length})` : '独立起流'}
                              </button>
                            </div>
                          ) : null}
                        </div>
                      ) : null}
                      <div style={{ display: 'flex', gap: 8, paddingTop: 4 }}>
                        <button
                          type="button"
                          className="mac-secondary-button"
                          style={{ flex: 1, fontSize: 12 }}
                          onClick={openAppPicker}
                        >
                          打开来源列表
                        </button>
                        <button
                          type="button"
                          className="mac-secondary-button"
                          style={{ fontSize: 12 }}
                          onClick={() => clientRef.current?.requestTargets()}
                        >
                          刷新目标列表
                        </button>
                        {onSwitchHost ? (
                          <button
                            type="button"
                            className="mac-secondary-button"
                            data-testid="mac-stream-switch-host-button"
                            style={{ fontSize: 12 }}
                            onClick={() => {
                              clientRef.current?.stopStream();
                              onSwitchHost();
                            }}
                          >
                            切换主机
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </div>
                );
  }
  if ((snapshot.networkPriorityPrompt)) return <div
                  data-testid="mac-network-priority-prompt"
                  onPointerDown={(e) => e.stopPropagation()}
                  style={{
                    position: 'absolute',
                    top: 16,
                    left: '50%',
                    transform: 'translateX(-50%)',
                    zIndex: 40,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    padding: '10px 14px',
                    borderRadius: 10,
                    border: '1px solid rgba(56, 189, 248, 0.45)',
                    background: 'rgba(15, 23, 42, 0.92)',
                    color: '#f8fafc',
                    pointerEvents: 'auto',
                    maxWidth: '90%',
                  }}
                >
                  <div style={{ fontSize: 12 }}>
                    {snapshot.networkPriorityPrompt.message}
                  </div>
                  <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
                    <button
                      type="button"
                      data-testid="mac-priority-choose-lan"
                      className="mac-primary-button"
                      onClick={() => {
                        const rect = videoRef.current?.getBoundingClientRect();
                        clientRef.current?.chooseEncoderNetworkPriority('lan', {
                          width: Math.max(320, Math.round(rect?.width || window.innerWidth || 1280)),
                          height: Math.max(240, Math.round(rect?.height || window.innerHeight || 720)),
                        });
                      }}
                    >
                      以局域网为主
                    </button>
                    <button
                      type="button"
                      data-testid="mac-priority-choose-wan"
                      className="mac-secondary-button"
                      onClick={() => {
                        const rect = videoRef.current?.getBoundingClientRect();
                        clientRef.current?.chooseEncoderNetworkPriority('wan', {
                          width: Math.max(320, Math.round(rect?.width || window.innerWidth || 1280)),
                          height: Math.max(240, Math.round(rect?.height || window.innerHeight || 720)),
                        });
                      }}
                    >
                      以广域网为主
                    </button>
                  </div>
                </div>;
  if ((snapshot.reconnecting && snapshot.phase === 'streaming')) return <div
                  data-testid="mac-reconnecting-corner-badge"
                  style={{
                    position: 'absolute',
                    top: 12,
                    right: 12,
                    zIndex: 35,
                    padding: '4px 10px',
                    borderRadius: 999,
                    fontSize: 12,
                    background: 'rgba(15, 23, 42, 0.78)',
                    color: '#fde68a',
                    border: '1px solid rgba(251, 191, 36, 0.45)',
                    pointerEvents: 'none',
                  }}
                >
                  网络重连中…
                </div>;
  if ((!snapshot.hostUnlock?.required && !snapshot.encoderConflict && (snapshot.phase === 'streaming' || !recoveryOverlayReady))) return null;
  return <div
              style={{
                position: 'absolute',
                inset: 0,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 10,
                background: 'color-mix(in srgb, var(--shell-panelBg) 88%, transparent)',
                color: 'var(--shell-panelText)',
                pointerEvents: 'auto',
              }}
            >
              <div style={{ fontSize: 14, fontWeight: 600 }}>
                {resolveMacStageRecoveryBanner(snapshot.phase, snapshot.error)}
              </div>
              {snapshot.encoderConflict ? (
                <div
                  data-testid="mac-encoder-conflict-card"
                  onPointerDown={(e) => e.stopPropagation()}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    width: 340,
                    maxWidth: '90%',
                    padding: 12,
                    borderRadius: 10,
                    border: '1px solid rgba(148, 163, 184, 0.28)',
                    background: 'rgba(15, 23, 42, 0.92)',
                  }}
                >
                  <div style={{ fontSize: 12, color: '#cbd5e1' }}>
                    {(snapshot.encoderConflict.activeGroups?.length ?? 0) > 0
                      ? '当前组合存在冲突，是否选择已经支持的这个组合？点击“是”将切换并更新本地组合：'
                      : `主机当前硬件编码器已达上限 (${snapshot.encoderConflict.maxEncoders})，请选择需要释放的活动串流后继续：`}
                  </div>
                  {(snapshot.encoderConflict.activeGroups?.length ?? 0) > 0 ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 200, overflowY: 'auto' }}>
                      {orderSupportedGroupsForPrompt(snapshot.encoderConflict.activeGroups ?? []).map((group) => {
                        const memberNames = formatSupportedGroupMembers(group);
                        const meta = group.suggested
                          ? '主机支持组合'
                          : `${group.width}x${group.height}${group.subscriberCount > 0 ? ` · ${group.subscriberCount} 端共享` : ''}`;
                        return (
                          <div
                            key={group.groupId}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 8,
                              padding: '6px 8px',
                              borderRadius: 6,
                              background: 'rgba(14, 116, 144, 0.22)',
                              border: '1px solid rgba(56, 189, 248, 0.4)',
                            }}
                          >
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div style={{ fontSize: 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {group.kind === 'display' ? '全屏桌面' : group.title}
                              </div>
                              <div style={{ fontSize: 11, color: '#bae6fd', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {`${meta}${memberNames ? ` · ${memberNames}` : ''}`}
                              </div>
                            </div>
                            <button
                              type="button"
                              className="mac-primary-button"
                              data-testid={`mac-accept-group-${group.groupId}`}
                              onClick={() => clientRef.current?.acceptSupportedGroupConflict(group, getSurfaceSize())}
                            >
                              是
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                  {snapshot.encoderConflict.activeStreams.length > 0 ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6, maxHeight: 200, overflowY: 'auto' }}>
                      {snapshot.encoderConflict.activeStreams.map((stream) => (
                        <div
                          key={stream.streamId}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            padding: '6px 8px',
                            borderRadius: 6,
                            background: 'rgba(30, 41, 59, 0.9)',
                            border: '1px solid rgba(148, 163, 184, 0.2)',
                          }}
                        >
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontSize: 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {stream.targetTitle || stream.targetId}
                            </div>
                            <div style={{ fontSize: 11, color: '#94a3b8' }}>
                              {stream.width > 0 && stream.height > 0 ? `${stream.width}x${stream.height}` : (stream.isDesktop ? '桌面' : '窗口')}
                              {stream.subscriberCount > 1 ? ` · ${stream.subscriberCount} 订阅` : ''}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="mac-primary-button"
                            data-testid={`mac-evict-stream-${stream.streamId}`}
                            onClick={() => clientRef.current?.resolveEncoderConflictByEvicting(stream.streamId, getSurfaceSize())}
                          >
                            释放并切换
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : (snapshot.encoderConflict.activeGroups?.length ?? 0) === 0 ? (
                    <div style={{ fontSize: 12, color: '#94a3b8' }}>暂无可列出的活动串流，可尝试刷新或重试。</div>
                  ) : null}
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    <button
                      type="button"
                      className="mac-secondary-button"
                      data-testid="mac-encoder-conflict-dismiss"
                      onClick={() => clientRef.current?.dismissEncoderConflict()}
                    >
                      取消
                    </button>
                  </div>
                </div>
              ) : null}
              {snapshot.hostUnlock?.required && snapshot.hostUnlock.supported ? (
                <form
                  data-testid="mac-remote-unlock-card"
                  onPointerDown={(e) => e.stopPropagation()}
                  onKeyDown={(e) => e.stopPropagation()}
                  onKeyUp={(e) => e.stopPropagation()}
                  onSubmit={(e) => {
  e.preventDefault();
  const pw = unlockPassword;
    if ((!pw.trim() && !snapshot.hostUnlock?.hasSavedCredential)) return undefined;
  clientRef.current?.submitRemoteUnlock({
                      ...(pw.trim() ? { password: pw } : {}),
                      remember: unlockRemember,
                      autoUnlock: unlockRemember,
                    });
  }}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    width: 280,
                    padding: 12,
                    borderRadius: 10,
                    border: '1px solid rgba(148, 163, 184, 0.28)',
                    background: 'rgba(15, 23, 42, 0.88)',
                  }}
                >
                  <div style={{ fontSize: 12, opacity: 0.82 }}>
                    {snapshot.hostUnlock.username
                      ? `Windows 账户：${snapshot.hostUnlock.username}`
                      : '输入 Windows 登录密码进行远程解锁'}
                  </div>
                  <input
                    type="password"
                    data-testid="mac-remote-unlock-password"
                    value={unlockPassword}
                    onChange={(e) => setUnlockPassword(e.target.value)}
                    placeholder={snapshot.hostUnlock.hasSavedCredential ? '已记住密码（可留空直接解锁）' : '输入 Windows 登录密码'}
                    disabled={snapshot.hostUnlock.pending}
                    style={{
                      padding: '6px 8px',
                      borderRadius: 6,
                      border: '1px solid rgba(148, 163, 184, 0.35)',
                      background: 'rgba(2, 6, 23, 0.8)',
                      color: 'inherit',
                    }}
                  />
                  <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                    <input
                      type="checkbox"
                      data-testid="mac-remote-unlock-remember"
                      checked={unlockRemember}
                      onChange={(e) => setUnlockRemember(e.target.checked)}
                      disabled={snapshot.hostUnlock.pending}
                    />
                    <span>记住密码并自动解锁</span>
                  </label>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      type="submit"
                      className="mac-primary-button"
                      data-testid="mac-remote-unlock-submit"
                      disabled={snapshot.hostUnlock.pending || (!unlockPassword.trim() && !snapshot.hostUnlock.hasSavedCredential)}
                      style={{ flex: 1 }}
                    >
                      {snapshot.hostUnlock.pending ? '正在解锁…' : '解锁 Windows'}
                    </button>
                    {snapshot.hostUnlock.hasSavedCredential ? (
                      <button
                        type="button"
                        className="mac-secondary-button"
                        data-testid="mac-remote-unlock-clear"
                        disabled={snapshot.hostUnlock.pending}
                        onClick={() => clientRef.current?.submitRemoteUnlock({ clearSaved: true })}
                      >
                        清除已保存密码
                      </button>
                    ) : null}
                  </div>
                  {snapshot.hostUnlock.feedback ? (
                    <div style={{ fontSize: 12, color: '#fca5a5' }}>{snapshot.hostUnlock.feedback}</div>
                  ) : null}
                </form>
              ) : null}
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
                {onSwitchHost ? (
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid="mac-stream-switch-host-button"
                    onClick={() => {
                      clientRef.current?.stopStream();
                      onSwitchHost();
                    }}
                  >
                    切换主机
                  </button>
                ) : null}
              </div>
            </div>;
  })()}
          {stageLayout.showFloatingQuickBar ? renderQuickBar() : null}
          {isAndroidTarget ? renderAndroidQuickBar() : null}
          {/* Top-Right Corner: Stream Config (串流配置) driven by Host streamControl schema */}
          {stageLayout.showCornerStreamConfig ? (() => {
            const matchedActiveGroup = snapshot.activeTarget
              ? snapshot.activeGroups.find(
                (g) => g.kind === 'app-group' && g.members.some((m) => m.targetId === snapshot.activeTarget!.streamTargetId),
              ) ?? null
              : null;
            const isCombinedGroup = Boolean(
              slotCrop
              || effectiveTiledSlots.length > 1
              || snapshot.selectedTargets.length > 1
              || matchedActiveGroup,
            );
            const configSpec = resolveMacTopRightStreamConfigSpec(
              isCombinedGroup ? 'combined-group' : 'single-stream',
            );
            const hostControlDescriptor = resolvedHostControl.descriptor;
            const { applyHostControlField, readLiveFieldValue } = buildHostControlTables(getSurfaceSize);
            const cfgRect = activeCornerMenu === 'view' ? streamConfigBtnRef.current?.getBoundingClientRect() : null;
            const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
            const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
            const cfgWidth = 296;
            const cfgFixedLeft = cfgRect ? Math.max(8, Math.min(cfgRect.right - cfgWidth, vw - cfgWidth - 8)) : undefined;
            const cfgFixedTop = cfgRect ? Math.max(8, Math.min(cfgRect.bottom + 6, vh - 260)) : undefined;
            const cfgMaxHeight = cfgFixedTop !== undefined ? Math.max(180, vh - cfgFixedTop - 12) : undefined;
            return (
              <div
                className="mac-remote-stage-corner mac-remote-stage-corner--top-right"
                data-mac-stage-popover-root="true"
                data-testid="mac-stream-corner-top-right"
                data-expand-direction="down"
                role="group"
                aria-label="串流配置"
                onPointerDown={(e) => e.stopPropagation()}
                onMouseDown={(e) => e.stopPropagation()}
                onWheelCapture={(e) => e.stopPropagation()}
              >
                {isPanelAdjust ? (
                  <button
                    type="button"
                    className="mac-primary-button mac-remote-stage-corner-entry"
                    onClick={() => dispatchSharedAppStreamModeAction(adjustKey, { type: 'EXIT_PANEL_ADJUST' })}
                  >
                    完成调屏
                  </button>
                ) : null}
                {screenMode !== 'normal' ? (
                  <button
                    type="button"
                    className="mac-secondary-button mac-remote-stage-corner-entry"
                    data-testid="mac-stream-exit-fullscreen"
                    onClick={() => void toggleFullscreen()}
                  >退出全屏</button>
                ) : null}
                <button
                  ref={streamConfigBtnRef}
                  type="button"
                  className="mac-secondary-button mac-remote-stage-corner-entry"
                  data-mac-stage-popover-root="true"
                  data-testid="mac-stream-config-toggle"
                  aria-expanded={activeCornerMenu === 'view'}
                  aria-controls={activeCornerMenu === 'view' ? 'mac-stream-menu-config' : undefined}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleCornerMenu('view');
                  }}
                >串流配置</button>
                {activeCornerMenu === 'view' ? (
                  <div
                    className="mac-remote-stage-menu"
                    id="mac-stream-menu-config"
                    data-mac-stage-popover-root="true"
                    data-testid="mac-stream-menu-config"
                    data-config-scope={configSpec.scope}
                    role="region"
                    aria-label="串流配置"
                    onPointerDown={(e) => e.stopPropagation()}
                    onMouseDown={(e) => e.stopPropagation()}
                    style={{
                      ...(activeCornerPlan.popoverStyle ?? undefined),
                      ...(cfgRect
                        ? { position: 'fixed' as const, left: cfgFixedLeft, top: cfgFixedTop, right: 'auto', maxHeight: cfgMaxHeight, overflowY: 'auto' as const, zIndex: 1400 }
                        : { zIndex: 1400 }),
                      width: cfgWidth,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 13, fontWeight: 600, color: 'var(--shell-panelText)' }}>
                      <span>{configSpec.heading}</span>
                      <span
                        data-testid="mac-stream-config-scope-badge"
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          padding: '2px 8px',
                          borderRadius: 999,
                          background: configSpec.scope === 'combined-group'
                            ? 'color-mix(in srgb, var(--shell-panelActive) 30%, transparent)'
                            : 'color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)',
                          color: 'var(--shell-panelText)',
                        }}
                      >
                        {configSpec.scopeBadge}
                      </span>
                    </div>
  
                    {configSpec.showEditCurrentGroup ? (
                      <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 5, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 22%, transparent)', paddingTop: 8 }}>
                        <button
                          type="button"
                          className="mac-primary-button"
                          data-testid="mac-stream-config-edit-group"
                          style={{ width: '100%', fontSize: 12, minHeight: 30 }}
                          onClick={() => {
                            setActiveCornerMenu(null);
                                                        if ((matchedActiveGroup)) openGroupEditor(matchedActiveGroup); else openAppPicker();
                          }}
                        >
                          编辑当前组合
                        </button>
                        <div style={{ fontSize: 12, color: 'var(--shell-panelMuted)', lineHeight: 1.4 }}>
                          {configSpec.editCurrentGroupHint}
                        </div>
                      </div>
                    ) : null}
  
                    {resolvedHostControl.status !== 'host-authoritative' || !hostControlDescriptor ? (
                      <div
                        data-testid="mac-stream-config-awaiting-host"
                        style={{
                          fontSize: 12,
                          lineHeight: 1.45,
                          color: 'var(--shell-panelMuted)',
                          borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 22%, transparent)',
                          paddingTop: 8,
                        }}
                      >
                        正在等待主机同步可配置项（请升级主机 daemon）
                      </div>
                    ) : (
                      <>
                        {configSpec.showBandwidthAxes && hostControlDescriptor.groupControls.length > 0 ? (
                          <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 6, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 22%, transparent)', paddingTop: 8 }}>
                            <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--shell-panelMuted)' }}>主机组合配置</div>
                            {hostControlDescriptor.groupControls.map((field) => {
                              const current = readLiveFieldValue(field);
                              return (
                                <label
                                  key={field.key}
                                  style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 }}
                                >
                                  <span style={{ fontSize: 12, color: 'var(--shell-panelMuted)' }}>{field.label}</span>
                                  <select
                                    aria-label={field.label}
                                    data-testid={`mac-host-control-${field.key}`}
                                    value={current}
                                    onChange={(e) => applyHostControlField(field, e.target.value)}
                                    style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, background: 'var(--shell-panelBg)', color: 'var(--shell-panelText)', border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)' }}
                                  >
                                    {field.options.map((opt) => (
                                      <option key={opt.value} value={opt.value} disabled={opt.disabled}>
                                        {opt.label}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              );
                            })}
                          </div>
                        ) : null}
  
                        {configSpec.showEncoderControls && hostControlDescriptor.streamControls.length > 0 ? (
                          <div style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 6, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 22%, transparent)', paddingTop: 8 }}>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12, color: 'var(--shell-panelMuted)' }}>
                              <span style={{ fontWeight: 600 }}>主机编码与画质参数</span>
                              <span data-testid="mac-stream-config-encoder-notice">{configSpec.encoderScopeNotice}</span>
                            </div>
                            {hostControlDescriptor.streamControls.map((field) => {
                              const current = readLiveFieldValue(field);
                              return (
                                <label
                                  key={field.key}
                                  style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, fontSize: 12 }}
                                >
                                  <span>{field.label}</span>
                                  <select
                                    aria-label={field.label}
                                    data-testid={`mac-host-control-${field.key}`}
                                    value={current}
                                    onChange={(e) => applyHostControlField(field, e.target.value)}
                                    style={{ fontSize: 12, padding: '4px 8px', borderRadius: 6, background: 'var(--shell-panelBg)', color: 'var(--shell-panelText)', border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)' }}
                                  >
                                    {field.options.map((opt) => (
                                      <option key={opt.value} value={opt.value} disabled={opt.disabled}>
                                        {opt.label}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              );
                            })}
                          </div>
                        ) : null}
                      </>
                    )}
  
                    <MacStreamPlaybackControls
                      phase={snapshot.phase}
                      streamId={snapshot.streamId}
                      hasActiveTarget={Boolean(snapshot.activeTarget)}
                      error={snapshot.error}
                      onStopStream={() => clientRef.current?.stopStream()}
                      onStartStream={() => {
                                                if ((snapshot.activeTarget)) clientRef.current?.startStream(snapshot.activeTarget, getSurfaceSize(), { retry: true, manualConnect: true });
                      }}
                    />
  
                    <div style={{ width: '100%', display: 'flex', gap: 6, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 22%, transparent)', paddingTop: 8 }}>
                      <button
                        type="button"
                        className="mac-secondary-button"
                        aria-label={screenMode !== 'normal' ? '退出全屏' : '全屏'}
                        style={{ flex: 1, fontSize: 12, minHeight: 30 }}
                        onClick={() => {
                          void toggleFullscreen();
                          setActiveCornerMenu(null);
                        }}
                      >{screenMode !== 'normal' ? '退出全屏' : '全屏'}</button>
                      <button
                        type="button"
                        className="mac-secondary-button"
                        aria-label="关闭串流标签"
                        style={{ flex: 1, fontSize: 12, minHeight: 30 }}
                        onClick={onClose}
                      >关闭串流标签</button>
                    </div>
                  </div>
                ) : null}
              </div>
            );
          })() : null}
  
          </div>
          {/* Zero-Sidebar 4-Corner Micro-Capsules: Top-Left (源切), Bottom-Left (链路), Bottom-Right (输入与中转站) */}
          {(stageLayout.showCornerSourceCapsule || stageLayout.showCornerLinkCapsule || stageLayout.showCornerInputCapsule) ? (
          <MacRemoteRightUtilityRail
            cornerLayout
            hideTargetButton={embedded}
            onOpenTransferHub={onOpenTransferHub}
            activeSourceLabel={
              slotCrop?.title
              || snapshot.activeTarget?.videoTarget.ownerName
              || snapshot.activeTarget?.videoTarget.title
              || undefined
            }
            topLeftExtra={(() => {
  const showSameAppThumbs = snapshot.phase === 'streaming' && sameAppTiledSlots.length >= 2;
  const membershipAction = resolveMacPanelGroupMembershipAction({
                isStreaming: snapshot.phase === 'streaming',
                isAppWindow: Boolean(snapshot.activeTarget && !isDesktopDisplayTarget(snapshot.activeTarget)),
                isInCombinedGroup: effectiveTiledSlots.length > 1 || Boolean(slotCrop),
                hasDetachHandler: Boolean(onDetachPanelStandaloneApp),
                hasRejoinHandler: Boolean(onRejoinPanelCombinedGroup),
              });
  const showMembershipBtn = membershipAction.mode !== 'none' && Boolean(snapshot.activeTarget);
    if ((!showSameAppThumbs && !showMembershipBtn)) return null;
  return <div
                  data-testid={showSameAppThumbs ? 'mac-same-app-window-thumbs' : 'mac-pane-detach-capsule'}
                  className="mac-corner-micro-capsule"
                >
                  {showSameAppThumbs ? sameAppTiledSlots.map((slot, idx) => {
                    const isSelected = slot.targetId === snapshot.activeTarget?.streamTargetId;
                    const thumbUrl = sameAppThumbs[slot.targetId];
                    return (
                      <button
                        key={slot.targetId}
                        type="button"
                        className="mac-secondary-button"
                        data-testid={`mac-same-app-thumb-${idx}`}
                        aria-label={`切至窗口: ${slot.title || `窗口 ${idx + 1}`}`}
                        title={slot.title || `窗口 ${idx + 1}`}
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
                                                    if ((matched)) clientRef.current?.startStream(matched, getSurfaceSize(), { manualConnect: true });
                        }}
                        style={{
                          background: isSelected ? 'var(--shell-panelActive)' : undefined,
                          color: isSelected ? 'var(--shell-panelActiveText)' : undefined,
                          borderColor: isSelected ? 'currentColor' : undefined,
                          maxWidth: 96,
                        }}
                      >
                        {thumbUrl ? (
                          <img
                            src={thumbUrl}
                            alt=""
                            style={{ width: 16, height: 11, objectFit: 'cover', borderRadius: 2, flexShrink: 0 }}
                          />
                        ) : null}
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {slot.title || `窗${idx + 1}`}
                        </span>
                      </button>
                    );
                  }) : null}
                  {membershipAction.mode === 'detach' && (slotCrop?.targetId || snapshot.activeTarget) && onDetachPanelStandaloneApp ? (
                    <button
                      type="button"
                      className="mac-secondary-button"
                      data-testid="mac-pane-detach-standalone"
                      aria-label="独立当前窗口（不受主清从缩限制）"
                      title={membershipAction.tooltip}
                      onClick={(e) => {
                        e.stopPropagation();
                        detachOwnPanelFromGroup();
                      }}
                    >
                      {membershipAction.label}
                    </button>
                  ) : membershipAction.mode === 'rejoin' && snapshot.activeTarget && onRejoinPanelCombinedGroup ? (
                    <button
                      type="button"
                      className="mac-secondary-button"
                      data-testid="mac-pane-rejoin-group"
                      aria-label="加回主机组合"
                      title={membershipAction.tooltip}
                      onClick={(e) => {
                        e.stopPropagation();
                                                if ((snapshot.activeTarget)) rejoinTargetToHostGroup(snapshot.activeTarget);
                      }}
                    >
                      {membershipAction.label}
                    </button>
                  ) : null}
                </div>;
  })()}
            bottomRightExtra={(() => {
              const moverMode = resolveDisplayAppMoverMode(snapshot.activeTarget);
              const showMover = moverMode.visible && Boolean(snapshot.streamId);
              const movableApps = showMover ? listMovableHostApps(snapshot.targets) : [];
              const handleMove = (appTarget: RemoteWindowStreamTargetManifest, fullscreen: boolean) => {
                const sent = clientRef.current?.moveAppToDisplay(appTarget, fullscreen) ?? false;
                const appName = appTarget.videoTarget.ownerName || appTarget.videoTarget.title || 'App';
                                if ((!sent)) {
                displayMoverPendingRef.current = null;
                setDisplayMoverFeedback('移入失败：控制通道未就绪');
                } else {
                displayMoverPendingRef.current = { appName, fullscreen };
                setDisplayMoverFeedback(`正在移入：${appName}...`);
                }
                setDisplayMoverOpen(false);
              };
              const inputRect = activeCornerMenu === 'input' ? inputCornerBtnRef.current?.getBoundingClientRect() : null;
              const moverRect = showMover && displayMoverOpen ? displayMoverBtnRef.current?.getBoundingClientRect() : null;
              const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
              const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
              const inputWidth = 348;
              const inputFixedStyle = inputRect
                ? {
                    position: 'fixed' as const,
                    left: Math.max(8, Math.min(inputRect.right - inputWidth, vw - inputWidth - 8)),
                    bottom: Math.max(8, vh - inputRect.top + 6),
                    right: 'auto',
                    top: 'auto',
                    width: inputWidth,
                    maxHeight: Math.max(160, inputRect.top - 14),
                    overflowY: 'auto' as const,
                    zIndex: 1400,
                  }
                : { zIndex: 1400 };
              const moverWidth = 292;
              const moverFixedStyle = moverRect
                ? {
                    position: 'fixed' as const,
                    left: Math.max(8, Math.min(moverRect.right - moverWidth, vw - moverWidth - 8)),
                    bottom: Math.max(8, vh - moverRect.top + 6),
                    right: 'auto',
                    width: moverWidth,
                    maxHeight: Math.max(160, Math.min(320, moverRect.top - 14)),
                    overflowY: 'auto' as const,
                    zIndex: 1400,
                  }
                : { bottom: 'calc(100% + 6px)', right: 0, width: moverWidth, maxHeight: 320, overflowY: 'auto' as const, zIndex: 1400 };
              return (
                <>
                  {showMover ? (
                    <button
                      ref={displayMoverBtnRef}
                      type="button"
                      className="mac-secondary-button"
                      data-mac-stage-popover-root="true"
                      data-testid="mac-display-app-mover-btn"
                      aria-expanded={displayMoverOpen}
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveCornerMenu(null);
                        setDisplayMoverOpen((prev) => {
                          const next = !prev;
                          if ((next)) { clientRef.current?.requestTargets(); }
                          return next;
                        });
                      }}
                    >
                      {moverMode.buttonLabel}
                    </button>
                  ) : null}
                  <button
                    ref={inputCornerBtnRef}
                    type="button"
                    className="mac-secondary-button"
                    data-mac-stage-popover-root="true"
                    data-testid="mac-corner-input-toggle"
                    aria-expanded={activeCornerMenu === 'input'}
                    title="展开快捷按键、剪贴板与快传面板"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleCornerMenu('input');
                    }}
                  >
                    <span>按键</span>
                  </button>
                  {displayMoverFeedback ? (
                    <div
                      role="status"
                      className="mac-remote-stage-menu"
                      style={{ bottom: 'calc(100% + 6px)', right: 0, width: 'auto', padding: '6px 10px', fontSize: 11 }}
                    >
                      {displayMoverFeedback}
                    </div>
                  ) : null}
                  {showMover && displayMoverOpen ? (
                    <div
                      className="mac-remote-stage-menu"
                      data-mac-stage-popover-root="true"
                      data-testid="mac-display-app-mover-panel"
                      onPointerDown={(e) => e.stopPropagation()}
                      onMouseDown={(e) => e.stopPropagation()}
                      style={{ ...moverFixedStyle, display: 'flex', flexDirection: 'column', gap: 6, padding: 10 }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, width: '100%' }}>
                        <span style={{ fontSize: 13, fontWeight: 600 }}>{moverMode.panelTitle}</span>
                        <button type="button" className="mac-secondary-button" style={{ fontSize: 12, padding: '3px 10px', minHeight: 28 }} onClick={() => clientRef.current?.requestTargets()}>刷新</button>
                      </div>
                      {movableApps.length === 0 ? (
                        <div style={{ fontSize: 12, color: 'var(--shell-panelMuted)' }}>当前主机没有可移入的应用窗口</div>
                      ) : movableApps.map((appTarget) => {
                        const label = appTarget.videoTarget.ownerName || appTarget.videoTarget.title || 'App';
                        return (
                          <div key={appTarget.streamTargetId} style={{ display: 'flex', alignItems: 'center', gap: 6, width: '100%' }}>
                            <button
                              type="button"
                              className="mac-secondary-button"
                              data-testid="mac-display-app-mover-item"
                              style={{ flex: 1, justifyContent: 'space-between', textAlign: 'left', display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, minHeight: 30 }}
                              onClick={() => handleMove(appTarget, moverMode.defaultFullscreen)}
                            >
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
                              <span style={{ fontSize: 12, opacity: 0.85, flexShrink: 0 }}>{moverMode.itemActionLabel}</span>
                            </button>
                            {moverMode.mode === 'virtual-display' ? (
                              <button type="button" className="mac-secondary-button" style={{ fontSize: 12, padding: '4px 8px', minHeight: 30 }} onClick={() => handleMove(appTarget, false)}>仅移入</button>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  ) : null}
                  {activeCornerMenu === 'input' ? (
                    <div
                      className="mac-remote-stage-menu"
                      data-mac-stage-popover-root="true"
                      data-testid="mac-corner-input-popover"
                      role="region"
                      aria-label="输入与剪贴板面板"
                      onPointerDown={(e) => e.stopPropagation()}
                      onMouseDown={(e) => e.stopPropagation()}
                      style={{ ...(activeCornerPlan.popoverStyle ?? undefined), ...inputFixedStyle }}
                    >
                      <div style={{ display: 'flex', width: '100%', gap: 6, borderBottom: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)', paddingBottom: 8 }}>
                        {([
                          ['keys', '按键'],
                          ['clipboard', '剪贴板'],
                          ['transfer', '快传'],
                        ] as const).map(([tabKey, tabTitle]) => (
                          <button
                            key={tabKey}
                            type="button"
                            className="mac-secondary-button"
                            onClick={() => setInputCornerTab(tabKey)}
                            style={{
                              flex: 1,
                              fontSize: 12,
                              minHeight: 30,
                              background: inputCornerTabPlan.activeTab === tabKey ? 'var(--shell-panelActive)' : undefined,
                              color: inputCornerTabPlan.activeTab === tabKey ? 'var(--shell-panelActiveText)' : undefined,
                            }}
                          >
                            {tabTitle}
                          </button>
                        ))}
                      </div>
                      {inputCornerTabPlan.activeTab === 'keys' ? (
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, width: '100%' }}>
                          {[
                            { label: 'Esc', key: 'Escape', code: 'Escape' },
                            { label: 'Tab', key: 'Tab', code: 'Tab' },
                            { label: 'Enter', key: 'Enter', code: 'Enter' },
                            { label: '⌘C', key: 'c', code: 'KeyC', metaKey: true },
                            { label: '⌘V', key: 'v', code: 'KeyV', metaKey: true },
                            { label: '⌘Z', key: 'z', code: 'KeyZ', metaKey: true },
                            { label: '⌘Tab', key: 'Tab', code: 'Tab', metaKey: true },
                            { label: '⌘Space', key: ' ', code: 'Space', metaKey: true },
                            { label: '^C', key: 'c', code: 'KeyC', ctrlKey: true },
                          ].map((k) => (
                            <button
                              key={k.label}
                              type="button"
                              className="mac-secondary-button"
                              style={{ fontSize: 13, minHeight: 30, padding: '0 10px' }}
                              onClick={() =>
                                clientRef.current?.sendKeyTap(k.key, {
                                  code: k.code,
                                  metaKey: k.metaKey,
                                  ctrlKey: k.ctrlKey,
                                })
                              }
                            >
                              {k.label}
                            </button>
                          ))}
                        </div>
                      ) : inputCornerTabPlan.activeTab === 'clipboard' ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
                          <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: 12 }}>
                            <span>剪贴板自动双向同步</span>
                            <input type="checkbox" checked={autoSyncClipboard} onChange={toggleClipboardSync} />
                          </label>
                          <button
                            type="button"
                            className="mac-primary-button"
                            disabled={!inputCornerTabPlan.allowRemotePasteAndUpload}
                            style={{ width: '100%', fontSize: 12, minHeight: 30 }}
                            onClick={() => void syncLocalClipboardOnce(true)}
                          >
                            立即同步本机剪贴板到远端
                          </button>
                        </div>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, width: '100%' }}>
                          <button
                            type="button"
                            className="mac-primary-button"
                            disabled={!inputCornerTabPlan.allowRemotePasteAndUpload}
                            style={{ width: '100%', fontSize: 12, minHeight: 30 }}
                            onClick={() => {
                              setActiveCornerMenu(null);
                              setFileTransferOpen(true);
                            }}
                          >
                            打开双向文件传输面板
                          </button>
                        </div>
                      )}
                    </div>
                  ) : null}
                </>
              );
            })()}
            micActive={micSnapshot.active}
            keyboardMode={keyboardMode}
            onToggleKeyboardMode={handleToggleKeyboardMode}
            appsMenuOpen={appsMenuOpen}
            selectedAppCount={snapshot.selectedTargets.length}
            netStatsOpen={netStatsOpen}
            netStatsRttMs={netStats?.rttMs ?? null}
            qualityPreset={snapshot.qualityPreset}
            resolutionMode={snapshot.resolutionMode}
            maxBitrateBps={snapshot.maxBitrateBps ?? null}
            maxFrameRateFps={snapshot.maxFrameRateFps}
            gameMode={snapshot.gameMode}
            routePolicy={snapshot.routePolicy}
            railAnchorRect={railAnchorRect}
            onRailAnchorRectChange={setRailAnchorRect}
            onOpenFileTransfer={() => setFileTransferOpen((value) => !value)}
            onStageRelayout={() => void clientRef.current?.requestStageRelayout()}
            onToggleAppsMenu={() => {
                            if ((appsMenuOpen)) {
              setUiShellMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'CLOSE_PANEL' }).memory);
              cancelAppPicker();
              } else {
              setActiveCornerMenu(null);
              openAppPicker();
              }
            }}
            onToggleMic={() => void micRef.current?.toggle()}
            onToggleNetStats={() => {
              setActiveCornerMenu(null);
              cancelAppPicker();
              setUiShellMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'TOGGLE_PANEL', panel: 'NETWORK_HUD' }).memory);
            }}
            onToggleControlCenter={() => {
              setActiveCornerMenu(null);
              cancelAppPicker();
              setUiShellMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'TOGGLE_PANEL', panel: 'CONTROL_CENTER' }).memory);
            }}
            onDismissOuterMenus={() => {
              setActiveCornerMenu(null);
              setUiShellMemory((prev) => applyWorkspaceUiShellEvent(prev, { type: 'CLOSE_PANEL' }).memory);
              cancelAppPicker();
            }}
            onUpdateVideoOptions={(options) => {
              clientRef.current?.updateVideoOptions(options, getSurfaceSize());
            }}
            onSelectRoutePolicy={(policy) => {
                            if ((snapshot.routePolicy !== policy)) {
              clientRef.current?.updateVideoOptions({ routePolicy: policy }, getSurfaceSize());
                            if ((snapshot.activeTarget)) clientRef.current?.startStream(snapshot.activeTarget, getSurfaceSize(), { takeover: true });
              }
            }}
          />
          ) : null}
        </div>
        {fileTransferOpen && transport ? (
          <FileTransferSheet
            open
            remoteCwd=""
            httpBaseUrl={formatDirectDaemonHttpOrigin(hostEndpoint?.bridgeHost, hostEndpoint?.bridgePort)}
            httpToken={hostEndpoint?.authToken?.trim() || bridgeSettings?.targetAuthToken?.trim() || undefined}
            onClose={() => setFileTransferOpen(false)}
            sendJson={(msg) => transport.sendRawJson(msg)}
            onFileTransferMessage={(handler) => transport.onServerMessage?.((msg) => handler(msg)) ?? (() => {})}
            onSendPathToAgent={(fullPath) => {
              sendImeText(fullPath);
              flashClipboardFeedback(`已发送路径给 Agent: ${fullPath}`, 2000);
            }}
          />
        ) : null}
        </div>
      </div>
    );
}
}

export { MAC_STAGE_FOCUS_CLAIM_RULES, MAC_TARGET_ACTIVE_STATUS_RULES };
