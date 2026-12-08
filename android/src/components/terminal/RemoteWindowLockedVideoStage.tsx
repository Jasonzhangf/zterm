import type { CSSProperties, KeyboardEvent, MutableRefObject, PointerEvent, ReactNode, RefObject, WheelEvent } from 'react';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import { RemoteWindowDesktopCandidateLayer } from './RemoteWindowDesktopCandidateLayer';
import { formatRemoteWindowAppName } from './remote-window-overlay-helpers';
import {
  RemoteWindowCompositeStrip,
  findCompositeStripTarget,
  resolveCompositeStripWindowIds,
} from './RemoteWindowCompositeStrip';
import { VirtualMouseCursor, type VirtualMousePosition } from './remote-window-virtual-mouse';
import { WindowGroupLayout } from './WindowGroupLayout';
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
  showWindowGroupRail: boolean;
  lockedAppWindowGroup: { targets: RemoteWindowStreamTargetManifest[] } | null;
  floatingVideoHeightPx: number | null;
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
 * gesture/projection layers, composite strip, status toasts, and optional
 * same-app window group thumbnail rail.
 */
export function RemoteWindowLockedVideoStage({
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
  showCompositeStrip,
  compositeLayout,
  focusedWindowId,
  compositeThumbCanvasRefs,
  onSwitchFocusWindow,
  screenshotFeedback,
  streamFeedback,
  showWindowGroupRail,
  lockedAppWindowGroup,
  floatingVideoHeightPx,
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
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={onLostPointerCapture}
      onWheel={onWheel}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      style={videoSurfaceStyle}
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
              {showVirtualMouseCursor ? <VirtualMouseCursor pos={virtualMousePos} /> : null}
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
          <span style={styles.screenshotToastDetail}>{streamFeedback.detail}</span>
        </div>
      ) : null}
    </div>
  );

  if (!showWindowGroupRail || !lockedAppWindowGroup) {
    return videoSurfaceNode;
  }

  const items = lockedAppWindowGroup.targets.map((groupTarget) => {
    const active = groupTarget.streamTargetId === target.streamTargetId;
    const title = formatRemoteWindowAppName(groupTarget);
    return {
      id: groupTarget.streamTargetId,
      testId: `remote-window-video-window-option-${groupTarget.streamTargetId}`,
      roleLabel: `切换远程窗口 ${title}`,
      onPress: active ? undefined : () => {
        onSwitchFocusWindow({
          target: groupTarget,
          targetId: groupTarget.streamTargetId,
          windowId: groupTarget.videoTarget.windowId,
        });
      },
      node: active ? videoSurfaceNode : (
        <div
          data-remote-window-child-tile="true"
          style={styles.videoWindowGroupTile}
        >
          <div style={styles.videoWindowGroupThumb}>
            <canvas
              ref={(node) => {
                // The daemon canvas owner keys thumbnails by window id, so a
                // stream-target key here left every sibling tile blank.
                compositeThumbCanvasRefs.current.set(groupTarget.videoTarget.windowId, node);
              }}
              data-testid={`remote-window-video-window-thumbnail-${groupTarget.streamTargetId}`}
              data-window-id={groupTarget.videoTarget.windowId}
              width={160}
              height={120}
              style={styles.videoWindowGroupThumbImage}
            />
          </div>
        </div>
      ),
    };
  });

  const groupStyle = mode === 'fullscreen'
    ? styles.videoWindowGroupFullscreen
    : {
        ...styles.videoWindowGroupFloating,
        ...(floatingVideoHeightPx ? { height: `${floatingVideoHeightPx}px` } : {}),
      };

  return (
    <WindowGroupLayout
      items={items}
      landscape={false}
      primaryItemId={target.streamTargetId}
      secondaryPlacement="before"
      secondaryWrap="nowrap"
      secondaryItemFlex="0 0 min(28%, 112px)"
      secondaryRailSize="0 0 104px"
      secondaryOverflowX="auto"
      testId="remote-window-video-window-switcher"
      style={groupStyle}
    />
  );
}
