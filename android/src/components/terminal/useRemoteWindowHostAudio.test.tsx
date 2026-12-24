// @vitest-environment jsdom
import React from 'react';
import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeAutoRemoteAudioEnabled } from '@zterm/shared';
import { useRemoteWindowHostAudio } from './useRemoteWindowHostAudio';

describe('useRemoteWindowHostAudio', () => {
  const origAudioContext = (window as unknown as { AudioContext?: unknown }).AudioContext;

  afterEach(() => {
    (window as unknown as { AudioContext?: unknown }).AudioContext = origAudioContext;
    delete (window as unknown as { __ztermRemoteAudioPlayer?: unknown }).__ztermRemoteAudioPlayer;
    writeAutoRemoteAudioEnabled(true);
  });

  it('sends remote-audio-stop on connect when disabled and syncs cross-window storage changes', () => {
    const closeSpy = vi.fn(() => Promise.resolve());
    const audioCtorSpy = vi.fn(() => ({
      state: 'running',
      currentTime: 0,
      destination: {},
      resume: vi.fn(() => Promise.resolve()),
      close: closeSpy,
      createBuffer: vi.fn(),
      createBufferSource: vi.fn(),
    }));
    (window as unknown as { AudioContext?: unknown }).AudioContext = audioCtorSpy;

    const sent: Array<{ sessionId: string; type: string }> = [];
    const sendStageControl = (sessionId: string, type: 'remote-audio-start' | 'remote-audio-stop') => {
      sent.push({ sessionId, type });
    };

    writeAutoRemoteAudioEnabled(false);

    function Harness() {
      useRemoteWindowHostAudio({
        activeStreamReady: true,
        inputAuthorized: true,
        activeSessionId: 's1',
        sendStageControl,
      });
      return null;
    }

    render(<Harness />);
    expect(sent).toEqual([{ sessionId: 's1', type: 'remote-audio-stop' }]);
    expect(audioCtorSpy).not.toHaveBeenCalled();

    sent.length = 0;
    act(() => {
      window.localStorage.setItem('zterm:auto-remote-audio:v1', 'true');
      window.dispatchEvent(new StorageEvent('storage', { key: 'zterm:auto-remote-audio:v1', newValue: 'true' }));
    });
    expect(sent).toEqual([{ sessionId: 's1', type: 'remote-audio-start' }]);
    expect(audioCtorSpy).toHaveBeenCalledTimes(1);

    sent.length = 0;
    act(() => {
      window.localStorage.setItem('zterm:auto-remote-audio:v1', 'false');
      window.dispatchEvent(new StorageEvent('storage', { key: 'zterm:auto-remote-audio:v1', newValue: 'false' }));
    });
    expect(sent).toEqual([{ sessionId: 's1', type: 'remote-audio-stop' }]);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect((window as unknown as { __ztermRemoteAudioPlayer?: unknown }).__ztermRemoteAudioPlayer).toBeUndefined();
  });
});
