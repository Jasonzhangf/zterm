import { useCallback, useEffect, useRef, useState } from 'react';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import {
  findCandidateWindowAtPoint,
  isDesktopDisplayTarget,
  readRememberedRemoteWindowTarget,
  writeRememberedRemoteWindowTarget,
} from './remote-window-overlay-helpers';

export function useRemoteWindowDesktopCandidate(options: {
  state: RemoteWindowOverlayState;
  browserOnly: boolean;
  onSelectTarget: (target: RemoteWindowStreamTargetManifest) => void;
  onRequestRefresh?: () => void;
}) {
  const { state, browserOnly, onSelectTarget, onRequestRefresh } = options;
  const [candidateTarget, setCandidateTarget] = useState<RemoteWindowStreamTargetManifest | null>(null);
  const [previewAll, setPreviewAll] = useState(false);
  const autoPickedRef = useRef(false);
  const lastTapPointRef = useRef<{ remoteX: number; remoteY: number } | null>(null);
  const refreshTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (state.phase !== 'pickerOpen') {
      autoPickedRef.current = false;
      if (state.phase === 'closed') {
        setCandidateTarget(null);
        setPreviewAll(false);
      }
      return;
    }
    if (!browserOnly && !state.errorMessage && !autoPickedRef.current && state.targets.length > 0) {
      const desktopTarget = state.targets.find((t) => isDesktopDisplayTarget(t));
      const remembered = readRememberedRemoteWindowTarget();
      const matchedRemembered = remembered
        ? state.targets.find((t) => t.videoTarget.appBundleId === remembered.appBundleId && (!remembered.title || t.videoTarget.title === remembered.title))
          || state.targets.find((t) => t.videoTarget.appBundleId === remembered.appBundleId)
        : null;
      const autoTarget = desktopTarget ? (matchedRemembered || desktopTarget) : null;
      if (autoTarget) {
        autoPickedRef.current = true;
        onSelectTarget(autoTarget);
      }
    }
  }, [browserOnly, onSelectTarget, state]);

  const handleSelectWithRemember = useCallback((target: RemoteWindowStreamTargetManifest) => {
    setCandidateTarget(null);
    setPreviewAll(false);
    writeRememberedRemoteWindowTarget(target);
    onSelectTarget(target);
  }, [onSelectTarget]);

  const handleDesktopClick = useCallback((remoteX: number, remoteY: number) => {
    if (state.phase !== 'targetLocked' || !isDesktopDisplayTarget(state.target)) return;
    lastTapPointRef.current = { remoteX, remoteY };
    const hit = findCandidateWindowAtPoint(state.targets, remoteX, remoteY);
    if (hit) setCandidateTarget(hit);
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
    }
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null;
      onRequestRefresh?.();
    }, 180);
  }, [onRequestRefresh, state]);

  const handleDesktopNormalizedTap = useCallback((_x: number, _y: number) => {
    if (state.phase !== 'targetLocked' || !isDesktopDisplayTarget(state.target)) return;
    if (!candidateTarget && !previewAll) return;
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
    }
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null;
      onRequestRefresh?.();
    }, 200);
  }, [candidateTarget, onRequestRefresh, previewAll, state]);

  const getPreferredCandidateTarget = useCallback(() => {
    if (state.phase !== 'targetLocked' || !isDesktopDisplayTarget(state.target)) return null;
    return state.targets.find((t) => !isDesktopDisplayTarget(t) && t.videoTarget.kind === 'app-window') || null;
  }, [state]);

  useEffect(() => {
    if (state.phase === 'closed') {
      lastTapPointRef.current = null;
      return;
    }
    if (state.phase !== 'targetLocked' || !isDesktopDisplayTarget(state.target) || !candidateTarget) {
      return;
    }
    const frontmostApp = state.targets.find((t) => !isDesktopDisplayTarget(t) && t.videoTarget.kind === 'app-window') || null;
    if (frontmostApp && frontmostApp.streamTargetId !== candidateTarget.streamTargetId) {
      setCandidateTarget(frontmostApp);
      return;
    }
    const updated = state.targets.find((t) => t.streamTargetId === candidateTarget.streamTargetId);
    if (updated && updated !== candidateTarget) {
      setCandidateTarget(updated);
    }
  }, [candidateTarget, state]);

  useEffect(() => () => {
    if (refreshTimerRef.current !== null) {
      window.clearTimeout(refreshTimerRef.current);
    }
  }, []);

  const handleSwitchToDesktop = useCallback(() => {
    if (state.phase !== 'targetLocked') return;
    const desktop = state.targets.find((t) => isDesktopDisplayTarget(t));
    if (desktop) {
      writeRememberedRemoteWindowTarget(null);
      onSelectTarget(desktop);
    }
  }, [onSelectTarget, state]);

  return {
    candidateTarget,
    setCandidateTarget,
    previewAll,
    setPreviewAll,
    handleSelectWithRemember,
    handleDesktopClick,
    handleDesktopNormalizedTap,
    getPreferredCandidateTarget,
    handleSwitchToDesktop,
  };
}

export interface RemoteWindowDesktopCandidatePillProps {
  candidateTarget: RemoteWindowStreamTargetManifest | null;
  onSelectWindow: (target: RemoteWindowStreamTargetManifest) => void;
  onDismissCandidate: () => void;
  bottomPx?: number;
}

