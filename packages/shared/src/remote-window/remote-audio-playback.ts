export const AUTO_VIRTUAL_MIC_STORAGE_KEY = 'zterm:auto-virtual-mic:v1';
export const AUTO_REMOTE_AUDIO_STORAGE_KEY = 'zterm:auto-remote-audio:v1';

export function readAutoVirtualMicEnabled(): boolean {
  try {
    return window.localStorage?.getItem(AUTO_VIRTUAL_MIC_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeAutoVirtualMicEnabled(enabled: boolean): void {
  try {
    window.localStorage?.setItem(AUTO_VIRTUAL_MIC_STORAGE_KEY, String(enabled));
  } catch {
    // ignore storage failures
  }
}

export function readAutoRemoteAudioEnabled(): boolean {
  try {
    return window.localStorage?.getItem(AUTO_REMOTE_AUDIO_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function writeAutoRemoteAudioEnabled(enabled: boolean): void {
  try {
    window.localStorage?.setItem(AUTO_REMOTE_AUDIO_STORAGE_KEY, String(enabled));
  } catch {
    // ignore storage failures
  }
}

export class RemoteAudioPlaybackController {
  private ctx: AudioContext | null = null;
  private nextPlayTime = 0;

  pushPcm16Base64(dataBase64: string, sampleRate = 24000): void {
    if (!dataBase64 || typeof window === 'undefined') return;
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    if (!this.ctx) {
      this.ctx = new AudioCtx({ sampleRate });
      this.nextPlayTime = this.ctx.currentTime;
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    const bin = atob(dataBase64);
    const sampleCount = Math.floor(bin.length / 2);
    if (sampleCount <= 0) return;
    const buffer = this.ctx.createBuffer(1, sampleCount, sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i += 1) {
      const lo = bin.charCodeAt(i * 2);
      const hi = bin.charCodeAt(i * 2 + 1);
      let val = (hi << 8) | lo;
      if (val >= 0x8000) val -= 0x10000;
      channel[i] = val / 32768;
    }
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.ctx.destination);
    const now = this.ctx.currentTime;
    if (this.nextPlayTime < now || this.nextPlayTime > now + 0.35) {
      this.nextPlayTime = now + 0.02;
    }
    source.start(this.nextPlayTime);
    this.nextPlayTime += buffer.duration;
  }

  dispose(): void {
    if (this.ctx) {
      void this.ctx.close().catch(() => {});
      this.ctx = null;
    }
    this.nextPlayTime = 0;
  }
}
