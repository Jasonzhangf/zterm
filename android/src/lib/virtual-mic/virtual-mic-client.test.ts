import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TerminalMuxClientFrame } from '@zterm/shared/protocol';

const pluginMocks = vi.hoisted(() => ({
  ensurePermission: vi.fn(),
  startCapture: vi.fn(),
  stopCapture: vi.fn(),
  addListener: vi.fn(),
  emitFrame: null as null | ((ev: { seq: number; dataBase64: string }) => void),
}));

vi.mock('../../plugins/VirtualMicAudioPlugin', () => ({
  VirtualMicAudioPlugin: {
    ensurePermission: pluginMocks.ensurePermission,
    startCapture: pluginMocks.startCapture,
    stopCapture: pluginMocks.stopCapture,
    addListener: pluginMocks.addListener,
  },
}));

import { createVirtualMicClientController } from './virtual-mic-client';

describe('virtual-mic-client', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pluginMocks.ensurePermission.mockResolvedValue({ granted: true });
    pluginMocks.startCapture.mockResolvedValue({ started: true, sampleRate: 16000 });
    pluginMocks.stopCapture.mockResolvedValue({ stopped: true });
    pluginMocks.addListener.mockImplementation(async (_event, listener) => {
      pluginMocks.emitFrame = listener;
      return {
        remove: async () => {
          pluginMocks.emitFrame = null;
        },
      };
    });
  });

  it('toggles capture on/off and streams audio frames via mux-target-message', async () => {
    const controller = createVirtualMicClientController();
    controller.setCapabilities({
      supported: true,
      backend: 'blackhole',
      deviceName: 'BlackHole 2ch',
      sampleRate: 16000,
      channels: 1,
    });

    const sent: TerminalMuxClientFrame[] = [];
    const sender = (frame: TerminalMuxClientFrame) => {
      sent.push(frame);
      return true;
    };

    await controller.toggle(sender);
    expect(controller.getSnapshot().active).toBe(true);
    expect(sent[0]).toEqual({
      type: 'mux-target-message',
      payload: {
        message: {
          type: 'virtual-mic-start',
          payload: { codec: 'pcm_s16le', sampleRate: 16000, channels: 1 },
        },
      },
    });

    pluginMocks.emitFrame?.({ seq: 1, dataBase64: 'AAAA' });
    expect(sent[1]).toEqual({
      type: 'mux-target-message',
      payload: {
        message: {
          type: 'virtual-mic-audio',
          payload: { seq: 1, dataBase64: 'AAAA' },
        },
      },
    });

    await controller.toggle(sender);
    expect(controller.getSnapshot().active).toBe(false);
    expect(sent[2]).toEqual({
      type: 'mux-target-message',
      payload: {
        message: {
          type: 'virtual-mic-stop',
        },
      },
    });
  });

  it('stops capture cleanly when server reports busy error or transport disconnects', async () => {
    const controller = createVirtualMicClientController();
    controller.setCapabilities({
      supported: true,
      backend: 'blackhole',
      deviceName: 'BlackHole 2ch',
      sampleRate: 16000,
      channels: 1,
    });

    await controller.toggle(() => true);
    expect(controller.getSnapshot().active).toBe(true);

    controller.handleServerState({
      active: true,
      ownerSelf: false,
      error: 'Virtual microphone is currently in use by another client',
    });
    expect(controller.getSnapshot().active).toBe(false);
    expect(controller.getSnapshot().error).toContain('in use');

    await controller.toggle(() => true);
    expect(controller.getSnapshot().active).toBe(true);

    // PTT press/release does not close active microphone
    const pttSent: TerminalMuxClientFrame[] = [];
    await controller.startPtt((f) => {
      pttSent.push(f);
      return true;
    }, 'right-ctrl');
    expect(controller.getSnapshot().pttActive).toBe(true);
    expect(controller.getSnapshot().active).toBe(true);
    await controller.stopPtt((f) => {
      pttSent.push(f);
      return true;
    });
    expect(controller.getSnapshot().pttActive).toBe(false);
    expect(controller.getSnapshot().active).toBe(true);
    expect(pttSent.map((f) => (f.type === 'mux-target-message' ? f.payload.message.type : f.type))).toEqual([
      'virtual-mic-ptt-down',
      'virtual-mic-ptt-up',
    ]);

    controller.handleTransportDisconnected();
    expect(controller.getSnapshot().active).toBe(false);
    expect(controller.getSnapshot().supported).toBe(false);
  });

  it('prefers window.__ztermRemoteAudioSendVmic binary path and falls back to JSON only when false', async () => {
    const win = globalThis as unknown as {
      window?: { __ztermRemoteAudioSendVmic?: (pcm: Int16Array | Uint8Array, rate: number) => boolean };
    };
    const prevWindow = win.window;
    let binaryOk = true;
    const binarySent: Array<{ pcm: Int16Array | Uint8Array; rate: number }> = [];
    win.window = {
      __ztermRemoteAudioSendVmic: (pcm, rate) => {
        binarySent.push({ pcm, rate });
        return binaryOk;
      },
    };
    try {
      const controller = createVirtualMicClientController();
      controller.setCapabilities({
        supported: true,
        backend: 'blackhole',
        deviceName: 'BlackHole 2ch',
        sampleRate: 16000,
        channels: 1,
      });
      const sent: TerminalMuxClientFrame[] = [];
      await controller.toggle((frame) => {
        sent.push(frame);
        return true;
      });
      sent.length = 0;

      // 'AQIDBA==' decodes to [1, 2, 3, 4]
      pluginMocks.emitFrame?.({ seq: 10, dataBase64: 'AQIDBA==' });
      expect(binarySent).toHaveLength(1);
      expect(binarySent[0]?.rate).toBe(16000);
      expect(Array.from(binarySent[0]!.pcm as Uint8Array)).toEqual([1, 2, 3, 4]);
      expect(sent).toHaveLength(0);

      // When binary sender returns false, fall back to legacy JSON virtual-mic-audio.
      binaryOk = false;
      pluginMocks.emitFrame?.({ seq: 11, dataBase64: 'AQIDBA==' });
      expect(binarySent).toHaveLength(2);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toEqual({
        type: 'mux-target-message',
        payload: {
          message: {
            type: 'virtual-mic-audio',
            payload: { seq: 11, dataBase64: 'AQIDBA==' },
          },
        },
      });
      await controller.stop();
    } finally {
      win.window = prevWindow;
    }
  });
});
