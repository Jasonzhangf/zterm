import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from 'react';
import { useSession } from './contexts/SessionContext';
import {
  buildRemoteWindowKeyInputEventsFromSequence,
  buildRemoteWindowTextInputEvents,
} from './lib/remote-window-input-mapping';
import { buildRemoteWindowVideoProfile } from './lib/remote-window-video-quality';
import type {
  RemoteWindowStreamTargetManifest,
  RemoteWindowVideoPreference,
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
}

function mapPresetToPreference(preset: StreamQualityPreset): RemoteWindowVideoPreference {
  if (preset === 'quality') return 'quality';
  return 'smooth';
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
    if (!el) return;
    if (el.srcObject !== record.mediaStream) {
      el.srcObject = record.mediaStream;
    }
    if (record.mediaStream) {
      void el.play().catch(() => {});
    }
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
      onPointerMove={(event) => {
        if (touchMode !== 'direct-1x' || event.buttons === 0) return;
        const rect = event.currentTarget.getBoundingClientRect();
        const normalizedX = Math.max(
          0,
          Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)),
        );
        const normalizedY = Math.max(
          0,
          Math.min(1, (event.clientY - rect.top) / Math.max(1, rect.height)),
        );
        onSendTouch(windowId, {
          kind: 'move',
          normalizedX,
          normalizedY,
        });
      }}
      onWheel={(event) => {
        if (touchMode !== 'direct-1x') return;
        const rect = event.currentTarget.getBoundingClientRect();
        const normalizedX = Math.max(
          0,
          Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)),
        );
        const normalizedY = Math.max(
          0,
          Math.min(1, (event.clientY - rect.top) / Math.max(1, rect.height)),
        );
        onSendTouch(windowId, {
          kind: 'scroll',
          normalizedX,
          normalizedY,
          deltaX: Math.round(event.deltaX),
          deltaY: Math.round(event.deltaY),
        });
      }}
      onClick={(event) => {
        if (touchMode !== 'direct-1x') return;
        const rect = event.currentTarget.getBoundingClientRect();
        const normalizedX = Math.max(
          0,
          Math.min(1, (event.clientX - rect.left) / Math.max(1, rect.width)),
        );
        const normalizedY = Math.max(
          0,
          Math.min(1, (event.clientY - rect.top) / Math.max(1, rect.height)),
        );
        onSendTouch(windowId, {
          kind: 'tap',
          normalizedX,
          normalizedY,
        });
      }}
    >
      {record.mediaStream ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          controls={false}
          disablePictureInPicture
          poster="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7"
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

export function useLiveStreamRuntimePort(): LiveStreamRuntimeAdapterResult {
  const sessionCtx = useSession();
  const [targets, setTargets] = useState<RemoteWindowStreamTargetManifest[]>([]);
  const [windowStreams, setWindowStreams] = useState<Record<string, LiveWindowStreamRecord>>({});
  const [bodySuppressFlags, setBodySuppressFlags] = useState<{ stream: boolean; tui: boolean }>({
    stream: false,
    tui: false,
  });

  const listenersRef = useRef(new Set<() => void>());
  const latestCtxRef = useRef(sessionCtx);
  latestCtxRef.current = sessionCtx;
  const targetsRef = useRef<RemoteWindowStreamTargetManifest[]>(targets);
  targetsRef.current = targets;
  const windowStreamsRef = useRef<Record<string, LiveWindowStreamRecord>>(windowStreams);
  windowStreamsRef.current = windowStreams;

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
    if (!anchor) {
      setTargets([]);
      return;
    }
    const resp = await latestCtxRef.current.requestRemoteWindowTargets(anchor.id);
    setTargets(resp.targets || []);
  }, []);

  useEffect(() => {
    if (!anchorSession) {
      setTargets([]);
      return;
    }
    void refreshTargets().catch(() => {});
  }, [anchorSession?.id, refreshTargets]);

  const stopWindowStream = useCallback(async (windowId: string) => {
    const current = windowStreamsRef.current[windowId];
    if (!current) return;
    setWindowStreams((prev) => {
      const next = { ...prev };
      delete next[windowId];
      return next;
    });
    const anchor = anchorSessionRef.current;
    if (anchor) {
      await latestCtxRef.current
        .stopRemoteWindowStream(anchor.id, current.session.streamId)
        .catch(() => {});
    }
  }, []);

  const startWindowStream = useCallback(
    async (windowId: string, targetId: string, preset: StreamQualityPreset) => {
      const anchor = anchorSessionRef.current;
      if (!anchor) return;
      const target = targetsRef.current.find((t) => t.streamTargetId === targetId);
      if (!target) return;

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
            targetTitle: target.videoTarget.title || target.videoTarget.ownerName || target.streamTargetId,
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
        if (!existing || existing.session.streamId !== streamId) return prev;
        return {
          ...prev,
          [windowId]: {
            ...existing,
            session: {
              ...existing.session,
              status: 'streaming',
            },
            mediaStream: result.mediaStream ?? null,
          },
        };
      });
    },
    [stopWindowStream],
  );

  const setStreamQuality = useCallback(
    async (windowId: string, preset: StreamQualityPreset) => {
      const anchor = anchorSessionRef.current;
      const current = windowStreamsRef.current[windowId];
      if (!anchor || !current) return;
      const videoProfile = buildRemoteWindowVideoProfile(mapPresetToPreference(preset));
      await latestCtxRef.current.updateRemoteWindowStreamQuality(anchor.id, {
        streamId: current.session.streamId,
        targetId: current.target.streamTargetId,
        streamGroupId: current.session.streamId,
        mediaPlan: 'single-focus',
        mediaPlanVersion: 1,
        revision: 1,
        videoProfile,
      });
      setWindowStreams((prev) => {
        const existing = prev[windowId];
        if (!existing) return prev;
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
      });
    },
    [],
  );

  const sendTouchEvent = useCallback((windowId: string, payload: StreamTouchPayload) => {
    const anchor = anchorSessionRef.current;
    const current = windowStreamsRef.current[windowId];
    if (!anchor || !current) return;
    const rect = current.target.videoTarget.windowBoundsTopLeftPx;
    const x = Math.round(payload.normalizedX * rect.width);
    const y = Math.round(payload.normalizedY * rect.height);
    latestCtxRef.current.sendRemoteWindowInput(anchor.id, {
      streamId: current.session.streamId,
      targetId: current.target.streamTargetId,
      event:
        payload.kind === 'tap'
          ? {
              kind: 'click',
              pointerId: 1,
              button: 'left',
              x,
              y,
              normalizedX: payload.normalizedX,
              normalizedY: payload.normalizedY,
            }
          : payload.kind === 'scroll'
            ? {
                kind: 'scroll',
                unit: 'pixel',
                x,
                y,
                normalizedX: payload.normalizedX,
                normalizedY: payload.normalizedY,
                deltaX: payload.deltaX ?? 0,
                deltaY: payload.deltaY ?? 0,
              }
            : {
                kind: 'pointer',
                phase: 'move',
                pointerId: 1,
                button: 'none',
                buttons: 0,
                x,
                y,
                normalizedX: payload.normalizedX,
                normalizedY: payload.normalizedY,
              },
    });
  }, []);

  const sendKeyInput = useCallback((windowId: string, textOrKey: string) => {
    const anchor = anchorSessionRef.current;
    const current = windowStreamsRef.current[windowId];
    if (!anchor || !current) return;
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
  }, []);

  const resizeTarget = useCallback((windowId: string, width: number, height: number) => {
    const anchor = anchorSessionRef.current;
    const current = windowStreamsRef.current[windowId];
    if (!anchor || !current) return;
    latestCtxRef.current.resizeRemoteWindowTarget(anchor.id, {
      streamId: current.session.streamId,
      targetId: current.target.streamTargetId,
      event: {
        kind: 'window-resize',
        width,
        height,
      },
    });
  }, []);

  const snapshot = useMemo<StreamRuntimeSnapshot>(() => {
    const availableTargets: StreamTargetItem[] = targets.map((t) => ({
      targetWindowId: t.streamTargetId,
      title: t.videoTarget.title || t.videoTarget.ownerName || t.streamTargetId,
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
  }, [anchorSession, targets, windowStreams]);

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
        if (!record) return null;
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
