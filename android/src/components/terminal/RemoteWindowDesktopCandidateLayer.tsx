// @policy-table
import { useCallback, useEffect, useRef, useState } from 'react';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import {
  findCandidateWindowAtPoint,
  formatRemoteWindowAppName,
  isDesktopDisplayTarget,
  readRememberedRemoteWindowTarget,
  writeRememberedRemoteWindowTarget,
} from './remote-window-overlay-helpers';

export function useRemoteWindowDesktopCandidate(options: {
  state: RemoteWindowOverlayState;
  allowLegacyAutoPick: boolean;
  onSelectTarget: (target: RemoteWindowStreamTargetManifest) => void;
  onRequestRefresh?: () => void;
}) {
  const { state, allowLegacyAutoPick, onSelectTarget, onRequestRefresh } = options;
  const [candidateTarget, setCandidateTarget] = useState<RemoteWindowStreamTargetManifest | null>(null);
  const [previewAll, setPreviewAll] = useState(false);
  const autoPickedRef = useRef(false);
  const lastTapPointRef = useRef<{ remoteX: number; remoteY: number } | null>(null);
  const refreshTimerRef = useRef<number | null>(null);

  useEffect(() => {
return (state.phase !== 'pickerOpen') ? (() => {
      autoPickedRef.current = false;
      ((state.phase === 'closed') ? (() => {
        setCandidateTarget(null);
        setPreviewAll(false);
      })() : undefined);
      return;
    })() : (() => {
((allowLegacyAutoPick && !state.errorMessage && !autoPickedRef.current && state.targets.length > 0) ? (() => {
      const desktopTarget = state.targets.find((t) => isDesktopDisplayTarget(t));
      const remembered = readRememberedRemoteWindowTarget();
      const matchedRemembered = remembered
        ? state.targets.find((t) => t.videoTarget.appBundleId === remembered.appBundleId && (!remembered.title || t.videoTarget.title === remembered.title))
          || state.targets.find((t) => t.videoTarget.appBundleId === remembered.appBundleId)
        : null;
      const autoTarget = desktopTarget ? (matchedRemembered || desktopTarget) : null;
      ((autoTarget) ? (() => {
        autoPickedRef.current = true;
        onSelectTarget(autoTarget);
      })() : undefined);
    })() : undefined);
})();
}, [allowLegacyAutoPick, onSelectTarget, state]);

  const handleSelectWithRemember = useCallback((target: RemoteWindowStreamTargetManifest) => {
    setCandidateTarget(null);
    setPreviewAll(false);
    writeRememberedRemoteWindowTarget(target);
    onSelectTarget(target);
  }, [onSelectTarget]);

  const handleDesktopClick = useCallback((remoteX: number, remoteY: number) => {
return (state.phase !== 'targetLocked' || !isDesktopDisplayTarget(state.target)) ? (() => { return; })() : (() => {
lastTapPointRef.current = { remoteX, remoteY };
const hit = findCandidateWindowAtPoint(state.targets, remoteX, remoteY);
((hit) ? (() => { setCandidateTarget(hit); })() : undefined);
((refreshTimerRef.current !== null) ? (() => {
      window.clearTimeout(refreshTimerRef.current);
    })() : undefined);
refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null;
      onRequestRefresh?.();
    }, 180);
})();
}, [onRequestRefresh, state]);

  const handleDesktopNormalizedTap = useCallback((_x: number, _y: number) => {
return (state.phase !== 'targetLocked' || !isDesktopDisplayTarget(state.target)) ? (() => { return; })() : (!candidateTarget && !previewAll) ? (() => { return; })() : (() => {
((refreshTimerRef.current !== null) ? (() => {
      window.clearTimeout(refreshTimerRef.current);
    })() : undefined);
refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null;
      onRequestRefresh?.();
    }, 200);
})();
}, [candidateTarget, onRequestRefresh, previewAll, state]);

  const getPreferredCandidateTarget = useCallback(() => {
return (state.phase !== 'targetLocked' || !isDesktopDisplayTarget(state.target)) ? (() => { return null; })() : (() => {
return state.targets.find((t) => !isDesktopDisplayTarget(t) && t.videoTarget.kind === 'app-window') || null;
})();
}, [state]);

  useEffect(() => {
return (state.phase === 'closed') ? (() => {
      lastTapPointRef.current = null;
      return;
    })() : (state.phase !== 'targetLocked' || !isDesktopDisplayTarget(state.target) || !candidateTarget) ? (() => {
      return;
    })() : (() => {
const frontmostApp = state.targets.find((t) => !isDesktopDisplayTarget(t) && t.videoTarget.kind === 'app-window') || null;
return (frontmostApp && frontmostApp.streamTargetId !== candidateTarget.streamTargetId) ? (() => {
      setCandidateTarget(frontmostApp);
      return;
    })() : (() => {
const updated = state.targets.find((t) => t.streamTargetId === candidateTarget.streamTargetId);
((updated && updated !== candidateTarget) ? (() => {
      setCandidateTarget(updated);
    })() : undefined);
})();
})();
}, [candidateTarget, state]);

  useEffect(() => () => {
    ((refreshTimerRef.current !== null) ? (() => {
      window.clearTimeout(refreshTimerRef.current);
    })() : undefined);
  }, []);

  const handleSwitchToDesktop = useCallback(() => {
return (state.phase !== 'targetLocked') ? (() => { return; })() : (() => {
const desktop = state.targets.find((t) => isDesktopDisplayTarget(t));
((desktop) ? (() => {
      writeRememberedRemoteWindowTarget(null);
      onSelectTarget(desktop);
    })() : undefined);
})();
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
return (!candidateTarget) ? (() => { return null; })() : (() => {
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
        background: 'var(--zterm-panel-bg)',
        border: '1px solid var(--zterm-panel-border)',
        boxShadow: 'var(--zterm-settings-shadow)',
        pointerEvents: 'auto',
        color: 'var(--zterm-panel-text)',
        fontSize: 12,
      }}
    >
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 160 }}>
        {formatRemoteWindowAppName(candidateTarget)} ({Math.round(candidateTarget.videoTarget.windowBoundsTopLeftPx.width)}×{Math.round(candidateTarget.videoTarget.windowBoundsTopLeftPx.height)})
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
        className="stream-action"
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
          color: 'var(--zterm-panel-muted)',
          fontSize: 13,
          cursor: 'pointer',
          padding: '0 2px',
        }}
      >
        ×
      </button>
    </div>
  );
})();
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
        const title = formatRemoteWindowAppName(target);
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
              border: '2px solid var(--zterm-panel-text)',
              background: 'var(--zterm-settings-accent-soft)',
              boxShadow: '0 0 0 1px var(--zterm-panel-bg)',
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
                background: 'var(--zterm-panel-bg)',
                color: 'var(--zterm-panel-text)',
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
