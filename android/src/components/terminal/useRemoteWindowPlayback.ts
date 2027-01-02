import { FOREGROUND_MEDIA_HEALTH_ROWS, PLAYBACK_REARM_SCHEDULE_TABLE } from './useRemoteWindowPlayback.tables.generated';
// @policy-pep
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import type {
  DecodedFrameCommit,
  RemoteWindowMediaActivitySample,
  RemoteWindowPlaybackBinding,
} from '../../lib/remote-window-receiver-runtime';
import { subscribeNativeForegroundResume, subscribeNativeNetworkChange } from '../../lib/native-lifecycle-channel';
import {
  markForegroundResumeFirstFrame,
  markForegroundResumeMediaState,
  markForegroundResumeWebRtcStart,
} from '../../lib/foreground-resume-telemetry';
import { recordClientFailureTelemetry } from '../../lib/client-failure-telemetry';

export type PlaybackRearmScheduleAction = 'skip' | 'schedule';

export interface PlaybackRearmScheduleRow {
  readonly blockedByHiddenDocument: boolean;
  readonly timerPending: boolean | undefined;
  readonly blockedByCooldown: boolean | undefined;
  readonly action: PlaybackRearmScheduleAction;
}

export interface PlaybackRearmScheduleInput {
  readonly blockedByHiddenDocument: boolean;
  readonly timerPending: boolean;
  readonly blockedByCooldown: boolean;
}

export function decidePlaybackRearmSchedule(
  input: PlaybackRearmScheduleInput,
  table: readonly PlaybackRearmScheduleRow[] = PLAYBACK_REARM_SCHEDULE_TABLE,
): PlaybackRearmScheduleAction {
  return decideWorkspaceExact(table, {
    blockedByHiddenDocument: input.blockedByHiddenDocument,
    timerPending: input.timerPending,
    blockedByCooldown: input.blockedByCooldown,
  }).action;
}

export { PLAYBACK_REARM_SCHEDULE_TABLE };

export interface RemoteWindowVideoDebugSnapshot {
  attached: boolean;
  visible: boolean;
  readyState: number;
  paused: boolean;
  videoWidth: number;
  videoHeight: number;
  playAttempts: number;
  playAccepted: number;
  playRejected: number;
  framesReceived: number;
  lastEvent: string;
  lastError: string;
  updatedAt: number | null;
  trackAttachedAt: number | null;
  decodedFirstFrameAt: number | null;
  playingAt: number | null;
}

export interface RemoteWindowLiveDiagnostics {
  sampledAt: number;
  currentTime: number;
  paused: boolean;
  readyState: number;
  videoWidth: number;
  videoHeight: number;
  framesReceived: number;
  trackState: string;
  trackMuted: boolean;
  epoch: number;
  streamId: string | null;
}

export interface RemoteWindowDecodedFrame {
  video: HTMLVideoElement;
  lane: 'focus' | 'overview';
  presentedFrames?: number;
}

export interface UseRemoteWindowPlaybackOptions {
  receiverMediaStream: MediaStream | null;
  overviewMediaStream: MediaStream | null;
  receiverPlaybackBinding?: RemoteWindowPlaybackBinding | null;
  overviewPlaybackBinding?: RemoteWindowPlaybackBinding | null;
  streamStatus: string | null;
  streamId: string | null;
  videoPaused?: boolean;
  isCandidate?: boolean;
  videoElementRef: RefObject<HTMLVideoElement | null>;
  overviewVideoElementRef: RefObject<HTMLVideoElement | null>;
  onVideoDebug?: (snapshot: RemoteWindowVideoDebugSnapshot) => void;
  onDecodedFrameSize?: (size: { width: number; height: number }) => void;
  onFirstDecodedFrame?: (info: { streamId: string; width: number; height: number }) => void;
  onProjectionError?: (message: string) => void;
  commitDecodedFrame?: (commit: DecodedFrameCommit) => boolean;
  readMediaActivityRef?: RefObject<(() => Promise<RemoteWindowMediaActivitySample | null>) | null>;
}


function observePlayback(frames: number, resumed: boolean) {
  return {
    baselineFrames: frames,
    resumed,
    keyframeRequested: false,
    stalled: 0,
    fault: 'hold' as typeof FOREGROUND_MEDIA_HEALTH_ROWS[number]['op'],
    previousActivity: null as RemoteWindowMediaActivitySample | null,
    readingActivity: 0,
  };
}

