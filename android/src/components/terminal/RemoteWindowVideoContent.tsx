import { useEffect, useRef, useState, type CSSProperties, type RefObject, type SyntheticEvent } from 'react';
import type { VideoRenderPipelineMemory } from '@zterm/shared';
import ztermRemoteWindowLogoUrl from '../../../../assets/logo_engraved.png';
import { foldRemoteWindowVideoRenderSnapshot } from '../../lib/remote-window-overlay-runtime';
import type { RemoteWindowStreamTargetManifest, RemoteWindowUnlockRequestPayload } from '../../lib/types';
import { styles } from './remote-window-overlay-styles';
import {
  REMOTE_WINDOW_RECONNECT_COPY_DELAY_MS,
  decideRemoteWindowReconnectCopy,
  formatRemoteWindowReconnectUserCopy,
} from './remote-window-recovery-state';
import {
  RemoteWindowHostUnlockCard,
  type RemoteWindowHostUnlockState,
} from './RemoteWindowHostUnlockCard';

// Keep local recovery actions out of the remote video surface's input handlers.
const stopSurfaceInput = (event: SyntheticEvent) => event.stopPropagation();
const localRecoveryEvents = {
  onPointerDown: stopSurfaceInput, onPointerUp: stopSurfaceInput,
  onPointerMove: stopSurfaceInput, onPointerCancel: stopSurfaceInput,
  onKeyDown: stopSurfaceInput, onKeyUp: stopSurfaceInput, onDoubleClick: stopSurfaceInput,
};

export interface RemoteWindowVideoContentProps {
  streamStarted: boolean;
  streamStatus: string;
  streamErrorMessage?: string | null;
  reconnectStatusText?: string | null;
  hostUnlockPrompt?: RemoteWindowHostUnlockState | null;
  onSubmitHostUnlock?: (request: Omit<RemoteWindowUnlockRequestPayload, 'requestId'>) => void;
  onClearSavedHostUnlock?: () => void;
  frozenFrameAvailable?: boolean;
  silentRetryActive?: boolean;
  onRetryStream?: () => void;
  onTakeoverStream?: () => void;
  target: RemoteWindowStreamTargetManifest;
  receiverAttached: boolean;
  audioEnabled?: boolean;
  overviewCropVisible: boolean;
  compositeSource?: boolean;
  videoHasPlayed: boolean;
  hasDecodedFrame?: boolean;
  focusedVideoStyle: CSSProperties | null;
  overviewCanvasRef: RefObject<HTMLCanvasElement | null>;
  videoElementRef: RefObject<HTMLVideoElement | null>;
  overviewVideoElementRef: RefObject<HTMLVideoElement | null>;
  audioElementRef?: RefObject<HTMLAudioElement | null>;
  focusDisplayCanvasRef?: RefObject<HTMLCanvasElement | null>;
  frozenDisplayCanvasRef?: RefObject<HTMLCanvasElement | null>;
  onVideoLifecycle: (event: 'loadedmetadata' | 'loadeddata' | 'canplay') => void;
}

