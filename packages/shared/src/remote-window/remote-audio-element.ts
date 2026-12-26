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
    return () => {};
  }
  if (!audioTrack) {
    audioEl.muted = true;
    try {
      audioEl.srcObject = null;
    } catch {
      // ignore detached media element errors
    }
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
  audioEl.muted = !enabled;
  if (enabled && typeof audioEl.play === 'function') {
    void audioEl.play()?.catch?.(() => {});
  }
  return () => {
    audioEl.muted = true;
    try {
      audioEl.srcObject = null;
    } catch {
      // ignore detached media element errors
    }
  };
}
