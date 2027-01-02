import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  DecodedStreamPreviewCanvas,
  REMOTE_WINDOW_STAGE_FONT_TIERS,
  applyQuadRailSelection,
  buildMediaSourceKey,
  formatRemoteWindowAppName,
  normalizeAtlasPolicyOverride,
  readSelectedStageFontTier,
  readSharedNetworkHudOpen,
  readStageFontTierConfig,
  reconcileQuadMainPaneIds,
  remoteNetworkHudSignalChannel,
  reorderArrayItemById,
  resolveAdaptiveStagePresentation,
  resolveEffectiveQuadMainColumns,
  resolvePanelActiveTab,
  resolvePanelContent,
  resolveQuadMainSplitCapacity,
  sessionSemanticOwnersMatch,
  writeSelectedStageFontTier,
  writeSharedNetworkHudOpen,
  writeStageFontTierConfig,
  type AtlasPolicyOverride,
  type QuadMainColumnCount,
  type RemoteWindowStageFontTierConfig,
  type RemoteWindowStageFontTierId,
} from '@zterm/shared';
import {
  buildAtlasStreamPrimaryTargetIds,
  capturePanelScreenshotToGlobalClipboard,
  clipboardImageBase64ToFile,
} from '../lib/panel-screenshot-clipboard';
import {
  readRemoteWindowResolutionScale,
  writeRemoteWindowResolutionScale,
  type RemoteWindowResolutionScale,
} from '../lib/remote-window-video-quality';
import { reconcileWorkspaceSplitTree } from '../lib/workspace-split-tree';
import type {
  RemoteWindowInputContext,
  TerminalRemoteWindowSlot,
} from '../lib/plugin-remote-window/remote-window-contract';
import {
  resolveCanonicalMachineGroupKey,
  replaceHostGroupInWorkspaceLayout,
  syncHostGroupRemovalInWorkspaceLayout,
  workspaceComposition,
} from '../lib/workspace-composition';
import { resolveWorkspaceHostByConnectionRef } from '../lib/workspace-persistence';
import type {
  AndroidWorkspacePane,
  AndroidWorkspaceState,
  Host,
  RemoteWindowStreamTargetManifest,
  Session,
} from '../lib/types';
import { APPEND_WORKSPACE_PANE_ID, type WorkspaceControl } from '../hooks/useWorkspaceEditor';
import type { TerminalPageProps } from './terminal-page-types';
import { WorkspaceTabStrip } from './WorkspaceTabStrip';
import { WorkspaceStreamPane } from './WorkspaceStreamPane';
import { toggleSlotMergeIsolation } from './WorkspaceLayoutEditor';
import { useWorkspaceStreamSettingsBridge } from '../components/terminal/WorkspaceControls';
import { RemoteWindowNetworkHud } from '../components/terminal/RemoteWindowNetworkHud';
import { decideTerminalPaneClose } from './terminal-page-policy';
import { resolveFourCornerLayerSpec } from '../components/terminal/four-corner-menu-policy';
import {
  bindPaneAliasToDecodedSource,
  type FloatingLiveSurfaceSessionContext,
} from '../lib/floating-live-surface-registry';

export interface VisibleWorkspacePaneEntry {
  readonly pane: AndroidWorkspacePane;
  readonly paneIndex: number;
  readonly session: Session | null;
  readonly title?: string;
  readonly actions?: ReactNode;
  readonly mountKey?: string;
  readonly content?: ReactNode;
  readonly sourceAspect?: number;
  readonly detachedToFloating?: boolean;
  readonly renderRailPreview?: () => ReactNode;
  readonly railActions?: ReactNode;
}

type StreamBinding = Exclude<Extract<AndroidWorkspacePane['tabs'][number]['content'], { kind: string }>, { kind: 'tui' }>;

function resolveStreamBaseAppName(stream: StreamBinding): string {
const owner = stream.ownerName?.trim();
if ((owner)) return owner;
const title = stream.title?.trim() ?? '';
const firstSegment = title.split(' · ')[0]?.trim();
return (firstSegment) ? (firstSegment) : (title || stream.targetRef);
}

function resolvePreviewAppLabel(
  stream: StreamBinding,
  siblingBaseCounts: ReadonlyMap<string, number>,
): string {
const base = resolveStreamBaseAppName(stream);
const title = stream.title?.trim() ?? '';
const separatorIdx = title.indexOf(' · ');
const suffix = separatorIdx >= 0 ? title.slice(separatorIdx + 3).trim() : '';
return ((siblingBaseCounts.get(base) ?? 0) > 1 && suffix && suffix !== base) ? (`${base} · ${suffix}`) : (base);
}

const STAGE_WINDOW_DIM_RULES = Object.freeze([
  { check: (w: number, h: number) => !Number.isFinite(w) || !Number.isFinite(h), message: '请输入有效的宽和高' },
  { check: (w: number, _h: number) => w < 240 || w > 2400, message: '宽度范围 240–2400 px' },
  { check: (_w: number, h: number) => h < 288 || h > 2880, message: '高度范围 288–2880 px' },
]);

function validateStageWindowDimensions(width: number, height: number): string | null {
  return STAGE_WINDOW_DIM_RULES.find((rule) => rule.check(width, height))?.message ?? null;
}

type SharedRemoteWindowSlotProps = Omit<
  Parameters<TerminalRemoteWindowSlot['render']>[0],
  | 'sessionTransportReady'
  | 'routeLatencyFacts'
  | 'onOpenResourceDrawer'
  | 'pendingStreamLaunchIntent'
  | 'onStreamPlaying'
  | 'onStreamLaunchIntentConsumed'
>;

export interface UseTerminalWorkspaceStageProjectionOptions {
  readonly workspace: AndroidWorkspaceState;
  readonly workspaceId?: string;
  readonly workspaceTabHidden?: boolean;
  readonly workspaceLayout?: AndroidWorkspaceState;
  readonly workspaceTabs?: Array<{ id: string; title: string; active: boolean }>;
  readonly workspaceAutoRestore?: boolean;
  readonly workspaceCandidate?: boolean;
  readonly workspaceCandidateGroupIds?: ReadonlySet<string>;
  readonly workspaceGroupRevisions?: Readonly<Record<string, string>>;
  readonly workspaceHosts?: Host[];
  readonly workspaceControls?: Session[];
  readonly visiblePaneEntries: readonly VisibleWorkspacePaneEntry[];
  readonly visiblePreviewPaneIds?: ReadonlySet<string>;
  readonly splitVisible: boolean;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly currentMaxSplitCount: number;
  readonly sessions: readonly Session[];
  readonly activeSessionId: string | null;
  readonly pendingStreamLaunchIntent: {
    nonce: number;
    sessionId: string;
    target: RemoteWindowStreamTargetManifest;
  } | null;
  readonly sharedRemoteWindowSlotProps: SharedRemoteWindowSlotProps;
  readonly renderRemoteWindow?: TerminalRemoteWindowSlot['render'];
  readonly onRequestRemoteWindowStreamStart: TerminalPageProps['onRequestRemoteWindowStreamStart'];
  readonly onRequestRemoteWindowScreenshot?: SharedRemoteWindowSlotProps['requestScreenshot'];
  readonly onPrepareStreamHost?: (host: Host) => string | void;
  readonly onWorkspaceLayoutChange?: (layout: AndroidWorkspaceState) => void;
  readonly onWorkspaceSelect?: (id: string) => void;
  readonly onWorkspaceAdd?: () => void;
  readonly onAddWorkspaceContent?: (paneId: string, layoutOverride?: AndroidWorkspaceState, options?: { multiSelect?: boolean; mode?: import('../hooks/useWorkspaceEditor').WorkspaceEditorMode }) => void;
  readonly onEditWorkspace?: () => void;
  readonly onRevealWorkspaceAddBar?: () => void;
  readonly onWorkspaceClose?: (id: string) => void;
  readonly onWorkspaceExit?: () => void;
  readonly onWorkspaceAutoRestore?: (enabled: boolean) => void;
  readonly onOpenSettings?: () => void;
  readonly onOpenMonitor?: () => void;
  readonly onWorkspacePrepared?: (group: string, control: WorkspaceControl) => void;
  readonly onWorkspaceReady?: (group: string) => void;
  readonly onWorkspaceFailure?: (error: string, conflict?: import('../hooks/useWorkspaceEditor').WorkspaceLayoutConflict) => void;
  readonly onWorkspaceStreamPlaying?: (
    workspaceId: string,
    paneId: string,
    tabId: string,
    targetId: string,
    title: string,
    appBundleId?: string,
    ownerName?: string,
  ) => void;
  readonly onStreamPlaying?: (sessionId: string, target: RemoteWindowStreamTargetManifest) => void;
  readonly onStreamLaunchIntentConsumed?: (nonce: number) => void;
  readonly onSwitchSession: (sessionId: string) => void;
  readonly onForceRelaySession?: (sessionId: string) => void;
  readonly onUseAutoSession?: (sessionId: string) => void;
  readonly onUseWebSocketSession?: (sessionId: string) => void;
  readonly splitPane: (paneId: string, direction: 'right' | 'down') => void;
  readonly setActivePane: (paneId: string) => void;
  readonly zoomedPaneId?: string | null;
  readonly setPaneZoomed?: (paneId: string, zoomed: boolean) => void;
  readonly handleRemoteWindowInputContextChange: (context: RemoteWindowInputContext | null) => void;
  readonly handleRemoteWindowOverlayOpenStateChange: (open: boolean) => void;
  readonly handleRemoteWindowBodySubscriptionSuppressedChange: (suppressed: boolean) => void;
  readonly reportStreamSurface: SharedRemoteWindowSlotProps['onPipSurfaceChange'];
  readonly floatingWindowActive?: boolean;
  readonly floatingPaneId?: string | null;
  readonly floatingInputActive?: boolean;
  readonly onFocusWorkspace?: () => void;
  readonly onToggleFloatingWindow?: () => void;
  readonly onDetachPaneToFloating?: (paneId: string) => void;
  readonly onUploadScreenshotToFileHub?: (file: File) => Promise<{ ok: boolean; message: string }>;
  readonly onOpenFileHubForPane?: (paneId: string) => void;
}

