// @policy-table
import { createStorageSchemaTable, resolveUiSurfaceLayout } from '@zterm/shared';
import { decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import ztermAppLogoUrl from '../../../assets/logo.png';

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
    parse: (raw): PersistedBusinessFloatingState => {
      return (!raw)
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
          })();
    },
    serialize: (state: PersistedBusinessFloatingState) => JSON.stringify(state),
  },
  geometry: {
    kind: 'custom',
    key: 'zterm:workspace-floating-geometry:v1',
    fallback: null as PersistedBusinessFloatingGeometry | null,
    parse: (raw): PersistedBusinessFloatingGeometry | null => {
      return (!raw)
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
          })();
    },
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
  readonly content?: {
    readonly kind?: string;
    readonly hostId?: string;
    readonly targetId?: string;
    readonly ownerName?: string;
    readonly title?: string;
  } | null;
  readonly session?: {
    readonly sessionName?: string;
  } | null;
}

export function extractFloatingTargetIdentity(candidate: FloatingCandidateMatchLike): PersistedFloatingTargetIdentity {
  const kind = normalizeOptionalString(candidate.content?.kind) ?? (candidate.session ? 'tui' : undefined);
  const hostId = normalizeOptionalString(candidate.content?.hostId);
  const targetId = normalizeOptionalString(candidate.content?.targetId);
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

export function matchFloatingCandidate<T extends FloatingCandidateMatchLike>(
  candidates: readonly T[],
  targetKey: string | null,
  targetIdentity: PersistedFloatingTargetIdentity | null,
): T | null {
  const byKey = targetKey ? candidates.find((item) => item.key === targetKey) ?? null : null;
  const byHostTarget = (!byKey && targetIdentity?.hostId && targetIdentity?.targetId)
    ? candidates.find(
        (item) =>
          item.content?.hostId === targetIdentity.hostId
          && item.content?.targetId === targetIdentity.targetId,
      ) ?? null
    : null;
  const byHostOwner = (!byKey && !byHostTarget && targetIdentity?.hostId && targetIdentity?.ownerName)
    ? candidates.find(
        (item) =>
          item.content?.hostId === targetIdentity.hostId
          && item.content?.ownerName === targetIdentity.ownerName,
      ) ?? null
    : null;
  const bySession = (!byKey && !byHostTarget && !byHostOwner && targetIdentity?.sessionName)
    ? candidates.find((item) => item.session?.sessionName === targetIdentity.sessionName) ?? null
    : null;
  const byTitle = (!byKey && !byHostTarget && !byHostOwner && !bySession && targetIdentity?.title)
    ? candidates.find((item) => item.title === targetIdentity.title) ?? null
    : null;
  return byKey ?? byHostTarget ?? byHostOwner ?? bySession ?? byTitle ?? null;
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

// @table:decisions module=workspace_floating_window object=BusinessFloatingWindowFsm
export const BUSINESS_FLOATING_WINDOW_TRANSITIONS: readonly BusinessFloatingTransitionRow[] = Object.freeze([
  { mode: 'closed', event: 'detach', lastOpenMode: null, nextMode: 'window', nextLastOpenMode: 'window', clearTarget: false },
  { mode: 'closed', event: 'detach-orb', lastOpenMode: null, nextMode: 'orb', nextLastOpenMode: 'window', clearTarget: false },
  { mode: 'window', event: 'expand', lastOpenMode: null, nextMode: 'expanded', nextLastOpenMode: 'expanded', clearTarget: false },
  { mode: 'window', event: 'minimize-orb', lastOpenMode: null, nextMode: 'orb', nextLastOpenMode: 'window', clearTarget: false },
  { mode: 'window', event: 'switch-source', lastOpenMode: null, nextMode: 'window', nextLastOpenMode: 'window', clearTarget: false },
  { mode: 'window', event: 'close', lastOpenMode: null, nextMode: 'closed', nextLastOpenMode: 'window', clearTarget: true },
  { mode: 'expanded', event: 'shrink-window', lastOpenMode: null, nextMode: 'window', nextLastOpenMode: 'window', clearTarget: false },
  { mode: 'expanded', event: 'minimize-orb', lastOpenMode: null, nextMode: 'orb', nextLastOpenMode: 'expanded', clearTarget: false },
  { mode: 'expanded', event: 'switch-source', lastOpenMode: null, nextMode: 'expanded', nextLastOpenMode: 'expanded', clearTarget: false },
  { mode: 'expanded', event: 'close', lastOpenMode: null, nextMode: 'closed', nextLastOpenMode: 'window', clearTarget: true },
  { mode: 'orb', event: 'tap-orb', lastOpenMode: 'expanded', nextMode: 'expanded', nextLastOpenMode: 'expanded', clearTarget: false },
  { mode: 'orb', event: 'tap-orb', lastOpenMode: 'window', nextMode: 'window', nextLastOpenMode: 'window', clearTarget: false },
  { mode: 'orb', event: 'expand', lastOpenMode: null, nextMode: 'expanded', nextLastOpenMode: 'expanded', clearTarget: false },
  { mode: 'orb', event: 'shrink-window', lastOpenMode: null, nextMode: 'window', nextLastOpenMode: 'window', clearTarget: false },
  { mode: 'orb', event: 'switch-source', lastOpenMode: null, nextMode: 'orb', nextLastOpenMode: 'keep', clearTarget: false },
  { mode: 'orb', event: 'close', lastOpenMode: null, nextMode: 'closed', nextLastOpenMode: 'window', clearTarget: true },
  { mode: null, event: null, lastOpenMode: null, nextMode: 'keep', nextLastOpenMode: 'keep', clearTarget: false },
]);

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

export interface WorkspaceFloatingWindowOverlayProps {
  readonly entries: readonly WorkspaceFloatingWindowEntry[];
  readonly activeKey: string;
  readonly mode: Exclude<BusinessFloatingMode, 'closed'>;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly measuredAspect?: number | null;
  readonly onSelectSource: (key: string) => void;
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
  measuredAspect,
  onSelectSource,
  onDispatchEvent,
  streamContent,
}: WorkspaceFloatingWindowOverlayProps) {
  const activeEntry = entries.find((entry) => entry.key === activeKey) ?? entries[0] ?? null;
  const safeVw = Math.max(320, viewportWidth || (typeof window !== 'undefined' ? window.innerWidth : 390));
  const safeVh = Math.max(320, viewportHeight || (typeof window !== 'undefined' ? window.innerHeight : 844));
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
    viewportHeight: safeVh,
  });
  const clampedWidth = boxMetrics.width;
  const totalHeight = boxMetrics.totalHeight;
  const clampedBoxPos = clampRectIntoViewport(boxPos.x, boxPos.y, clampedWidth, totalHeight, safeVw, safeVh);
  const clampedOrbPos = clampRectIntoViewport(orbPos.x, orbPos.y, FLOATING_ORB_SIZE_PX, FLOATING_ORB_SIZE_PX, safeVw, safeVh);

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
    setBoxPos((prev) => clampRectIntoViewport(prev.x, prev.y, clampedWidth, totalHeight, safeVw, safeVh));
  }, [clampedWidth, totalHeight, safeVw, safeVh]);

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
          inset: 0,
          width: '100vw',
          height: '100dvh',
          zIndex: 85,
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
          top: clampedBoxPos.y,
          width: clampedWidth,
          height: totalHeight,
          zIndex: 85,
          borderRadius: 12,
          overflow: 'hidden' as const,
          background: '#0f172a',
          border: 'none',
          boxShadow: '0 0 0 1px rgba(148, 163, 184, 0.35), 0 18px 42px rgba(0, 0, 0, 0.55)',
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
            zIndex: 90,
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
              boxShadow: '0 10px 24px rgba(0, 0, 0, 0.48)',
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
              fontSize: 10,
              lineHeight: '14px',
              padding: '1px 6px',
              borderRadius: 999,
              background: 'rgba(15, 23, 42, 0.88)',
              color: '#f8fafc',
              border: '1px solid rgba(255, 255, 255, 0.18)',
              boxShadow: '0 2px 8px rgba(0, 0, 0, 0.35)',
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
            touchAction: isExpanded ? 'auto' : 'none',
          }}
        >
          <select
            data-testid="workspace-floating-source-switcher"
            aria-label="切换悬浮窗目标"
            value={activeEntry.key}
            onPointerDown={(e) => e.stopPropagation()}
            onChange={(e) => onSelectSource(e.target.value)}
            style={{
              flex: 1,
              minWidth: 0,
              height: 26,
              borderRadius: 6,
              border: '1px solid rgba(148, 163, 184, 0.3)',
              background: '#1e293b',
              color: '#f8fafc',
              fontSize: 11,
              padding: '0 4px',
            }}
          >
            {entries.map((entry) => (
              <option key={entry.key} value={entry.key}>
                {entry.subtitle ? `${entry.title} · ${entry.subtitle}` : entry.title}
              </option>
            ))}
          </select>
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
              fontWeight: 700,
              lineHeight: 1,
              touchAction: 'manipulation',
            }}
          >
            ×
          </button>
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
                width: 34,
                height: 34,
                cursor: 'nwse-resize',
                touchAction: 'none',
                background: 'linear-gradient(135deg, transparent 58%, rgba(56, 189, 248, 0.85) 58%, rgba(56, 189, 248, 0.85) 68%, transparent 68%, transparent 78%, rgba(56, 189, 248, 0.9) 78%)',
              }}
            />
          ) : null}
        </div>
      </section>
    </>
  );
}
