import type { CSSProperties, KeyboardEvent, MutableRefObject, PointerEvent, ReactNode, RefObject, WheelEvent } from 'react';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import { RemoteWindowDesktopCandidateLayer } from './RemoteWindowDesktopCandidateLayer';
import {
  RemoteWindowCompositeStrip,
  findCompositeStripTarget,
  resolveCompositeStripWindowIds,
} from './RemoteWindowCompositeStrip';
import { VirtualMouseCursor, type VirtualMousePosition } from './remote-window-virtual-mouse';
import { styles } from './remote-window-overlay-styles';

export interface RemoteWindowScreenshotFeedbackView {
  phase: 'capturing' | 'saved' | 'failed';
  tone: 'progress' | 'success' | 'error';
  title: string;
  detail: string;
}

export interface RemoteWindowStreamFeedbackView {
  testId: string;
  title: string;
  detail: string;
}

export interface RemoteWindowLockedVideoStageProps {
  workspaceSplit?: boolean;
  mode: 'floating' | 'fullscreen';
  embedded: boolean;
  target: RemoteWindowStreamTargetManifest;
  targets: RemoteWindowStreamTargetManifest[];
  videoSurfaceRef: RefObject<HTMLDivElement | null>;
  videoSurfaceStyle: CSSProperties;
  effectiveEmbeddedProjectionStyle?: CSSProperties | null;
  effectivePanLayerStyle: CSSProperties;
  effectiveZoomLayerStyle: CSSProperties;
  effectiveVideoContentStyle: CSSProperties;
  lockedVideoContent: ReactNode;
  showDesktopCandidateLayer: boolean;
  desktopCandidateTarget: RemoteWindowStreamTargetManifest | null;
  desktopCandidatePreviewAll: boolean;
  onSelectDesktopCandidate: (target: RemoteWindowStreamTargetManifest) => void;
  onDismissDesktopCandidate: () => void;
  showVirtualMouseCursor: boolean;
  virtualMousePos: VirtualMousePosition;
  virtualCursorStageStyle?: CSSProperties;
  showCompositeStrip: boolean;
  compositeLayout: {
    windows: Array<{ windowId: string; offsetX: number; offsetY: number; width: number; height: number }>;
    canvasWidth: number;
    canvasHeight: number;
  } | null;
  focusedWindowId: string | null;
  compositeThumbCanvasRefs: MutableRefObject<Map<string, HTMLCanvasElement | null>>;
  onSwitchFocusWindow: (params: {
    target: RemoteWindowStreamTargetManifest | null;
    targetId: string;
    windowId: string;
  }) => void;
  screenshotFeedback: RemoteWindowScreenshotFeedbackView | null;
  streamFeedback: RemoteWindowStreamFeedbackView | null;
  onDoubleClickFullscreen?: () => void;
  onPointerDown: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerUp: (event: PointerEvent<HTMLDivElement>) => void;
  onPointerCancel: (event: PointerEvent<HTMLDivElement>) => void;
  onLostPointerCapture: (event: PointerEvent<HTMLDivElement>) => void;
  onWheel: (event: WheelEvent<HTMLDivElement>) => void;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onKeyUp: (event: KeyboardEvent<HTMLDivElement>) => void;
}

/**
 * Pure presentation stage for the locked remote-window video surface,
 * gesture/projection layers, composite strip and status toasts.
 */
