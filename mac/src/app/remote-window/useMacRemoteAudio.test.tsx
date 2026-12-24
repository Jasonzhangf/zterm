// @vitest-environment jsdom
import React, { useRef } from 'react';
import { act, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { writeAutoRemoteAudioEnabled } from '@zterm/shared';
import { useMacRemoteAudio, type MacRemoteAudioBinaryPort } from './useMacRemoteAudio';
import type { MacRemoteWindowTransportPort } from './MacRemoteWindowClient';

function makeZau1Frame(): ArrayBuffer {
  const bytes = new Uint8Array(12);
  bytes.set([0x5a, 0x41, 0x55, 0x31], 0);
  new DataView(bytes.buffer).setUint32(4, 24000, true);
  return bytes.buffer;
}

describe('useMacRemoteAudio', () => {
  const origAudioContext = (window as unknown as { AudioContext?: unknown }).AudioContext;

  afterEach(() => {
    (window as unknown as { AudioContext?: unknown }).AudioContext = origAudioContext;
    writeAutoRemoteAudioEnabled(true);
  });

  it('drops binary and base64 frames, closes AudioContext, and sends remote-audio-stop when disabled', () => {
    const closeSpy = vi.fn(() => Promise.resolve());
    const startSpy = vi.fn();
    const audioCtorSpy = vi.fn(() => ({
      state: 'running',
      currentTime: 0,
      destination: {},
      resume: vi.fn(() => Promise.resolve()),
      close: closeSpy,
      createBuffer: vi.fn(() => ({
        duration: 0.01,
        getChannelData: () => new Float32Array(2),
      })),
      createBufferSource: vi.fn(() => ({
        buffer: null,
        connect: vi.fn(),
        start: startSpy,
      })),
    }));
    (window as unknown as { AudioContext?: unknown }).AudioContext = audioCtorSpy;

    const sent: Array<{ type?: string }> = [];
    let serverListener: ((msg: unknown) => void) | null = null;
    let boundHandler: ((frame: ArrayBuffer | Uint8Array) => void) | null = null;
    const clientPort: MacRemoteAudioBinaryPort = {
      setAudioBinaryHandler: (h) => {
        boundHandler = h;
      },
    };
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
      const clientRef = useRef<MacRemoteAudioBinaryPort | null>(clientPort);
      const micRef = useRef(null);
      useMacRemoteAudio({
        open: true,
        streaming: true,
        transport,
        clientRef,
        autoVirtualMic: false,
        micSnapshot: { active: false, pending: false, error: '', level: 0, sampleRate: 16000 },
        micRef,
      });
      return null;
    }

    render(<Harness />);
    expect(boundHandler).toBeNull();
    expect(sent.some((m) => m.type === 'remote-audio-stop')).toBe(true);

    act(() => {
      serverListener?.({
        type: 'remote-audio-data',
        payload: { dataBase64: btoa('\x00\x00\x01\x00'), sampleRate: 24000 },
      });
    });
    expect(audioCtorSpy).not.toHaveBeenCalled();

    // Toggle on -> handler binds and plays; toggle off -> disposes AudioContext, clears handler, sends stop.
    sent.length = 0;
    act(() => {
      writeAutoRemoteAudioEnabled(true);
    });
    expect(boundHandler).not.toBeNull();
    expect(sent.some((m) => m.type === 'remote-audio-start')).toBe(true);
    act(() => {
      boundHandler?.(makeZau1Frame());
    });
    expect(audioCtorSpy).toHaveBeenCalledTimes(1);

    sent.length = 0;
    act(() => {
      writeAutoRemoteAudioEnabled(false);
    });
    expect(boundHandler).toBeNull();
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(sent.some((m) => m.type === 'remote-audio-stop')).toBe(true);

    // Incoming remote-audio-state active=true while disabled immediately sends remote-audio-stop.
    sent.length = 0;
    act(() => {
      serverListener?.({ type: 'remote-audio-state', payload: { active: true, sampleRate: 24000 } });
    });
    expect(sent.some((m) => m.type === 'remote-audio-stop')).toBe(true);

    // Cross-window storage event enabling/disabling audio updates handler and sends start/stop.
    sent.length = 0;
    act(() => {
      window.localStorage.setItem('zterm:auto-remote-audio:v1', 'true');
      window.dispatchEvent(new StorageEvent('storage', { key: 'zterm:auto-remote-audio:v1', newValue: 'true' }));
    });
    expect(boundHandler).not.toBeNull();
    expect(sent.some((m) => m.type === 'remote-audio-start')).toBe(true);

    sent.length = 0;
    act(() => {
      window.localStorage.setItem('zterm:auto-remote-audio:v1', 'false');
      window.dispatchEvent(new StorageEvent('storage', { key: 'zterm:auto-remote-audio:v1', newValue: 'false' }));
    });
    expect(boundHandler).toBeNull();
    expect(sent.some((m) => m.type === 'remote-audio-stop')).toBe(true);
  });
});