export function useRemoteWindowPlayback({
  receiverMediaStream,
  overviewMediaStream,
  receiverPlaybackBinding = null,
  overviewPlaybackBinding = null,
  streamStatus,
  streamId,
  videoPaused = false,
  isCandidate = false,
  videoElementRef,
  overviewVideoElementRef,
  onVideoDebug,
  onDecodedFrameSize,
  onFirstDecodedFrame,
  onProjectionError,
  commitDecodedFrame,
  readMediaActivityRef,
}: UseRemoteWindowPlaybackOptions) {
  const [videoHasPlayed, setVideoHasPlayed] = useState(false);
  const videoHasPlayedRef = useRef(false);
  const [hasDecodedFrame, setHasDecodedFrame] = useState(false);
  const hasDecodedFrameRef = useRef(false);
  const [renderedFps, setRenderedFps] = useState<number | null>(null);
  const [liveDiagnostics, setLiveDiagnostics] = useState<RemoteWindowLiveDiagnostics | null>(null);
  const [videoDebugSnapshot, setVideoDebugSnapshot] = useState<RemoteWindowVideoDebugSnapshot | null>(null);
  const renderedFrameWindowRef = useRef<{ timestamps: number[]; lastPresentedFrames: number | null; lastPublishAt: number }>({
    timestamps: [],
    lastPresentedFrames: null,
    lastPublishAt: 0,
  });
  const frameCallbackRef = useRef<{ video: HTMLVideoElement; callbackId: number } | null>(null);
  const overviewFrameCallbackRef = useRef<{ video: HTMLVideoElement; callbackId: number } | null>(null);
  const decodedFrameSubscribersRef = useRef(new Set<(frame: RemoteWindowDecodedFrame) => void>());
  const sampleMediaHealthRef = useRef<(() => void) | null>(null);
  const immediateHealthTimerRef = useRef<number | null>(null);
  // Reattaching a retained receiver must not reuse frame IDs already committed to it.
  const decodedFrameIds = useRef({ focus: 0, overview: 0 });
  const playbackEpochRef = useRef(0);
  const overviewEpochRef = useRef(0);
  const playbackBindingRef = useRef<{
    epoch: number;
    stream: MediaStream;
    track: MediaStreamTrack | null;
    trackId: string | null;
  } | null>(null);
  const overviewPlaybackBindingRef = useRef<{
    epoch: number;
    stream: MediaStream;
    track: MediaStreamTrack | null;
  } | null>(null);
  const acceptFrame = useCallback((
    lane: RemoteWindowDecodedFrame['lane'], binding: RemoteWindowPlaybackBinding | null | undefined,
    stream: MediaStream, track: MediaStreamTrack | null, width: number, height: number,
  ) => (!binding) ? (!commitDecodedFrame) : (binding.streamId !== streamId || binding.lane !== lane || binding.mediaStream !== stream
      || binding.trackId !== track?.id) ? (false) : (!commitDecodedFrame) ? (true) : (commitDecodedFrame({
      streamId: binding.streamId, mediaPlanVersion: binding.mediaPlanVersion, lane,
      mediaEpoch: binding.mediaEpoch, trackId: binding.trackId, frameId: ++decodedFrameIds.current[lane], width, height,
    })), [commitDecodedFrame, streamId]);
  const playbackStatsRef = useRef({
    playAttempts: 0,
    playAccepted: 0,
    playRejected: 0,
    framesReceived: 0,
    lastError: '-',
    trackAttachedAt: null as number | null,
    decodedFirstFrameAt: null as number | null,
    playingAt: null as number | null,
  });
  const resumeRearmTimerRef = useRef<number | null>(null);
  const lastRearmAtRef = useRef(0);
  const resumeHealth = useRef<ReturnType<typeof observePlayback> | null>(null);
  const streamStatusRef = useRef(streamStatus);
  streamStatusRef.current = streamStatus;

  const updateVisibility = useCallback((visible: boolean) => {
    videoHasPlayedRef.current = visible;
    setVideoHasPlayed(visible);
        if ((!visible)) {
    hasDecodedFrameRef.current = false;
    setHasDecodedFrame(false);
    }
  }, []);

  const publishDebugSnapshot = useCallback((lastEvent: string, options?: { visible?: boolean; error?: string }) => {
    const video = videoElementRef.current;
    const stats = playbackStatsRef.current;
        if ((options?.error)) stats.lastError = options.error;
    const snapshot: RemoteWindowVideoDebugSnapshot = {
      attached: Boolean(video && receiverMediaStream && video.srcObject === receiverMediaStream),
      visible: options?.visible ?? videoHasPlayedRef.current,
      readyState: video?.readyState ?? 0,
      paused: video?.paused ?? true,
      videoWidth: video?.videoWidth ?? 0,
      videoHeight: video?.videoHeight ?? 0,
      playAttempts: stats.playAttempts,
      playAccepted: stats.playAccepted,
      playRejected: stats.playRejected,
      framesReceived: stats.framesReceived,
      lastEvent,
      lastError: stats.lastError,
      updatedAt: Date.now(),
      trackAttachedAt: stats.trackAttachedAt,
      decodedFirstFrameAt: stats.decodedFirstFrameAt,
      playingAt: stats.playingAt,
    };
    setVideoDebugSnapshot(snapshot);
    onVideoDebug?.(snapshot);
  }, [onVideoDebug, receiverMediaStream, videoElementRef]);

  const isCurrentPlayback = useCallback((
    video: HTMLVideoElement,
    stream: MediaStream,
    track: MediaStreamTrack | null,
    epoch: number,
  ) => {
    const binding = playbackBindingRef.current;
    return playbackEpochRef.current === epoch
      && binding?.epoch === epoch
      && binding.stream === stream
      && binding.track === track
      && (!receiverPlaybackBinding
        || (receiverPlaybackBinding.mediaStream === stream
          && receiverPlaybackBinding.trackId === (track?.id || '')))
      && videoElementRef.current === video
      && video.srcObject === stream;
  }, [receiverPlaybackBinding, videoElementRef]);

  const reveal = useCallback((
    video: HTMLVideoElement,
    stream: MediaStream,
    track: MediaStreamTrack | null,
    epoch: number,
    lastEvent = 'playing',
  ) => (!isCurrentPlayback(video, stream, track, epoch)) ? undefined : (() => {
playbackStatsRef.current.playingAt ??= Date.now();
updateVisibility(true);
publishDebugSnapshot(lastEvent, { visible: true });
})(), [isCurrentPlayback, publishDebugSnapshot, updateVisibility]);

  const cancelFrameCallback = useCallback((
    ref: { current: { video: HTMLVideoElement; callbackId: number } | null },
  ) => {
    const scheduled = ref.current;
    ref.current = null;
        if ((scheduled)) scheduled.video.cancelVideoFrameCallback?.(scheduled.callbackId);
  }, []);

  const cancelPlaybackFrameCallback = useCallback(() => {
    cancelFrameCallback(frameCallbackRef);
  }, [cancelFrameCallback]);
  const cancelOverviewFrameCallback = useCallback(() => {
    cancelFrameCallback(overviewFrameCallbackRef);
  }, [cancelFrameCallback]);

  const requestPlayback = useCallback((
    stream: MediaStream,
    epoch: number,
    boundTrack: MediaStreamTrack | null = null,
  ) => {
const videoElement = videoElementRef.current;
if ((!videoElement)) {
  publishDebugSnapshot('play-missing-video');
  return;
}
{
  const video = videoElement;
  video.autoplay = true;
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.controls = false;
    if ((video.srcObject !== stream)) video.srcObject = stream;
  const track = boundTrack ?? (typeof stream.getVideoTracks === 'function'
        ? stream.getVideoTracks()[0] || null
        : null);
  const requestFrame = (video as HTMLVideoElement & {
        requestVideoFrameCallback?: (callback: (now: number, metadata: unknown) => void) => number;
        }).requestVideoFrameCallback;
    if ((receiverPlaybackBinding && typeof requestFrame !== 'function')) {
    onProjectionError?.('remote window decoded-frame callback is unavailable');
    return;
  }
  {
        if ((typeof requestFrame === 'function' && !frameCallbackRef.current)) {
    let lastFrameWidth = 0;
    let lastFrameHeight = 0;
          function scheduleNextFrame() {
        if ((!isCurrentPlayback(video, stream, track, epoch))) return undefined;
    {
      const nextRequestFrame = (video as HTMLVideoElement & {
                requestVideoFrameCallback?: (callback: (now: number, metadata: unknown) => void) => number;
              }).requestVideoFrameCallback;
            if ((typeof nextRequestFrame === 'function')) frameCallbackRef.current = {
        video,
        callbackId: nextRequestFrame.call(video, onVideoFrame),
      }; else frameCallbackRef.current = null;
    }
    }
          function onVideoFrame(_now: number, metadata: unknown) {
        if ((!isCurrentPlayback(video, stream, track, epoch))) return undefined;
    {
            if ((frameCallbackRef.current?.video === video)) frameCallbackRef.current = null;
      const width = video.videoWidth;
      const height = video.videoHeight;
      const decodedFrameValid = video.readyState >= 2 && width > 0 && height > 0;
            if ((decodedFrameValid && !acceptFrame('focus', receiverPlaybackBinding, stream, track, width, height))) {
        if ((hasDecodedFrameRef.current || videoHasPlayedRef.current)) { updateVisibility(false); }
        scheduleNextFrame();
        return;
      }
            if (((decodedFrameValid || (!receiverPlaybackBinding && !commitDecodedFrame && width > 0 && height > 0))
                && (width !== lastFrameWidth || height !== lastFrameHeight))) {
      lastFrameWidth = width;
      lastFrameHeight = height;
      onDecodedFrameSize?.({ width, height });
      }
            if ((decodedFrameValid)) {
        const presentedFrames = typeof metadata === 'object' && metadata !== null
          && 'presentedFrames' in metadata && typeof metadata.presentedFrames === 'number'
          ? metadata.presentedFrames
          : undefined;
        decodedFrameSubscribersRef.current.forEach((subscriber) => subscriber({ video, lane: 'focus', presentedFrames }));
                if ((!isCurrentPlayback(video, stream, track, epoch))) return;
        const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const fpsState = renderedFrameWindowRef.current;
                if ((presentedFrames === undefined || presentedFrames !== fpsState.lastPresentedFrames)) {
        fpsState.lastPresentedFrames = presentedFrames ?? fpsState.lastPresentedFrames;
        fpsState.timestamps.push(nowMs);
        const cutoff = nowMs - 1000;
        while (fpsState.timestamps.length > 0 && fpsState.timestamps[0] < cutoff) fpsState.timestamps.shift();
                if ((nowMs - fpsState.lastPublishAt >= 500 && fpsState.timestamps.length >= 2)) {
        const spanMs = Math.max(1, nowMs - fpsState.timestamps[0]);
        const measuredFps = Math.round(((fpsState.timestamps.length - 1) * 1000) / spanMs);
        fpsState.lastPublishAt = nowMs;
        setRenderedFps((prev) => (prev === measuredFps ? prev : measuredFps));
        }
        }
        playbackStatsRef.current.framesReceived += 1;
                if ((playbackStatsRef.current.decodedFirstFrameAt === null)) {
        playbackStatsRef.current.decodedFirstFrameAt = Date.now();
        // First real decoded frame is the only truth for the streaming
        // stage. Capture-started proves data left the Mac; this proves a
        // frame reached the screen surface.
        const decodedStreamId = receiverPlaybackBinding?.streamId ?? streamId;
        if ((decodedStreamId)) { onFirstDecodedFrame?.({ streamId: decodedStreamId, width, height }); }
        }
                if ((!hasDecodedFrameRef.current)) {
        hasDecodedFrameRef.current = true;
        setHasDecodedFrame(true);
        }
        if ((!videoHasPlayedRef.current)) { reveal(video, stream, track, epoch, 'frame'); }
        const received = playbackStatsRef.current.framesReceived;
                if ((received === 1 || received % 60 === 0)) publishDebugSnapshot('frame-callback');
      }
            if ((!isCurrentPlayback(video, stream, track, epoch))) return undefined;
      scheduleNextFrame();
    }
    }
    frameCallbackRef.current = {
      video,
      callbackId: requestFrame.call(video, onVideoFrame),
    };
    }
    playbackStatsRef.current.playAttempts += 1;
    publishDebugSnapshot('play-request');
    const playResult = typeof video.play === 'function' ? video.play() : null;
        if ((playResult && typeof playResult.then === 'function')) {
            playResult.then(() => (!isCurrentPlayback(video, stream, track, epoch)) ? undefined : (() => {
      playbackStatsRef.current.playAccepted += 1;
      playbackStatsRef.current.playingAt ??= Date.now();
      if ((!receiverPlaybackBinding && !commitDecodedFrame)) { reveal(video, stream, track, epoch, 'play-resolved'); }
      publishDebugSnapshot('play-resolved');
      })()).catch((error) => (!isCurrentPlayback(video, stream, track, epoch)) ? undefined : (() => {
      playbackStatsRef.current.playRejected += 1;
      publishDebugSnapshot('play-rejected', {
                error: error instanceof Error ? error.message : String(error || 'play rejected'),
              });
      })());
      return;
    }
    publishDebugSnapshot('play-sync-pending');
  }
}
}, [
    acceptFrame,
    updateVisibility,
    isCurrentPlayback,
    onDecodedFrameSize,
    onFirstDecodedFrame,
    commitDecodedFrame,
    receiverPlaybackBinding,
    streamId,
    onProjectionError,
    publishDebugSnapshot,
    reveal,
    videoElementRef,
  ]);

  const requestBoundPlayback = useCallback(() => {
const binding = playbackBindingRef.current;
if ((!binding)) {
  publishDebugSnapshot('play-missing-binding');
  return;
}
requestPlayback(binding.stream, binding.epoch, binding.track);
}, [publishDebugSnapshot, requestPlayback]);

  const requestOverviewPlayback = useCallback(() => {
const overviewVideo = overviewVideoElementRef.current;
if ((!overviewVideo || !overviewMediaStream)) return undefined;
{
  const epoch = ++overviewEpochRef.current;
  cancelOverviewFrameCallback();
  const track = overviewMediaStream.getVideoTracks?.()[0] || null;
  overviewPlaybackBindingRef.current = {
        epoch,
        stream: overviewMediaStream,
        track,
      };
  overviewVideo.autoplay = true;
  overviewVideo.muted = true;
  overviewVideo.defaultMuted = true;
  overviewVideo.playsInline = true;
  overviewVideo.controls = false;
    if ((overviewVideo.srcObject !== overviewMediaStream)) overviewVideo.srcObject = overviewMediaStream;
  const isCurrentOverviewPlayback = () => {
        const binding = overviewPlaybackBindingRef.current;
        return overviewEpochRef.current === epoch
          && binding?.epoch === epoch
          && binding.stream === overviewMediaStream
          && binding.track === track
          && overviewVideoElementRef.current === overviewVideo
          && overviewVideo.srcObject === overviewMediaStream;
      };
  const requestFrame = (overviewVideo as HTMLVideoElement & {
        requestVideoFrameCallback?: (callback: (now: number, metadata: unknown) => void) => number;
      }).requestVideoFrameCallback;
    if ((typeof requestFrame !== 'function')) {
    onProjectionError?.('remote window decoded-frame callback is unavailable');
    return;
  }
  {
    const onOverviewFrame = (_now: number, metadata: unknown) => (!isCurrentOverviewPlayback()) ? undefined : (() => {
        if ((overviewFrameCallbackRef.current?.video === overviewVideo)) overviewFrameCallbackRef.current = null;
    const width = overviewVideo.videoWidth;
    const height = overviewVideo.videoHeight;
        if ((overviewVideo.readyState >= 2 && width > 0 && height > 0
            && acceptFrame('overview', overviewPlaybackBinding, overviewMediaStream, track, width, height))) {
    const presentedFrames = typeof metadata === 'object' && metadata !== null
      && 'presentedFrames' in metadata && typeof metadata.presentedFrames === 'number'
      ? metadata.presentedFrames
      : undefined;
    decodedFrameSubscribersRef.current.forEach((subscriber) => subscriber({
      video: overviewVideo,
      lane: 'overview',
      presentedFrames,
    }));
    }
        if ((!isCurrentOverviewPlayback())) return undefined;
    {
      const nextRequestFrame = (overviewVideo as HTMLVideoElement & {
              requestVideoFrameCallback?: (callback: (now: number, metadata: unknown) => void) => number;
            }).requestVideoFrameCallback;
            if ((typeof nextRequestFrame === 'function')) overviewFrameCallbackRef.current = {
        video: overviewVideo,
        callbackId: nextRequestFrame.call(overviewVideo, onOverviewFrame),
      };
    }
    })();
    overviewFrameCallbackRef.current = {
          video: overviewVideo,
          callbackId: requestFrame.call(overviewVideo, onOverviewFrame),
        };
    const playResult = typeof overviewVideo.play === 'function' ? overviewVideo.play() : null;
        if ((playResult && typeof playResult.catch === 'function')) playResult.catch((error) => (!isCurrentOverviewPlayback()) ? undefined : (() => {
    onProjectionError?.(
              `remote window overview playback was rejected: ${error instanceof Error ? error.message : String(error || 'play rejected')}`,
            );
    })());
  }
}
}, [
    acceptFrame,
    cancelOverviewFrameCallback,
    overviewMediaStream,
    overviewPlaybackBinding,
    overviewVideoElementRef,
    onProjectionError,
  ]);

  const rearmBoundPlayback = useCallback((forceReattach = false) => {
const binding = playbackBindingRef.current;
if ((!binding)) {
  publishDebugSnapshot('rearm-missing-binding');
  return;
}
{
  cancelPlaybackFrameCallback();
  cancelOverviewFrameCallback();
  const epoch = ++playbackEpochRef.current;
  playbackBindingRef.current = { ...binding, epoch };
  if ((forceReattach && videoElementRef.current && videoElementRef.current.srcObject === binding.stream)) {
    videoElementRef.current.srcObject = null;
  }
  requestPlayback(binding.stream, epoch, binding.track);
  requestOverviewPlayback();
}
}, [
    cancelOverviewFrameCallback,
    cancelPlaybackFrameCallback,
    publishDebugSnapshot,
    requestOverviewPlayback,
    requestPlayback,
    videoElementRef,
  ]);

  const restoreRetainedPlayback = useCallback((visible: boolean) => {
    const epoch = playbackEpochRef.current;
    playbackBindingRef.current = receiverMediaStream ? {
      epoch,
      stream: receiverMediaStream,
      track: receiverMediaStream.getVideoTracks?.()[0] || null,
      trackId: receiverMediaStream.getVideoTracks?.()[0]?.id || null,
    } : null;
    updateVisibility(visible);
    // The retained image can be visible even after invalidatePlayback cancelled
    // its frame callback. Restore observation for the new playback epoch.
        if ((receiverMediaStream)) {
    resumeHealth.current = document.visibilityState === 'hidden'
      ? null : observePlayback(playbackStatsRef.current.framesReceived, false);
    requestPlayback(receiverMediaStream, epoch);
    }
        if ((overviewMediaStream)) requestOverviewPlayback();
  }, [
    overviewMediaStream,
    receiverMediaStream,
    requestOverviewPlayback,
    requestPlayback,
    updateVisibility,
  ]);

  const invalidatePlayback = useCallback(() => {
    resumeHealth.current = null;
    playbackEpochRef.current += 1;
    overviewEpochRef.current += 1;
    cancelPlaybackFrameCallback();
    cancelOverviewFrameCallback();
  }, [cancelOverviewFrameCallback, cancelPlaybackFrameCallback]);

  useEffect(() => {
const video = videoElementRef.current;
if ((!video)) return undefined;
{
  const epoch = ++playbackEpochRef.current;
  cancelPlaybackFrameCallback();
  updateVisibility(false);
  renderedFrameWindowRef.current = { timestamps: [], lastPresentedFrames: null, lastPublishAt: 0 };
  setRenderedFps(null);
  playbackStatsRef.current = {
        playAttempts: 0,
        playAccepted: 0,
        playRejected: 0,
        framesReceived: 0,
        lastError: '-',
        trackAttachedAt: receiverMediaStream ? Date.now() : null,
        decodedFirstFrameAt: null,
        playingAt: null,
      };
    if ((!receiverMediaStream)) {
    playbackBindingRef.current = null;
        if ((video.srcObject !== null)) video.srcObject = null;
    return;
  }
  {
    const track = receiverMediaStream.getVideoTracks?.()[0] || null;
    playbackBindingRef.current = {
          epoch,
          stream: receiverMediaStream,
          track,
          trackId: track?.id || null,
        };
    requestPlayback(receiverMediaStream, epoch, track);
    let wasVisible = typeof document === 'undefined' || document.visibilityState !== 'hidden';
    resumeHealth.current = wasVisible ? observePlayback(0, false) : null;
    const scheduleRearm = (nativeResume = false, preserveBaseline = false) => {
      const nowMs = Date.now();
      const action = decidePlaybackRearmSchedule({
        blockedByHiddenDocument: !nativeResume && typeof document !== 'undefined' && document.visibilityState === 'hidden',
        timerPending: resumeRearmTimerRef.current !== null,
        blockedByCooldown: !preserveBaseline && lastRearmAtRef.current > 0 && nowMs - lastRearmAtRef.current < 250,
      });
      if (action === 'skip') return undefined;
      resumeRearmTimerRef.current = window.setTimeout(() => {
        resumeRearmTimerRef.current = null;
        lastRearmAtRef.current = Date.now();
        wasVisible = true;
        const status = streamStatusRef.current;
        if (((status === 'streaming' || status === 'awaiting-first-data' || status === 'awaiting-first-frame')
          && playbackBindingRef.current?.stream === receiverMediaStream)) {
          const currentHealth = resumeHealth.current;
          if ((preserveBaseline
            && currentHealth
            && currentHealth.baselineFrames === playbackStatsRef.current.framesReceived
            && currentHealth.previousActivity !== null)) currentHealth.resumed = true;
          else resumeHealth.current = observePlayback(playbackStatsRef.current.framesReceived, true);
          rearmBoundPlayback();
          if ((immediateHealthTimerRef.current !== null)) window.clearTimeout(immediateHealthTimerRef.current);
          immediateHealthTimerRef.current = window.setTimeout(() => {
            immediateHealthTimerRef.current = null;
            sampleMediaHealthRef.current?.();
          }, 150);
        }
      }, 0);
      return undefined;
    };
    const onVisibilityChange = () => (document.visibilityState === 'hidden') ? (() => {
            wasVisible = false;
            lastRearmAtRef.current = 0;
            if ((resumeRearmTimerRef.current !== null)) { window.clearTimeout(resumeRearmTimerRef.current); }
            resumeRearmTimerRef.current = null;
            if ((immediateHealthTimerRef.current !== null)) { window.clearTimeout(immediateHealthTimerRef.current); }
            immediateHealthTimerRef.current = null;
            resumeHealth.current = null;
            return;
          })() : (() => {
    if ((!wasVisible)) { scheduleRearm(); }
    })();
    const onPageShow = () => scheduleRearm();
    const onFocus = () => scheduleRearm();
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('focus', onFocus);
    const unsubscribeNativeResume = subscribeNativeForegroundResume(() => scheduleRearm(true, false));
    const unsubscribeNativeNetwork = subscribeNativeNetworkChange(() => scheduleRearm(true, true));
    const pollTimer = window.setInterval(() => {
                    if ((videoElementRef.current?.srcObject === receiverMediaStream)) publishDebugSnapshot('play-poll');
        }, 350);
    const stopTimer = window.setTimeout(() => window.clearInterval(pollTimer), 5000);
    return () => {
                    if ((playbackEpochRef.current === epoch)) {
          playbackEpochRef.current += 1;
          playbackBindingRef.current = null;
          }
          cancelPlaybackFrameCallback();
          unsubscribeNativeResume();
          unsubscribeNativeNetwork();
          resumeHealth.current = null;
          document.removeEventListener('visibilitychange', onVisibilityChange);
          window.removeEventListener('pageshow', onPageShow);
          window.removeEventListener('focus', onFocus);
                    if ((resumeRearmTimerRef.current !== null)) {
          window.clearTimeout(resumeRearmTimerRef.current);
          resumeRearmTimerRef.current = null;
          }
                    if ((immediateHealthTimerRef.current !== null)) {
          window.clearTimeout(immediateHealthTimerRef.current);
          immediateHealthTimerRef.current = null;
          }
          window.clearInterval(pollTimer);
          window.clearTimeout(stopTimer);
          // Do NOT clear video.srcObject during transient swap/recovery cleanup so the
          // visible <video> element stays frozen on the last decoded frame until replaced
          // or explicitly cleared when receiverMediaStream becomes null.
        };
  }
}
}, [cancelPlaybackFrameCallback, publishDebugSnapshot, receiverMediaStream, rearmBoundPlayback, requestPlayback, updateVisibility, videoElementRef]);

  // Self-heal if <video> mounts or remounts on a later commit after receiverMediaStream was already set
  // (for example across foreground resume or portal remounts), so video.srcObject is never left null.
  useEffect(() => {
const video = videoElementRef.current;
if ((!video || !receiverMediaStream)) return undefined;
if ((video.srcObject === receiverMediaStream)) return undefined;
{
  const epoch = ++playbackEpochRef.current;
  cancelPlaybackFrameCallback();
  const track = receiverMediaStream.getVideoTracks?.()[0] || null;
  playbackBindingRef.current = {
        epoch,
        stream: receiverMediaStream,
        track,
        trackId: track?.id || null,
      };
  requestPlayback(receiverMediaStream, epoch, track);
}
});

  useEffect(() => {
const overviewVideo = overviewVideoElementRef.current;
if ((!overviewMediaStream)) {
  overviewEpochRef.current += 1;
  overviewPlaybackBindingRef.current = null;
  cancelOverviewFrameCallback();
    if ((overviewVideo && overviewVideo.srcObject !== null)) overviewVideo.srcObject = null;
  return;
}
requestOverviewPlayback();
return () => {
      overviewEpochRef.current += 1;
      overviewPlaybackBindingRef.current = null;
      cancelOverviewFrameCallback();
            if ((overviewVideo && overviewVideo.srcObject === overviewMediaStream)) overviewVideo.srcObject = null;
    };
}, [
    cancelOverviewFrameCallback,
    overviewMediaStream,
    overviewVideoElementRef,
    requestOverviewPlayback,
  ]);

  useEffect(() => () => {
    Object.assign(videoElementRef.current ?? {}, { srcObject: null });
  }, [videoElementRef]);

  useEffect(() => {
const waitingOrStreaming = streamStatus === 'streaming'
      || streamStatus === 'awaiting-first-data'
      || streamStatus === 'awaiting-first-frame';
if ((!waitingOrStreaming || !receiverMediaStream)) return undefined;
{
  const track = receiverMediaStream.getVideoTracks?.()[0];
  const onEnded = () => (playbackBindingRef.current?.stream !== receiverMediaStream
          || playbackBindingRef.current.track !== track
          || playbackBindingRef.current.epoch !== playbackEpochRef.current) ? undefined : (() => {
  resumeHealth.current = null;
  onProjectionError?.('remote window video track ended');
  })();
  track?.addEventListener?.('ended', onEnded);
  const runHealthSample = () => {
  const video = videoElementRef.current;
    if ((video && video.paused && !video.ended && video.srcObject === receiverMediaStream && typeof video.play === 'function')) void Promise.resolve(video.play()).catch(() => undefined);
  const next: RemoteWindowLiveDiagnostics = {
          sampledAt: Date.now(),
          currentTime: video?.currentTime ?? -1,
          paused: video?.paused ?? true,
          readyState: video?.readyState ?? -1,
          videoWidth: video?.videoWidth ?? 0,
          videoHeight: video?.videoHeight ?? 0,
          framesReceived: playbackStatsRef.current.framesReceived,
          trackState: track?.readyState ?? 'none',
          trackMuted: track?.muted ?? false,
          epoch: playbackEpochRef.current,
          streamId,
        };
  setLiveDiagnostics(next);
  const health = resumeHealth.current;
    if ((!health || playbackBindingRef.current?.stream !== receiverMediaStream)) return undefined;
  if ((videoPaused || (video?.isConnected && !video.getClientRects().length))) {
    resumeHealth.current = observePlayback(next.framesReceived, false);
    return;
  }
  if ((video?.error || track?.readyState === 'ended')) { resumeHealth.current = null; }
    if ((track?.readyState === 'ended')) onEnded(); else if ((video?.error)) onProjectionError?.(`remote window video element failed: ${video.error.message || video.error.code}`); else {
    if ((next.framesReceived !== health.baselineFrames)) {
  // Successful presentation is stronger evidence than asynchronous stats.
  if ((health.resumed)) { markForegroundResumeFirstFrame(); }
  resumeHealth.current = observePlayback(next.framesReceived, false);
  } else {
    if ((health.readingActivity && Date.now() - health.readingActivity >= 1200)) {
  // Retire the observation, not the receiver. Late samples cannot act
  // on the replacement observer, even when the track is unchanged.
  resumeHealth.current = observePlayback(next.framesReceived, health.resumed);
  publishDebugSnapshot('foreground-media-health-sample-timeout');
  } else if ((!health.readingActivity)) {
  const readActivity = readMediaActivityRef?.current;
                    if ((readActivity)) {
          health.readingActivity = Date.now();
                    void readActivity().then((sample) => (resumeHealth.current !== health || playbackBindingRef.current?.stream !== receiverMediaStream
                        || playbackStatsRef.current.framesReceived !== health.baselineFrames) ? undefined : (() => {
                    if ((health.resumed)) markForegroundResumeMediaState({
            pcState: sample?.peerConnectionState,
            iceState: sample?.iceConnectionState,
            dcState: sample?.peerChannelClosed ? 'closed' : undefined,
            trackState: track?.readyState ?? 'none',
            trackMuted: track?.muted ?? false,
          });
          const previous = health.previousActivity;
          const currentSample = sample && sample.streamId === streamId && sample.lane === 'focus'
                        && (!receiverPlaybackBinding || sample.mediaEpoch === receiverPlaybackBinding.mediaEpoch)
                        && sample.trackId === (receiverPlaybackBinding?.trackId ?? playbackBindingRef.current?.trackId);
          const sameIdentity = currentSample
                        && previous?.streamId === sample.streamId
                        && previous.mediaEpoch === sample.mediaEpoch
                        && previous.trackId === sample.trackId;
          const decoded = sameIdentity && sample?.framesDecoded !== undefined && previous?.framesDecoded !== undefined
                        && sample.framesDecoded > previous.framesDecoded;
          const packets = sample?.packetsSent;
          const priorPackets = previous?.packetsSent;
          const rtcp = sample?.framesSent === undefined && packets !== undefined && priorPackets !== undefined;
          const sent = sample?.framesSent !== undefined && previous?.framesSent !== undefined
                        && sample.framesSent > previous.framesSent;
          const unchanged = sameIdentity && sample.bytesReceived !== null && sample.bytesReceived === previous.bytesReceived;
          const advanced = rtcp && packets > priorPackets;
          const peerDead = Boolean(currentSample && (sample.peerDisconnected || sample.peerChannelClosed));
                    if ((isCandidate
                        && !hasDecodedFrameRef.current
                        && !peerDead
                        && video
                        && video.readyState >= 2
                        && video.videoWidth > 0
                        && video.videoHeight > 0
                        && (decoded || (sample?.framesDecoded ?? 0) > 0))) {
            const accepted = acceptFrame(
              'focus',
              receiverPlaybackBinding,
              receiverMediaStream,
              track ?? null,
              video!.videoWidth,
              video!.videoHeight,
            );
                        if ((accepted)) {
              playbackStatsRef.current.framesReceived += 1;
                            if ((playbackStatsRef.current.decodedFirstFrameAt === null)) {
              playbackStatsRef.current.decodedFirstFrameAt = Date.now();
              const decodedStreamId = receiverPlaybackBinding?.streamId ?? streamId;
                            if ((decodedStreamId)) onFirstDecodedFrame?.({ streamId: decodedStreamId, width: video!.videoWidth, height: video!.videoHeight });
              }
              hasDecodedFrameRef.current = true;
              setHasDecodedFrame(true);
              resumeHealth.current = observePlayback(playbackStatsRef.current.framesReceived, false);
              return;
            }
          }
          const peerUnresponsive = Boolean(
                        sameIdentity
                        && sample.peerProbeReplies !== undefined
                        && previous?.peerProbeReplies !== undefined
                        && sample.peerProbeReplies === previous.peerProbeReplies
                        && (unchanged || sample.bytesReceived === null)
                        && !decoded
                        && !sent,
                      );
          const bytesAdvanced = Boolean(
                        sameIdentity
                        && sample.bytesReceived !== null
                        && previous?.bytesReceived !== null
                        && sample.bytesReceived - previous.bytesReceived >= 1024,
                      );
          const decodeStalled = Boolean(
                        sameIdentity
                        && sample.framesDecoded !== undefined
                        && previous?.framesDecoded !== undefined
                        && sample.framesDecoded === previous.framesDecoded,
                      );
          const receiveWithoutDecode = bytesAdvanced && decodeStalled;
          const surfaceEvicted = Boolean(
                        health.resumed
                        && playbackStatsRef.current.decodedFirstFrameAt !== null
                        && (!video || video.readyState < 2 || video.videoWidth <= 0 || video.videoHeight <= 0),
                      );
          const input = peerDead ? 'peer-disconnected'
                        : surfaceEvicted ? 'resumed-surface-blank'
                        : decoded ? (health.resumed ? 'resumed-decoded-without-presentation' : 'decoded-without-presentation')
                        : unchanged && advanced ? 'rtcp-progress'
                        : unchanged && sent ? 'sent-without-receive'
                        : peerUnresponsive ? 'peer-unresponsive'
                        : receiveWithoutDecode
                          ? (health.resumed ? 'resumed-receive-without-decode' : 'receive-without-decode')
                        : currentSample && track?.muted && health.resumed && sameIdentity && unchanged && sample.bytesReceived !== null
                          ? 'resumed-muted-without-progress'
                        : currentSample && track?.muted && (!sameIdentity || unchanged || sample.bytesReceived === null)
                          ? 'muted-without-progress'
                          : 'unknown-or-quiet';
          const plan = decideWorkspaceExact(FOREGROUND_MEDIA_HEALTH_ROWS, { fact: input });
          const action = plan.op;
          health.previousActivity = sample;
          health.readingActivity = 0;
                    if ((health.fault === 'legacy' && unchanged && rtcp && packets === priorPackets && !decoded)) return undefined;
          health.stalled = action === 'hold' ? 0 : action === health.fault ? health.stalled + 1 : 1;
          health.fault = action;
                    if ((plan.probe !== null && health.stalled >= plan.probe)) {
                    if ((!health.keyframeRequested && sample?.requestKeyframe)) health.keyframeRequested = sample.requestKeyframe() !== false;
          if ((plan.rearm && health.stalled === plan.probe)) { rearmBoundPlayback(true); }
          }
                    if ((plan.restart !== null && health.stalled >= plan.restart)) {
          resumeHealth.current = null;
          markForegroundResumeWebRtcStart(input);
          recordClientFailureTelemetry({
            trigger: 'stream-stall',
            reason: input,
            extra: { action, stalled: health.stalled, resumed: health.resumed },
          });
          onProjectionError?.(
            action === 'present' || action === 'resumed-present'
              ? 'remote window video presentation stalled while decoding'
              : action === 'resumed-surface'
                ? 'remote window video surface lost after foreground resume'
              : action === 'dead-peer'
                ? (health.resumed
                    ? 'remote window video peer disconnected after foreground resume'
                    : 'remote window video peer disconnected')
                : action === 'unresponsive'
                  ? (health.resumed
                      ? 'remote window video peer unresponsive after foreground resume'
                      : 'remote window video peer unresponsive')
                  : action === 'decode-stall' || action === 'resumed-decode-stall'
                    ? (health.resumed
                        ? 'remote window video decode stalled after foreground resume'
                        : 'remote window video decode stalled while receiving data')
                  : action === 'resumed-muted'
                    ? 'remote window video track remained muted after foreground resume'
                  : health.resumed
                    ? 'remote window video receive stopped after foreground resume'
                    : 'remote window video receive stalled while sender advanced',
          );
          } else if (health.resumed && resumeHealth.current === health) {
            if (immediateHealthTimerRef.current !== null) window.clearTimeout(immediateHealthTimerRef.current);
            immediateHealthTimerRef.current = window.setTimeout(() => {
              immediateHealthTimerRef.current = null;
              sampleMediaHealthRef.current?.();
            }, 400);
          }
          })()).catch((error) => {
                                            if ((resumeHealth.current === health)) {
                      health.readingActivity = 0;
                      health.previousActivity = null;
                      health.stalled = 0;
                      publishDebugSnapshot('foreground-media-health-sample-failed', {
                        error: error instanceof Error ? error.message : String(error),
                      });
                      }
                    });
          }
  }
  }
  }
  };
  sampleMediaHealthRef.current = runHealthSample;
  const timer = window.setInterval(runHealthSample, 1000);
  return () => {
                if ((sampleMediaHealthRef.current === runHealthSample)) sampleMediaHealthRef.current = null;
        if (immediateHealthTimerRef.current !== null) {
          window.clearTimeout(immediateHealthTimerRef.current);
          immediateHealthTimerRef.current = null;
        }
        track?.removeEventListener?.('ended', onEnded);
        window.clearInterval(timer);
      };
}
}, [acceptFrame, isCandidate, onFirstDecodedFrame, onProjectionError, publishDebugSnapshot, readMediaActivityRef, rearmBoundPlayback, receiverMediaStream, receiverPlaybackBinding, streamId, streamStatus, videoElementRef, videoPaused]);

  const subscribeDecodedFrame = useCallback((callback: (frame: RemoteWindowDecodedFrame) => void) => {
    decodedFrameSubscribersRef.current.add(callback);
    return () => decodedFrameSubscribersRef.current.delete(callback);
  }, []);

  return {
    hasDecodedFrame,
    invalidatePlayback,
    liveDiagnostics,
    publishDebugSnapshot,
    rearmBoundPlayback,
    renderedFps,
    requestBoundPlayback,
    restoreRetainedPlayback,
    subscribeDecodedFrame,
    updateVisibility,
    videoDebugSnapshot,
    videoHasPlayed,
    videoHasPlayedRef,
  };
}

export { FOREGROUND_MEDIA_HEALTH_ROWS };
