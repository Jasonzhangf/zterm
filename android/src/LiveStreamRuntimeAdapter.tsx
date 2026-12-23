// @policy-table
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { getRemoteWindowMediaPlanV2Contract } from '@zterm/shared/connection/protocol';
import { resolveRemoteWindowNormalizedPoint, resolveRemoteWindowSourceRect, resolveRenderedMediaContentRect } from '@zterm/shared';
import { useSession } from './contexts/SessionContext';
import {
  buildRemoteWindowKeyInputEventsFromSequence,
  buildRemoteWindowTextInputEvents,
} from './lib/remote-window-input-mapping';
import { buildRemoteWindowVideoProfile } from './lib/remote-window-video-quality';
import type {
  RemoteWindowCanvasLayoutV1,
  RemoteWindowStreamTargetManifest,
  RemoteWindowVideoPreference,
  Session,
} from './lib/types';
import type {
  ActiveStreamSession,
  StreamQualityPreset,
  StreamRuntimePort,
  StreamRuntimeSnapshot,
  StreamTargetItem,
  StreamTouchPayload,
} from './modules/stream';

interface LiveWindowStreamRecord {
  readonly session: ActiveStreamSession;
  readonly target: RemoteWindowStreamTargetManifest;
  readonly mediaStream: MediaStream | null;
  readonly canvasLayout?: RemoteWindowCanvasLayoutV1;
}

const STREAM_MEDIA_PLAN = getRemoteWindowMediaPlanV2Contract('single-focus');

function mapPresetToPreference(preset: StreamQualityPreset): RemoteWindowVideoPreference {
return (preset === 'quality') ? (() => { return 'quality' as const; })() : (() => {
return 'smooth' as const;
})();
}

function StreamVideoSurface({
  windowId,
  record,
  focused,
  touchMode,
  zoomScale,
  onSendTouch,
}: {
  readonly windowId: string;
  readonly record: LiveWindowStreamRecord;
  readonly focused: boolean;
  readonly touchMode: 'direct-1x' | 'local-pan-zoom';
  readonly zoomScale: 1 | 1.25 | 1.5;
  readonly onSendTouch: (windowId: string, payload: StreamTouchPayload) => void;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
const el = videoRef.current;
return (!el) ? (() => { return; })() : (() => {
((el.srcObject !== record.mediaStream) ? (() => {
      el.srcObject = record.mediaStream;
    })() : undefined);
((record.mediaStream) ? (() => {
      void el.play().catch(() => {});
    })() : undefined);
})();
}, [record.mediaStream]);

  return (
    <div
      data-testid="live-stream-stage"
      data-window-id={windowId}
      data-focused={focused ? 'true' : 'false'}
      style={{
        width: '100%',
        height: '100%',
        position: 'relative',
        overflow: zoomScale > 1.01 ? 'auto' : 'hidden',
        background: '#06090f',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        touchAction: touchMode === 'direct-1x' ? 'none' : 'pan-x pan-y pinch-zoom',
      }}
      onClick={(event) => {
const video = videoRef.current;
return (touchMode !== 'direct-1x' || !video?.videoWidth || !video.videoHeight) ? (() => { return; })() : (() => {
const rect = video.getBoundingClientRect();
const contentRect = resolveRenderedMediaContentRect(rect, rect, video.videoWidth, video.videoHeight);
return (!contentRect) ? (() => { return; })() : (() => {
const point = resolveRemoteWindowNormalizedPoint(
          rect, contentRect, { x: 0, y: 0, width: video.videoWidth, height: video.videoHeight },
          event.clientX, event.clientY,
        );
return (!point) ? (() => { return; })() : (() => {
onSendTouch(windowId, {
          kind: 'tap',
          normalizedX: point.normalizedX,
          normalizedY: point.normalizedY,
        });
})();
})();
})();
}}
    >
      {record.mediaStream ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'contain',
            transform: `scale(${zoomScale})`,
            transformOrigin: 'center center',
            transition: 'transform 160ms ease',
          }}
        />
      ) : (
        <div
          style={{
            padding: '16px 20px',
            borderRadius: '14px',
            border: '1px solid var(--zshell-border)',
            background: 'var(--zshell-surface)',
            color: 'var(--zshell-text)',
            fontSize: '12.5px',
            textAlign: 'center',
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: '4px' }}>{record.session.targetTitle}</div>
          <div style={{ color: 'var(--zshell-muted)' }}>
            状态：{record.session.status} · 等待 WebRTC 视频帧
          </div>
        </div>
      )}
    </div>
  );
}

