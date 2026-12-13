import { useEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import type { VideoRenderPipelineMemory } from '@zterm/shared';
import ztermRemoteWindowLogoUrl from '../../../../assets/logo_engraved.png';
import { foldRemoteWindowVideoRenderSnapshot } from '../../lib/remote-window-overlay-runtime';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import { formatRemoteWindowStageLabel, formatTargetSubtitle } from './remote-window-overlay-helpers';
import { styles } from './remote-window-overlay-styles';

export interface RemoteWindowAtlasCompositeLayout {
  canvasWidth: number;
  canvasHeight: number;
  windows: Array<{
    windowId: string;
    offsetX: number;
    offsetY: number;
    width: number;
    height: number;
  }>;
}

export interface RemoteWindowVideoContentProps {
  streamStarted: boolean;
  streamStatus: string;
  streamErrorMessage?: string | null;
  reconnectStatusText?: string | null;
  frozenFrameAvailable?: boolean;
  silentRetryActive?: boolean;
  recoveringForeground?: boolean;
  onRetryStream?: () => void;
  onTakeoverStream?: () => void;
  atlasCompositeLayout?: RemoteWindowAtlasCompositeLayout | null;
  atlasTargets?: RemoteWindowStreamTargetManifest[];
  atlasActiveWindowId?: string | null;
  onSelectAtlasWindow?: (windowId: string) => void;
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
  onTakeoverStream,
  atlasCompositeLayout = null,
  atlasTargets = [],
  atlasActiveWindowId = null,
  onSelectAtlasWindow,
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

  const [atlasThumbUrls, setAtlasThumbUrls] = useState<Record<string, string>>({});
  const sameAppAtlasWindows = atlasCompositeLayout && target.videoTarget.pid > 0
    ? atlasCompositeLayout.windows.filter((w) => w.windowId.startsWith(`app-window:${target.videoTarget.pid}:`))
    : [];
  useEffect(() => {
    if (!atlasCompositeLayout || sameAppAtlasWindows.length < 2 || streamStatus !== 'streaming') {
      setAtlasThumbUrls({});
      return undefined;
    }
    const captureThumbs = () => {
      const video = videoElementRef.current;
      if (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0) {
        return;
      }
      const scaleX = video.videoWidth / Math.max(1, atlasCompositeLayout.canvasWidth);
      const scaleY = video.videoHeight / Math.max(1, atlasCompositeLayout.canvasHeight);
      const canvas = document.createElement('canvas');
      canvas.width = 108;
      canvas.height = 68;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      const next: Record<string, string> = {};
      for (const win of sameAppAtlasWindows) {
        try {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(
            video,
            Math.max(0, Math.round(win.offsetX * scaleX)),
            Math.max(0, Math.round(win.offsetY * scaleY)),
            Math.max(1, Math.round(win.width * scaleX)),
            Math.max(1, Math.round(win.height * scaleY)),
            0,
            0,
            canvas.width,
            canvas.height,
          );
          next[win.windowId] = canvas.toDataURL('image/jpeg', 0.7);
        } catch {
          // ignore transient frame capture error
        }
      }
      if (Object.keys(next).length > 0) {
        setAtlasThumbUrls(next);
      }
    };
    captureThumbs();
    const timer = window.setInterval(captureThumbs, 1200);
    return () => window.clearInterval(timer);
  }, [atlasCompositeLayout, sameAppAtlasWindows.length, streamStatus, videoElementRef]);

  const atlasWindowThumbs = sameAppAtlasWindows.length >= 2
    ? sameAppAtlasWindows.map((win, idx) => {
        const matched = atlasTargets.find((t) => t.streamTargetId === win.windowId);
        return {
          windowId: win.windowId,
          title: matched?.videoTarget.title?.trim() || `窗口 ${idx + 1}`,
          thumbUrl: atlasThumbUrls[win.windowId],
          active: win.windowId === atlasActiveWindowId,
        };
      })
    : undefined;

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
        {atlasWindowThumbs && atlasWindowThumbs.length >= 2 && onSelectAtlasWindow ? (
          <div
            data-testid="remote-window-same-app-thumbs"
            style={{
              position: 'absolute',
              top: 8,
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 5,
              display: 'flex',
              alignItems: 'center',
              gap: 6,
              padding: '5px 7px',
              borderRadius: 10,
              background: 'rgba(11, 15, 23, 0.84)',
              border: '1px solid rgba(148, 163, 184, 0.3)',
              backdropFilter: 'blur(8px)',
              maxWidth: '94%',
              overflowX: 'auto',
            }}
          >
            {atlasWindowThumbs.map((item, idx) => (
              <button
                key={item.windowId}
                type="button"
                data-testid={`remote-window-same-app-thumb-${idx}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onSelectAtlasWindow(item.windowId);
                }}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  gap: 2,
                  padding: 3,
                  borderRadius: 6,
                  border: item.active ? '2px solid #38bdf8' : '1px solid rgba(148, 163, 184, 0.28)',
                  background: item.active ? 'rgba(56, 189, 248, 0.18)' : 'rgba(15, 23, 42, 0.72)',
                  flexShrink: 0,
                }}
              >
                {item.thumbUrl ? (
                  <img
                    src={item.thumbUrl}
                    alt={item.title}
                    style={{ width: 72, height: 46, objectFit: 'cover', borderRadius: 4, display: 'block' }}
                  />
                ) : (
                  <div
                    style={{
                      width: 72,
                      height: 46,
                      borderRadius: 4,
                      background: 'rgba(30, 41, 59, 0.9)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      fontSize: 10,
                      color: '#94a3b8',
                    }}
                  >
                    窗口 {idx + 1}
                  </div>
                )}
                <span style={{ fontSize: 10, color: item.active ? '#e0f2fe' : '#cbd5e1', maxWidth: 72, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {item.title}
                </span>
              </button>
            ))}
          </div>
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
            <span>{streamErrorMessage || reconnectStatusText || formatRemoteWindowStageLabel(streamStatus)}</span>
            {onTakeoverStream ? <button type="button" data-testid="remote-window-takeover-stream" onClick={onTakeoverStream}>接管一次</button> : null}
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
        {onTakeoverStream ? <button type="button" data-testid="remote-window-takeover-stream" onClick={onTakeoverStream} style={{ position: 'relative', zIndex: 3 }}>接管一次</button> : null}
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
