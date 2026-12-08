import { describe, expect, it, vi } from 'vitest';
import {
  buildKeyTapEvents,
  dispatchBrowserUserAgentOp,
  dispatchClipboardGetOp,
  dispatchClipboardSetImageOp,
  dispatchClipboardSetTextOp,
  dispatchRemoteAudioToggleOp,
  dispatchRemoteInputOp,
} from './remote-operations';

describe('remote-operations atomic operators', () => {
  it('prefers open DataChannel for remote input and falls back to target-lane control transport', () => {
    const dcSend = vi.fn();
    const transportSend = vi.fn(() => true);
    const reliableChannel = {
      readyState: 'open',
      bufferedAmount: 0,
      send: dcSend,
    } as unknown as RTCDataChannel;

    const okDc = dispatchRemoteInputOp({
      transport: { sendRawJson: transportSend },
      channels: { reliable: reliableChannel },
      streamId: 's1',
      targetId: 't1',
      event: { kind: 'key', phase: 'down', key: 'a', code: 'KeyA', text: 'a' },
      lane: 'reliable',
      sequence: 'seq-1',
      nowMs: 1000,
    });
    expect(okDc).toBe(true);
    expect(dcSend).toHaveBeenCalledTimes(1);
    expect(transportSend).not.toHaveBeenCalled();

    const okFallback = dispatchRemoteInputOp({
      transport: { sendRawJson: transportSend },
      channels: { reliable: null },
      streamId: 's1',
      targetId: 't1',
      event: { kind: 'key', phase: 'up', key: 'a', code: 'KeyA', text: 'a' },
      lane: 'reliable',
      sequence: 'seq-2',
      nowMs: 1001,
    });
    expect(okFallback).toBe(true);
    expect(transportSend).toHaveBeenCalledWith(expect.objectContaining({
      type: 'remote-window-input',
    }));
  });

  it('builds down+up key tap events and dispatches clipboard, audio, and browser-ua ops', () => {
    const [down, up] = buildKeyTapEvents('v', { metaKey: true });
    expect(down).toMatchObject({ kind: 'key', phase: 'down', key: 'v', code: 'KeyV', metaKey: true });
    expect(up).toMatchObject({ kind: 'key', phase: 'up', key: 'v', code: 'KeyV', metaKey: true });

    const sent: unknown[] = [];
    const transport = { sendRawJson: (m: unknown) => { sent.push(m); return true; } };
    dispatchClipboardSetTextOp(transport, 'hi');
    dispatchClipboardSetImageOp(transport, 'AAAA');
    dispatchClipboardGetOp(transport, 'req-1', 'sig-1');
    dispatchRemoteAudioToggleOp(transport, true);
    dispatchRemoteAudioToggleOp(transport, false);
    dispatchBrowserUserAgentOp({
      transport,
      requestId: 'ua-1',
      userAgent: 'desktop',
      target: {
        streamTargetId: 'app-window:1:2',
        videoTarget: { kind: 'app-window', pid: 1, windowId: '2', title: 'Chrome' },
      } as never,
    });

    expect(sent.map((m) => (m as { type: string }).type)).toEqual([
      'remote-clipboard-set',
      'remote-clipboard-set',
      'remote-clipboard-get',
      'remote-audio-start',
      'remote-audio-stop',
      'remote-window-browser-user-agent-request',
    ]);
  });
});
