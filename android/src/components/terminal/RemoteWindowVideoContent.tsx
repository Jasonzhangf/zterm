import type { CSSProperties, RefObject } from 'react';
import {
  deriveVideoRenderPipelineState,
  VIDEO_RENDER_VISIBILITY_TABLE,
} from '@zterm/shared';
import ztermRemoteWindowLogoUrl from '../../../../assets/logo_engraved.png';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import { formatRemoteWindowStageLabel, formatTargetSubtitle } from './remote-window-overlay-helpers';
import { styles } from './remote-window-overlay-styles';

export interface RemoteWindowVideoContentProps {
  streamStarted: boolean;
  streamStatus: string;
  streamErrorMessage?: string | null;
  reconnectStatusText?: string | null;
  frozenFrameAvailable?: boolean;
  silentRetryActive?: boolean;
  recoveringForeground?: boolean;
  onRetryStream?: () => void;
  target: RemoteWindowStreamTargetManifest;
  receiverAttached: boolean;
  audioEnabled?: boolean;
  overviewCropVisible: boolean;
  videoHasPlayed: boolean;
  hasDecodedFrame?: boolean;
  focusedVideoStyle: CSSProperties | null;
  overviewCanvasRef: RefObject<HTMLCanvasElement | null>;
  videoElementRef: RefObject<HTMLVideoElement | null>;
  overviewVideoElementRef: RefObject<HTMLVideoElement | null>;
  focusDisplayCanvasRef?: RefObject<HTMLCanvasElement | null>;
  onVideoLifecycle: (event: 'loadedmetadata' | 'loadeddata' | 'canplay') => void;
}

