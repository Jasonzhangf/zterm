// @vitest-environment jsdom
import { useRef } from 'react';
import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeAutoRemoteAudioEnabled } from '@zterm/shared';
import { useRemoteWindowHostAudio } from './useRemoteWindowHostAudio';

describe('useRemoteWindowHostAudio (WebRTC RTP Opus)', () => {
  const origMediaStream = (globalThis as { MediaStream?: unknown }).MediaStream;

  afterEach(() => {
    (globalThis as { MediaStream?: unknown }).MediaStream = origMediaStream;
    writeAutoRemoteAudioEnabled(true);
  });

  it('binds negotiated audio track to <audio>, mutes when disabled, and sends start/stop control', () => {
    (globalThis as { MediaStream?: unknown }).MediaStream = class {
      tracks: MediaStreamTrack[];
      constructor(tracks: MediaStreamTrack[]) {
        this.tracks = tracks;
      }
      getAudioTracks() {
        return this.tracks;
      }
    };
    const playSpy = vi.fn().mockResolvedValue(undefined);
    const audioEl = {
      muted: true,
      srcObject: null as unknown,
      play: playSpy,
    } as unknown as HTMLAudioElement;
    const track = { id: 'android-opus-1', kind: 'audio' } as MediaStreamTrack;
    const mediaStream = {
      getAudioTracks: () => [track],
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    } as unknown as MediaStream;

    const sent: Array<{ sessionId: string; type: string }> = [];
    const sendStageControl = (sessionId: string, type: 'remote-audio-start' | 'remote-audio-stop') => {
      sent.push({ sessionId, type });
    };

    writeAutoRemoteAudioEnabled(false);

    function Harness() {
      const audioElementRef = useRef<HTMLAudioElement | null>(audioEl);
      useRemoteWindowHostAudio({
        activeStreamReady: true,
        inputAuthorized: true,
        activeSessionId: 's1',
        mediaStream,
        audioElementRef,
        sendStageControl,
      });
      return null;
    }

    render(<Harness />);
    expect(sent).toEqual([{ sessionId: 's1', type: 'remote-audio-stop' }]);
    expect(audioEl.muted).toBe(true);
    expect(audioEl.srcObject).toBeNull();

    sent.length = 0;
    act(() => {
      window.localStorage.setItem('zterm:auto-remote-audio:v1', 'true');
      window.dispatchEvent(new StorageEvent('storage', { key: 'zterm:auto-remote-audio:v1', newValue: 'true' }));
    });
    expect(sent).toEqual([{ sessionId: 's1', type: 'remote-audio-start' }]);
    expect(audioEl.muted).toBe(false);
    expect(playSpy).toHaveBeenCalledTimes(1);

    sent.length = 0;
    act(() => {
      window.localStorage.setItem('zterm:auto-remote-audio:v1', 'false');
      window.dispatchEvent(new StorageEvent('storage', { key: 'zterm:auto-remote-audio:v1', newValue: 'false' }));
    });
    expect(sent).toEqual([{ sessionId: 's1', type: 'remote-audio-stop' }]);
    expect(audioEl.muted).toBe(true);
    expect(audioEl.srcObject).toBeNull();
  });
});
