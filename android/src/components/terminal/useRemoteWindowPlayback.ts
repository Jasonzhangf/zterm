import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { observePlayback, transitionPlaybackHealth } from '@zterm/shared';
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
  ) => {
    if (!binding) return !commitDecodedFrame;
    if (binding.streamId !== streamId || binding.lane !== lane || binding.mediaStream !== stream
      || binding.trackId !== track?.id) return false;
    if (!commitDecodedFrame) return true;
    return commitDecodedFrame({
      streamId: binding.streamId, mediaPlanVersion: binding.mediaPlanVersion, lane,
      mediaEpoch: binding.mediaEpoch, trackId: binding.trackId, frameId: ++decodedFrameIds.current[lane], width, height,
    });
  }, [commitDecodedFrame, streamId]);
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
  const resumeHealth = useRef<ReturnType<typeof observePlayback> | null>(null);
  const dispatchHealth = useRef<((event: Parameters<typeof transitionPlaybackHealth>[1]) => void) | null>(null);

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
        if (decodedFrameValid && !acceptFrame('focus', receiverPlaybackBinding, stream, track, width, height)) {
          if (hasDecodedFrameRef.current || videoHasPlayedRef.current) updateVisibility(false);
          scheduleNextFrame();
          return;
        }
        if ((decodedFrameValid || (!receiverPlaybackBinding && !commitDecodedFrame && width > 0 && height > 0))
          && (width !== lastFrameWidth || height !== lastFrameHeight)) {
          lastFrameWidth = width;
          lastFrameHeight = height;
          onDecodedFrameSize?.({ width, height });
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
        if (!receiverPlaybackBinding && !commitDecodedFrame) reveal(video, stream, track, epoch, 'play-resolved');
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
      if (overviewVideo.readyState >= 2 && width > 0 && height > 0
        && acceptFrame('overview', overviewPlaybackBinding, overviewMediaStream, track, width, height)) {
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
    acceptFrame,
    cancelOverviewFrameCallback,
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
    // The retained image can be visible even after invalidatePlayback cancelled
    // its frame callback. Restore observation for the new playback epoch.
    if (receiverMediaStream) {
      resumeHealth.current = document.visibilityState === 'hidden'
        ? null : observePlayback(playbackStatsRef.current.framesReceived, false);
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
    resumeHealth.current = null;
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
    resumeHealth.current = wasVisible ? observePlayback(0, false) : null;
    const scheduleRearm = (nativeResume = false) => {
      if (!nativeResume && typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (resumeRearmTimerRef.current !== null) return;
      resumeRearmTimerRef.current = window.setTimeout(() => {
        resumeRearmTimerRef.current = null;
        wasVisible = true;
        dispatchHealth.current?.({ type: 'resume', presented: playbackStatsRef.current.framesReceived });
      }, 0);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        wasVisible = false;
        if (resumeRearmTimerRef.current !== null) window.clearTimeout(resumeRearmTimerRef.current);
        resumeRearmTimerRef.current = null;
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
    const current = () => playbackBindingRef.current?.stream === receiverMediaStream
      && playbackBindingRef.current.track === track
      && playbackBindingRef.current.epoch === playbackEpochRef.current;
    const dispatch = (event: Parameters<typeof transitionPlaybackHealth>[1]) => {
      const health = resumeHealth.current ?? (event.type === 'resume' ? observePlayback(event.presented, false) : null);
      if (!health || !current()) return;
      const { memory, actions } = transitionPlaybackHealth(health, event);
      resumeHealth.current = memory.state === 'failed' ? null : memory;
      const read = readMediaActivityRef?.current;
      const execute: Record<typeof actions[number], () => void> = {
        read: () => {
          if (!read) return;
          const stillCurrent = () => resumeHealth.current === memory && current()
            && playbackStatsRef.current.framesReceived === memory.baselineFrames;
          void read().then(sample => {
            if (!stillCurrent()) return;
            const bound = sample && sample.streamId === streamId && sample.lane === 'focus'
              && (!receiverPlaybackBinding || sample.mediaEpoch === receiverPlaybackBinding.mediaEpoch)
              && sample.trackId === (receiverPlaybackBinding?.trackId ?? playbackBindingRef.current?.trackId);
            dispatch({ type: 'activity', sample: bound ? sample : null, muted: track?.muted === true });
          }, error => {
            if (!stillCurrent()) return;
            dispatch({ type: 'read-error' });
            publishDebugSnapshot('foreground-media-health-sample-failed', {
              error: error instanceof Error ? error.message : String(error),
            });
          });
        },
        timeout: () => publishDebugSnapshot('foreground-media-health-sample-timeout'),
        keyframe: () => (memory.previousActivity as RemoteWindowMediaActivitySample | null)?.requestKeyframe?.(),
        rearm: rearmBoundPlayback,
        ended: () => onProjectionError?.('remote window video track ended'),
        'element-error': () => onProjectionError?.(`remote window video element failed: ${videoElementRef.current?.error?.message || videoElementRef.current?.error?.code}`),
        'receive-stalled': () => publishDebugSnapshot('receive-stalled'),
        'resume-stalled': () => publishDebugSnapshot('resume-stalled'),
        'decoder-stalled': () => publishDebugSnapshot('decoder-stalled'),
        'presentation-stalled': () => publishDebugSnapshot('presentation-stalled'),
      };
      for (const action of actions) execute[action]();
    };
    dispatchHealth.current = dispatch;
    const onEnded = () => dispatch({ type: 'ended' });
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
      dispatch({
        type: 'tick', now: next.sampledAt, ended: track?.readyState === 'ended',
        visible: !(video?.isConnected && !video.getClientRects().length),
        error: video?.error ? video.error.message || String(video.error.code) : null,
        presented: next.framesReceived, readable: !!readMediaActivityRef?.current,
      });
    }, 1000);
    return () => {
      dispatchHealth.current = null;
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