export function RemoteWindowDesktopCandidatePill({
  candidateTarget,
  onSelectWindow,
  onDismissCandidate,
  bottomPx = 14,
}: RemoteWindowDesktopCandidatePillProps) {
  if (!candidateTarget) return null;
  return (
    <div
      data-testid="remote-window-candidate-pill"
      data-no-drag="true"
      onPointerDown={(e) => e.stopPropagation()}
      onPointerUp={(e) => e.stopPropagation()}
      onTouchStart={(e) => e.stopPropagation()}
      onTouchEnd={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      onMouseUp={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      style={{
        position: 'absolute',
        left: '50%',
        bottom: bottomPx,
        transform: 'translateX(-50%)',
        zIndex: 105,
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        maxWidth: 'calc(100% - 24px)',
        padding: '6px 10px',
        borderRadius: 999,
        background: 'rgba(18, 26, 38, 0.94)',
        border: '1px solid rgba(59, 130, 246, 0.65)',
        boxShadow: '0 6px 20px rgba(0, 0, 0, 0.45)',
        pointerEvents: 'auto',
        color: '#f3f6fb',
        fontSize: 12,
      }}
    >
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 160 }}>
        {candidateTarget.videoTarget.title || candidateTarget.videoTarget.ownerName} ({Math.round(candidateTarget.videoTarget.windowBoundsTopLeftPx.width)}×{Math.round(candidateTarget.videoTarget.windowBoundsTopLeftPx.height)})
      </span>
      <button
        type="button"
        data-testid="remote-window-candidate-switch"
        data-no-drag="true"
        onPointerDown={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onSelectWindow(candidateTarget);
        }}
        style={{
          padding: '6px 12px',
          borderRadius: 999,
          border: 'none',
          background: '#3b82f6',
          color: '#fff',
          fontSize: 12,
          fontWeight: 700,
          cursor: 'pointer',
          flexShrink: 0,
        }}
      >
        切为窗口
      </button>
      <button
        type="button"
        aria-label="忽略候选窗口"
        data-no-drag="true"
        onPointerDown={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onDismissCandidate();
        }}
        style={{
          background: 'transparent',
          border: 'none',
          color: '#94a3b8',
          fontSize: 13,
          cursor: 'pointer',
          padding: '0 2px',
        }}
      >
        ×
      </button>
    </div>
  );
}

export interface RemoteWindowDesktopCandidateLayerProps {
  desktopTarget: RemoteWindowStreamTargetManifest;
  allTargets: readonly RemoteWindowStreamTargetManifest[];
  candidateTarget: RemoteWindowStreamTargetManifest | null;
  previewAll: boolean;
  showPill?: boolean;
  onSelectWindow: (target: RemoteWindowStreamTargetManifest) => void;
  onDismissCandidate: () => void;
}

export function RemoteWindowDesktopCandidateLayer({
  desktopTarget,
  allTargets,
  candidateTarget,
  previewAll,
  showPill = true,
  onSelectWindow,
  onDismissCandidate,
}: RemoteWindowDesktopCandidateLayerProps) {
  const displayBounds = desktopTarget.videoTarget.windowBoundsTopLeftPx;
  const displayW = Math.max(1, displayBounds.width);
  const displayH = Math.max(1, displayBounds.height);
  const previewTargets = previewAll
    ? allTargets.filter((t) => !isDesktopDisplayTarget(t) && t.videoTarget.kind === 'app-window').slice(0, 8)
    : candidateTarget
      ? [candidateTarget]
      : [];

  return (
    <>
      {previewTargets.map((target) => {
        const b = target.videoTarget.windowBoundsTopLeftPx;
        const leftPct = ((b.x - displayBounds.x) / displayW) * 100;
        const topPct = ((b.y - displayBounds.y) / displayH) * 100;
        const widthPct = (b.width / displayW) * 100;
        const heightPct = (b.height / displayH) * 100;
        const title = target.videoTarget.title || target.videoTarget.ownerName || target.videoTarget.appBundleId;
        return (
          <div
            key={target.streamTargetId}
            data-testid={previewAll ? `remote-window-preview-box-${target.streamTargetId}` : 'remote-window-candidate-box'}
            data-no-drag={previewAll ? 'true' : undefined}
            onPointerDown={previewAll ? (e) => e.stopPropagation() : undefined}
            onPointerUp={previewAll ? (e) => e.stopPropagation() : undefined}
            onTouchStart={previewAll ? (e) => e.stopPropagation() : undefined}
            onTouchEnd={previewAll ? (e) => e.stopPropagation() : undefined}
            onClick={(event) => {
              event.stopPropagation();
              onSelectWindow(target);
            }}
            style={{
              position: 'absolute',
              left: `${leftPct}%`,
              top: `${topPct}%`,
              width: `${widthPct}%`,
              height: `${heightPct}%`,
              border: '2px solid #3b82f6',
              background: 'rgba(59, 130, 246, 0.10)',
              boxShadow: '0 0 0 1px rgba(59, 130, 246, 0.45)',
              borderRadius: 6,
              pointerEvents: previewAll ? 'auto' : 'none',
              zIndex: 6,
              cursor: previewAll ? 'pointer' : 'default',
            }}
          >
            <span
              style={{
                position: 'absolute',
                top: 4,
                left: 4,
                maxWidth: 'calc(100% - 8px)',
                padding: '2px 6px',
                borderRadius: 4,
                background: 'rgba(24, 34, 48, 0.88)',
                color: '#93c5fd',
                fontSize: 11,
                fontWeight: 700,
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
            >
              {title} · {Math.round(b.width)}×{Math.round(b.height)}
            </span>
          </div>
        );
      })}
      {showPill ? (
        <RemoteWindowDesktopCandidatePill
          candidateTarget={candidateTarget}
          onSelectWindow={onSelectWindow}
          onDismissCandidate={onDismissCandidate}
        />
      ) : null}
    </>
  );
}