export interface LiveStreamRuntimeAdapterResult {
  readonly streamRuntimePort: StreamRuntimePort;
  readonly setHasVisibleStreamPane: (hasStream: boolean, hasTui: boolean) => void;
}

export function useLiveStreamRuntimePort(
  openWorkspace?: (session: Session, target: RemoteWindowStreamTargetManifest, preset: StreamQualityPreset) => void,
): LiveStreamRuntimeAdapterResult {
  const sessionCtx = useSession();
  const [catalog, setCatalog] = useState<{ sessionId: string; hostId: string; targets: RemoteWindowStreamTargetManifest[] }>();
  const [windowStreams, setWindowStreams] = useState<Record<string, LiveWindowStreamRecord>>({});
  const [bodySuppressFlags, setBodySuppressFlags] = useState<{ stream: boolean; tui: boolean }>({
    stream: false,
    tui: false,
  });

  const listenersRef = useRef(new Set<() => void>());
  const latestCtxRef = useRef(sessionCtx);
  latestCtxRef.current = sessionCtx;
  const catalogRef = useRef(catalog);
  catalogRef.current = catalog;
  const windowStreamsRef = useRef<Record<string, LiveWindowStreamRecord>>(windowStreams);
  windowStreamsRef.current = windowStreams;
  const qualityRevisionRef = useRef(0);

  const anchorSession = useMemo(
    () =>
      sessionCtx.state.sessions.find(
        (s) => s.id === sessionCtx.state.activeSessionId && s.state === 'connected',
      ) ??
      sessionCtx.state.sessions.find((s) => s.state === 'connected') ??
      null,
    [sessionCtx.state.activeSessionId, sessionCtx.state.sessions],
  );
  const anchorSessionRef = useRef(anchorSession);
  anchorSessionRef.current = anchorSession;

  // Suppress terminal body frames only when Stream is visible and NO TUI pane is visible
  useEffect(() => {
    const suppress = bodySuppressFlags.stream && !bodySuppressFlags.tui;
    latestCtxRef.current.setActiveBodySubscriptionSuppressed(suppress);
  }, [bodySuppressFlags.stream, bodySuppressFlags.tui]);

  const setHasVisibleStreamPane = useCallback((hasStream: boolean, hasTui: boolean) => {
    setBodySuppressFlags((prev) =>
      prev.stream === hasStream && prev.tui === hasTui ? prev : { stream: hasStream, tui: hasTui },
    );
  }, []);

  const refreshTargets = useCallback(async () => {
const anchor = anchorSessionRef.current;
return (!anchor) ? (() => { return; })() : (async () => {
const resp = await latestCtxRef.current.requestRemoteWindowTargets(anchor.id);
return (anchor.id !== anchorSessionRef.current?.id || anchor.hostId !== anchorSessionRef.current.hostId) ? (() => { return; })() : (async () => {
setCatalog({ sessionId: anchor.id, hostId: anchor.hostId, targets: resp.targets });
})();
})();
}, []);

  useEffect(() => {
setCatalog(undefined);
return (!anchorSession) ? (() => { return; })() : (() => {
void refreshTargets().catch(() => {});
})();
}, [anchorSession?.id, anchorSession?.hostId, refreshTargets]);

  const stopWindowStream = useCallback(async (windowId: string) => {
const current = windowStreamsRef.current[windowId];
return (!current) ? (() => { return; })() : (async () => {
const anchor = anchorSessionRef.current;
return (!anchor) ? (() => { throw new Error('串流连接已断开，无法确认远端资源已释放。'); })() : (async () => {
const { cleanup } = await latestCtxRef.current.stopRemoteWindowStream(anchor.id, current.session.streamId);
return (cleanup.status !== 'released' && cleanup.status !== 'absent') ? (() => {
      throw new Error(cleanup.errors[0]?.message || '远端未确认释放串流资源。');
    })() : (async () => {
setWindowStreams((prev) => {
return (prev[windowId]?.session.streamId !== current.session.streamId) ? (() => { return prev; })() : (() => {
const next = { ...prev };
delete next[windowId];
return next;
})();
});
})();
})();
})();
}, []);

  const startWindowStream = useCallback(
    async (windowId: string, targetId: string, preset: StreamQualityPreset) => {
const anchor = anchorSessionRef.current;
const current = catalogRef.current;
return (!anchor || current?.sessionId !== anchor.id || current.hostId !== anchor.hostId) ? (() => { throw new Error('主机已变化，请刷新窗口列表'); })() : (async () => {
const target = current.targets.find((t) => t.streamTargetId === targetId);
return (!target) ? (() => { throw new Error('所选窗口已关闭，请刷新窗口列表'); })() : (openWorkspace) ? (() => { return openWorkspace(anchor, target, preset); })() : (async () => {
await stopWindowStream(windowId);
const streamId = `stream-${windowId}-${Date.now()}`;
const videoProfile = buildRemoteWindowVideoProfile(mapPresetToPreference(preset));
setWindowStreams((prev) => ({
        ...prev,
        [windowId]: {
          session: {
            windowId,
            streamId,
            targetWindowId: target.streamTargetId,
            targetTitle: target.videoTarget.ownerName?.trim() || target.videoTarget.title || target.streamTargetId,
            status: 'negotiating',
            qualityPreset: preset,
            fps: preset === 'quality' ? 45 : 60,
          },
          target,
          mediaStream: null,
        },
      }));
const result = await latestCtxRef.current.requestRemoteWindowStreamStart(
        anchor.id,
        target,
        streamId,
        { videoProfile, purpose: 'focus' },
      );
setWindowStreams((prev) => {
const existing = prev[windowId];
return (!existing || existing.session.streamId !== streamId) ? (() => { return prev; })() : (() => {
return {
          ...prev,
          [windowId]: {
            ...existing,
            session: {
              ...existing.session,
              status: 'streaming',
            },
            mediaStream: result.mediaStream ?? null,
            canvasLayout: result.started.canvasLayout,
          },
        };
})();
});
})();
})();
},
    [stopWindowStream, openWorkspace],
  );

  const setStreamQuality = useCallback(
    async (windowId: string, preset: StreamQualityPreset) => {
const anchor = anchorSessionRef.current;
const current = windowStreamsRef.current[windowId];
return (!anchor || !current) ? (() => { throw new Error('当前没有可调节画质的串流。'); })() : (async () => {
const videoProfile = buildRemoteWindowVideoProfile(mapPresetToPreference(preset));
const result = await latestCtxRef.current.updateRemoteWindowStreamQuality(anchor.id, {
        streamId: current.session.streamId,
        targetId: current.target.streamTargetId,
        streamGroupId: current.session.streamId,
        mediaPlan: STREAM_MEDIA_PLAN.id,
        mediaPlanVersion: STREAM_MEDIA_PLAN.version,
        revision: ++qualityRevisionRef.current,
        videoProfile,
      });
return (result.status !== 'applied') ? (() => {
        throw new Error(result.error?.message || '远端未确认完整应用画质设置。');
      })() : (async () => {
setWindowStreams((prev) => {
const existing = prev[windowId];
return (existing?.session.streamId !== current.session.streamId) ? (() => { return prev; })() : (() => {
return {
          ...prev,
          [windowId]: {
            ...existing,
            session: {
              ...existing.session,
              qualityPreset: preset,
              fps: preset === 'quality' ? 45 : 60,
            },
          },
        };
})();
});
})();
})();
},
    [],
  );

  const sendTouchEvent = useCallback((windowId: string, payload: StreamTouchPayload) => {
const anchor = anchorSessionRef.current;
const current = windowStreamsRef.current[windowId];
return (!anchor || !current) ? (() => { return; })() : (() => {
const source = resolveRemoteWindowSourceRect(current.target);
const point = {
      x: source.x + payload.normalizedX * source.width,
      y: source.y + payload.normalizedY * source.height,
      normalizedX: payload.normalizedX,
      normalizedY: payload.normalizedY,
    };
latestCtxRef.current.sendRemoteWindowInput(anchor.id, {
      streamId: current.session.streamId,
      targetId: current.target.streamTargetId,
      layoutGeneration: current.canvasLayout?.layoutGeneration,
      event:
        payload.kind === 'tap' || payload.kind === 'right-click'
          ? {
              kind: 'click',
              pointerId: 1,
              button: payload.kind === 'right-click' ? 'right' : 'left',
              ...point,
            }
          : payload.kind === 'scroll'
            ? {
                kind: 'scroll',
                unit: 'pixel',
                deltaX: payload.deltaX ?? 0,
                deltaY: payload.deltaY ?? 0,
                moveCursor: false,
                ...point,
              }
            : {
                kind: 'pointer',
                phase: 'move',
                pointerId: 1,
                button: 'none',
                buttons: 0,
                ...point,
              },
    });
})();
}, []);

  const sendKeyInput = useCallback((windowId: string, textOrKey: string) => {
const anchor = anchorSessionRef.current;
const current = windowStreamsRef.current[windowId];
return (!anchor || !current) ? (() => { return; })() : (() => {
const seqEvents = buildRemoteWindowKeyInputEventsFromSequence(textOrKey);
const events =
      seqEvents.length > 0 ? seqEvents : buildRemoteWindowTextInputEvents(textOrKey);
for (const ev of events) {
      latestCtxRef.current.sendRemoteWindowInput(anchor.id, {
        streamId: current.session.streamId,
        targetId: current.target.streamTargetId,
        event: ev,
      });
    }
})();
}, []);

  const resizeTarget = useCallback((windowId: string, width: number, height: number) => {
const anchor = anchorSessionRef.current;
const current = windowStreamsRef.current[windowId];
return (!anchor || !current) ? (() => { return; })() : (() => {
latestCtxRef.current.resizeRemoteWindowTarget(anchor.id, {
      streamId: current.session.streamId,
      targetId: current.target.streamTargetId,
      event: {
        kind: 'window-resize',
        width,
        height,
      },
    });
})();
}, []);

  const snapshot = useMemo<StreamRuntimeSnapshot>(() => {
    const targets = catalog && catalog.sessionId === anchorSession?.id && catalog.hostId === anchorSession.hostId ? catalog.targets : [];
    const availableTargets: StreamTargetItem[] = targets.map((t) => ({
      targetWindowId: t.streamTargetId,
      title: t.videoTarget.ownerName?.trim() || t.videoTarget.title || t.streamTargetId,
      resolution: `${t.videoTarget.windowBoundsTopLeftPx.width}×${t.videoTarget.windowBoundsTopLeftPx.height}`,
      appName: t.videoTarget.ownerName,
    }));
    const activeStreamByWindow: Record<string, ActiveStreamSession> = {};
    for (const [winId, rec] of Object.entries(windowStreams)) {
      activeStreamByWindow[winId] = rec.session;
    }
    return Object.freeze({
      mode: 'live' as const,
      connectionReady: Boolean(anchorSession),
      availableTargets: Object.freeze(availableTargets),
      activeStreamByWindow: Object.freeze(activeStreamByWindow),
    });
  }, [anchorSession, catalog, windowStreams]);

  const snapshotRef = useRef<StreamRuntimeSnapshot>(snapshot);
  snapshotRef.current = snapshot;

  useEffect(() => {
    for (const listener of Array.from(listenersRef.current)) {
      listener();
    }
  }, [snapshot]);

  const streamRuntimePort = useMemo<StreamRuntimePort>(
    () => ({
      getSnapshot: () => snapshotRef.current,
      subscribe: (listener) => {
        listenersRef.current.add(listener);
        return () => {
          listenersRef.current.delete(listener);
        };
      },
      refreshTargets,
      startWindowStream,
      stopWindowStream,
      setStreamQuality,
      sendTouchEvent,
      sendKeyInput,
      resizeTarget,
      renderStage: ({ windowId, focused, touchMode, zoomScale }): ReactElement | null => {
const record = windowStreamsRef.current[windowId];
return (!record) ? (() => { return null; })() : (() => {
return (
          <StreamVideoSurface
            windowId={windowId}
            record={record}
            focused={focused}
            touchMode={touchMode}
            zoomScale={zoomScale}
            onSendTouch={sendTouchEvent}
          />
        );
})();
},
    }),
    [
      refreshTargets,
      resizeTarget,
      sendKeyInput,
      sendTouchEvent,
      setStreamQuality,
      startWindowStream,
      stopWindowStream,
    ],
  );

  return {
    streamRuntimePort,
    setHasVisibleStreamPane,
  };
}
