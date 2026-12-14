import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type {
  DecodedFrameCommit,
  RemoteWindowMediaActivitySample,
  RemoteWindowPlaybackBinding,
} from '../../lib/remote-window-receiver-runtime';
import { subscribeNativeForegroundResume } from '../../lib/native-lifecycle-channel';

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
  videoElementRef: RefObject<HTMLVideoElement | null>;
  overviewVideoElementRef: RefObject<HTMLVideoElement | null>;
  onVideoDebug?: (snapshot: RemoteWindowVideoDebugSnapshot) => void;
  onDecodedFrameSize?: (size: { width: number; height: number }) => void;
  onFirstDecodedFrame?: (info: { streamId: string; width: number; height: number }) => void;
  onProjectionError?: (message: string) => void;
  commitDecodedFrame?: (commit: DecodedFrameCommit) => boolean;
  readMediaActivityRef?: RefObject<(() => Promise<RemoteWindowMediaActivitySample | null>) | null>;
}

type ForegroundMediaHealthAction = 'healthy' | 'count-no-receive' | 'hold';
type ForegroundMediaHealthInput = 'bytes-advanced' | 'bytes-unchanged' | 'invalid-sample';

// @table:decision object=ForegroundMediaHealth module=remote_window_playback
const FOREGROUND_MEDIA_HEALTH_ROWS = Object.freeze([
  { state: 'foreground-resume', fact: 'bytes-advanced', op: 'healthy' },
  { state: 'foreground-resume', fact: 'bytes-unchanged', op: 'count-no-receive' },
  { state: 'foreground-resume', fact: 'invalid-sample', op: 'hold' },
] as const satisfies readonly { state: string; fact: ForegroundMediaHealthInput; op: ForegroundMediaHealthAction }[]);
const FOREGROUND_MEDIA_HEALTH_TABLE = Object.freeze(Object.fromEntries(
  FOREGROUND_MEDIA_HEALTH_ROWS.map((row) => [row.fact, row.op]),
) as Record<ForegroundMediaHealthInput, ForegroundMediaHealthAction>);

const FOREGROUND_NO_RECEIVE_INTERVALS = 5;

