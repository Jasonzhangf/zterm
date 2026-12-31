import { BUSINESS_FLOATING_WINDOW_TRANSITIONS } from './WorkspaceFloatingWindowOverlay.tables.generated';
// @policy-pep: React floating-window shell & storage adapter; transition policy lives in WorkspaceFloatingWindowOverlay.tables.generated.ts (Rust WASM PDP).
import { createStorageSchemaTable, resolveUiSurfaceLayout } from '@zterm/shared';
import { decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import ztermAppLogoUrl from '../../../assets/logo.png';
import { WorkspaceFloatingHeaderControls, type WorkspaceFloatingHeaderControlsProps } from './WorkspaceFloatingHeaderControls';

export type BusinessFloatingMode = 'closed' | 'window' | 'expanded' | 'orb';
export type BusinessFloatingOpenMode = 'window' | 'expanded';

export interface PersistedFloatingTargetIdentity {
  readonly kind?: string;
  readonly hostId?: string;
  readonly targetId?: string;
  readonly ownerName?: string;
  readonly title?: string;
  readonly sessionName?: string;
}

export interface PersistedBusinessFloatingState {
  readonly mode: BusinessFloatingMode;
  readonly lastOpenMode: BusinessFloatingOpenMode;
  readonly targetKey: string | null;
  readonly targetIdentity: PersistedFloatingTargetIdentity | null;
}

export interface PersistedBusinessFloatingGeometry {
  readonly boxWidth: number;
  readonly boxPos: { readonly x: number; readonly y: number };
  readonly orbPos: { readonly x: number; readonly y: number };
}

export const CLOSED_BUSINESS_FLOATING_STATE: PersistedBusinessFloatingState = Object.freeze({
  mode: 'closed',
  lastOpenMode: 'window',
  targetKey: null,
  targetIdentity: null,
});

const VALID_FLOATING_MODES: readonly BusinessFloatingMode[] = Object.freeze(['closed', 'window', 'expanded', 'orb']);
const VALID_OPEN_MODES: readonly BusinessFloatingOpenMode[] = Object.freeze(['window', 'expanded']);

function normalizeOptionalString(value: unknown): string | undefined {
  return (typeof value === 'string' && value.trim().length > 0) ? value.trim() : undefined;
}

function parsePersistedTargetIdentity(raw: unknown): PersistedFloatingTargetIdentity | null {
  return (!raw || typeof raw !== 'object')
    ? null
    : (() => {
        const record = raw as Record<string, unknown>;
        const kind = normalizeOptionalString(record.kind);
        const hostId = normalizeOptionalString(record.hostId);
        const targetId = normalizeOptionalString(record.targetId);
        const ownerName = normalizeOptionalString(record.ownerName);
        const title = normalizeOptionalString(record.title);
        const sessionName = normalizeOptionalString(record.sessionName);
        return (!kind && !hostId && !targetId && !ownerName && !title && !sessionName)
          ? null
          : {
              ...(kind ? { kind } : {}),
              ...(hostId ? { hostId } : {}),
              ...(targetId ? { targetId } : {}),
              ...(ownerName ? { ownerName } : {}),
              ...(title ? { title } : {}),
              ...(sessionName ? { sessionName } : {}),
            };
      })();
}

function parseFinitePoint(raw: unknown): { readonly x: number; readonly y: number } | null {
  return (!raw || typeof raw !== 'object')
    ? null
    : (() => {
        const record = raw as Record<string, unknown>;
        return (typeof record.x === 'number' && Number.isFinite(record.x) && typeof record.y === 'number' && Number.isFinite(record.y))
          ? { x: record.x, y: record.y }
          : null;
      })();
}

export const WORKSPACE_FLOATING_STORAGE_TABLE = createStorageSchemaTable({
  entity: {
    kind: 'custom',
    key: 'zterm:workspace-floating-window:v1',
    fallback: CLOSED_BUSINESS_FLOATING_STATE,
    parse: (raw): PersistedBusinessFloatingState => (!raw)
        ? CLOSED_BUSINESS_FLOATING_STATE
        : (() => {
            const parsed = JSON.parse(raw) as Record<string, unknown>;
            const mode = VALID_FLOATING_MODES.includes(parsed.mode as BusinessFloatingMode)
              ? (parsed.mode as BusinessFloatingMode)
              : 'closed';
            const lastOpenMode = VALID_OPEN_MODES.includes(parsed.lastOpenMode as BusinessFloatingOpenMode)
              ? (parsed.lastOpenMode as BusinessFloatingOpenMode)
              : 'window';
            const targetKey = normalizeOptionalString(parsed.targetKey) ?? null;
            const targetIdentity = parsePersistedTargetIdentity(parsed.targetIdentity);
            return (mode !== 'closed' && !targetKey && !targetIdentity)
              ? CLOSED_BUSINESS_FLOATING_STATE
              : {
                  mode,
                  lastOpenMode,
                  targetKey,
                  targetIdentity,
                };
          })(),
    serialize: (state: PersistedBusinessFloatingState) => JSON.stringify(state),
  },
  geometry: {
    kind: 'custom',
    key: 'zterm:workspace-floating-geometry:v1',
    fallback: null as PersistedBusinessFloatingGeometry | null,
    parse: (raw): PersistedBusinessFloatingGeometry | null => (!raw)
        ? null
        : (() => {
            const parsed = JSON.parse(raw) as Record<string, unknown>;
            const boxWidth = typeof parsed.boxWidth === 'number' && Number.isFinite(parsed.boxWidth) && parsed.boxWidth > 0
              ? parsed.boxWidth
              : null;
            const boxPos = parseFinitePoint(parsed.boxPos);
            const orbPos = parseFinitePoint(parsed.orbPos);
            return (!boxWidth || !boxPos || !orbPos)
              ? null
              : { boxWidth, boxPos, orbPos };
          })(),
    serialize: (geometry: PersistedBusinessFloatingGeometry | null) => (geometry ? JSON.stringify(geometry) : null),
  },
});

export function readPersistedBusinessFloatingState(): PersistedBusinessFloatingState {
  return WORKSPACE_FLOATING_STORAGE_TABLE.entity.read();
}

export function writePersistedBusinessFloatingState(state: PersistedBusinessFloatingState): void {
  WORKSPACE_FLOATING_STORAGE_TABLE.entity.write(state);
}

export function readPersistedBusinessFloatingGeometry(): PersistedBusinessFloatingGeometry | null {
  return WORKSPACE_FLOATING_STORAGE_TABLE.geometry.read();
}

export function writePersistedBusinessFloatingGeometry(geometry: PersistedBusinessFloatingGeometry): void {
  WORKSPACE_FLOATING_STORAGE_TABLE.geometry.write(geometry);
}

export interface FloatingCandidateMatchLike {
  readonly key: string;
  readonly title: string;
  readonly hostId?: string;
  readonly content?: {
    readonly kind?: string;
    readonly hostId?: string;
    readonly targetId?: string;
    readonly connectionRef?: string;
    readonly targetRef?: string;
    readonly ownerName?: string;
    readonly title?: string;
    readonly sessionId?: string;
  } | null;
  readonly session?: {
    readonly hostId?: string;
    readonly daemonHostId?: string;
    readonly bridgeHost?: string;
    readonly bridgePort?: number;
    readonly sessionName?: string;
    readonly expectedSessionIdentity?: string;
  } | null;
}

function resolveCandidateHostId(candidate: FloatingCandidateMatchLike): string | undefined {
  const daemonHostId = normalizeOptionalString(candidate.session?.daemonHostId);
  const bridgeHost = normalizeOptionalString(candidate.session?.bridgeHost);
  const bridgePort = candidate.session?.bridgePort;
  const endpoint = bridgeHost && bridgePort ? `endpoint:${bridgeHost}:${bridgePort}` : undefined;
  return normalizeOptionalString(candidate.hostId)
    ?? normalizeOptionalString(candidate.content?.hostId)
    ?? (daemonHostId ? `daemon:${daemonHostId}` : undefined)
    ?? normalizeOptionalString(candidate.content?.connectionRef)
    ?? normalizeOptionalString(candidate.session?.hostId)
    ?? endpoint;
}

function resolveCandidateKind(candidate: FloatingCandidateMatchLike): string | undefined {
  return normalizeOptionalString(candidate.content?.kind) ?? (candidate.session ? 'tui' : undefined);
}

function resolveCandidateTargetId(candidate: FloatingCandidateMatchLike): string | undefined {
  return normalizeOptionalString(candidate.content?.targetId)
    ?? normalizeOptionalString(candidate.content?.targetRef);
}

export function extractFloatingTargetIdentity(candidate: FloatingCandidateMatchLike): PersistedFloatingTargetIdentity {
  const kind = resolveCandidateKind(candidate);
  const hostId = resolveCandidateHostId(candidate);
  const targetId = resolveCandidateTargetId(candidate);
  const ownerName = normalizeOptionalString(candidate.content?.ownerName);
  const title = normalizeOptionalString(candidate.title) ?? normalizeOptionalString(candidate.content?.title);
  const sessionName = normalizeOptionalString(candidate.session?.sessionName);
  return {
    ...(kind ? { kind } : {}),
    ...(hostId ? { hostId } : {}),
    ...(targetId ? { targetId } : {}),
    ...(ownerName ? { ownerName } : {}),
    ...(title ? { title } : {}),
    ...(sessionName ? { sessionName } : {}),
  };
}

type FloatingMatchStatus = 'none' | 'unique' | 'ambiguous';
type FloatingMatchTier = 'byKey' | 'byHostTarget' | 'byHostOwner' | 'byHostSession' | 'byHostTitle' | 'none';

interface FloatingMatchRuleRow {
  readonly keyStatus: FloatingMatchStatus | null;
  readonly hostTargetStatus: FloatingMatchStatus | null;
  readonly hostOwnerStatus: FloatingMatchStatus | null;
  readonly hostSessionStatus: FloatingMatchStatus | null;
  readonly hostTitleStatus: FloatingMatchStatus | null;
  readonly tier: FloatingMatchTier;
}

const FLOATING_CANDIDATE_MATCH_TABLE: readonly FloatingMatchRuleRow[] = Object.freeze([
  { keyStatus: 'unique', hostTargetStatus: null, hostOwnerStatus: null, hostSessionStatus: null, hostTitleStatus: null, tier: 'byKey' },
  { keyStatus: 'ambiguous', hostTargetStatus: null, hostOwnerStatus: null, hostSessionStatus: null, hostTitleStatus: null, tier: 'none' },
  { keyStatus: null, hostTargetStatus: 'unique', hostOwnerStatus: null, hostSessionStatus: null, hostTitleStatus: null, tier: 'byHostTarget' },
  { keyStatus: null, hostTargetStatus: 'ambiguous', hostOwnerStatus: null, hostSessionStatus: null, hostTitleStatus: null, tier: 'none' },
  { keyStatus: null, hostTargetStatus: null, hostOwnerStatus: 'unique', hostSessionStatus: null, hostTitleStatus: null, tier: 'byHostOwner' },
  { keyStatus: null, hostTargetStatus: null, hostOwnerStatus: 'ambiguous', hostSessionStatus: null, hostTitleStatus: null, tier: 'none' },
  { keyStatus: null, hostTargetStatus: null, hostOwnerStatus: null, hostSessionStatus: 'unique', hostTitleStatus: null, tier: 'byHostSession' },
  { keyStatus: null, hostTargetStatus: null, hostOwnerStatus: null, hostSessionStatus: 'ambiguous', hostTitleStatus: null, tier: 'none' },
  { keyStatus: null, hostTargetStatus: null, hostOwnerStatus: null, hostSessionStatus: null, hostTitleStatus: 'unique', tier: 'byHostTitle' },
  { keyStatus: null, hostTargetStatus: null, hostOwnerStatus: null, hostSessionStatus: null, hostTitleStatus: 'ambiguous', tier: 'none' },
  { keyStatus: null, hostTargetStatus: null, hostOwnerStatus: null, hostSessionStatus: null, hostTitleStatus: null, tier: 'none' },
]);

function bucketMatches<T>(enabled: boolean, candidates: readonly T[], predicate: (item: T) => boolean): readonly T[] {
  return enabled ? candidates.filter(predicate) : [];
}

function matchStatusOf<T>(matches: readonly T[]): FloatingMatchStatus {
  return matches.length === 1 ? 'unique' : matches.length > 1 ? 'ambiguous' : 'none';
}

export function matchFloatingCandidate<T extends FloatingCandidateMatchLike>(
  candidates: readonly T[],
  targetKey: string | null,
  targetIdentity: PersistedFloatingTargetIdentity | null,
): T | null {
  const sameHostAndKind = (item: T): boolean => {
    const itemHostId = resolveCandidateHostId(item);
    const itemKind = resolveCandidateKind(item);
    const hostOk = !targetIdentity?.hostId || itemHostId === targetIdentity.hostId;
    const kindOk = !targetIdentity?.kind || !itemKind || itemKind === targetIdentity.kind;
    return hostOk && kindOk;
  };
  const requireHostAndKind = (item: T): boolean => {
    const itemHostId = resolveCandidateHostId(item);
    const itemKind = resolveCandidateKind(item);
    const hostOk = Boolean(targetIdentity?.hostId && itemHostId === targetIdentity.hostId);
    const kindOk = !targetIdentity?.kind || !itemKind || itemKind === targetIdentity.kind;
    return hostOk && kindOk;
  };

  const byKey = bucketMatches(Boolean(targetKey), candidates, (item) => item.key === targetKey && sameHostAndKind(item));
  const byHostTarget = bucketMatches(
    Boolean(targetIdentity?.hostId && targetIdentity?.targetId),
    candidates,
    (item) => requireHostAndKind(item) && resolveCandidateTargetId(item) === targetIdentity!.targetId,
  );
  const byHostOwner = bucketMatches(
    Boolean(targetIdentity?.hostId && targetIdentity?.ownerName),
    candidates,
    (item) => requireHostAndKind(item) && normalizeOptionalString(item.content?.ownerName) === targetIdentity!.ownerName,
  );
  const byHostSession = bucketMatches(
    Boolean(targetIdentity?.hostId && targetIdentity?.sessionName),
    candidates,
    (item) => requireHostAndKind(item) && normalizeOptionalString(item.session?.sessionName) === targetIdentity!.sessionName,
  );
  const byHostTitle = bucketMatches(
    Boolean(targetIdentity?.hostId && targetIdentity?.title),
    candidates,
    (item) => requireHostAndKind(item) && normalizeOptionalString(item.title) === targetIdentity!.title,
  );

  const decision = decideWorkspaceOrdered(FLOATING_CANDIDATE_MATCH_TABLE, {
    keyStatus: matchStatusOf(byKey),
    hostTargetStatus: matchStatusOf(byHostTarget),
    hostOwnerStatus: matchStatusOf(byHostOwner),
    hostSessionStatus: matchStatusOf(byHostSession),
    hostTitleStatus: matchStatusOf(byHostTitle),
  });

  const resolved: Record<FloatingMatchTier, T | null> = {
    byKey: byKey[0] ?? null,
    byHostTarget: byHostTarget[0] ?? null,
    byHostOwner: byHostOwner[0] ?? null,
    byHostSession: byHostSession[0] ?? null,
    byHostTitle: byHostTitle[0] ?? null,
    none: null,
  };
  return resolved[decision.tier];
}
export type BusinessFloatingEvent =
  | 'detach'
  | 'detach-orb'
  | 'expand'
  | 'shrink-window'
  | 'minimize-orb'
  | 'tap-orb'
  | 'switch-source'
  | 'close';

export interface BusinessFloatingTransitionRow {
  readonly mode: BusinessFloatingMode | null;
  readonly event: BusinessFloatingEvent | null;
  readonly lastOpenMode: BusinessFloatingOpenMode | null;
  readonly nextMode: BusinessFloatingMode | 'keep';
  readonly nextLastOpenMode: BusinessFloatingOpenMode | 'keep';
  readonly clearTarget: boolean;
}


export interface BusinessFloatingWindowFsmState {
  readonly mode: BusinessFloatingMode;
  readonly lastOpenMode: BusinessFloatingOpenMode;
}

export interface BusinessFloatingWindowFsmResult extends BusinessFloatingWindowFsmState {
  readonly clearTarget: boolean;
}

export function reduceBusinessFloatingWindowMode(
  state: BusinessFloatingWindowFsmState,
  event: BusinessFloatingEvent,
  table: readonly BusinessFloatingTransitionRow[] = BUSINESS_FLOATING_WINDOW_TRANSITIONS,
): BusinessFloatingWindowFsmResult {
  const row = decideWorkspaceOrdered(table, {
    mode: state.mode,
    event,
    lastOpenMode: state.lastOpenMode,
  });
  return {
    mode: row.nextMode === 'keep' ? state.mode : row.nextMode,
    lastOpenMode: row.nextLastOpenMode === 'keep' ? state.lastOpenMode : row.nextLastOpenMode,
    clearTarget: row.clearTarget,
  };
}

export interface WorkspaceFloatingWindowEntry {
  readonly key: string;
  readonly workspaceId: string;
  readonly paneId: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly sourceAspect?: number;
}

export interface WorkspaceFloatingWindowOverlayProps extends Pick<
  WorkspaceFloatingHeaderControlsProps,
  | 'entries'
  | 'onSelectSource'
  | 'onOpenTargetPicker'
  | 'resolutionScale'
  | 'onSelectResolutionScale'
  | 'activeVirtualDisplayDims'
  | 'virtualDisplaySizeMode'
  | 'onApplyVirtualDisplayResolution'
  | 'onResetVirtualDisplayAdaptive'
  | 'onScreenshotFloating'
  | 'onScreenshotToFileHub'
  | 'onOpenFileHubFromFloating'
  | 'screenshotBusy'
  | 'floatingToast'
  | 'onDismissFloatingToast'
  | 'onRefreshFloating'
> {
  readonly activeKey: string;
  readonly mode: Exclude<BusinessFloatingMode, 'closed'>;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly stableViewportHeight?: number;
  readonly keyboardInsetPx?: number;
  readonly bottomDockOcclusionPx?: number;
  readonly measuredAspect?: number | null;
  readonly onDispatchEvent: (event: Exclude<BusinessFloatingEvent, 'detach' | 'detach-orb' | 'switch-source'>) => void;
  readonly streamContent?: ReactNode;
}

const FLOATING_HEADER_HEIGHT_PX = 36;
const FLOATING_ORB_SIZE_PX = 52;
const FLOATING_MIN_WIDTH_PX = 168;
const FLOATING_MIN_CONTENT_HEIGHT_PX = 96;

function clampAspect(raw: number | null | undefined): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0
    ? Math.min(3.0, Math.max(0.3, raw))
    : 16 / 10;
}