export function RemoteWindowVideoContent({
  streamStarted,
  streamStatus,
  streamErrorMessage,
  reconnectStatusText,
  hostUnlockPrompt,
  onSubmitHostUnlock,
  onClearSavedHostUnlock,
  frozenFrameAvailable = false,
  silentRetryActive = false,
  onRetryStream,
  onTakeoverStream,
  target,
  receiverAttached,
  audioEnabled = false,
  overviewCropVisible,
  compositeSource = false,
  videoHasPlayed,
  hasDecodedFrame,
  focusedVideoStyle,
  overviewCanvasRef,
  videoElementRef,
  overviewVideoElementRef,
  audioElementRef,
  focusDisplayCanvasRef,
  frozenDisplayCanvasRef,
  onVideoLifecycle,
}: RemoteWindowVideoContentProps) {
const canvasHasFrame = hasDecodedFrame ?? videoHasPlayed;
const hasFrozenScene = Boolean(frozenFrameAvailable);
const recovering = streamStatus !== 'streaming' || !canvasHasFrame || !streamStarted || !receiverAttached;
const [graceElapsed, setGraceElapsed] = useState(false);
useEffect(() => {
    if ((!recovering)) {
  setGraceElapsed(false);
  return undefined;
  }
    setGraceElapsed(false);
  const timer = window.setTimeout(() => setGraceElapsed(true), REMOTE_WINDOW_RECONNECT_COPY_DELAY_MS);
  return () => window.clearTimeout(timer);
}, [recovering, target.streamTargetId]);
const reconnectCopy = decideRemoteWindowReconnectCopy({
  recovering,
  hasFrozenScene,
  silentRetryActive,
  graceElapsed,
});
const renderPipelineRef = useRef<VideoRenderPipelineMemory | null>(null);
const renderSnapshot = foldRemoteWindowVideoRenderSnapshot(renderPipelineRef.current, {
    streamStarted,
    receiverAttached,
    streamStatus,
    overviewCropVisible,
    hasDecodedFrame: canvasHasFrame,
    frozenFrameAvailable,
    streamErrorMessage,
  });
renderPipelineRef.current = renderSnapshot.memory;
const renderVisibility = renderSnapshot.visibility;
const showImmediateErrorCard = streamStatus === 'error'
  && (!silentRetryActive || Boolean(hostUnlockPrompt) || Boolean(onTakeoverStream));
const showFrozenErrorOverlay = showImmediateErrorCard
  && (reconnectCopy.showManualActions || Boolean(hostUnlockPrompt) || Boolean(onTakeoverStream));
const showDelayedReconnectPill = hasFrozenScene
  && recovering
  && reconnectCopy.showReconnectCopy
  && !showFrozenErrorOverlay;
const wallpaper = (
    <div
      data-testid="remote-window-video-wallpaper"
      aria-hidden="true"
      style={{
        ...styles.videoWallpaper,
        opacity: videoHasPlayed || hasFrozenScene ? 0 : 1,
        transition: 'opacity 120ms ease-out',
      }}
    >
      <img data-testid="remote-window-video-wallpaper-logo" src={ztermRemoteWindowLogoUrl} alt="" style={styles.videoWallpaperLogo} />
    </div>
  );
return ((streamStarted && receiverAttached) || frozenFrameAvailable || reconnectCopy.holdFrozenBackground) ? ((
      <>
        {wallpaper}
        {renderVisibility.showStageStatus && !hasFrozenScene && graceElapsed ? (
          <div data-testid="remote-window-stage-status" style={{ ...styles.videoStatus, position: 'absolute', zIndex: 3, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
            <span>{formatRemoteWindowReconnectUserCopy(streamStatus, false)}</span>
          </div>
        ) : null}
        {showDelayedReconnectPill ? (
          <div
            data-testid="remote-window-reconnect-delayed-status"
            style={{
              position: 'absolute',
              top: 14,
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 4,
              padding: '5px 12px',
              borderRadius: 999,
              background: 'rgba(15, 23, 42, 0.78)',
              color: '#e2e8f0',
              border: '1px solid rgba(148, 163, 184, 0.35)',
              fontSize: 12,
              whiteSpace: 'nowrap',
              pointerEvents: 'none',
            }}
          >
            {reconnectStatusText || formatRemoteWindowReconnectUserCopy(streamStatus, true)}
          </div>
        ) : null}
        {renderVisibility.showOverviewCrop ? (
          <canvas
            ref={overviewCanvasRef}
            data-testid="remote-window-overview-crop"
            style={{
              ...styles.videoElement,
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              objectFit: 'contain',
              objectPosition: '50% 50%',
              zIndex: 2,
              opacity: 1,
              transition: 'none',
            }}
          />
        ) : frozenDisplayCanvasRef ? (
          <>
            {compositeSource && focusDisplayCanvasRef ? (
              <canvas
                ref={focusDisplayCanvasRef}
                data-testid="remote-window-focus-display-canvas"
                style={{
                  ...styles.videoElement,
                  position: 'absolute',
                  inset: 0,
                  width: '100%',
                  height: '100%',
                  objectFit: 'contain',
                  objectPosition: '50% 50%',
                  zIndex: 2,
                  opacity: renderVisibility.showLiveVideo ? 1 : 0,
                  transition: 'none',
                }}
              />
            ) : null}
            {hasFrozenScene && !renderVisibility.showLiveVideo ? (
              <canvas
                ref={frozenDisplayCanvasRef}
                data-testid="remote-window-frozen-frame-canvas"
                style={{
                  ...styles.videoElement,
                  position: 'absolute',
                  inset: 0,
                  width: '100%',
                  height: '100%',
                  objectFit: 'contain',
                  objectPosition: '50% 50%',
                  zIndex: 3,
                  opacity: 1,
                  transition: 'none',
                  pointerEvents: 'none',
                }}
              />
            ) : null}
          </>
        ) : (compositeSource || (hasFrozenScene && !renderVisibility.showLiveVideo)) && focusDisplayCanvasRef ? (
          <canvas
            ref={focusDisplayCanvasRef}
            data-testid="remote-window-focus-display-canvas"
            style={{
              ...styles.videoElement,
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              objectFit: 'contain',
              objectPosition: '50% 50%',
              zIndex: 2,
              // Driven declaratively by VIDEO_RENDER_VISIBILITY_TABLE[renderPipelineState].
              opacity: renderVisibility.focusCanvasOpacity,
              transition: 'none',
            }}
          />
        ) : null}
        {(hasFrozenScene ? showFrozenErrorOverlay : (streamStatus === 'error' && !silentRetryActive)) ? (
          <div
            data-testid="remote-window-stream-error"
            {...localRecoveryEvents}
            style={{
              ...styles.videoStatus,
              pointerEvents: 'auto',
              position: 'absolute',
              zIndex: 4,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 8,
              padding: '12px 16px',
              borderRadius: 12,
              border: '1px solid var(--zterm-panel-border)',
            }}
          >
            <span>{streamErrorMessage || reconnectStatusText || formatRemoteWindowReconnectUserCopy(streamStatus, hasFrozenScene)}</span>
            {hostUnlockPrompt && onSubmitHostUnlock ? (
              <RemoteWindowHostUnlockCard
                prompt={hostUnlockPrompt}
                onSubmit={onSubmitHostUnlock}
                onClearSaved={onClearSavedHostUnlock}
              />
            ) : null}
            {onTakeoverStream ? <button type="button" className="stream-action" data-testid="remote-window-takeover-stream" onClick={onTakeoverStream}>接管一次</button> : null}
            {onRetryStream ? (
              <button
                type="button"
                data-testid="remote-window-retry-stream"
                onClick={onRetryStream}
                className="stream-action"
              >
                立即重连
              </button>
            ) : null}
          </div>
        ) : null}
        <video
          data-testid="remote-window-video"
          ref={videoElementRef}
          autoPlay
          muted
          controls={false}
          disablePictureInPicture
          preload="auto"
          poster={ztermRemoteWindowLogoUrl}
          playsInline
          onLoadedMetadata={() => onVideoLifecycle('loadedmetadata')}
          onLoadedData={() => onVideoLifecycle('loadeddata')}
          onCanPlay={() => onVideoLifecycle('canplay')}
          onPause={() => {           if ((videoElementRef.current && !videoElementRef.current.ended)) void videoElementRef.current.play().catch(() => undefined); }}
          style={{
            ...styles.videoElement,
            ...focusedVideoStyle,
            objectFit: 'contain',
            objectPosition: '50% 50%',
            // A WebView can decode both layers but only composite one of them.
            // Never expose an uncropped atlas underneath the selected window,
            // and hide the underlying decoder surface from Android's compositor
            // while composite canvases render the active frame.
            opacity: renderVisibility.showLiveVideo && !compositeSource ? 1 : 0,
            transition: 'none',
            visibility: compositeSource && renderVisibility.showLiveVideo ? 'hidden' : 'visible',
          }}
        />
        <video
          ref={overviewVideoElementRef}
          data-testid="remote-window-overview-video"
          autoPlay
          muted
          controls={false}
          disablePictureInPicture
          playsInline
          style={{ display: 'none' }}
        />
        <audio
          ref={audioElementRef}
          data-testid="android-remote-audio-element"
          autoPlay={audioEnabled}
          muted={!audioEnabled}
          playsInline
          style={{ display: 'none' }}
        />
      </>
    )) : (streamStatus === 'starting') ? ((
      <div style={styles.videoFrame}>
        {wallpaper}
        {graceElapsed ? (
          <div data-testid="remote-window-stage-status" style={styles.videoStatus}>
            {formatRemoteWindowReconnectUserCopy(streamStatus, false)}
          </div>
        ) : null}
      </div>
    )) : (streamStatus === 'error') ? ((
      <div data-testid="remote-window-stream-error" {...localRecoveryEvents} style={{ ...styles.videoFrame, ...styles.videoError, pointerEvents: 'auto' }}>
        {wallpaper}
        <div style={styles.videoStatus}>{reconnectStatusText || formatRemoteWindowReconnectUserCopy(streamStatus, false)}</div>
        <div style={styles.videoMeta}>{streamErrorMessage || 'remote window stream failed'}</div>
        {hostUnlockPrompt && onSubmitHostUnlock ? (
          <RemoteWindowHostUnlockCard
            prompt={hostUnlockPrompt}
            onSubmit={onSubmitHostUnlock}
            onClearSaved={onClearSavedHostUnlock}
          />
        ) : null}
        {onTakeoverStream ? <button type="button" className="stream-action" data-testid="remote-window-takeover-stream" onClick={onTakeoverStream} style={{ position: 'relative', zIndex: 3 }}>接管一次</button> : null}
        {onRetryStream && !silentRetryActive ? (
          <button
            type="button"
            data-testid="remote-window-retry-stream"
            onClick={onRetryStream}
            className="stream-action"
            style={{ marginTop: 8, position: 'relative', zIndex: 3 }}
          >
            立即重连
          </button>
        ) : null}
      </div>
    )) : ((
    <div style={styles.videoFrame}>
      {wallpaper}
      {graceElapsed ? (
        <div data-testid="remote-window-stage-status" style={styles.videoStatus}>
          {formatRemoteWindowReconnectUserCopy(streamStatus, false)}
        </div>
      ) : null}
    </div>
  ));
}