export function useRemoteWindowPlayback({
  receiverMediaStream,
  overviewMediaStream,
  receiverPlaybackBinding = null,
  overviewPlaybackBinding = null,
  streamStatus,
  streamId,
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
  const [liveDiagnostics, setLiveDiagnostics] = useState<RemoteWindowLiveDiagnostics | null>(null);
  const [videoDebugSnapshot, setVideoDebugSnapshot] = useState<RemoteWindowVideoDebugSnapshot | null>(null);
  const frameCallbackRef = useRef<{ video: HTMLVideoElement; callbackId: number } | null>(null);
  const overviewFrameCallbackRef = useRef<{ video: HTMLVideoElement; callbackId: number } | null>(null);
  const decodedFrameSubscribersRef = useRef(new Set<(frame: RemoteWindowDecodedFrame) => void>());
  const decodedFrameIdRef = useRef(0);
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
  const overviewDecodedFrameIdRef = useRef(0);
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
  const resumeHealth = useRef<{
    deadline: number;
    baselineFrames: number;
    muted: number;
    noReceiveIntervals: number;
    previousActivity: RemoteWindowMediaActivitySample | null;
    readingActivity: boolean;
  } | null>(null);
  const streamStatusRef = useRef(streamStatus);
  streamStatusRef.current = streamStatus;

  const updateVisibility = useCallback((visible: boolean) => {
    videoHasPlayedRef.current = visible;
    setVideoHasPlayed(visible);
    if (!visible) {
      hasDecodedFrameRef.current = false;
      setHasDecodedFrame(false);
    }
  }, []);

  const publishDebugSnapshot = useCallback((lastEvent: string, options?: { visible?: boolean; error?: string }) => {
    const video = videoElementRef.current;
    const stats = playbackStatsRef.current;
    if (options?.error) {
      stats.lastError = options.error;
    }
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
  ) => {
    if (!isCurrentPlayback(video, stream, track, epoch)) return;
    playbackStatsRef.current.playingAt ??= Date.now();
    updateVisibility(true);
    publishDebugSnapshot(lastEvent, { visible: true });
  }, [isCurrentPlayback, publishDebugSnapshot, updateVisibility]);

  const cancelFrameCallback = useCallback((
    ref: { current: { video: HTMLVideoElement; callbackId: number } | null },
  ) => {
    const scheduled = ref.current;
    ref.current = null;
    if (scheduled) {
      scheduled.video.cancelVideoFrameCallback?.(scheduled.callbackId);
    }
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
    if (!videoElement) {
      publishDebugSnapshot('play-missing-video');
      return;
    }
    const video = videoElement;
    video.autoplay = true;
    video.muted = true;
    video.defaultMuted = true;
    video.playsInline = true;
    video.controls = false;
    if (video.srcObject !== stream) {
      video.srcObject = stream;
    }
    const track = boundTrack ?? (typeof stream.getVideoTracks === 'function'
      ? stream.getVideoTracks()[0] || null
      : null);
    const requestFrame = (video as HTMLVideoElement & {
      requestVideoFrameCallback?: (callback: (now: number, metadata: unknown) => void) => number;
      }).requestVideoFrameCallback;
    if (receiverPlaybackBinding && typeof requestFrame !== 'function') {
      onProjectionError?.('remote window decoded-frame callback is unavailable');
      return;
    }
    if (typeof requestFrame === 'function' && !frameCallbackRef.current) {
      let lastFrameWidth = 0;
      let lastFrameHeight = 0;
      function scheduleNextFrame() {
        if (!isCurrentPlayback(video, stream, track, epoch)) return;
        const nextRequestFrame = (video as HTMLVideoElement & {
          requestVideoFrameCallback?: (callback: (now: number, metadata: unknown) => void) => number;
        }).requestVideoFrameCallback;
        if (typeof nextRequestFrame === 'function') {
          frameCallbackRef.current = {
            video,
            callbackId: nextRequestFrame.call(video, onVideoFrame),
          };
        } else {
          frameCallbackRef.current = null;
        }
      }
      function onVideoFrame(_now: number, metadata: unknown) {
        if (!isCurrentPlayback(video, stream, track, epoch)) return;
        if (frameCallbackRef.current?.video === video) {
          frameCallbackRef.current = null;
        }
        const width = video.videoWidth;
        const height = video.videoHeight;
        const decodedFrameValid = video.readyState >= 2 && width > 0 && height > 0;
        if (width > 0 && height > 0 && (width !== lastFrameWidth || height !== lastFrameHeight)) {
          lastFrameWidth = width;
          lastFrameHeight = height;
          onDecodedFrameSize?.({ width, height });
          if (receiverPlaybackBinding && commitDecodedFrame) {
            const commit: DecodedFrameCommit = {
              streamId: receiverPlaybackBinding.streamId,
              mediaPlanVersion: receiverPlaybackBinding.mediaPlanVersion,
              lane: receiverPlaybackBinding.lane,
              mediaEpoch: receiverPlaybackBinding.mediaEpoch,
              trackId: receiverPlaybackBinding.trackId,
              frameId: ++decodedFrameIdRef.current,
              width,
              height,
            };
            commitDecodedFrame(commit);
          }
        }
        if (decodedFrameValid) {
          const presentedFrames = typeof metadata === 'object' && metadata !== null
            && 'presentedFrames' in metadata && typeof metadata.presentedFrames === 'number'
            ? metadata.presentedFrames
            : undefined;
          decodedFrameSubscribersRef.current.forEach((subscriber) => subscriber({ video, lane: 'focus', presentedFrames }));
          if (!isCurrentPlayback(video, stream, track, epoch)) return;
          playbackStatsRef.current.framesReceived += 1;
          if (playbackStatsRef.current.decodedFirstFrameAt === null) {
            playbackStatsRef.current.decodedFirstFrameAt = Date.now();
            // First real decoded frame is the only truth for the streaming
            // stage. Capture-started proves data left the Mac; this proves a
            // frame reached the screen surface.
            const decodedStreamId = receiverPlaybackBinding?.streamId ?? streamId;
            if (decodedStreamId) onFirstDecodedFrame?.({ streamId: decodedStreamId, width, height });
          }
          if (!hasDecodedFrameRef.current) {
            hasDecodedFrameRef.current = true;
            setHasDecodedFrame(true);
          }
          if (!videoHasPlayedRef.current) reveal(video, stream, track, epoch, 'frame');
          const received = playbackStatsRef.current.framesReceived;
          if (received === 1 || received % 60 === 0) {
            publishDebugSnapshot('frame-callback');
          }
        }
        if (!isCurrentPlayback(video, stream, track, epoch)) return;
        scheduleNextFrame();
      }
      frameCallbackRef.current = {
        video,
        callbackId: requestFrame.call(video, onVideoFrame),
      };
    }
    playbackStatsRef.current.playAttempts += 1;
    publishDebugSnapshot('play-request');
    const playResult = typeof video.play === 'function' ? video.play() : null;
    if (playResult && typeof playResult.then === 'function') {
      playResult.then(() => {
        if (!isCurrentPlayback(video, stream, track, epoch)) return;
        playbackStatsRef.current.playAccepted += 1;
        playbackStatsRef.current.playingAt ??= Date.now();
        reveal(video, stream, track, epoch, 'play-resolved');
        publishDebugSnapshot('play-resolved');
      }).catch((error) => {
        if (!isCurrentPlayback(video, stream, track, epoch)) return;
        playbackStatsRef.current.playRejected += 1;
        publishDebugSnapshot('play-rejected', {
          error: error instanceof Error ? error.message : String(error || 'play rejected'),
        });
      });
      return;
    }
    publishDebugSnapshot('play-sync-pending');
  }, [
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
    if (!binding) {
      publishDebugSnapshot('play-missing-binding');
      return;
    }
    requestPlayback(binding.stream, binding.epoch, binding.track);
  }, [publishDebugSnapshot, requestPlayback]);

  const requestOverviewPlayback = useCallback(() => {
    const overviewVideo = overviewVideoElementRef.current;
    if (!overviewVideo || !overviewMediaStream) {
      return;
    }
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
    if (overviewVideo.srcObject !== overviewMediaStream) {
      overviewVideo.srcObject = overviewMediaStream;
    }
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
    if (typeof requestFrame !== 'function') {
      onProjectionError?.('remote window decoded-frame callback is unavailable');
      return;
    }
    const onOverviewFrame = (_now: number, metadata: unknown) => {
      if (!isCurrentOverviewPlayback()) return;
      if (overviewFrameCallbackRef.current?.video === overviewVideo) {
        overviewFrameCallbackRef.current = null;
      }
      const width = overviewVideo.videoWidth;
      const height = overviewVideo.videoHeight;
      if (overviewVideo.readyState >= 2 && width > 0 && height > 0) {
        if (overviewPlaybackBinding && commitDecodedFrame) {
          commitDecodedFrame({
            streamId: overviewPlaybackBinding.streamId,
            mediaPlanVersion: overviewPlaybackBinding.mediaPlanVersion,
            lane: overviewPlaybackBinding.lane,
            mediaEpoch: overviewPlaybackBinding.mediaEpoch,
            trackId: overviewPlaybackBinding.trackId,
            frameId: ++overviewDecodedFrameIdRef.current,
            width,
            height,
          });
        }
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
      if (!isCurrentOverviewPlayback()) return;
      const nextRequestFrame = (overviewVideo as HTMLVideoElement & {
        requestVideoFrameCallback?: (callback: (now: number, metadata: unknown) => void) => number;
      }).requestVideoFrameCallback;
      if (typeof nextRequestFrame === 'function') {
        overviewFrameCallbackRef.current = {
          video: overviewVideo,
          callbackId: nextRequestFrame.call(overviewVideo, onOverviewFrame),
        };
      }
    };
    overviewFrameCallbackRef.current = {
      video: overviewVideo,
      callbackId: requestFrame.call(overviewVideo, onOverviewFrame),
    };
    const playResult = typeof overviewVideo.play === 'function' ? overviewVideo.play() : null;
    if (playResult && typeof playResult.catch === 'function') {
      playResult.catch((error) => {
        if (!isCurrentOverviewPlayback()) return;
        onProjectionError?.(
          `remote window overview playback was rejected: ${error instanceof Error ? error.message : String(error || 'play rejected')}`,
        );
      });
    }
  }, [
    cancelOverviewFrameCallback,
    commitDecodedFrame,
    overviewMediaStream,
    overviewPlaybackBinding,
    overviewVideoElementRef,
    onProjectionError,
  ]);

  const rearmBoundPlayback = useCallback(() => {
    const binding = playbackBindingRef.current;
    if (!binding) {
      publishDebugSnapshot('rearm-missing-binding');
      return;
    }
    cancelPlaybackFrameCallback();
    cancelOverviewFrameCallback();
    const epoch = ++playbackEpochRef.current;
    playbackBindingRef.current = { ...binding, epoch };
    requestPlayback(binding.stream, epoch, binding.track);
    requestOverviewPlayback();
  }, [
    cancelOverviewFrameCallback,
    cancelPlaybackFrameCallback,
    publishDebugSnapshot,
    requestOverviewPlayback,
    requestPlayback,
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
    if (!visible && receiverMediaStream) {
      requestPlayback(receiverMediaStream, epoch);
    }
    if (overviewMediaStream) {
      requestOverviewPlayback();
    }
  }, [
    overviewMediaStream,
    receiverMediaStream,
    requestOverviewPlayback,
    requestPlayback,
    updateVisibility,
  ]);

  const invalidatePlayback = useCallback(() => {
    playbackEpochRef.current += 1;
    overviewEpochRef.current += 1;
    cancelPlaybackFrameCallback();
    cancelOverviewFrameCallback();
  }, [cancelOverviewFrameCallback, cancelPlaybackFrameCallback]);

  useEffect(() => {
    const video = videoElementRef.current;
    if (!video) {
      return;
    }
    const epoch = ++playbackEpochRef.current;
    cancelPlaybackFrameCallback();
    updateVisibility(false);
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
    decodedFrameIdRef.current = 0;
    if (!receiverMediaStream) {
      playbackBindingRef.current = null;
      return;
    }
    const track = receiverMediaStream.getVideoTracks?.()[0] || null;
    playbackBindingRef.current = {
      epoch,
      stream: receiverMediaStream,
      track,
      trackId: track?.id || null,
    };
    requestPlayback(receiverMediaStream, epoch, track);
    let wasVisible = typeof document === 'undefined' || document.visibilityState !== 'hidden';
    const scheduleRearm = (nativeResume = false) => {
      if (!nativeResume && typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (resumeRearmTimerRef.current !== null) return;
      resumeRearmTimerRef.current = window.setTimeout(() => {
        resumeRearmTimerRef.current = null;
        wasVisible = true;
        const status = streamStatusRef.current;
        if (
          (status === 'streaming' || status === 'awaiting-first-data' || status === 'awaiting-first-frame')
          && playbackBindingRef.current?.stream === receiverMediaStream
        ) {
          resumeHealth.current = {
            deadline: Date.now() + 12_000,
            baselineFrames: playbackStatsRef.current.framesReceived,
            muted: 0, noReceiveIntervals: 0, previousActivity: null, readingActivity: false,
          };
          rearmBoundPlayback();
        }
      }, 0);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        wasVisible = false;
        resumeHealth.current = null;
        return;
      }
      if (!wasVisible) scheduleRearm();
    };
    const onPageShow = () => scheduleRearm();
    const onFocus = () => scheduleRearm();
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('focus', onFocus);
    // Subscribe only while this hook owns a receiver binding, so a resume
    // cannot rearm a stream before playback has been attached.
    const unsubscribeNativeResume = subscribeNativeForegroundResume(() => scheduleRearm(true));
    const pollTimer = window.setInterval(() => {
      if (videoElementRef.current?.srcObject === receiverMediaStream) {
        publishDebugSnapshot('play-poll');
      }
    }, 350);
    const stopTimer = window.setTimeout(() => window.clearInterval(pollTimer), 5000);
    return () => {
      if (playbackEpochRef.current === epoch) {
        playbackEpochRef.current += 1;
        playbackBindingRef.current = null;
      }
      cancelPlaybackFrameCallback();
      unsubscribeNativeResume();
      resumeHealth.current = null;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('focus', onFocus);
      if (resumeRearmTimerRef.current !== null) {
        window.clearTimeout(resumeRearmTimerRef.current);
        resumeRearmTimerRef.current = null;
      }
      window.clearInterval(pollTimer);
      window.clearTimeout(stopTimer);
    };
  }, [cancelPlaybackFrameCallback, publishDebugSnapshot, receiverMediaStream, rearmBoundPlayback, requestPlayback, updateVisibility, videoElementRef]);

  // Self-heal if <video> mounts or remounts on a later commit after receiverMediaStream was already set
  // (for example across foreground resume or portal remounts), so video.srcObject is never left null.
  useEffect(() => {
    const video = videoElementRef.current;
    if (!video || !receiverMediaStream) {
      return;
    }
    if (video.srcObject === receiverMediaStream) {
      return;
    }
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
  });

  useEffect(() => {
    if (!overviewMediaStream) {
      overviewEpochRef.current += 1;
      overviewPlaybackBindingRef.current = null;
      cancelOverviewFrameCallback();
      return;
    }
    requestOverviewPlayback();
    return () => {
      overviewEpochRef.current += 1;
      overviewPlaybackBindingRef.current = null;
      cancelOverviewFrameCallback();
    };
  }, [
    cancelOverviewFrameCallback,
    overviewMediaStream,
    requestOverviewPlayback,
  ]);

  useEffect(() => {
    const waitingOrStreaming = streamStatus === 'streaming'
      || streamStatus === 'awaiting-first-data'
      || streamStatus === 'awaiting-first-frame';
    if (!waitingOrStreaming || !receiverMediaStream) {
      return;
    }
    const track = receiverMediaStream.getVideoTracks?.()[0];
    const onEnded = () => onProjectionError?.('remote window video track ended');
    track?.addEventListener?.('ended', onEnded);
    const timer = window.setInterval(() => {
      const video = videoElementRef.current;
      if (video && video.paused && !video.ended && video.srcObject === receiverMediaStream && typeof video.play === 'function') {
        void Promise.resolve(video.play()).catch(() => undefined);
      }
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
      if (!health || playbackBindingRef.current?.stream !== receiverMediaStream) return;
      health.muted = track?.muted ? health.muted + 1 : 0;
      const expired = Date.now() >= health.deadline;
      if (expired || health.muted >= 3 || video?.error || track?.readyState === 'ended') resumeHealth.current = null;
      if (track?.readyState === 'ended') onEnded();
      else if (video?.error) onProjectionError?.(`remote window video element failed: ${video.error.message || video.error.code}`);
      else if (health.muted >= 3) onProjectionError?.('remote window video track remained muted after foreground resume');
      else if (expired) {
        // A stats timeout alone says nothing about transport liveness.
        // Re-arm only the local projection if neither source made progress.
        if (next.framesReceived === health.baselineFrames) {
          publishDebugSnapshot('foreground-media-health-unconfirmed');
          rearmBoundPlayback();
        }
      } else if (!health.readingActivity) {
        const readActivity = readMediaActivityRef?.current;
        if (readActivity) {
          health.readingActivity = true;
          void readActivity().then((sample) => {
            if (resumeHealth.current !== health || playbackBindingRef.current?.stream !== receiverMediaStream) return;
            const previous = health.previousActivity;
            const sameIdentity = sample?.streamId === streamId
              && sample.lane === 'focus'
              && (!receiverPlaybackBinding || sample.mediaEpoch === receiverPlaybackBinding.mediaEpoch)
              && sample.trackId === (receiverPlaybackBinding?.trackId ?? playbackBindingRef.current?.trackId)
              && previous?.streamId === sample.streamId
              && previous.mediaEpoch === sample.mediaEpoch
              && previous.trackId === sample.trackId;
            const input: ForegroundMediaHealthInput = !sample || !previous || !sameIdentity
              ? 'invalid-sample'
              : sample.bytesReceived > previous.bytesReceived
                ? 'bytes-advanced'
                : sample.bytesReceived === previous.bytesReceived
                  ? 'bytes-unchanged'
                  : 'invalid-sample';
            const action = FOREGROUND_MEDIA_HEALTH_TABLE[input];
            health.previousActivity = sample;
            if (input === 'invalid-sample') health.noReceiveIntervals = 0;
            if (action === 'healthy') {
              resumeHealth.current = null;
            } else if (action === 'count-no-receive') {
              health.noReceiveIntervals += 1;
              if (health.noReceiveIntervals >= FOREGROUND_NO_RECEIVE_INTERVALS) {
                resumeHealth.current = null;
                onProjectionError?.('remote window video receive stopped after foreground resume');
              }
            }
            health.readingActivity = false;
          }).catch((error) => {
            if (resumeHealth.current === health) {
              health.readingActivity = false;
              health.previousActivity = null;
              health.noReceiveIntervals = 0;
              publishDebugSnapshot('foreground-media-health-sample-failed', {
                error: error instanceof Error ? error.message : String(error),
              });
            }
          });
        }
      }
    }, 1000);
    return () => {
      track?.removeEventListener?.('ended', onEnded);
      window.clearInterval(timer);
    };
  }, [onProjectionError, publishDebugSnapshot, readMediaActivityRef, rearmBoundPlayback, receiverMediaStream, receiverPlaybackBinding, streamId, streamStatus, videoElementRef]);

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
    requestBoundPlayback,
    restoreRetainedPlayback,
    subscribeDecodedFrame,
    updateVisibility,
    videoDebugSnapshot,
    videoHasPlayed,
    videoHasPlayedRef,
  };
}