type StageMicroIconKind = 'camera' | 'float' | 'more';

const STAGE_MICRO_ICON_TABLE: Readonly<Record<StageMicroIconKind, {
  readonly fill: 'none' | 'currentColor';
  readonly paths?: readonly string[];
  readonly rect?: { readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly rx: number };
  readonly circles?: readonly { readonly cx: number; readonly cy: number; readonly r: number }[];
}>> = Object.freeze({
  camera: Object.freeze({
    fill: 'none',
    paths: Object.freeze(['M2.5 5.25h2l1.1-1.75h4.8l1.1 1.75h2A1.25 1.25 0 0 1 14.75 6.5v5.75A1.25 1.25 0 0 1 13.5 13.5h-11a1.25 1.25 0 0 1-1.25-1.25V6.5A1.25 1.25 0 0 1 2.5 5.25Z']),
    circles: Object.freeze([Object.freeze({ cx: 8, cy: 9.25, r: 2.25 })]),
  }),
  float: Object.freeze({
    fill: 'none',
    rect: Object.freeze({ x: 2, y: 3, width: 12, height: 10, rx: 2 }),
    paths: Object.freeze(['M8.5 7.5h3v3', 'M7.5 8.5l4-4']),
  }),
  more: Object.freeze({
    fill: 'currentColor',
    circles: Object.freeze([
      Object.freeze({ cx: 3.5, cy: 8, r: 1.25 }),
      Object.freeze({ cx: 8, cy: 8, r: 1.25 }),
      Object.freeze({ cx: 12.5, cy: 8, r: 1.25 }),
    ]),
  }),
});

function StageMicroIcon({ kind }: { readonly kind: StageMicroIconKind }) {
  const spec = STAGE_MICRO_ICON_TABLE[kind];
  const strokeProps = spec.fill === 'none'
    ? { stroke: 'currentColor', strokeWidth: 1.45, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
    : {};
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill={spec.fill} {...strokeProps} aria-hidden="true">
      {spec.rect && <rect {...spec.rect} />}
      {spec.paths?.map((d) => <path key={d} d={d} />)}
      {spec.circles?.map((c) => <circle key={`${c.cx}:${c.cy}`} {...c} />)}
    </svg>
  );
}