export function computeAspectLockedFloatingBox({
  desiredWidth,
  aspect,
  viewportWidth,
  viewportHeight,
}: {
  desiredWidth: number;
  aspect: number;
  viewportWidth: number;
  viewportHeight: number;
}) {
  const safeVw = Math.max(320, viewportWidth);
  const safeVh = Math.max(320, viewportHeight);
  const safeAspect = clampAspect(aspect);
  const maxFloatWidth = Math.max(FLOATING_MIN_WIDTH_PX, Math.round(safeVw * 0.86));
  const maxContentH = Math.max(120, Math.round(safeVh * 0.72) - FLOATING_HEADER_HEIGHT_PX);
  const minW = Math.min(maxFloatWidth, Math.max(FLOATING_MIN_WIDTH_PX, Math.ceil(FLOATING_MIN_CONTENT_HEIGHT_PX * safeAspect)));
  const maxW = Math.max(minW, Math.min(maxFloatWidth, Math.floor(maxContentH * safeAspect)));
  const width = Math.min(maxW, Math.max(minW, Math.round(desiredWidth)));
  const contentHeight = Math.max(1, Math.round(width / safeAspect));
  const totalHeight = FLOATING_HEADER_HEIGHT_PX + contentHeight;
  return {
    aspect: safeAspect,
    minW,
    maxW,
    width,
    contentHeight,
    totalHeight,
  };
}

