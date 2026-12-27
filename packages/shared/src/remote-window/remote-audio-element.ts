interface HarmonyMediaBridge {
  setAudioMuted?: (muted: boolean) => void;
}

function syncHarmonyWebAudioMuted(muted: boolean): void {
  const bridge = (globalThis as typeof globalThis & { ZTermHarmonyMedia?: HarmonyMediaBridge }).ZTermHarmonyMedia;
  try {
    bridge?.setAudioMuted?.(muted);
  } catch {
    // ignore unavailable native media bridge errors
  }
}

function detachAudioElement(audioEl: HTMLAudioElement): void {
  audioEl.muted = true;
  try {
    audioEl.pause?.();
  } catch {
    // ignore detached media element errors
  }
  try {
    audioEl.srcObject = null;
  } catch {
    // ignore detached media element errors
  }
  syncHarmonyWebAudioMuted(true);
}

/**
 * Thin DOM IO shell binding a negotiated WebRTC `audio/opus` `MediaStreamTrack`
 * to a dedicated `<audio>` element so `<video>` can remain `muted` and playback
 * stays inside the browser/WebView native C++ NetEq jitter buffer.
 */
export function bindRemoteAudioElement(
  audioEl: HTMLAudioElement | null | undefined,
  audioTrack: MediaStreamTrack | null | undefined,
  enabled: boolean,
): () => void {
  if (!audioEl) {
    syncHarmonyWebAudioMuted(!enabled || !audioTrack);
    return () => {};
  }
  // Never attach a muted MediaStream to <audio> when audio is disabled; HarmonyOS
  // ArkWeb otherwise activates a system AVSession lock-screen media player card.
  if (!audioTrack || !enabled) {
    detachAudioElement(audioEl);
    return () => {};
  }
  const currentStream = audioEl.srcObject as MediaStream | null;
  const hasSameTrack = Boolean(
    currentStream
    && typeof currentStream.getAudioTracks === 'function'
    && currentStream.getAudioTracks().some((t) => t.id === audioTrack.id),
  );
  if (!hasSameTrack && typeof MediaStream !== 'undefined') {
    audioEl.srcObject = new MediaStream([audioTrack]);
  }
  audioEl.muted = false;
  syncHarmonyWebAudioMuted(false);
  if (typeof audioEl.play === 'function') {
    void audioEl.play()?.catch?.(() => {});
  }
  return () => {
    detachAudioElement(audioEl);
  };
}