export function useTerminalWorkspaceStageProjection({
  workspace,
  workspaceId,
  workspaceTabHidden = false,
  workspaceLayout,
  workspaceTabs,
  workspaceAutoRestore,
  workspaceCandidate,
  workspaceCandidateGroupIds,
  workspaceGroupRevisions,
  workspaceHosts,
  workspaceControls,
  visiblePaneEntries,
  visiblePreviewPaneIds,
  splitVisible,
  viewportWidth,
  viewportHeight,
  currentMaxSplitCount: _currentMaxSplitCount,
  sessions,
  activeSessionId,
  pendingStreamLaunchIntent,
  sharedRemoteWindowSlotProps,
  renderRemoteWindow,
  onRequestRemoteWindowStreamStart,
  onRequestRemoteWindowScreenshot,
  onPrepareStreamHost,
  onWorkspaceLayoutChange,
  onWorkspaceSelect,
  onWorkspaceAdd,
  onAddWorkspaceContent,
  onEditWorkspace,
  onRevealWorkspaceAddBar,
  onWorkspaceClose,
  onWorkspaceExit,
  onWorkspaceAutoRestore,
  onOpenSettings,
  onOpenMonitor,
  onWorkspacePrepared,
  onWorkspaceReady,
  onWorkspaceFailure,
  onWorkspaceStreamPlaying,
  onStreamPlaying,
  onStreamLaunchIntentConsumed,
  onSwitchSession,
  onForceRelaySession,
  onUseAutoSession,
  onUseWebSocketSession,
  splitPane: _splitPane,
  setActivePane,
  zoomedPaneId = null,
  setPaneZoomed,
  handleRemoteWindowInputContextChange,
  handleRemoteWindowOverlayOpenStateChange,
  handleRemoteWindowBodySubscriptionSuppressedChange,
  reportStreamSurface,
  floatingWindowActive = false,
  floatingPaneId = null,
  floatingInputActive = false,
  onFocusWorkspace,
  onToggleFloatingWindow,
  onDetachPaneToFloating,
  onUploadScreenshotToFileHub,
  onOpenFileHubForPane,
}: UseTerminalWorkspaceStageProjectionOptions) {
  const floatingPaneUnsubscribersRef = useRef<Map<string, () => void>>(new Map());
  const floatingPaneSessionCtxRef = useRef<Map<string, FloatingLiveSurfaceSessionContext>>(new Map());
  const paneTargetManifestRef = useRef<Map<string, RemoteWindowStreamTargetManifest>>(new Map());
  useEffect(() => {
    const unsubs = floatingPaneUnsubscribersRef.current;
    return () => {
      unsubs.forEach((unsub) => unsub());
      unsubs.clear();
    };
  }, []);
  const [singleHosts, setSingleHosts] = useState<ReadonlySet<string>>(() => new Set());
  const [paneAspects, setPaneAspects] = useState<Record<string, number>>({});
  const paneAspectsRef = useRef(paneAspects);
  paneAspectsRef.current = paneAspects;
  const soloRailCanvasMap = useMemo(() => new Map<string, HTMLCanvasElement>(), [workspaceId]);
  const pendingJoinGroupByHostRef = useRef<Map<string, string>>(new Map());
  const [networkHudOpen, setNetworkHudOpen] = useState<boolean>(() => readSharedNetworkHudOpen());
  useEffect(() => remoteNetworkHudSignalChannel.subscribe(setNetworkHudOpen), []);
  const streamSettingsBridge = useWorkspaceStreamSettingsBridge();
  const composition = workspaceComposition(workspace, workspaceHosts);
  const canvases = useMemo(
    () => new Map(composition.groups.map((group) => [group.id, new Map<string, HTMLCanvasElement>()])),
    [workspaceId, composition.signature],
  );
  const adaptive = useMemo(() => resolveAdaptiveStagePresentation({
    viewportWidth,
    viewportHeight,
    panes: visiblePaneEntries.map((entry) => entry.pane),
    savedQuadLayout: workspace.quadLayout,
    quadFlip: workspace.quadFlip,
    savedSplitTree: workspace.splitTree,
  }), [viewportWidth, viewportHeight, visiblePaneEntries, workspace.quadLayout, workspace.quadFlip, workspace.splitTree]);
  const quad = adaptive.quadLayout;
  const hasQuadOrTiled = Boolean(quad || adaptive.tiledFromQuad);
  const [localQuadMainColumns, setLocalQuadMainColumns] = useState<QuadMainColumnCount | undefined>(undefined);
  const [localQuadMainPaneIds, setLocalQuadMainPaneIds] = useState<readonly string[]>([]);
  const [openPaneMenuId, setOpenPaneMenuId] = useState<string | null>(null);
  const [screenshotMenuAnchor, setScreenshotMenuAnchor] = useState<{
    readonly pane: AndroidWorkspacePane;
    readonly session: Session | null;
    readonly stream: StreamBinding | null;
    readonly triggerEl: HTMLElement;
    readonly top: number;
    readonly left: number;
    readonly width: number;
  } | null>(null);
  const screenshotMenuRef = useRef<HTMLDivElement | null>(null);
  const [paneRetryNonces, setPaneRetryNonces] = useState<Readonly<Record<string, number>>>({});
  const [resolutionScalePref, setResolutionScalePref] = useState<RemoteWindowResolutionScale>(() => readRemoteWindowResolutionScale());
  const [stageFontTier, setStageFontTier] = useState<RemoteWindowStageFontTierId>(() => readSelectedStageFontTier());
  const [stageFontTiers, setStageFontTiers] = useState<RemoteWindowStageFontTierConfig>(() => readStageFontTierConfig());
  const [customFontWidth, setCustomFontWidth] = useState<string>(() => String(readStageFontTierConfig()[readSelectedStageFontTier()].width));
  const [customFontHeight, setCustomFontHeight] = useState<string>(() => String(readStageFontTierConfig()[readSelectedStageFontTier()].height));
  const [customFontError, setCustomFontError] = useState<string | null>(null);
  const [screenshotToast, setScreenshotToast] = useState<{
    readonly id: number;
    readonly tone: 'success' | 'error';
    readonly message: string;
  } | null>(null);
  const showScreenshotToast = (tone: 'success' | 'error', message: string) => {
    setScreenshotToast({ id: Date.now() + Math.random(), tone, message });
  };
  const resolveControlSessionId = (stream: StreamBinding | null): string | null => {
    const host = stream ? resolveWorkspaceHostByConnectionRef(workspaceHosts ?? [], stream.connectionRef) : null;
    const byOwner = host
      ? workspaceControls?.find((item) => sessionSemanticOwnersMatch(host, item))?.id
      : undefined;
    const byRef = stream
      ? workspaceControls?.find((item) => item.id === stream.connectionRef)?.id
      : undefined;
    return byOwner ?? byRef ?? sharedRemoteWindowSlotProps.activeSessionId ?? null;
  };
  const dispatchPaneFontScale = (
    sessionId: string,
    tier: RemoteWindowStageFontTierId,
    nextTiers: RemoteWindowStageFontTierConfig,
  ) => {
    writeSelectedStageFontTier(tier);
    const saved = writeStageFontTierConfig(nextTiers);
    setStageFontTier(tier);
    setStageFontTiers(saved);
    setCustomFontWidth(String(saved[tier].width));
    setCustomFontHeight(String(saved[tier].height));
    setCustomFontError(null);
    sharedRemoteWindowSlotProps.sendStageControl?.(
      sessionId,
      'remote-window-stage-font-scale-request',
      {
        requestId: `android-pane-font-${Date.now()}`,
        tier,
        tiers: saved,
      },
    );
    showScreenshotToast('success', `已设置窗口分辨率 ${saved[tier].width}×${saved[tier].height}`);
  };
  useEffect(() => {
    const timer = screenshotToast ? window.setTimeout(() => setScreenshotToast(null), 2400) : null;
    return () => { timer !== null && window.clearTimeout(timer); };
  }, [screenshotToast]);
  useEffect(() => {
    if (!openPaneMenuId) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Element && target.closest('.workspace-pane-more-anchor')) return;
      setOpenPaneMenuId(null);
    };
    const onKeyDown = (event: KeyboardEvent) => { event.key === 'Escape' && setOpenPaneMenuId(null); };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openPaneMenuId]);
  useEffect(() => {
    if (!screenshotMenuAnchor) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && (screenshotMenuRef.current?.contains(target) || screenshotMenuAnchor.triggerEl.contains(target))) return;
      setScreenshotMenuAnchor(null);
    };
    const onScroll = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && screenshotMenuRef.current?.contains(target)) return;
      setScreenshotMenuAnchor(null);
    };
    const onResize = () => setScreenshotMenuAnchor(null);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setScreenshotMenuAnchor(null);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [screenshotMenuAnchor]);
  useEffect(() => {
    setScreenshotMenuAnchor(null);
  }, [workspace.activePaneId, workspaceTabHidden]);
  const desiredQuadMainColumns = workspace.quadMainColumns ?? localQuadMainColumns;
  const quadMainPaneIdsState = workspace.quadMainPaneIds ?? localQuadMainPaneIds;
  const atlasPolicyOverride: AtlasPolicyOverride = normalizeAtlasPolicyOverride(
    workspace.atlasPolicyOverride,
  );
  const persistQuadMainColumns = (cols: QuadMainColumnCount) => {
    setLocalQuadMainColumns(cols);
    onWorkspaceLayoutChange?.({ ...workspace, quadMainColumns: cols });
  };
  const visibleNonDetachedIds = useMemo(
    () => visiblePaneEntries
      .filter((entry) => !(floatingPaneId && entry.pane.id === floatingPaneId))
      .map((entry) => entry.pane.id),
    [visiblePaneEntries, floatingPaneId],
  );
  const quadSplitCapacity = useMemo(() => resolveQuadMainSplitCapacity({
    stageWidth: viewportWidth,
    stageHeight: viewportHeight,
    quadLayout: quad,
    visibleSlotCount: visibleNonDetachedIds.length,
  }), [viewportWidth, viewportHeight, quad, visibleNonDetachedIds.length]);
  const effectiveQuadMainColumns = resolveEffectiveQuadMainColumns(
    desiredQuadMainColumns,
    quadSplitCapacity,
    visibleNonDetachedIds.length,
  );
  const previousActivePaneIdRef = useRef<string | null>(workspace.activePaneId);
  const previousActivePaneId = previousActivePaneIdRef.current;
  useEffect(() => {
    previousActivePaneIdRef.current = workspace.activePaneId;
  }, [workspace.activePaneId]);
  const quadMainPaneIds = useMemo(() => (
    quad
      ? reconcileQuadMainPaneIds({
          currentIds: quadMainPaneIdsState,
          visibleSlotIds: visibleNonDetachedIds,
          activePaneId: workspace.activePaneId,
          previousActivePaneId,
          columnCount: effectiveQuadMainColumns,
        })
      : []
  ), [quad, quadMainPaneIdsState, visibleNonDetachedIds, workspace.activePaneId, previousActivePaneId, effectiveQuadMainColumns]);
  const quadMainPaneIdSet = useMemo(() => new Set(quadMainPaneIds), [quadMainPaneIds]);
  const handleSelectPreviewRailPane = (clickedPaneId: string) => {
    setScreenshotMenuAnchor(null);
    const selection = applyQuadRailSelection({
      mainPaneIds: quadMainPaneIds,
      activePaneId: workspace.activePaneId,
      clickedPaneId,
    });
    setLocalQuadMainPaneIds([...selection.nextMainPaneIds]);
    onWorkspaceLayoutChange
      ? onWorkspaceLayoutChange(reconcileWorkspaceSplitTree({
          ...workspace,
          activePaneId: selection.nextActivePaneId,
          quadMainPaneIds: [...selection.nextMainPaneIds],
        }))
      : setActivePane(selection.nextActivePaneId);
    const targetSession = visiblePaneEntries.find((entry) => entry.pane.id === selection.nextActivePaneId)?.session;
    targetSession && onSwitchSession(targetSession.id);
  };
  const handlePanelScreenshot = async (
    pane: AndroidWorkspacePane,
    session: Session | null,
    stream: StreamBinding | null,
    triggerEl?: HTMLElement | null,
  ) => {
    const paneKey = workspaceId ? `${workspaceId}::${pane.id}` : null;
    const paneElement = (
      (typeof document !== 'undefined'
        ? document.querySelector(`[data-workspace-pane="${pane.id}"], [data-pane-id="${pane.id}"]`)
        : null)
      ?? triggerEl?.closest('[data-pane-slot], [data-workspace-pane], [data-pane-id]')
      ?? null
    ) as HTMLElement | null;
    const hubHost = stream
      ? (resolveWorkspaceHostByConnectionRef(workspaceHosts ?? [], stream.connectionRef) ?? workspaceHosts?.[0] ?? null)
      : session
        ? (workspaceHosts?.find((host) => sessionSemanticOwnersMatch(host, session)) ?? workspaceHosts?.[0] ?? null)
        : (workspaceHosts?.[0] ?? null);
    const result = await capturePanelScreenshotToGlobalClipboard({
      panelKind: stream ? 'stream' : 'tui',
      paneKey,
      paneElement,
      hubHost,
      sourceDevice: 'Android',
      requestHostScreenshot: stream && onRequestRemoteWindowScreenshot && hubHost
        ? async () => {
            const ctrl = workspaceControls?.find((item) => item.state === 'connected' && sessionSemanticOwnersMatch(hubHost, item));
            const manifest = paneKey ? paneTargetManifestRef.current.get(paneKey) : undefined;
            return ctrl && manifest
              ? (await onRequestRemoteWindowScreenshot(ctrl.id, manifest, { persist: false })).dataUrl ?? null
              : null;
          }
        : undefined,
    });
    showScreenshotToast(result.ok ? 'success' : 'error', result.toastMessage);
  };
  const handlePanelScreenshotToHub = async (
    pane: AndroidWorkspacePane,
    session: Session | null,
    stream: StreamBinding | null,
    triggerEl?: HTMLElement | null,
  ) => {
    if (!onUploadScreenshotToFileHub) return;
    const paneKey = workspaceId ? `${workspaceId}::${pane.id}` : null;
    const paneElement = (
      (typeof document !== 'undefined'
        ? document.querySelector(`[data-workspace-pane="${pane.id}"], [data-pane-id="${pane.id}"]`)
        : null)
      ?? triggerEl?.closest('[data-pane-slot], [data-workspace-pane], [data-pane-id]')
      ?? null
    ) as HTMLElement | null;
    const hubHost = stream
      ? (resolveWorkspaceHostByConnectionRef(workspaceHosts ?? [], stream.connectionRef) ?? workspaceHosts?.[0] ?? null)
      : session
        ? (workspaceHosts?.find((host) => sessionSemanticOwnersMatch(host, session)) ?? workspaceHosts?.[0] ?? null)
        : (workspaceHosts?.[0] ?? null);
    const result = await capturePanelScreenshotToGlobalClipboard({
      panelKind: stream ? 'stream' : 'tui',
      paneKey,
      paneElement,
      hubHost,
      sourceDevice: 'Android',
      requestHostScreenshot: stream && onRequestRemoteWindowScreenshot && hubHost
        ? async () => {
            const ctrl = workspaceControls?.find((item) => item.state === 'connected' && sessionSemanticOwnersMatch(hubHost, item));
            const manifest = paneKey ? paneTargetManifestRef.current.get(paneKey) : undefined;
            return ctrl && manifest
              ? (await onRequestRemoteWindowScreenshot(ctrl.id, manifest, { persist: false })).dataUrl ?? null
              : null;
          }
        : undefined,
    });
    if (!result.ok || !result.imagePngBase64) {
      showScreenshotToast('error', result.toastMessage);
      return;
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const file = clipboardImageBase64ToFile(result.imagePngBase64, `zterm-shot-${stamp}.png`);
    const uploaded = await onUploadScreenshotToFileHub(file);
    showScreenshotToast(uploaded.ok ? 'success' : 'error', uploaded.message);
  };
  const hasPaneScreenshotMenu = Boolean(onUploadScreenshotToFileHub || onOpenFileHubForPane);
  const handleScreenshotTriggerClick = (
    pane: AndroidWorkspacePane,
    session: Session | null,
    stream: StreamBinding | null,
    triggerEl: HTMLElement,
  ) => {
    if (!hasPaneScreenshotMenu) {
      void handlePanelScreenshot(pane, session, stream, triggerEl);
      return;
    }
    if (screenshotMenuAnchor?.pane.id === pane.id) {
      setScreenshotMenuAnchor(null);
      return;
    }
    const rect = triggerEl.getBoundingClientRect();
    const vw = typeof window !== 'undefined' ? window.innerWidth : 390;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 844;
    const estW = 176;
    const left = Math.max(8, Math.min(vw - estW - 8, Math.round(rect.right - estW)));
    const top = Math.max(8, Math.min(vh - 42, Math.round(rect.bottom + 2)));
    setOpenPaneMenuId(null);
    setScreenshotMenuAnchor({ pane, session, stream, triggerEl, top, left, width: estW });
  };
  const handleTogglePaneResolution = () => {
    const next: RemoteWindowResolutionScale = resolutionScalePref === 'native' ? 'half' : 'native';
    setResolutionScalePref(next);
    writeRemoteWindowResolutionScale(next);
    showScreenshotToast('success', next === 'native' ? '已切换为原画分辨率' : '已切换为流畅（1/2）');
  };
  const handleRefreshPane = (paneId: string, session: Session | null) => {
    const retryKey = composition.groups.find((item) => item.members.some((member) => member.paneId === paneId))?.id ?? paneId;
    session
      ? (onSwitchSession(session.id), showScreenshotToast('success', '已刷新终端会话'))
      : (
          setPaneRetryNonces((prev) => ({ ...prev, [retryKey]: (prev[retryKey] ?? 0) + 1 })),
          showScreenshotToast('success', '正在重新连接窗口')
        );
  };

  const closePane = (paneId: string) => {
    const plan = decideTerminalPaneClose({
      workspace,
      paneId,
      activeSessionId,
      sessions,
    });
    onWorkspaceLayoutChange?.(plan.nextWorkspace);
        if ((plan.switchToTuiSessionId)) onSwitchSession(plan.switchToTuiSessionId);
  };

  const menuActionBtnStyle = {
    minHeight: 32,
    padding: '0 12px',
    borderRadius: 8,
    fontSize: 12,
    fontWeight: 600,
    border: '1px solid var(--zterm-panel-border)',
    background: 'var(--zterm-panel-surface)',
    color: 'var(--zterm-panel-text)',
    cursor: 'pointer',
  } as const;
  const menuDangerBtnStyle = {
    ...menuActionBtnStyle,
    color: '#fca5a5',
    borderColor: 'color-mix(in srgb, #ef4444 45%, var(--zterm-panel-border))',
    background: 'color-mix(in srgb, #ef4444 10%, var(--zterm-panel-surface))',
  } as const;
  const secondaryWorkspaceLayerSpec = resolveFourCornerLayerSpec('workspaceSecondaryActions');
  const workspaceSettingsItems = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, width: '100%' }}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--zterm-panel-muted)' }}>常用入口</span>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {onOpenMonitor ? (
            <button type="button" data-testid="workspace-menu-open-monitor" style={menuActionBtnStyle} onClick={onOpenMonitor}>
              系统监控
            </button>
          ) : null}
          <button type="button" style={menuActionBtnStyle} onClick={onOpenSettings}>
            设置和升级
          </button>
          {onWorkspaceExit && (
            <button type="button" style={menuActionBtnStyle} onClick={onWorkspaceExit}>
              返回首页
            </button>
          )}
        </div>
      </div>
      <details
        data-testid={secondaryWorkspaceLayerSpec.testId}
        open={secondaryWorkspaceLayerSpec.defaultOpen || undefined}
        style={{
          padding: '8px 10px',
          borderRadius: 8,
          border: '1px solid color-mix(in srgb, var(--zterm-panel-border) 60%, transparent)',
          background: 'color-mix(in srgb, var(--zterm-panel-text) 4%, transparent)',
        }}
      >
        <summary style={{ fontSize: 11, fontWeight: 600, color: 'var(--zterm-panel-muted)', cursor: 'pointer', listStylePosition: 'inside' }}>
          {secondaryWorkspaceLayerSpec.summaryLabel}
        </summary>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6, paddingTop: 8 }}>
          <button
            type="button"
            aria-pressed={Boolean(workspaceAutoRestore)}
            onClick={() => onWorkspaceAutoRestore?.(!workspaceAutoRestore)}
            style={{
              ...menuActionBtnStyle,
              ...(workspaceAutoRestore
                ? {
                    background: 'var(--zterm-settings-accent)',
                    color: 'var(--zterm-settings-accent-text)',
                    borderColor: 'transparent',
                  }
                : {}),
            }}
          >
            {`启动时恢复上次布局：${workspaceAutoRestore ? '已开启' : '已关闭'}`}
          </button>
          {splitVisible && (
            <button type="button" style={menuDangerBtnStyle} onClick={() => closePane(workspace.activePaneId)}>
              关闭当前面板
            </button>
          )}
          {workspaceId && onWorkspaceClose && (
            <button type="button" style={menuDangerBtnStyle} onClick={() => onWorkspaceClose(workspaceId)}>
              关闭当前标签
            </button>
          )}
        </div>
      </details>
    </div>
  );

  const tabs =
    workspaceTabs && onWorkspaceSelect && onWorkspaceAdd && workspaceId && onAddWorkspaceContent ? (
      <WorkspaceTabStrip
        tabs={workspaceTabs}
        onSelect={onWorkspaceSelect}
        onAdd={onWorkspaceAdd}
        onClose={onWorkspaceClose}
        onOpenMore={streamSettingsBridge.hasStreamToolbar ? streamSettingsBridge.onToggleMore : undefined}
        moreOpen={streamSettingsBridge.moreOpen}
        networkHudOpen={networkHudOpen}
        hasActiveConnection={Boolean(visiblePaneEntries.some((entry) => entry.session || entry.pane.tabs.some((t) => t.id === entry.pane.activeTabId && t.content)))}
        onToggleNetworkHud={() => writeSharedNetworkHudOpen(!networkHudOpen)}
        floatingWindowActive={floatingWindowActive}
        onToggleFloatingWindow={onToggleFloatingWindow}
        quadMainColumns={effectiveQuadMainColumns}
        quadMaxMainColumns={quadSplitCapacity.showSelector ? quadSplitCapacity.maxColumns : 1}
        onSelectQuadMainColumns={quadSplitCapacity.showSelector ? persistQuadMainColumns : undefined}
        actions={
          <>
            <button type="button" style={menuActionBtnStyle} onClick={onEditWorkspace}>
              分区布局
            </button>
            {workspaceSettingsItems}
          </>
        }
      />
    ) : null;

  const siblingBaseCounts = useMemo(() => {
    const counts = new Map<string, number>();
    __policyT1: for (const entry of visiblePaneEntries) {
      if ((entry.session)) { continue __policyT1; }
      const tab = resolvePanelActiveTab(entry.pane, { fallbackToFirst: false });
      const binding = tab?.content;
      if ((!binding || binding.kind === 'tui')) { continue __policyT1; }
      const base = resolveStreamBaseAppName(binding as Parameters<typeof resolveStreamBaseAppName>[0]);
      counts.set(base, (counts.get(base) ?? 0) + 1);
    }
    return counts;
  }, [visiblePaneEntries]);

  const stageEntries: VisibleWorkspacePaneEntry[] = !workspaceLayout
    ? [...visiblePaneEntries]
    : visiblePaneEntries.map((entry) => {
const { pane, session } = entry;
const focused = pane.id === workspace.activePaneId;
const onMainStage = focused || quadMainPaneIdSet.has(pane.id);
const tab = resolvePanelActiveTab(pane, { fallbackToFirst: false });
const binding = tab?.content;
const streamForMenu = binding && binding.kind !== 'tui' ? binding : null;
const streamHostKeyForMenu = streamForMenu ? resolveCanonicalMachineGroupKey(streamForMenu.connectionRef, workspaceHosts) : '';
const sameHostStreamCountForMenu = streamForMenu && !/^(?:app-window:0:display:|display:)/.test(streamForMenu.targetRef)
  ? workspace.panes.filter((p) => {
      const c = resolvePanelContent(p, { fallbackToFirst: false });
      return c && c.kind !== 'tui' && !/^(?:app-window:0:display:|display:)/.test(c.targetRef)
        && resolveCanonicalMachineGroupKey(c.connectionRef, workspaceHosts) === streamHostKeyForMenu;
    }).length
  : 0;
const canToggleSoloForMenu = Boolean(onWorkspaceLayoutChange && streamForMenu && sameHostStreamCountForMenu >= 2);
const isSoloStreamForMenu = streamForMenu?.streamIsolation === 'solo';
const controlSessionIdForMenu = streamForMenu ? resolveControlSessionId(streamForMenu) : null;
const menuOpen = openPaneMenuId === pane.id;
const select = () => onAddWorkspaceContent?.(pane.id);
const actions = (
          <div
            className="workspace-pane-actions"
            role="toolbar"
            aria-label={`面板 ${entry.paneIndex + 1} 布局`}
            onPointerDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              className="workspace-pane-screenshot-btn"
              data-testid={`pane-screenshot-${pane.id}`}
              aria-label={`截屏并复制面板 ${entry.paneIndex + 1}`}
              title="截屏拷贝到全局剪贴板"
              onClick={(event) => {
                handleScreenshotTriggerClick(pane, session, streamForMenu, event.currentTarget);
              }}
            >
              <StageMicroIcon kind="camera" />
            </button>
            {onDetachPaneToFloating && streamForMenu && (
              <button
                type="button"
                className="workspace-pane-float-btn"
                data-testid={`pane-detach-floating-${pane.id}`}
                aria-label={`将面板 ${entry.paneIndex + 1} 独立为浮窗`}
                title="独立为浮窗 / 悬浮球"
                onClick={() => onDetachPaneToFloating(pane.id)}
              >
                <StageMicroIcon kind="float" />
              </button>
            )}
            <div className="workspace-pane-more-anchor">
              <button
                type="button"
                className="workspace-pane-more-btn"
                data-testid={`pane-more-${pane.id}`}
                aria-label={`面板 ${entry.paneIndex + 1} 更多操作`}
                aria-expanded={menuOpen}
                title="更多操作"
                onClick={() => {
                  const nextOpen = openPaneMenuId === pane.id ? null : pane.id;
                  const latestTier = readSelectedStageFontTier();
                  const latestTiers = readStageFontTierConfig();
                  nextOpen && setStageFontTier(latestTier);
                  nextOpen && setStageFontTiers(latestTiers);
                  nextOpen && setCustomFontWidth(String(latestTiers[latestTier].width));
                  nextOpen && setCustomFontHeight(String(latestTiers[latestTier].height));
                  nextOpen && setCustomFontError(null);
                  setOpenPaneMenuId(nextOpen);
                }}
              >
                <StageMicroIcon kind="more" />
              </button>
              {menuOpen && (
                <div
                  className="workspace-pane-more-menu"
                  role="menu"
                  data-testid={`pane-more-menu-${pane.id}`}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => event.stopPropagation()}
                >
                  {streamForMenu && sharedRemoteWindowSlotProps.sendStageControl && controlSessionIdForMenu && (
                    <div
                      className="workspace-pane-more-font-section"
                      data-testid={`pane-more-font-section-${pane.id}`}
                    >
                      <div className="workspace-pane-more-font-header">
                        <span>字体大小 / 窗口像素</span>
                        <button
                          type="button"
                          className="workspace-pane-more-font-relayout"
                          data-testid={`pane-more-stage-relayout-${pane.id}`}
                          onClick={() => {
                            setOpenPaneMenuId(null);
                            sharedRemoteWindowSlotProps.sendStageControl?.(
                              controlSessionIdForMenu,
                              'remote-window-stage-relayout-request',
                              { requestId: `android-pane-relayout-${Date.now()}` },
                            );
                          }}
                        >
                          重排
                        </button>
                      </div>
                      <div className="workspace-pane-more-font-tiers">
                        {REMOTE_WINDOW_STAGE_FONT_TIERS.map((meta) => (
                          <button
                            key={meta.id}
                            type="button"
                            className="workspace-pane-more-font-tier-btn"
                            data-testid={`pane-more-font-tier-${pane.id}-${meta.id}`}
                            data-active={stageFontTier === meta.id ? 'true' : undefined}
                            aria-pressed={stageFontTier === meta.id}
                            onClick={() => {
                              dispatchPaneFontScale(controlSessionIdForMenu, meta.id, stageFontTiers);
                            }}
                          >
                            {meta.id === 'small' ? '小' : meta.id === 'medium' ? '中' : '大'} {meta.ratioLabel}
                          </button>
                        ))}
                      </div>
                      <div className="workspace-pane-more-font-custom">
                        <input
                          type="number"
                          min={240}
                          max={2400}
                          aria-label="窗口自定义宽度"
                          className="workspace-pane-more-font-input"
                          data-testid={`pane-more-font-width-${pane.id}`}
                          value={customFontWidth}
                          onPointerDown={(event) => event.stopPropagation()}
                          onClick={(event) => event.stopPropagation()}
                          onChange={(event) => {
                            setCustomFontWidth(event.currentTarget.value);
                            setCustomFontError(null);
                          }}
                        />
                        <span>×</span>
                        <input
                          type="number"
                          min={288}
                          max={2880}
                          aria-label="窗口自定义高度"
                          className="workspace-pane-more-font-input"
                          data-testid={`pane-more-font-height-${pane.id}`}
                          value={customFontHeight}
                          onPointerDown={(event) => event.stopPropagation()}
                          onClick={(event) => event.stopPropagation()}
                          onChange={(event) => {
                            setCustomFontHeight(event.currentTarget.value);
                            setCustomFontError(null);
                          }}
                        />
                        <button
                          type="button"
                          className="workspace-pane-more-font-apply"
                          data-testid={`pane-more-font-apply-${pane.id}`}
                          onClick={() => {
                            const w = Math.round(Number(customFontWidth));
                            const h = Math.round(Number(customFontHeight));
                            const err = validateStageWindowDimensions(w, h);
                            setCustomFontError(err);
                            !err && dispatchPaneFontScale(
                              controlSessionIdForMenu,
                              stageFontTier,
                              { ...stageFontTiers, [stageFontTier]: { width: w, height: h } },
                            );
                            !err && setOpenPaneMenuId(null);
                          }}
                        >
                          应用
                        </button>
                      </div>
                      {customFontError ? (
                        <div className="workspace-pane-more-font-error" role="alert">
                          {customFontError}
                        </div>
                      ) : (
                        <div className="workspace-pane-more-font-hint">
                          像素越小字体越大
                        </div>
                      )}
                    </div>
                  )}
                  {streamForMenu && (
                    <button
                      type="button"
                      role="menuitem"
                      data-testid={`pane-more-resolution-${pane.id}`}
                      onClick={() => {
                        setOpenPaneMenuId(null);
                        handleTogglePaneResolution();
                      }}
                    >
                      {resolutionScalePref === 'native' ? '画质：原画（切换流畅）' : '画质：流畅（切换原画）'}
                    </button>
                  )}
                  {canToggleSoloForMenu && onWorkspaceLayoutChange && (
                    <button
                      type="button"
                      role="menuitem"
                      data-testid={`pane-more-solo-${pane.id}`}
                      onClick={() => {
                        setOpenPaneMenuId(null);
                        onWorkspaceLayoutChange(toggleSlotMergeIsolation(workspace, pane.id, isSoloStreamForMenu));
                      }}
                    >
                      {isSoloStreamForMenu ? '改为合并同流' : '改为独立流'}
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    data-testid={`pane-more-refresh-${pane.id}`}
                    onClick={() => {
                      setOpenPaneMenuId(null);
                      handleRefreshPane(pane.id, session);
                    }}
                  >
                    刷新重连
                  </button>
                  {onAddWorkspaceContent && (
                    <button
                      type="button"
                      role="menuitem"
                      data-testid={`pane-more-replace-${pane.id}`}
                      onClick={() => {
                        setOpenPaneMenuId(null);
                        select();
                      }}
                    >
                      替换内容
                    </button>
                  )}
                  {splitVisible && (
                    <button
                      type="button"
                      role="menuitem"
                      data-danger="true"
                      data-testid={`pane-more-close-${pane.id}`}
                      onClick={() => {
                        setOpenPaneMenuId(null);
                        closePane(pane.id);
                      }}
                    >
                      关闭面板
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        );
const isPreviewTile = Boolean(quad && !onMainStage);
if ((session)) {
const label = session.customName || session.sessionName || session.connectionName || '终端';
const promote = hasQuadOrTiled && !focused ? (
  <button
    type="button"
    className="workspace-promote"
    aria-label={`切换到${label}`}
    onPointerDown={(event) => event.stopPropagation()}
    onClick={(event) => {
      event.stopPropagation();
      quad ? handleSelectPreviewRailPane(pane.id) : (setActivePane(pane.id), onSwitchSession(session.id));
    }}
  >
    <span className="workspace-promote-label">{label}</span>
  </button>
) : null;
const tuiRailActions = (
  <div
    className="workspace-pane-actions workspace-pane-actions-rail"
    role="toolbar"
    aria-label={`侧栏面板 ${entry.paneIndex + 1}`}
    onPointerDown={(event) => {
      event.preventDefault();
      event.stopPropagation();
    }}
    onClick={(event) => event.stopPropagation()}
  >
    <button
      type="button"
      className="workspace-pane-screenshot-btn"
      data-testid={`pane-rail-screenshot-${pane.id}`}
      aria-label={`截屏${label}`}
      title="截屏拷贝"
      onClick={(event) => {
        handleScreenshotTriggerClick(pane, session, null, event.currentTarget);
      }}
    >
      <StageMicroIcon kind="camera" />
    </button>
    {splitVisible && (
      <button
        type="button"
        className="workspace-pane-close-btn"
        data-testid={`pane-rail-close-${pane.id}`}
        aria-label={`关闭面板 ${entry.paneIndex + 1}`}
        onClick={() => closePane(pane.id)}
      >
        ×
      </button>
    )}
  </div>
);
const tuiHeader = isPreviewTile ? (
  <div
    className="workspace-pane-header workspace-pane-header-rail"
    data-testid={`pane-rail-header-${pane.id}`}
    onPointerDown={(event) => event.stopPropagation()}
    onClick={(event) => event.stopPropagation()}
  >
    <span className="workspace-pane-title" title={label}>{label}</span>
    {tuiRailActions}
  </div>
) : (
  <div
    className="workspace-pane-header"
    data-testid={`pane-header-${pane.id}`}
    onPointerDown={(event) => event.stopPropagation()}
    onClick={(event) => event.stopPropagation()}
  >
    <span className="workspace-pane-title" title={label}>{label}</span>
    {actions}
  </div>
);
return {
  ...entry,
  title: label,
  sourceAspect: 1.33,
  detachedToFloating: Boolean(floatingPaneId && pane.id === floatingPaneId),
  railActions: tuiRailActions,
  actions: promote ? <>{tuiHeader}{promote}</> : tuiHeader,
};
}
const stream = binding && binding.kind !== 'tui' ? binding : null;
const appLabel = stream ? resolvePreviewAppLabel(stream, siblingBaseCounts) : '空位';
const streamHostKey = stream ? resolveCanonicalMachineGroupKey(stream.connectionRef, workspaceHosts) : '';
const group = composition.groups.find((item) =>
          item.members.some((member) => member.paneId === pane.id),
        );
const previews = group && canvases.get(group.id);
const grouped = group && group.members.length > 1 && group.primary === pane.id;
const preview = group && group.primary !== pane.id;
const overflowStandby = Boolean(hasQuadOrTiled && stream && !group);
const single = stream && singleHosts.has(streamHostKey);
const slot = `${workspaceId}/${group?.id ?? pane.id}`;
const mountKey = preview ? `preview-${pane.id}` : (group?.id ?? pane.id);
const sameHostStreamCount = stream && !/^(?:app-window:0:display:|display:)/.test(stream.targetRef)
          ? workspace.panes.filter((p) => {
              const c = p.tabs.find((t) => t.id === p.activeTabId)?.content;
              return c && c.kind !== 'tui' && !/^(?:app-window:0:display:|display:)/.test(c.targetRef)
                && resolveCanonicalMachineGroupKey(c.connectionRef, workspaceHosts) === streamHostKey;
            }).length
          : 0;
const canToggleSolo = Boolean(onWorkspaceLayoutChange && stream && sameHostStreamCount >= 2);
const isSoloStream = stream?.streamIsolation === 'solo';
const railCloseAction = (
          <div
            className="workspace-pane-actions workspace-pane-actions-rail"
            role="toolbar"
            aria-label={`侧栏面板 ${entry.paneIndex + 1}`}
            onPointerDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onClick={(event) => event.stopPropagation()}
          >
            <button
              type="button"
              className="workspace-pane-screenshot-btn"
              data-testid={`pane-rail-screenshot-${pane.id}`}
              aria-label={`截屏${appLabel}`}
              title="截屏拷贝"
              onClick={(event) => {
                handleScreenshotTriggerClick(pane, null, stream, event.currentTarget);
              }}
            >
              <StageMicroIcon kind="camera" />
            </button>
            {splitVisible && (
              <button
                type="button"
                className="workspace-pane-close-btn"
                data-testid={`pane-rail-close-${pane.id}`}
                aria-label={`关闭面板 ${entry.paneIndex + 1}`}
                onClick={() => closePane(pane.id)}
              >
                ×
              </button>
            )}
          </div>
        );
const renderActiveStreamRailPreview = stream && !single && (focused || (preview && onMainStage))
          ? () => (
              <canvas
                key={JSON.stringify(['active-rail', streamHostKey, stream.targetRef])}
                data-preview-canvas="true"
                style={{ width: '100%', height: '100%', display: 'block' }}
                ref={(canvas) => {
                  const targetMap = group && previews ? previews : soloRailCanvasMap;
                  const key = preview && onMainStage ? `rail:${stream.targetRef}` : stream.targetRef;
                                    if ((canvas)) targetMap.set(key, canvas);
                  else targetMap.delete(key);
                }}
              />
            )
          : undefined;
const paneHeader = isPreviewTile ? (
          <div
            className="workspace-pane-header workspace-pane-header-rail"
            data-testid={`pane-rail-header-${pane.id}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
          >
            <span className="workspace-pane-title" title={appLabel}>{appLabel}</span>
            {railCloseAction}
          </div>
        ) : (
          <div
            className="workspace-pane-header"
            data-testid={`pane-header-${pane.id}`}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
          >
            <span className="workspace-pane-title" title={appLabel}>{appLabel}</span>
            {actions}
          </div>
        );
const measuredAspect = stream ? paneAspects[stream.targetRef] : undefined;
return {
          ...entry,
          title: appLabel,
          sourceAspect: measuredAspect ?? (stream?.kind === 'host-browser' ? 1.25 : 0.78),
          detachedToFloating: Boolean(floatingPaneId && pane.id === floatingPaneId),
          renderRailPreview: renderActiveStreamRailPreview,
          railActions: railCloseAction,
          actions: paneHeader,
          mountKey,
          content: (
            <div
              className="workspace-pane"
              data-workspace-pane={pane.id}
              data-active={focused || undefined}
              data-testid={focused ? 'workspace-stream-pane' : undefined}
              data-preview={(quad && !onMainStage) || undefined}
              ref={workspaceId && stream ? (node) => {
                const paneKey = `${workspaceId}::${pane.id}`;
                const unsubs = floatingPaneUnsubscribersRef.current;
                const existing = unsubs.get(paneKey);
                                if ((existing)) {
                  existing();
                  unsubs.delete(paneKey);
                }
                                if ((node)) {
                  const resolvedStreamHost = resolveWorkspaceHostByConnectionRef(workspaceHosts ?? [], stream.connectionRef);
                  const canonicalStreamHostKey = resolvedStreamHost?.daemonHostId || stream.connectionRef;
                  const unsub = bindPaneAliasToDecodedSource(
                    paneKey,
                    buildMediaSourceKey(canonicalStreamHostKey, stream.targetRef),
                    {
                      getDrawable: () => {
                        const previewCanvas = preview && stream ? (previews?.get(stream.targetRef) ?? null) : null;
                        const focusCanvas = node.querySelector('[data-testid="remote-window-focus-display-canvas"]');
                        const validFocusCanvas = focusCanvas instanceof HTMLCanvasElement
                          && focusCanvas.width > 0
                          && focusCanvas.height > 0
                          && focusCanvas.style.opacity !== '0'
                          ? focusCanvas
                          : null;
                        const videoEl = node.querySelector('[data-testid="remote-window-video"]');
                        const validVideo = videoEl instanceof HTMLVideoElement
                          && videoEl.readyState >= 2
                          && videoEl.videoWidth > 0
                          && videoEl.videoHeight > 0
                          ? videoEl
                          : null;
                        const railFallback = soloRailCanvasMap.get(stream.targetRef) ?? null;
                        return preview
                          ? previewCanvas
                          : grouped
                            ? (validFocusCanvas ?? previewCanvas)
                            : (validVideo ?? validFocusCanvas ?? railFallback);
                      },
                      getSourceAspect: () => {
                        const previewCanvas = (preview || grouped) && stream ? (previews?.get(stream.targetRef) ?? null) : null;
                        const focusCanvas = node.querySelector('[data-testid="remote-window-focus-display-canvas"]');
                        const validFocusCanvas = focusCanvas instanceof HTMLCanvasElement
                          && focusCanvas.width > 0
                          && focusCanvas.height > 0
                          ? focusCanvas
                          : null;
                        const videoEl = node.querySelector('[data-testid="remote-window-video"]');
                        const validVideo = videoEl instanceof HTMLVideoElement
                          && videoEl.readyState >= 2
                          && videoEl.videoWidth > 0
                          && videoEl.videoHeight > 0
                          ? videoEl
                          : null;
                        const railFallback = soloRailCanvasMap.get(stream.targetRef) ?? null;
                        const knownAspect = paneAspectsRef.current[stream.targetRef];
                        const previewAspect = Number(previewCanvas?.dataset?.paneSourceAspect);
                        const focusAspect = Number(validFocusCanvas?.dataset?.paneSourceAspect);
                        const railAspect = Number(railFallback?.dataset?.paneSourceAspect);
                        const raw = (preview || grouped)
                          ? (Number.isFinite(previewAspect) && previewAspect > 0
                              ? previewAspect
                              : Number.isFinite(focusAspect) && focusAspect > 0
                                ? focusAspect
                                : knownAspect)
                          : (validVideo
                              ? validVideo.videoWidth / validVideo.videoHeight
                              : (typeof knownAspect === 'number' && Number.isFinite(knownAspect) && knownAspect > 0
                                  ? knownAspect
                                  : railAspect));
                        return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : null;
                      },
                      getSessionContext: () => floatingPaneSessionCtxRef.current.get(paneKey) ?? null,
                    },
                  );
                  unsubs.set(paneKey, unsub);
                }
              } : undefined}
              onPointerDown={(event) => {
                                if (((quad && !onMainStage) || (event.target instanceof Element && event.target.closest('button')))) event.stopPropagation();
              }}
              onPointerDownCapture={(event) => {
                                onFocusWorkspace?.();
                                if ((!focused && (!quad || onMainStage) && !(event.target instanceof Element && event.target.closest('button'))))
                                  (quad ? handleSelectPreviewRailPane(pane.id) : setActivePane(pane.id));
              }}
            >
              {composition.error ? (
                <span role="alert">{composition.error}</span>
              ) : preview && stream ? (
                <button
                  type="button"
                  className="workspace-preview"
                  data-single-window={single || undefined}
                  data-main-stage-secondary={onMainStage || undefined}
                  onClick={() => (quad ? handleSelectPreviewRailPane(pane.id) : setActivePane(pane.id))}
                  aria-label={`切换到${stream.title || stream.targetRef}`}
                >
                  {single ? (
                    <small>更新主机可实时预览</small>
                  ) : (
                    <DecodedStreamPreviewCanvas
                      key={JSON.stringify([streamHostKey, stream.targetRef])}
                      sourceKey={buildMediaSourceKey(
                        resolveWorkspaceHostByConnectionRef(workspaceHosts ?? [], stream.connectionRef)?.daemonHostId || stream.connectionRef,
                        stream.targetRef,
                      )}
                      minIntervalMs={120}
                      preferGpu
                      mainStagePreview={onMainStage}
                      fallbackCanvasRef={(canvas) => {
                        if (!previews) return;
                        if (canvas) previews.set(stream.targetRef, canvas);
                        else previews.delete(stream.targetRef);
                      }}
                    />
                  )}
                  {!isPreviewTile ? <span>{appLabel}</span> : null}
                </button>
              ) : overflowStandby && stream ? (
                <button
                  type="button"
                  className="workspace-preview"
                  data-overflow-standby="true"
                  onClick={() => (quad ? handleSelectPreviewRailPane(pane.id) : setActivePane(pane.id))}
                  aria-label={`切换到${appLabel}`}
                >
                  <span className="workspace-preview-label">{appLabel}</span>
                  <small>点击切换</small>
                </button>
              ) : stream && workspaceCandidate && workspaceCandidateGroupIds && group && !workspaceCandidateGroupIds.has(group.id) ? (
                <div data-candidate-reused={group.id} />
              ) : stream ? (
                <WorkspaceStreamPane
                  key={JSON.stringify([
                    slot,
                    grouped
                      ? [...group.members]
                          .sort((left, right) => left.paneId.localeCompare(right.paneId))
                          .map((item) => workspace.panes.find((p) => p.id === item.paneId)?.activeTabId)
                      : pane.activeTabId,
                    workspaceGroupRevisions?.[group?.id ?? pane.id] ?? '',
                    paneRetryNonces[group?.id ?? pane.id] ?? 0,
                  ])}
                  onSingleWindowMode={
                    grouped
                      ? (active) =>
                          setSingleHosts((previous) => {
if ((previous.has(streamHostKey) === active)) return previous;
const next = new Set(previous);
if ((active)) next.add(streamHostKey);
else next.delete(streamHostKey);
return next;
})
                      : undefined
                  }
                  atlasKinds={grouped ? group.members.map((item) => item.kind) : undefined}
                  workspaceCandidate={workspaceCandidate}
                  onWorkspacePrepared={
                    group && onWorkspacePrepared
                      ? (control) => onWorkspacePrepared(group.id, control)
                      : undefined
                  }
                  onWorkspaceReady={
                    group && onWorkspaceReady ? () => onWorkspaceReady(group.id) : undefined
                  }
                  onWorkspaceFailure={onWorkspaceFailure}
                  onAcceptSupportedGroup={
                    !workspaceCandidate && onWorkspaceLayoutChange
                      ? (acceptedGroup, catalogTargets) => {
                                                    if ((!acceptedGroup.suggested && acceptedGroup.groupId)) pendingJoinGroupByHostRef.current.set(streamHostKey, acceptedGroup.groupId);
                          else pendingJoinGroupByHostRef.current.delete(streamHostKey);
                          onWorkspaceLayoutChange(
                            replaceHostGroupInWorkspaceLayout(
                              workspace,
                              stream.connectionRef,
                              workspaceHosts,
                              acceptedGroup.members,
                              catalogTargets,
                            ),
                          );
                        }
                      : undefined
                  }
                  onSharedGroupMembersChanged={
                    !workspaceCandidate && onWorkspaceLayoutChange
                      ? (members, targets) => {
                          onWorkspaceLayoutChange(
                            syncHostGroupRemovalInWorkspaceLayout(
                              workspace,
                              stream.connectionRef,
                              workspaceHosts,
                              members,
                              targets,
                            ),
                          );
                        }
                      : undefined
                  }
                  consumePendingJoinGroupId={() => {
                    const value = pendingJoinGroupByHostRef.current.get(streamHostKey);
                                        if ((value)) pendingJoinGroupByHostRef.current.delete(streamHostKey);
                    return value;
                  }}
                  atlasTargets={grouped ? group.members.map((item) => item.targetRef) : undefined}
                  atlasBindings={
                    grouped
                      ? group.members.map((item) => {
                          const member = workspace.panes.find((p) => p.id === item.paneId);
                          const saved = member?.tabs.find((t) => t.id === member.activeTabId)?.content;
                          return saved && saved.kind !== 'tui' ? saved : {};
                        })
                      : undefined
                  }
                  atlasSlots={grouped ? group.members.map((item) => item.slot) : undefined}
                  atlasFocus={grouped ? stream.targetRef : undefined}
                  atlasPrimaryRefs={grouped ? buildAtlasStreamPrimaryTargetIds(group.members, quadMainPaneIds, stream.targetRef) : undefined}
                  slot={slot}
                  content={stream}
                  detachedToFloating={Boolean(floatingPaneId && pane.id === floatingPaneId)}
                  workspaceControls={workspaceControls}
                  workspaceHosts={workspaceHosts}
                  onPrepareStreamHost={onPrepareStreamHost}
                  renderRemoteWindow={renderRemoteWindow}
                  onRequestRemoteWindowStreamStart={
                    onRequestRemoteWindowStreamStart
                      ? (sessionId, target, streamId, options) => onRequestRemoteWindowStreamStart(
                          sessionId,
                          target,
                          streamId,
                          {
                            ...options,
                            primaryTargetIds: options.primaryTargetIds?.length
                              ? options.primaryTargetIds
                              : buildAtlasStreamPrimaryTargetIds(group?.members, quadMainPaneIds, stream.targetRef),
                            atlasPolicyOverride: options.atlasPolicyOverride ?? atlasPolicyOverride,
                          },
                        )
                      : undefined
                  }
                  onStreamLaunchIntentConsumed={onStreamLaunchIntentConsumed}
                  select={select}
                  overlay={{
                    ...sharedRemoteWindowSlotProps,
                    atlasPolicyOverride,
                    onChangeHostOrTarget: onAddWorkspaceContent ? select : undefined,
                    workspaceMenuActions: workspaceSettingsItems,
                    networkRouteControls: (() => {
const host = resolveWorkspaceHostByConnectionRef(workspaceHosts ?? [], stream.connectionRef);
const ctrl = (host && workspaceControls?.find((item) => sessionSemanticOwnersMatch(host, item)))
                        || workspaceControls?.find((item) => item.id === stream.connectionRef)
                        || undefined;
const streamIsolation = canToggleSolo && onWorkspaceLayoutChange
                        ? {
                            isSolo: isSoloStream,
                            onToggle: () => onWorkspaceLayoutChange(toggleSlotMergeIsolation(workspace, pane.id, isSoloStream)),
                          }
                        : undefined;
return (!ctrl) ? ((!streamIsolation) ? (sharedRemoteWindowSlotProps.networkRouteControls) : ({
                          ...sharedRemoteWindowSlotProps.networkRouteControls,
                          streamIsolation,
                        })) : ({
                        resolvedPath: ctrl.resolvedPath,
                        onUseAuto: onUseAutoSession ? () => onUseAutoSession(ctrl.id) : undefined,
                        onForceRelay: onForceRelaySession ? () => onForceRelaySession(ctrl.id) : undefined,
                        onUseWebSocket: onUseWebSocketSession ? () => onUseWebSocketSession(ctrl.id) : undefined,
                        ...(streamIsolation ? { streamIsolation } : {}),
                      });
})(),
                    workspaceFocused: !workspaceTabHidden && focused,
                    floatingInputOwner: Boolean(floatingInputActive && floatingPaneId && (pane.id === floatingPaneId || (grouped && group?.members.some((m) => m.paneId === floatingPaneId)))),
                    floatingInputTargetRef: grouped && group && floatingPaneId && pane.id !== floatingPaneId ? group.members.find((m) => m.paneId === floatingPaneId)?.targetRef : undefined,
                    workspacePreviewVisible: !workspaceTabHidden && (focused || onMainStage || !quad || pane.id === floatingPaneId || (visiblePreviewPaneIds ? visiblePreviewPaneIds.has(pane.id) : true)),
                    workspaceSplit: splitVisible,
                    workspaceQuad: Boolean(quad && splitVisible),
                    workspacePreviewTile: isPreviewTile,
                    workspaceCompactDock: effectiveQuadMainColumns > 1,
                    workspacePaneZoomed: Boolean(zoomedPaneId && zoomedPaneId === pane.id),
                    onSetWorkspacePaneZoomed: splitVisible && focused && setPaneZoomed
                      ? (zoomed: boolean) => setPaneZoomed(pane.id, zoomed)
                      : undefined,
                    onRevealWorkspaceAddBar: focused && !workspaceCandidate ? onRevealWorkspaceAddBar : undefined,
                    workspaceAtlasPreviews: grouped ? previews : undefined,
                    soloRailPreviewCanvasMap: !grouped && focused ? soloRailCanvasMap : undefined,
                    soloRailPreviewTargetRef: !grouped && focused ? stream.targetRef : undefined,
                    workspaceAtlasSelect: grouped
                      ? (id: string) => {
                          const member = group.members.find((item) => item.targetRef === id);
                          if ((member)) (quad ? handleSelectPreviewRailPane(member.paneId) : setActivePane(member.paneId));
                        }
                      : undefined,
                    pendingStreamLaunchIntent: focused ? pendingStreamLaunchIntent : null,
                    onStreamPlaying: (sessionId, target) => {
                      workspaceId && paneTargetManifestRef.current.set(`${workspaceId}::${pane.id}`, target);
                      const app = formatRemoteWindowAppName(target);
                      const title = target.videoTarget.title?.trim();
                      const rawW = (typeof target.sourcePixelWidth === 'number' && target.sourcePixelWidth > 0)
                        ? target.sourcePixelWidth
                        : target.videoTarget.windowBoundsTopLeftPx?.width ?? 0;
                      const rawH = (typeof target.sourcePixelHeight === 'number' && target.sourcePixelHeight > 0)
                        ? target.sourcePixelHeight
                        : target.videoTarget.windowBoundsTopLeftPx?.height ?? 0;
                                            if ((rawW > 0 && rawH > 0)) {
                                                const nextAspect = rawW / rawH;
                                                setPaneAspects((prev) => {
                        const existing = prev[stream.targetRef];
                        return (existing !== undefined && Math.abs(existing - nextAspect) <= 0.03) ? (prev) : ({ ...prev, [stream.targetRef]: nextAspect });
                        });
                      }
                                            if ((workspaceId && (!grouped || stream.targetRef === target.streamTargetId))) onWorkspaceStreamPlaying?.(
                          workspaceId,
                          pane.id,
                          tab!.id,
                          target.streamTargetId,
                          title && title !== app ? `${app} · ${title}` : app,
                          target.videoTarget.appBundleId,
                          target.videoTarget.ownerName,
                        );
                      onStreamPlaying?.(sessionId, target);
                    },
                    onExplicitClose: onWorkspaceExit,
                    onInputContextChange: (context) => {
                      const paneKey = workspaceId ? `${workspaceId}::${pane.id}` : '';
                                            if ((paneKey && context)) floatingPaneSessionCtxRef.current.set(paneKey, {
                          sessionId: context.sessionId,
                          streamId: context.streamId,
                          targetId: context.targetId,
                          pasteShortcut: context.pasteShortcut,
                        });
                                            if ((focused)) handleRemoteWindowInputContextChange(context);
                    },
                    onStreamSessionContextChange: (context) => {
                      const paneKey = workspaceId ? `${workspaceId}::${pane.id}` : '';
                                            if ((!paneKey)) return undefined;
                      if ((!context)) {
                      floatingPaneSessionCtxRef.current.delete(paneKey);
                                            if ((grouped && group)) for (const member of group.members) floatingPaneSessionCtxRef.current.delete(`${workspaceId}::${member.paneId}`);
                      return undefined;
                      }
                                            floatingPaneSessionCtxRef.current.set(paneKey, context);
                                            if ((grouped && group)) for (const member of group.members) floatingPaneSessionCtxRef.current.set(`${workspaceId}::${member.paneId}`, {
                            sessionId: context.sessionId,
                            streamId: context.streamId,
                            targetId: member.targetRef,
                            pasteShortcut: context.pasteShortcut,
                          });
                      return undefined;
                    },
                    onPipSurfaceChange: focused ? reportStreamSurface : undefined,
                    onOpenStateChange: focused ? handleRemoteWindowOverlayOpenStateChange : undefined,
                    onBodySubscriptionSuppressedChange: focused
                      ? handleRemoteWindowBodySubscriptionSuppressedChange
                      : undefined,
                  }}
                />
              ) : (
                <div className="workspace-empty">
                  {quad && !focused ? (
                    <button
                      type="button"
                      className="workspace-primary"
                      onClick={select}
                      aria-label="添加内容"
                    >
                      ＋
                    </button>
                  ) : (
                    <div
                      data-testid="workspace-empty-card"
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: 10,
                        maxWidth: 300,
                        padding: '20px 18px',
                        borderRadius: 10,
                        border: '1px dashed color-mix(in srgb, currentColor 22%, transparent)',
                        background: 'color-mix(in srgb, currentColor 4%, transparent)',
                      }}
                    >
                      <div style={{ fontSize: 15, fontWeight: 600 }}>
                        {tab ? '上次的终端会话暂不可用' : '此工作区暂无内容'}
                      </div>
                      <div role="status" style={{ fontSize: 12, opacity: 0.72, lineHeight: 1.5 }}>
                        选择主机即可打开终端会话或远程窗口。
                      </div>
                      <button
                        type="button"
                        className="workspace-primary"
                        onClick={select}
                        aria-label="添加内容"
                        style={{ minHeight: 44, padding: '0 20px', width: '100%' }}
                      >
                        ＋ 添加内容
                      </button>
                    </div>
                  )}
                </div>
              )}
              {hasQuadOrTiled && stream && !focused && !preview && !overflowStandby && !composition.error && (
                <button
                  type="button"
                  className="workspace-promote"
                  aria-label={`切换到${appLabel}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    quad ? handleSelectPreviewRailPane(pane.id) : setActivePane(pane.id);
                  }}
                >
                  <span className="workspace-promote-label">{appLabel}</span>
                </button>
              )}
            </div>
          ),
        };
});

  const onPreviewRailAdd = onAddWorkspaceContent
    ? () => {
if ((workspace.panes.length >= 16)) return undefined;
onAddWorkspaceContent(APPEND_WORKSPACE_PANE_ID, undefined, { multiSelect: true, mode: 'add-pane' });
return undefined;
}
    : undefined;

  const onPreviewRailReorder = onWorkspaceLayoutChange
    ? (fromPaneId: string, toPaneId: string) => {
        const panes = reorderArrayItemById(workspace.panes, fromPaneId, toPaneId);
        onWorkspaceLayoutChange(reconcileWorkspaceSplitTree({ ...workspace, panes }));
      }
    : undefined;

  const onQuadLayoutEdgeDrop = onWorkspaceLayoutChange
    ? (edge: 'top' | 'bottom' | 'left' | 'right') => {
        const edgeToQuad: Record<'top' | 'bottom' | 'left' | 'right', 'left' | 'right' | 'bottom' | 'top'> = {
          top: 'bottom',
          bottom: 'top',
          left: 'right',
          right: 'left',
        };
        const targetQuad = edgeToQuad[edge];
        if (workspace.quadLayout === 'auto') {
          const isLandscape = viewportWidth > viewportHeight;
          const activeAxisOpposite = isLandscape
            ? (quad === 'left' && edge === 'left') || (quad === 'right' && edge === 'right')
            : (quad === 'bottom' && edge === 'bottom') || (quad === 'top' && edge === 'top');
          if (activeAxisOpposite) {
            onWorkspaceLayoutChange(reconcileWorkspaceSplitTree({ ...workspace, quadFlip: !workspace.quadFlip }));
            return;
          }
        }
        onWorkspaceLayoutChange(reconcileWorkspaceSplitTree({
          ...workspace,
          quadLayout: targetQuad,
          quadFlip: undefined,
        }));
      }
    : undefined;

  const activeConnectionSession = activeSessionId
    ? sessions.find((item) => item.id === activeSessionId) ?? null
    : null;
  const standaloneStatusText = activeConnectionSession
    ? (activeConnectionSession.state === 'connected'
      ? `已连接 · ${activeConnectionSession.connectionName || activeConnectionSession.bridgeHost || '主机'}`
      : activeConnectionSession.state === 'connecting'
        ? `连接中 · ${activeConnectionSession.connectionName || activeConnectionSession.bridgeHost || '主机'}`
        : `未连接 · ${activeConnectionSession.connectionName || activeConnectionSession.bridgeHost || '主机'}`)
    : '未连接主机';
  const standaloneNetworkHud = networkHudOpen && !streamSettingsBridge.hasStreamToolbar ? (
    <RemoteWindowNetworkHud
      connected={false}
      topOffsetPx={8}
      maxHeight="calc(100dvh - 140px)"
      transportLabel="网络状态"
      streamStatusText={standaloneStatusText}
      sample={null}
      targetBitrateBps={null}
      onOpenSettings={onOpenSettings}
      onClose={() => writeSharedNetworkHudOpen(false)}
    />
  ) : null;

  const screenshotMenuNode = screenshotMenuAnchor && typeof document !== 'undefined'
    ? createPortal(
      <div
        ref={screenshotMenuRef}
        role="menu"
        data-testid="pane-screenshot-menu"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
        style={{
          position: 'fixed',
          top: screenshotMenuAnchor.top,
          left: screenshotMenuAnchor.left,
          width: 'max-content',
          maxWidth: 'calc(100vw - 16px)',
          height: 30,
          zIndex: 185,
          padding: 2,
          borderRadius: 6,
          background: 'var(--zterm-panel-bg, #14171a)',
          border: '1px solid var(--zterm-panel-border, #252a30)',
          color: 'var(--zterm-panel-text, #eceef0)',
          display: 'inline-flex',
          flexDirection: 'row',
          alignItems: 'center',
          gap: 0,
          whiteSpace: 'nowrap',
          boxSizing: 'border-box',
        }}
      >
        <button
          type="button"
          role="menuitem"
          data-testid="pane-screenshot-action-copy"
          aria-label="截屏并复制"
          title="截屏并复制"
          onClick={() => {
            const target = screenshotMenuAnchor;
            setScreenshotMenuAnchor(null);
            void handlePanelScreenshot(target.pane, target.session, target.stream, target.triggerEl);
          }}
          style={{
            height: 24,
            padding: '0 8px',
            borderRadius: 4,
            border: 'none',
            background: 'transparent',
            color: '#eceef0',
            fontSize: 11,
            fontWeight: 500,
            lineHeight: 1,
            whiteSpace: 'nowrap',
            cursor: 'pointer',
          }}
        >
          复制
        </button>
        {onUploadScreenshotToFileHub ? (
          <button
            type="button"
            role="menuitem"
            data-testid="pane-screenshot-action-hub"
            aria-label="截屏传到中转站"
            title="截屏传到中转站"
            onClick={() => {
              const target = screenshotMenuAnchor;
              setScreenshotMenuAnchor(null);
              void handlePanelScreenshotToHub(target.pane, target.session, target.stream, target.triggerEl);
            }}
            style={{
              height: 24,
              padding: '0 8px',
              borderRadius: 4,
              border: 'none',
              borderLeft: '1px solid rgba(148, 163, 184, 0.2)',
              background: 'transparent',
              color: '#eceef0',
              fontSize: 11,
              fontWeight: 500,
              lineHeight: 1,
              whiteSpace: 'nowrap',
              cursor: 'pointer',
            }}
          >
            传中转
          </button>
        ) : null}
        {onOpenFileHubForPane ? (
          <button
            type="button"
            role="menuitem"
            data-testid="pane-screenshot-action-open-hub"
            aria-label="文件中转站（拉取/贴路径）"
            title="文件中转站（拉取/贴路径）"
            onClick={() => {
              const paneId = screenshotMenuAnchor.pane.id;
              setScreenshotMenuAnchor(null);
              onOpenFileHubForPane(paneId);
            }}
            style={{
              height: 24,
              padding: '0 8px',
              borderRadius: 4,
              border: 'none',
              borderLeft: '1px solid rgba(148, 163, 184, 0.2)',
              background: 'transparent',
              color: '#eceef0',
              fontSize: 11,
              fontWeight: 500,
              lineHeight: 1,
              whiteSpace: 'nowrap',
              cursor: 'pointer',
            }}
          >
            中转站
          </button>
        ) : null}
      </div>,
      document.body,
    )
    : null;

  const screenshotToastNode = (screenshotToast || screenshotMenuNode) ? (
    <>
      {screenshotMenuNode}
      {screenshotToast ? (
        <div
          key={screenshotToast.id}
          role="status"
          aria-live="polite"
          data-testid="workspace-screenshot-toast"
          className="workspace-screenshot-toast"
          data-tone={screenshotToast.tone}
        >
          {screenshotToast.message}
        </div>
      ) : null}
    </>
  ) : null;

  return {
    quad,
    quadMainPaneIds,
    onSelectPreviewRailPane: handleSelectPreviewRailPane,
    splitTree: adaptive.splitTree,
    panePlatform: adaptive.platform,
    tabs,
    standaloneNetworkHud,
    screenshotToastNode,
    stageEntries,
    onPreviewRailAdd,
    onPreviewRailReorder,
    onQuadLayoutEdgeDrop,
  };
}

export function RemoteWindowDirectLaunchShield({
  nonce,
  onConsumed,
  onStreamExit,
}: {
  readonly nonce: number;
  readonly onConsumed?: (nonce: number) => void;
  readonly onStreamExit: () => void;
}) {
  return (
    <div
      data-testid="remote-window-direct-launch-shield"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 90,
        background: '#0b0f17',
        color: '#e5edf7',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 12,
        pointerEvents: 'auto',
      }}
    >
      <span style={{ fontSize: 14, fontWeight: 600 }}>正在连接远程串流…</span>
      <button
        type="button"
        data-testid="remote-window-direct-launch-cancel"
        onClick={() => {
          onConsumed?.(nonce);
          onStreamExit();
        }}
        style={{
          padding: '6px 14px',
          borderRadius: 8,
          border: '1px solid rgba(255,255,255,0.28)',
          background: 'rgba(24, 34, 48, 0.92)',
          color: '#f3f6fb',
          fontSize: 12,
          fontWeight: 600,
          cursor: 'pointer',
        }}
      >
        取消
      </button>
    </div>
  );
}