function clampRectIntoViewport(
  x: number,
  y: number,
  width: number,
  height: number,
  viewportWidth: number,
  viewportHeight: number,
) {
  const maxX = Math.max(8, viewportWidth - width - 8);
  const maxY = Math.max(8, viewportHeight - height - 8);
  return {
    x: Math.min(maxX, Math.max(8, Math.round(x))),
    y: Math.min(maxY, Math.max(8, Math.round(y))),
  };
}

export function WorkspaceFloatingWindowOverlay({
  entries,
  activeKey,
  mode,
  viewportWidth,
  viewportHeight,
  stableViewportHeight,
  keyboardInsetPx = 0,
  bottomDockOcclusionPx = 0,
  measuredAspect,
  onSelectSource,
  onOpenTargetPicker,
  resolutionScale,
  onSelectResolutionScale,
  activeVirtualDisplayDims,
  virtualDisplaySizeMode,
  onApplyVirtualDisplayResolution,
  onResetVirtualDisplayAdaptive,
  onScreenshotFloating,
  onScreenshotToFileHub,
  onOpenFileHubFromFloating,
  screenshotBusy,
  floatingToast,
  onDismissFloatingToast,
  onRefreshFloating,
  onDispatchEvent,
  streamContent,
}: WorkspaceFloatingWindowOverlayProps) {
  const activeEntry = entries.find((entry) => entry.key === activeKey) ?? entries[0] ?? null;
  const safeVw = Math.max(320, viewportWidth || (typeof window !== 'undefined' ? window.innerWidth : 390));
  const safeVh = Math.max(320, viewportHeight || (typeof window !== 'undefined' ? window.innerHeight : 844));
  const safeKeyboardInsetPx = Math.max(0, Math.round(keyboardInsetPx || 0));
  const safeDockOcclusionPx = Math.max(0, Math.round(bottomDockOcclusionPx || 0));
  const totalBottomReservedPx = safeKeyboardInsetPx + safeDockOcclusionPx;
  const stableSafeVh = Math.max(320, stableViewportHeight || safeVh);
  const availableFixedHeight = Math.max(120, safeVh - totalBottomReservedPx);
  const keyboardActive = totalBottomReservedPx > 0 || safeVh + 24 < stableSafeVh;
  const maxDefaultWidth = Math.max(FLOATING_MIN_WIDTH_PX, Math.round(safeVw * 0.86));
  const defaultWidth = Math.min(maxDefaultWidth, Math.max(FLOATING_MIN_WIDTH_PX, Math.round(safeVw * 0.48)));

  const aspect = clampAspect(measuredAspect ?? activeEntry?.sourceAspect);
  const [initialGeometry] = useState<PersistedBusinessFloatingGeometry | null>(() => readPersistedBusinessFloatingGeometry());
  const [boxWidth, setBoxWidth] = useState<number>(() => initialGeometry?.boxWidth ?? defaultWidth);
  const [boxPos, setBoxPos] = useState<{ x: number; y: number }>(() => (
    initialGeometry?.boxPos
      ? { x: initialGeometry.boxPos.x, y: initialGeometry.boxPos.y }
      : {
          x: Math.max(8, safeVw - defaultWidth - 12),
          y: 64,
        }
  ));
  const [orbPos, setOrbPos] = useState<{ x: number; y: number }>(() => (
    initialGeometry?.orbPos
      ? { x: initialGeometry.orbPos.x, y: initialGeometry.orbPos.y }
      : {
          x: Math.max(8, safeVw - FLOATING_ORB_SIZE_PX - 12),
          y: 84,
        }
  ));

  useEffect(() => {
    writePersistedBusinessFloatingGeometry({ boxWidth, boxPos, orbPos });
  }, [boxPos, boxWidth, orbPos]);

  const boxMetrics = computeAspectLockedFloatingBox({
    desiredWidth: boxWidth,
    aspect,
    viewportWidth: safeVw,
    viewportHeight: stableSafeVh,
  });
  const clampedWidth = boxMetrics.width;
  const totalHeight = boxMetrics.totalHeight;
  const clampedBoxPos = clampRectIntoViewport(boxPos.x, boxPos.y, clampedWidth, totalHeight, safeVw, stableSafeVh);
  const kbIndex = Number(keyboardActive);
  const renderedHeight = [totalHeight, Math.min(totalHeight, Math.max(120, availableFixedHeight - 16))][kbIndex];
  const effectiveBoxY = [clampedBoxPos.y, Math.max(8, Math.min(clampedBoxPos.y, availableFixedHeight - renderedHeight - 8))][kbIndex];
  const clampedOrbPos = clampRectIntoViewport(orbPos.x, orbPos.y, FLOATING_ORB_SIZE_PX, FLOATING_ORB_SIZE_PX, safeVw, stableSafeVh);

  const dragStateRef = useRef<{
    kind: 'move-box' | 'resize-box' | 'move-orb';
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    originWidth: number;
    moved: boolean;
  } | null>(null);

  useEffect(() => {
    void (keyboardActive || setBoxPos((prev) => clampRectIntoViewport(prev.x, prev.y, clampedWidth, totalHeight, safeVw, stableSafeVh)));
  }, [clampedWidth, keyboardActive, safeVw, stableSafeVh, totalHeight]);

  const beginDrag = (kind: 'move-box' | 'resize-box' | 'move-orb', event: ReactPointerEvent<HTMLElement>) => {
    event.stopPropagation();
    dragStateRef.current = {
      kind,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: kind === 'move-orb' ? clampedOrbPos.x : clampedBoxPos.x,
      originY: kind === 'move-orb' ? clampedOrbPos.y : clampedBoxPos.y,
      originWidth: clampedWidth,
      moved: false,
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const drag = dragStateRef.current;
    return (!drag || drag.pointerId !== event.pointerId) ? undefined : (() => {
      event.stopPropagation();
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      const moved = drag.moved || Math.hypot(dx, dy) > 6;
      dragStateRef.current = { ...drag, moved };
      const deltaW = Math.abs(dx) >= Math.abs(dy * boxMetrics.aspect) ? dx : dy * boxMetrics.aspect;
      drag.kind === 'resize-box'
        ? setBoxWidth(Math.min(boxMetrics.maxW, Math.max(boxMetrics.minW, drag.originWidth + deltaW)))
        : drag.kind === 'move-orb'
          ? setOrbPos(clampRectIntoViewport(drag.originX + dx, drag.originY + dy, FLOATING_ORB_SIZE_PX, FLOATING_ORB_SIZE_PX, safeVw, safeVh))
          : setBoxPos(clampRectIntoViewport(drag.originX + dx, drag.originY + dy, clampedWidth, totalHeight, safeVw, safeVh));
    })();
  };

  const endDrag = (event: ReactPointerEvent<HTMLElement>, onTap?: () => void) => {
    const drag = dragStateRef.current;
    dragStateRef.current = null;
    event.stopPropagation();
    event.currentTarget.releasePointerCapture?.(event.pointerId);
    return (drag && !drag.moved && onTap) ? onTap() : undefined;
  };

  const isOrb = mode === 'orb';
  const isExpanded = mode === 'expanded';
  const floatingLayout = resolveUiSurfaceLayout({
    platform: 'android',
    surface: 'remote-stream',
    presentation: isOrb ? 'floating-orb' : isExpanded ? 'floating-expanded' : 'floating-window',
  });
  const effectiveHeaderHeightPx = floatingLayout.chromeHeightPx > 0 ? floatingLayout.chromeHeightPx : FLOATING_HEADER_HEIGHT_PX;
  const headerButtonBase = {
    height: 26,
    padding: '0 8px',
    borderRadius: 6,
    border: '1px solid rgba(148, 163, 184, 0.3)',
    background: '#1e293b',
    color: '#e2e8f0',
    fontSize: 11,
    flexShrink: 0,
    cursor: 'pointer',
  } as const;

  const sectionStyle = isOrb
    ? {
        position: 'fixed' as const,
        left: -9999,
        top: -9999,
        width: 1,
        height: 1,
        opacity: 0,
        pointerEvents: 'none' as const,
        overflow: 'hidden' as const,
        zIndex: -1,
      }
    : isExpanded
      ? {
          position: 'fixed' as const,
          top: 0,
          left: 0,
          right: 0,
          bottom: safeKeyboardInsetPx,
          width: '100vw',
          height: 'auto',
          zIndex: 160,
          borderRadius: 0,
          overflow: 'hidden' as const,
          background: '#020617',
          display: 'flex',
          flexDirection: 'column' as const,
          paddingTop: 'max(var(--zterm-native-safe-top, 0px), env(safe-area-inset-top, 0px))',
          boxSizing: 'border-box' as const,
        }
      : {
          position: 'fixed' as const,
          left: clampedBoxPos.x,
          top: effectiveBoxY,
          width: clampedWidth,
          height: renderedHeight,
          zIndex: 160,
          borderRadius: 8,
          overflow: 'hidden' as const,
          background: '#0f172a',
          border: 'none',
          display: 'flex',
          flexDirection: 'column' as const,
        };

  return !activeEntry ? null : (
    <>
      {floatingLayout.showFloatingOrb ? (
        <button
          type="button"
          data-testid="workspace-floating-orb"
          aria-label={`展开浮窗 ${activeEntry.title}`}
          title={`点击展开浮窗：${activeEntry.title}（拖动可移动）`}
          onPointerDown={(e) => beginDrag('move-orb', e)}
          onPointerMove={handlePointerMove}
          onPointerUp={(e) => endDrag(e, () => onDispatchEvent('tap-orb'))}
          onPointerCancel={() => { dragStateRef.current = null; }}
          style={{
            position: 'fixed',
            left: clampedOrbPos.x,
            top: clampedOrbPos.y,
            zIndex: 165,
            border: 'none',
            background: 'transparent',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 3,
            padding: 0,
            touchAction: 'none',
            cursor: 'pointer',
          }}
        >
          <span
            style={{
              width: FLOATING_ORB_SIZE_PX,
              height: FLOATING_ORB_SIZE_PX,
              borderRadius: 999,
              border: '1.5px solid rgba(255, 255, 255, 0.28)',
              background: 'rgba(15, 23, 42, 0.85)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              overflow: 'hidden',
            }}
          >
            <img
              src={ztermAppLogoUrl}
              alt="ZTerm"
              draggable={false}
              style={{
                width: '100%',
                height: '100%',
                objectFit: 'cover',
                borderRadius: 999,
                display: 'block',
                pointerEvents: 'none',
              }}
            />
          </span>
          <span
            data-testid="workspace-floating-orb-label"
            style={{
              maxWidth: 88,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              fontSize: 11,
              lineHeight: '14px',
              padding: '1px 6px',
              borderRadius: 999,
              background: 'rgba(15, 23, 42, 0.88)',
              color: '#f8fafc',
              border: '1px solid rgba(255, 255, 255, 0.18)',
              pointerEvents: 'none',
            }}
          >
            {activeEntry.title}
          </span>
        </button>
      ) : null}

      <section
        data-testid="workspace-floating-window"
        data-floating-mode={mode}
        aria-label={`业务浮窗 ${activeEntry.title}`}
        aria-hidden={isOrb || undefined}
        style={sectionStyle}
      >
        <header
          data-testid="workspace-floating-header"
          onPointerDown={isExpanded || isOrb ? undefined : (e) => beginDrag('move-box', e)}
          onPointerMove={isExpanded || isOrb ? undefined : handlePointerMove}
          onPointerUp={isExpanded || isOrb ? undefined : (e) => endDrag(e)}
          onPointerCancel={isExpanded || isOrb ? undefined : () => { dragStateRef.current = null; }}
          style={{
            height: effectiveHeaderHeightPx,
            minHeight: effectiveHeaderHeightPx,
            padding: '0 6px',
            display: 'flex',
            alignItems: 'center',
            gap: 4,
            background: 'rgba(15, 23, 42, 0.96)',
            borderBottom: '1px solid rgba(148, 163, 184, 0.25)',
            color: '#f1f5f9',
            overflow: 'hidden',
            touchAction: isExpanded ? 'auto' : 'none',
          }}
        >
          <div
            data-testid="workspace-floating-header-left"
            style={{
              flex: 1,
              minWidth: 0,
              display: 'flex',
              alignItems: 'center',
              gap: 4,
              overflowX: 'auto',
              scrollbarWidth: 'none',
            }}
          >
            <WorkspaceFloatingHeaderControls
              entries={entries}
              activeEntry={activeEntry}
              onSelectSource={onSelectSource}
              onOpenTargetPicker={onOpenTargetPicker}
              resolutionScale={resolutionScale}
              onSelectResolutionScale={onSelectResolutionScale}
              activeVirtualDisplayDims={activeVirtualDisplayDims}
              virtualDisplaySizeMode={virtualDisplaySizeMode}
              onApplyVirtualDisplayResolution={onApplyVirtualDisplayResolution}
              onResetVirtualDisplayAdaptive={onResetVirtualDisplayAdaptive}
              onScreenshotFloating={onScreenshotFloating}
              onScreenshotToFileHub={onScreenshotToFileHub}
              onOpenFileHubFromFloating={onOpenFileHubFromFloating}
              screenshotBusy={screenshotBusy}
              floatingToast={floatingToast}
              onDismissFloatingToast={onDismissFloatingToast}
              onRefreshFloating={onRefreshFloating}
            />
          </div>
          <div
            data-testid="workspace-floating-header-actions"
            style={{
              flexShrink: 0,
              display: 'flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            {isExpanded ? (
              <button
                type="button"
                data-testid="workspace-floating-shrink-window"
                aria-label="切换为浮窗"
                title="切换为悬浮窗"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => onDispatchEvent('shrink-window')}
                style={{
                  ...headerButtonBase,
                  border: '1px solid rgba(56, 189, 248, 0.45)',
                  background: 'rgba(14, 165, 233, 0.2)',
                  color: '#bae6fd',
                }}
              >
                浮窗
              </button>
            ) : (
              <button
                type="button"
                data-testid="workspace-floating-expand"
                aria-label="放大浮窗"
                title="放大浮窗（保持独立浮窗）"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => onDispatchEvent('expand')}
                style={{
                  ...headerButtonBase,
                  border: '1px solid rgba(56, 189, 248, 0.45)',
                  background: 'rgba(14, 165, 233, 0.2)',
                  color: '#bae6fd',
                }}
              >
                放大
              </button>
            )}
            <button
              type="button"
              data-testid="workspace-floating-minimize-orb"
              aria-label="缩小为悬浮球"
              title="缩小为悬浮球"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => onDispatchEvent('minimize-orb')}
              style={headerButtonBase}
            >
              缩球
            </button>
            <button
              type="button"
              data-testid="workspace-floating-close"
              aria-label="关闭悬浮窗"
              title="关闭悬浮窗并归还组合"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => onDispatchEvent('close')}
              style={{
                ...headerButtonBase,
                minWidth: 32,
                height: 28,
                padding: 0,
                border: '1px solid rgba(248, 113, 113, 0.55)',
                background: 'rgba(239, 68, 68, 0.22)',
                color: '#fecaca',
                fontSize: 16,
                fontWeight: 600,
                lineHeight: 1,
                touchAction: 'manipulation',
              }}
            >
              ×
            </button>
          </div>
        </header>
        <div
          data-testid="workspace-floating-body"
          style={{
            position: 'relative',
            flex: 1,
            minHeight: 0,
            width: '100%',
            background: '#020617',
            overflow: 'hidden',
            display: 'flex',
            alignItems: 'stretch',
            justifyContent: 'stretch',
            paddingBottom: [0, safeDockOcclusionPx][Number(isExpanded)],
            boxSizing: 'border-box',
          }}
        >
          <div
            data-testid="workspace-floating-persistent-surface"
            style={{
              position: 'relative',
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              display: 'flex',
              alignItems: 'stretch',
              justifyContent: 'stretch',
              overflow: 'hidden',
            }}
          >
            {streamContent ?? (
              <div style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#94a3b8', fontSize: 12 }}>
                {activeEntry.title}
              </div>
            )}
          </div>
          {!isExpanded && !isOrb ? (
            <div
              data-testid="workspace-floating-resize-handle"
              role="separator"
              aria-label="调整悬浮窗大小"
              onPointerDown={(e) => beginDrag('resize-box', e)}
              onPointerMove={handlePointerMove}
              onPointerUp={(e) => endDrag(e)}
              onPointerCancel={() => { dragStateRef.current = null; }}
              style={{
                position: 'absolute',
                right: 0,
                bottom: 0,
                width: 24,
                height: 24,
                borderTopLeftRadius: 6,
                zIndex: 10,
                cursor: 'nwse-resize',
                touchAction: 'none',
                background: 'color-mix(in srgb, var(--zterm-panel-accent) 55%, transparent)',
              }}
            />
          ) : null}
        </div>
      </section>
    </>
  );
}

export { BUSINESS_FLOATING_WINDOW_TRANSITIONS };
