import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';
import {
  invalidateIpcRateCache,
  resetAllIpcRateStatesForTest,
  wrapRateGuardedIpcHandler,
} from './ipc-rate-guard.js';

const fakeEvent = {} as IpcMainInvokeEvent;

describe('ipc-rate-guard', () => {
  beforeEach(() => {
    resetAllIpcRateStatesForTest();
  });

  it('caches burst clipboard reads within minIntervalMs without calling native handler repeatedly', async () => {
    let now = 10_000;
    const nativeRead = vi.fn(() => 'clip-v1');
    const guarded = wrapRateGuardedIpcHandler('zterm:clipboard:read-text', nativeRead, () => now);

    expect(await guarded(fakeEvent)).toBe('clip-v1');
    for (let i = 0; i < 50; i += 1) {
      now += 5;
      expect(await guarded(fakeEvent)).toBe('clip-v1');
    }
    expect(nativeRead).toHaveBeenCalledTimes(1);

    now = 11_000;
    nativeRead.mockReturnValueOnce('clip-v2');
    expect(await guarded(fakeEvent)).toBe('clip-v2');
    expect(nativeRead).toHaveBeenCalledTimes(2);
  });

  it('invalidates cached read immediately after local write', async () => {
    let now = 10_000;
    const nativeRead = vi.fn(() => 'before');
    const guarded = wrapRateGuardedIpcHandler('zterm:clipboard:read-text', nativeRead, () => now);

    expect(await guarded(fakeEvent)).toBe('before');
    nativeRead.mockReturnValueOnce('after');
    invalidateIpcRateCache('zterm:clipboard:read-text');
    now += 10;
    expect(await guarded(fakeEvent)).toBe('after');
    expect(nativeRead).toHaveBeenCalledTimes(2);
  });

  it('throttles non-cached write-report bursts within cooldown window', async () => {
    let now = 20_000;
    const writeReport = vi.fn(async () => ({ ok: true }));
    const guarded = wrapRateGuardedIpcHandler('zterm:diagnostics:write-report', writeReport, () => now);

    expect(await guarded(fakeEvent)).toEqual({ ok: true });
    now += 100;
    expect(await guarded(fakeEvent)).toEqual({ ok: true, throttled: true });
    expect(writeReport).toHaveBeenCalledTimes(1);
  });
});