export function RemoteWindowLockedVideoStage({
  workspaceSplit,
  mode,
  embedded,
  target,
  targets,
  videoSurfaceRef,
  videoSurfaceStyle,
  effectiveEmbeddedProjectionStyle,
  effectivePanLayerStyle,
  effectiveZoomLayerStyle,
  effectiveVideoContentStyle,
  lockedVideoContent,
  showDesktopCandidateLayer,
  desktopCandidateTarget,
  desktopCandidatePreviewAll,
  onSelectDesktopCandidate,
  onDismissDesktopCandidate,
  showVirtualMouseCursor,
  virtualMousePos,
  virtualCursorStageStyle,
  showCompositeStrip,
  compositeLayout,
  focusedWindowId,
  compositeThumbCanvasRefs,
  onSwitchFocusWindow,
  screenshotFeedback,
  streamFeedback,
  onDoubleClickFullscreen,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerCancel,
  onLostPointerCapture,
  onWheel,
  onKeyDown,
  onKeyUp,
}: RemoteWindowLockedVideoStageProps) {
  const screenshotToastToneStyle = screenshotFeedback?.tone === 'success'
    ? styles.screenshotToastSuccess
    : screenshotFeedback?.tone === 'error'
      ? styles.screenshotToastError
      : styles.screenshotToastProgress;

  const videoSurfaceNode = (
    <div
      data-testid="remote-window-video-surface"
      ref={videoSurfaceRef}
      tabIndex={0}
      onDoubleClick={mode === 'floating' && !embedded ? onDoubleClickFullscreen : undefined}
      onContextMenu={(event) => { event.preventDefault(); }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onLostPointerCapture}
      onWheel={onWheel}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      style={workspaceSplit ? { ...videoSurfaceStyle, minHeight: 0, overflow: 'hidden', overscrollBehavior: 'contain', touchAction: 'none' } : { ...videoSurfaceStyle, touchAction: 'none' }}
    >
      <div
        data-testid={effectiveEmbeddedProjectionStyle ? 'remote-window-video-projection' : undefined}
        style={effectiveEmbeddedProjectionStyle ?? { position: 'absolute', inset: 0 }}
      >
        <div data-testid="remote-window-pan-layer" style={effectivePanLayerStyle}>
          <div data-testid="remote-window-zoom-layer" style={effectiveZoomLayerStyle}>
            <div data-testid="remote-window-video-content" style={effectiveVideoContentStyle}>
              {lockedVideoContent}
              {showDesktopCandidateLayer ? (
                <RemoteWindowDesktopCandidateLayer
                  desktopTarget={target}
                  allTargets={targets}
                  candidateTarget={desktopCandidateTarget}
                  previewAll={desktopCandidatePreviewAll}
                  showPill={false}
                  onSelectWindow={onSelectDesktopCandidate}
                  onDismissCandidate={onDismissDesktopCandidate}
                />
              ) : null}
              {showVirtualMouseCursor ? (
                <div
                  data-testid="remote-window-virtual-mouse-stage"
                  style={virtualCursorStageStyle ?? { position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 25 }}
                >
                  <VirtualMouseCursor pos={virtualMousePos} />
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>
      {showCompositeStrip && compositeLayout ? (
        <RemoteWindowCompositeStrip
          windowIds={resolveCompositeStripWindowIds(compositeLayout.windows)}
          activeWindowId={target.videoTarget.windowId}
          focusedWindowId={focusedWindowId}
          canvasRefs={compositeThumbCanvasRefs}
          onFocusWindow={(windowId) => {
            const focusTarget = findCompositeStripTarget(targets, windowId);
            onSwitchFocusWindow({
              target: focusTarget,
              targetId: focusTarget?.streamTargetId || windowId,
              windowId,
            });
          }}
        />
      ) : null}
      {screenshotFeedback ? (
        <div
          data-testid="remote-window-screenshot-status"
          data-phase={screenshotFeedback.phase}
          role={screenshotFeedback.phase === 'failed' ? 'alert' : 'status'}
          aria-live={screenshotFeedback.phase === 'failed' ? 'assertive' : 'polite'}
          style={{
            ...styles.screenshotToast,
            ...screenshotToastToneStyle,
          }}
        >
          {screenshotFeedback.phase === 'capturing' ? (
            <span
              data-testid="remote-window-screenshot-spinner"
              aria-hidden="true"
              style={styles.screenshotSpinner}
            />
          ) : (
            <span
              data-testid={screenshotFeedback.phase === 'saved'
                ? 'remote-window-screenshot-saved-icon'
                : 'remote-window-screenshot-failed-icon'}
              aria-hidden="true"
              style={{
                ...styles.screenshotResultIcon,
                ...(screenshotFeedback.phase === 'failed' ? styles.screenshotResultIconError : {}),
              }}
            >
              {screenshotFeedback.phase === 'saved' ? 'OK' : '!'}
            </span>
          )}
          <span style={styles.screenshotToastText}>
            <span style={styles.screenshotToastTitle}>{screenshotFeedback.title}</span>
            <span style={styles.screenshotToastDetail}>{screenshotFeedback.detail}</span>
          </span>
        </div>
      ) : null}
      {streamFeedback ? (
        <div
          data-testid={streamFeedback.testId}
          role={streamFeedback.testId.endsWith('error') ? 'alert' : 'status'}
          aria-live={streamFeedback.testId.endsWith('error') ? 'assertive' : 'polite'}
          style={styles.streamFeedbackToast}
        >
          <span style={styles.screenshotToastTitle}>{streamFeedback.title}</span>
          <span style={{ ...styles.screenshotToastDetail, maxWidth: '100%', whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{streamFeedback.detail}</span>
        </div>
      ) : null}
    </div>
  );

  return videoSurfaceNode;
}
