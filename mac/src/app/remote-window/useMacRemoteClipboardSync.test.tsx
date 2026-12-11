import { act, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { useMacRemoteClipboardSync } from './useMacRemoteClipboardSync';
import type { MacRemoteWindowTransportPort } from './MacRemoteWindowClient';

function createStubTransport(): MacRemoteWindowTransportPort {
  return {
    getStatus: () => 'connected',
    subscribeStatus: () => () => {},
    sendRawJson: vi.fn(),
    onServerMessage: () => () => {},
  };
}

describe('useMacRemoteClipboardSync', () => {
  it('does not re-trigger native pasteboard reads when inline hasClient identity changes across renders', async () => {
    const readText = vi.fn(async () => 'hello');
    const readImagePngBase64 = vi.fn(async () => null);
    (window as unknown as { ztermMac?: unknown }).ztermMac = {
      clipboard: {
        readText,
        readImagePngBase64,
        writeText: vi.fn(async () => {}),
        writeImagePngBase64: vi.fn(async () => {}),
      },
    };
    window.localStorage.setItem('zterm:mac:clipboard-sync:v1', 'true');

    const transport = createStubTransport();
    function Harness({ tick }: { tick: number }) {
      useMacRemoteClipboardSync({
        open: true,
        streaming: true,
        transport,
        hasClient: () => tick >= 0,
      });
      return null;
    }

    const { rerender } = render(<Harness tick={0} />);
    await act(async () => {
      await Promise.resolve();
    });

    expect(readImagePngBase64).toHaveBeenCalledTimes(1);
    expect(readText).toHaveBeenCalledTimes(1);

    for (let i = 1; i <= 10; i += 1) {
      rerender(<Harness tick={i} />);
    }
    await act(async () => {
      await Promise.resolve();
    });

    expect(readImagePngBase64).toHaveBeenCalledTimes(1);
    expect(readText).toHaveBeenCalledTimes(1);
  });
});
