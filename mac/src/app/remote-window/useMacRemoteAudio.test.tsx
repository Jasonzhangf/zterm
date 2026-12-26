// @vitest-environment jsdom
import React, { useRef } from 'react';
import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeAutoRemoteAudioEnabled, writeRemoteAudioRouteMode } from '@zterm/shared';
import { useMacRemoteAudio } from './useMacRemoteAudio';
import type { MacRemoteWindowTransportPort } from './MacRemoteWindowClient';

describe('useMacRemoteAudio (WebRTC RTP Opus)', () => {
  const origMediaStream = (globalThis as { MediaStream?: unknown }).MediaStream;

  afterEach(() => {
    (globalThis as { MediaStream?: unknown }).MediaStream = origMediaStream;
    writeAutoRemoteAudioEnabled(true);
  });

  it('binds WebRTC audioTrack to <audio>, mutes/clears when disabled, and sends start/stop control', () => {
    (globalThis as { MediaStream?: unknown }).MediaStream = class {
      tracks: MediaStreamTrack[];
      constructor(tracks: MediaStreamTrack[]) {
        this.tracks = tracks;
      }
      getAudioTracks() {
        return this.tracks;
      }
    };
    const playSpy = vi.fn(() => Promise.resolve());
    const audioEl = {
      muted: true,
      srcObject: null as unknown,
      play: playSpy,
    } as unknown as HTMLAudioElement;
    const fakeTrack = { id: 'opus-track-1', kind: 'audio' } as MediaStreamTrack;

    const sent: Array<{ type?: string }> = [];
    let serverListener: ((msg: unknown) => void) | null = null;
    const transport: MacRemoteWindowTransportPort = {
      sendRawJson: (msg) => {
        sent.push(msg as { type?: string });
        return true;
      },
      onServerMessage: (cb) => {
        serverListener = cb;
        return () => {
          serverListener = null;
        };
      },
    };

    writeAutoRemoteAudioEnabled(false);

    function Harness() {
      const audioElRef = useRef<HTMLAudioElement | null>(audioEl);
      const micRef = useRef(null);
      useMacRemoteAudio({
        open: true,
        streaming: true,
        transport,
        audioTrack: fakeTrack,
        audioElRef,
        autoVirtualMic: false,
        micSnapshot: { active: false, pending: false, error: '', level: 0, sampleRate: 16000 },
        micRef,
      });
      return null;
    }

    render(<Harness />);
    expect(audioEl.muted).toBe(true);
    expect(audioEl.srcObject).toBeNull();
    expect(sent.some((m) => m.type === 'remote-audio-stop')).toBe(true);

    // Toggle on -> binds <audio>, unmutes, calls play(), sends remote-audio-start.
    sent.length = 0;
    act(() => {
      writeAutoRemoteAudioEnabled(true);
    });
    expect(audioEl.muted).toBe(false);
    expect(audioEl.srcObject).not.toBeNull();
    expect(playSpy).toHaveBeenCalledTimes(1);
    expect(sent).toContainEqual({
      type: 'remote-audio-start',
      payload: { routeMode: 'remote-mute-host', muteHost: true },
    });

    // Simulate host ack active=true, then switch routeMode to 'both' -> re-sends start with muteHost=false.
    act(() => {
      serverListener?.({ type: 'remote-audio-state', payload: { active: true, sampleRate: 48000, codec: 'opus' } });
    });
    sent.length = 0;
    act(() => {
      writeRemoteAudioRouteMode('both');
    });
    expect(sent).toContainEqual({
      type: 'remote-audio-start',
      payload: { routeMode: 'both', muteHost: false },
    });

    // Toggle off -> mutes, clears srcObject, sends remote-audio-stop.
    sent.length = 0;
    act(() => {
      writeAutoRemoteAudioEnabled(false);
    });
    expect(audioEl.muted).toBe(true);
    expect(audioEl.srcObject).toBeNull();
    expect(sent.some((m) => m.type === 'remote-audio-stop')).toBe(true);

    // Incoming remote-audio-state active=true while disabled immediately sends remote-audio-stop.
    sent.length = 0;
    act(() => {
      serverListener?.({ type: 'remote-audio-state', payload: { active: true, sampleRate: 48000, codec: 'opus' } });
    });
    expect(sent.some((m) => m.type === 'remote-audio-stop')).toBe(true);

    // Cross-window storage event enabling/disabling audio syncs <audio> and control messages.
    sent.length = 0;
    act(() => {
      window.localStorage.setItem('zterm:auto-remote-audio:v1', 'true');
      window.dispatchEvent(new StorageEvent('storage', { key: 'zterm:auto-remote-audio:v1', newValue: 'true' }));
    });
    expect(audioEl.muted).toBe(false);
    expect(sent.some((m) => m.type === 'remote-audio-start')).toBe(true);

    sent.length = 0;
    act(() => {
      window.localStorage.setItem('zterm:auto-remote-audio:v1', 'false');
      window.dispatchEvent(new StorageEvent('storage', { key: 'zterm:auto-remote-audio:v1', newValue: 'false' }));
    });
    expect(audioEl.muted).toBe(true);
    expect(audioEl.srcObject).toBeNull();
    expect(sent.some((m) => m.type === 'remote-audio-stop')).toBe(true);
  });

  it('sends remote-audio-stop via PDP when streaming stops while active', () => {
    const sent: Array<{ type?: string; payload?: Record<string, unknown> }> = [];
    let serverListener: ((msg: unknown) => void) | null = null;
    const transport: MacRemoteWindowTransportPort = {
      sendRawJson: (msg) => {
        sent.push(msg as { type?: string; payload?: Record<string, unknown> });
        return true;
      },
      onServerMessage: (cb) => {
        serverListener = cb;
        return () => {
          serverListener = null;
        };
      },
    };
    writeAutoRemoteAudioEnabled(true);

    function Harness({ streaming }: { streaming: boolean }) {
      const micRef = useRef(null);
      useMacRemoteAudio({
        open: true,
        streaming,
        transport,
        autoVirtualMic: false,
        micSnapshot: { active: false, pending: false, error: '', level: 0, sampleRate: 16000 },
        micRef,
      });
      return null;
    }

    const { rerender } = render(<Harness streaming={true} />);
    act(() => {
      serverListener?.({ type: 'remote-audio-state', payload: { active: true, sampleRate: 48000, codec: 'opus' } });
    });

    sent.length = 0;
    rerender(<Harness streaming={false} />);
    expect(sent).toContainEqual({ type: 'remote-audio-stop', payload: {} });
  });
});
