import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Writable } from 'node:stream';
import {
  clearStoredLease,
  loadStoredLease,
  parseCuArgs,
  runCuCommand,
  saveStoredLease,
} from './cu.js';
import type { MainContext } from './cli-context.js';

function makeBufferStream() {
  let out = '';
  const stream = new Writable({
    write(chunk, _enc, cb) {
      out += chunk.toString();
      cb();
    },
  });
  return { stream, text: () => out };
}

describe('zterm cu CLI', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) {
      rmSync(d, { recursive: true, force: true });
    }
  });

  it('parses screenshot, claim, and act flags cleanly', () => {
    const parsed = parseCuArgs(['screenshot', '--device', 'macbookair', '--with-tree', '--max-edge', '1280', '--json']);
    expect('error' in parsed).toBe(false);
    if (!('error' in parsed)) {
      expect(parsed.subcommand).toBe('screenshot');
      expect(parsed.device).toBe('macbookair');
      expect(parsed.json).toBe(true);
      expect(parsed.flags.get('--with-tree')).toBe(true);
      expect(parsed.flags.get('--max-edge')).toBe('1280');
    }
  });

  it('saves, loads, and clears CU leases atomically', () => {
    const dir = mkdtempSync(join(tmpdir(), 'zterm-cu-test-'));
    dirs.push(dir);
    const file = join(dir, 'leases.json');
    saveStoredLease('dev1:host1', { leaseId: 'cu-1', epoch: 7, mode: 'control' }, file);
    expect(loadStoredLease('dev1:host1', file)).toEqual({ leaseId: 'cu-1', epoch: 7, mode: 'control' });
    clearStoredLease('dev1:host1', file);
    expect(loadStoredLease('dev1:host1', file)).toBeUndefined();
  });

  it('writes screenshot bytes to disk and handles human_reclaimed / stop end-to-end', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'zterm-cu-out-'));
    dirs.push(dir);
    const outPath = join(dir, 'shot.jpg');
    const stdout = makeBufferStream();
    const stderr = makeBufferStream();
    const fakeBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);

    let listener: ((ev: { type: string; requestId?: string; message?: unknown }) => void) | null = null;
    const sentTypes: string[] = [];
    const fakeConn = {
      onEvent(cb: typeof listener) {
        listener = cb;
        return () => { listener = null; };
      },
      sendTargetMessage(msg: { type: string; requestId?: string }, reqId?: string) {
        sentTypes.push(msg.type);
        const id = reqId ?? msg.requestId;
        queueMicrotask(() => {
          if (msg.type === 'remote-cu-screenshot-request') {
            listener?.({
              type: 'target-message',
              requestId: id,
              message: {
                type: 'remote-cu-screenshot-response',
                requestId: id,
                payload: {
                  ok: true,
                  requestId: id,
                  format: 'jpeg',
                  base64: fakeBytes.toString('base64'),
                  imageWidth: 640,
                  imageHeight: 400,
                  logicalWidth: 1280,
                  logicalHeight: 800,
                },
              },
            });
          } else if (msg.type === 'remote-cu-abort-request') {
            listener?.({
              type: 'target-message',
              requestId: id,
              message: {
                type: 'remote-cu-abort-result',
                requestId: id,
                payload: { ok: true, requestId: id, ownership: 'human_reclaimed' },
              },
            });
          } else if (msg.type === 'remote-cu-act-request') {
            listener?.({
              type: 'target-message',
              requestId: id,
              message: {
                type: 'remote-cu-act-response',
                requestId: id,
                payload: { ok: false, requestId: id, error: 'human_reclaimed' },
              },
            });
          }
        });
      },
      close() {},
    };

    const fakeContext = {
      store: {
        read: async () => ({
          exists: true,
          config: {
            zterm: {
              cli: {
                auth: {
                  loginId: 'login-1',
                  userId: 'user-1',
                  username: 'u',
                  accessToken: 'tok',
                  authenticatedAt: '2026-12-22T00:00:00Z',
                },
                server: { relayBaseUrl: 'https://relay.example' },
              },
            },
          },
        }),
      },
      accountClient: {
        me: async () => ({
          relayBaseUrl: 'https://relay.example',
          user: { id: 'user-1', username: 'u' },
          accessToken: 'tok',
          loginId: 'login-1',
          authenticatedAt: '2026-12-22T00:00:00Z',
        }),
        directory: async () => ({
          user: { id: 'user-1', username: 'u' },
          devices: [
            {
              deviceId: 'dev-mba',
              deviceName: 'macbookair',
              platform: 'darwin',
              daemon: {
                hostId: 'host-mba',
                online: true,
                capabilities: ['remote-window-stream'],
                endpoints: [],
                sessions: [],
              },
            },
          ],
          servers: [
            {
              deviceId: 'dev-mba',
              daemonHostId: 'host-mba',
              displayName: 'macbookair',
              name: 'macbookair',
              online: true,
              capabilities: ['remote-window-stream'],
              endpoints: [],
              sessions: [],
            },
          ],
        }),
      },
      stdout: stdout.stream,
      stderr: stderr.stream,
      signal: new AbortController().signal,
      connectionFactory: async () => fakeConn,
    } as unknown as MainContext;

    // 1. screenshot writes bytes to disk
    const shotCode = await runCuCommand(['screenshot', '--device', 'macbookair', '--out', outPath, '--json'], fakeContext);
    expect(shotCode).toBe(0);
    expect(existsSync(outPath)).toBe(true);
    expect(readFileSync(outPath).equals(fakeBytes)).toBe(true);
    const shotJson = JSON.parse(stdout.text());
    expect(shotJson.outPath).toBe(outPath);
    expect(shotJson.base64).toBeUndefined();

    // 2. act returns non-zero on human_reclaimed
    const actCode = await runCuCommand(['act', '--device', 'macbookair', 'click', '--x', '10', '--y', '20', '--lease', 'cu-1', '--epoch', '1', '--json'], fakeContext);
    expect(actCode).toBe(1);

    // 3. stop returns 0 and sends remote-cu-abort-request
    const stopCode = await runCuCommand(['stop', '--device', 'macbookair', '--json'], fakeContext);
    expect(stopCode).toBe(0);
    expect(sentTypes).toEqual([
      'remote-cu-screenshot-request',
      'remote-cu-act-request',
      'remote-cu-abort-request',
    ]);
  });
});