export function RemoteWindowVideoContent({
  streamStarted,
  streamStatus,
  streamErrorMessage,
  reconnectStatusText,
  frozenFrameAvailable = false,
  silentRetryActive = false,
  recoveringForeground = false,
  onRetryStream,
  target,
  receiverAttached,
  audioEnabled = false,
  overviewCropVisible,
  videoHasPlayed,
  hasDecodedFrame,
  focusedVideoStyle,
  overviewCanvasRef,
  videoElementRef,
  overviewVideoElementRef,
  focusDisplayCanvasRef,
  onVideoLifecycle,
}: RemoteWindowVideoContentProps) {
  const canvasHasFrame = hasDecodedFrame ?? videoHasPlayed;
  const renderPipelineState = deriveVideoRenderPipelineState({
    streamStarted,
    receiverAttached,
    streamStatus,
    overviewCropVisible,
    hasDecodedFrame: canvasHasFrame,
    frozenFrameAvailable,
  });
  const renderVisibility = VIDEO_RENDER_VISIBILITY_TABLE[renderPipelineState];
  const wallpaper = (
    <div
      data-testid="remote-window-video-wallpaper"
      aria-hidden="true"
      style={{
        ...styles.videoWallpaper,
        opacity: videoHasPlayed || frozenFrameAvailable ? 0 : 1,
        transition: 'opacity 120ms ease-out',
      }}
    >
      <img data-testid="remote-window-video-wallpaper-logo" src={ztermRemoteWindowLogoUrl} alt="" style={styles.videoWallpaperLogo} />
    </div>
  );

  if ((streamStarted && receiverAttached) || frozenFrameAvailable) {
    return (
      <>
        {wallpaper}
        {renderVisibility.showStageStatus ? (
          <div data-testid="remote-window-stage-status" style={{ ...styles.videoStatus, position: 'absolute', zIndex: 3, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8 }}>
            <span>{formatRemoteWindowStageLabel(streamStatus)}</span>
          </div>
        ) : null}
        {renderVisibility.showOverviewCrop ? (
          <canvas
            ref={overviewCanvasRef}
            data-testid="remote-window-overview-crop"
            width={1920}
            height={1080}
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
            }}
          />
        ) : focusDisplayCanvasRef ? (
          <canvas
            ref={focusDisplayCanvasRef}
            data-testid="remote-window-focus-display-canvas"
            width={1920}
            height={1080}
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
            }}
          />
        ) : null}
        {recoveringForeground && streamStatus !== 'error' ? (
          <div
            data-testid="remote-window-foreground-recovering"
            style={{
              ...styles.videoStatus,
              position: 'absolute',
              zIndex: 4,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 8,
              padding: '12px 16px',
              borderRadius: 12,
              background: 'rgba(15, 23, 36, 0.86)',
              backdropFilter: 'blur(8px)',
            }}
          >
            <span>正在恢复串流画面…</span>
            {onRetryStream ? (
              <button
                type="button"
                data-testid="remote-window-foreground-retry"
                onClick={onRetryStream}
                style={{
                  padding: '6px 14px',
                  borderRadius: 8,
                  border: '1px solid rgba(255,255,255,0.28)',
                  background: 'rgba(24, 34, 48, 0.92)',
                  color: '#f3f6fb',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                立即重连
              </button>
            ) : null}
          </div>
        ) : null}
        {streamStatus === 'error' && !silentRetryActive ? (
          <div
            data-testid="remote-window-stream-error"
            style={{
              ...styles.videoStatus,
              position: 'absolute',
              zIndex: 4,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 8,
              padding: '12px 16px',
              borderRadius: 12,
              background: 'rgba(15, 23, 36, 0.86)',
              backdropFilter: 'blur(8px)',
            }}
          >
            <span>{reconnectStatusText || formatRemoteWindowStageLabel(streamStatus)}</span>
            {onRetryStream ? (
              <button
                type="button"
                data-testid="remote-window-retry-stream"
                onClick={onRetryStream}
                style={{
                  padding: '6px 14px',
                  borderRadius: 8,
                  border: '1px solid rgba(255,255,255,0.28)',
                  background: 'rgba(24, 34, 48, 0.92)',
                  color: '#f3f6fb',
                  fontSize: 12,
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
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
          muted={!audioEnabled}
          controls={false}
          disablePictureInPicture
          preload="auto"
          poster={ztermRemoteWindowLogoUrl}
          playsInline
          onLoadedMetadata={() => onVideoLifecycle('loadedmetadata')}
          onLoadedData={() => onVideoLifecycle('loadeddata')}
          onCanPlay={() => onVideoLifecycle('canplay')}
          onPause={() => { if (videoElementRef.current && !videoElementRef.current.ended) void videoElementRef.current.play().catch(() => undefined); }}
          style={{
            ...styles.videoElement,
            ...focusedVideoStyle,
            objectFit: 'contain',
            objectPosition: '50% 50%',
            // Android WebView hardware compositor does not render WebRTC
            // MediaStream <video> to the screen even when readyState=4 and
            // play() resolves. The focus display canvas draws the same frames
            // via drawImage, so the source video is kept at opacity 0 as the
            // decode surface only.
            opacity: 0,
            visibility: 'visible',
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
      </>
    );
  }

  if (streamStatus === 'starting') {
    return (
      <div style={styles.videoFrame}>
        {wallpaper}
        <div data-testid="remote-window-stage-status" style={styles.videoStatus}>
          {formatRemoteWindowStageLabel(streamStatus)}
        </div>
        <div style={styles.videoMeta}>{formatTargetSubtitle(target)}</div>
      </div>
    );
  }
  if (streamStatus === 'error') {
    return (
      <div data-testid="remote-window-stream-error" style={{ ...styles.videoFrame, ...styles.videoError }}>
        {wallpaper}
        <div style={styles.videoStatus}>{reconnectStatusText || formatRemoteWindowStageLabel(streamStatus)}</div>
        <div style={styles.videoMeta}>{streamErrorMessage || 'remote window stream failed'}</div>
        {onRetryStream && !silentRetryActive ? (
          <button
            type="button"
            data-testid="remote-window-retry-stream"
            onClick={onRetryStream}
            style={{
              marginTop: 8,
              padding: '6px 14px',
              borderRadius: 8,
              border: '1px solid rgba(255,255,255,0.28)',
              background: 'rgba(24, 34, 48, 0.92)',
              color: '#f3f6fb',
              fontSize: 12,
              fontWeight: 700,
              cursor: 'pointer',
              position: 'relative',
              zIndex: 3,
            }}
          >
            立即重连
          </button>
        ) : null}
      </div>
    );
  }
  return (
    <div style={styles.videoFrame}>
      {wallpaper}
      <div data-testid="remote-window-stage-status" style={styles.videoStatus}>
        {formatRemoteWindowStageLabel(streamStatus)}
      </div>
      <div style={styles.videoMeta}>{formatTargetSubtitle(target)}</div>
    </div>
  );
}
