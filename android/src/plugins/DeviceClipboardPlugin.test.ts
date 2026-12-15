import { afterEach, expect, it, vi } from 'vitest';
import { DeviceClipboardPlugin, isNativeClipboardSupported } from './DeviceClipboardPlugin';

afterEach(() => { vi.unstubAllGlobals(); });
it('uses ArkWeb pasteboard only for explicit clipboard calls', async () => {
  const readText = vi.fn().mockResolvedValue('  中文\n');
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('ZTermHarmonyClipboard', { readText, writeText });
  expect(isNativeClipboardSupported()).toBe(true);
  expect(readText).not.toHaveBeenCalled();
  await expect(DeviceClipboardPlugin.readText()).resolves.toEqual({ value: '  中文\n' });
  await DeviceClipboardPlugin.writeText({ value: 'other app' });
  expect(writeText).toHaveBeenCalledWith('other app');
  readText.mockRejectedValueOnce(new Error('拒绝读取'));
  await expect(DeviceClipboardPlugin.readText()).rejects.toThrow('拒绝读取');
});
