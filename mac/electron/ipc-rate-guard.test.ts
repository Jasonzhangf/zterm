import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcMainEvent, IpcMainInvokeEvent } from 'electron';
import {
  invalidateIpcRateCache,
  registerDesktopGatewayCommandTable,
  registerIpcEndpointTable,
  registerIpcEventTable,
  resetAllIpcRateStatesForTest,
  validateObjectParamSchema,
  wrapRateGuardedIpcHandler,
} from './ipc-rate-guard.js';

const fakeEvent = {} as IpcMainInvokeEvent;

describe('ipc-rate-guard & declarative endpoint table', () => {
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

  it('validates declarative schema, enforces rate policy, and triggers automatic cache invalidation via endpoint table', async () => {
    let now = 5_000;
    const handlers = new Map<string, (e: IpcMainInvokeEvent, p?: unknown) => Promise<unknown>>();
    let clipValue = 'init';
    const nativeRead = vi.fn(() => clipValue);

    registerIpcEndpointTable(
      { handle: (ch, fn) => handlers.set(ch, fn as (e: IpcMainInvokeEvent, p?: unknown) => Promise<unknown>) },
      [
        {
          channel: 'zterm:clipboard:read-text',
          handler: () => nativeRead(),
        },
        {
          channel: 'zterm:clipboard:write-text',
          invalidates: ['zterm:clipboard:read-text'],
          handler: (_e, text: string) => {
            clipValue = text;
          },
        },
        {
          channel: 'zterm:local-tmux:resize',
          schema: { clientId: 'nonEmptyString', cols: 'positiveInt', rows: 'positiveInt' },
          handler: (_e, p: { clientId: string; cols: number; rows: number }) => `${p.clientId}:${p.cols}x${p.rows}`,
        },
      ],
      () => now,
    );

    expect(await handlers.get('zterm:clipboard:read-text')!(fakeEvent)).toBe('init');
    now += 10;
    expect(await handlers.get('zterm:clipboard:read-text')!(fakeEvent)).toBe('init');
    expect(nativeRead).toHaveBeenCalledTimes(1);

    await handlers.get('zterm:clipboard:write-text')!(fakeEvent, 'updated');
    now += 10;
    expect(await handlers.get('zterm:clipboard:read-text')!(fakeEvent)).toBe('updated');
    expect(nativeRead).toHaveBeenCalledTimes(2);

    await expect(handlers.get('zterm:local-tmux:resize')!(fakeEvent, { clientId: '', cols: 80, rows: 24 })).rejects.toThrow(
      'Invalid IPC payload for zterm:local-tmux:resize',
    );
    expect(await handlers.get('zterm:local-tmux:resize')!(fakeEvent, { clientId: 'c1', cols: 120, rows: 40 })).toBe('c1:120x40');
    expect(validateObjectParamSchema({ dirPath: '/tmp' }, { dirPath: 'nonEmptyString' })).toBe(true);
  });

  it('registers desktop gateway command table with fail-closed invalid params', async () => {
    const registered = new Map<string, (params: unknown) => Promise<unknown>>();
    registerDesktopGatewayCommandTable(
      { register: (cmd, fn) => registered.set(cmd, fn) },
      [
        {
          command: 'desktop.tmuxDisconnect',
          schema: { clientId: 'nonEmptyString' },
          invalidParamsMessage: 'clientId required',
          handler: (p: { clientId: string }) => ({ clientId: p.clientId }),
        },
      ],
      (msg) => new Error(`INVALID:${msg}`),
    );
    await expect(registered.get('desktop.tmuxDisconnect')!({})).rejects.toThrow('INVALID:clientId required');
    await expect(registered.get('desktop.tmuxDisconnect')!({ clientId: 'abc' })).resolves.toEqual({ clientId: 'abc' });
  });

  it('registers declarative IPC event listeners through registerIpcEventTable', () => {
    const listeners = new Map<string, (event: IpcMainEvent, ...args: unknown[]) => void>();
    const onCapture = vi.fn();
    registerIpcEventTable(
      { on: (ch, fn) => listeners.set(ch, fn as (event: IpcMainEvent, ...args: unknown[]) => void) },
      [{ channel: 'zterm:remote-window:capture-shortcuts', handler: onCapture }],
    );
    const event = {} as IpcMainEvent;
    listeners.get('zterm:remote-window:capture-shortcuts')?.(event, true);
    expect(onCapture).toHaveBeenCalledWith(event, true);
  });
});
