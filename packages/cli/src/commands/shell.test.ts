import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SharedConfigStore } from '../../../shared/src/node/shared-config.js';
import { runMain } from '../main.js';

function createBufferStream() {
  let content = '';
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      content += String(chunk);
      callback();
    },
  });
  return {
    stream,
    read: () => content,
  };
}

async function createAuthedStore(homeDir: string) {
  const store = new SharedConfigStore({ homeDir });
  await store.update((config) => {
    config.zterm = {
      cli: {
        server: { relayBaseUrl: 'https://relay.example.com' },
        auth: {
          userId: 'u1',
          username: 'jason',
          loginId: 'l1',
          authGeneration: 1,
          accessToken: 'tok-access',
          refreshToken: 'tok-refresh',
          authenticatedAt: '2026-12-20T00:00:00.000Z',
        },
        slots: {},
      },
    };
    return { value: undefined, changed: true };
  });
  return store;
}

describe('zterm shell & enhanced exec blackbox CLI flow', () => {
  const dirs: string[] = [];

  afterEach(async () => {
    for (const d of dirs.splice(0)) {
      await rm(d, { recursive: true, force: true });
    }
  });

  it('supports isolated multi-session init, persistent cwd, exec --json, and session list --json', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'zterm-shell-test-'));
    dirs.push(homeDir);
    const store = await createAuthedStore(homeDir);

    const sessionsOnHost = [
      { name: 'main', backend: 'tmux', stableId: 'tmux:main' },
    ];
    const createCalls: Array<{ sessionName: string; cwd?: string; ttlMs?: number }> = [];
    const execCommands: Array<{ session: string; command: string }> = [];

    const mockConn = {
      listSessions: vi.fn(async () => ({
        sessions: sessionsOnHost.map((s) => s.name),
        sessionCatalog: sessionsOnHost.map((s) => ({
          ...s,
          title: s.name,
          cols: 120,
          rows: 36,
        })),
      })),
      createSession: vi.fn(async (input: { sessionName: string; cwd?: string; ttlMs?: number }) => {
        createCalls.push(input);
        sessionsOnHost.push({
          name: input.sessionName,
          backend: 'tmux',
          stableId: `tmux:${input.sessionName}`,
        });
        return {
          sessions: sessionsOnHost.map((s) => s.name),
          sessionCatalog: sessionsOnHost.map((s) => ({
            ...s,
            title: s.name,
            cols: 120,
            rows: 36,
          })),
        };
      }),
      updateSessionTtl: vi.fn(async () => ({ sessions: sessionsOnHost.map((s) => s.name) })),
      killSession: vi.fn(async () => ({ sessions: ['main'] })),
      close: vi.fn(async () => undefined),
    };

    const directory = {
      schemaVersion: 1,
      user: { id: 'u1', username: 'jason' },
      devices: [
        {
          deviceId: 'coder2',
          deviceName: 'coder2 | Linux | tmux | 0.1.6',
          platform: 'linux',
          daemon: {
            hostId: 'coder2',
            presence: { connected: true },
            endpoints: [{ host: '100.64.0.2', port: 3333, kind: 'tailscale' }],
          },
        },
      ],
    };
    const accountClient = {
      me: vi.fn(async () => ({
        relayBaseUrl: 'https://relay.example.com',
        user: { id: 'u1', username: 'jason' },
        directory,
      })),
      directory: vi.fn(async () => directory),
    };

    const runExecMock = vi.fn(async (opts: { binding: { session: { name: string } }; command: string; stdout: Writable }) => {
      execCommands.push({ session: opts.binding.session.name, command: opts.command });
      opts.stdout.write(`/tmp/work\n`);
      return { exitCode: 0 };
    });

    const baseOpts = {
      store,
      accountClient: accountClient as unknown as NonNullable<Parameters<typeof runMain>[1]>['accountClient'],
      connectionFactory: (async () => mockConn) as unknown as NonNullable<Parameters<typeof runMain>[1]>['connectionFactory'],
      runExec: runExecMock as unknown as NonNullable<Parameters<typeof runMain>[1]>['runExec'],
    };

    // 1. zterm shell init creates isolated session with cwd & ttl & outputs JSON
    const initOut = createBufferStream();
    const initErr = createBufferStream();
    const initCode = await runMain(
      ['shell', 'init', '--device', 'coder2', '--session', 'agent-a', '--cwd', '/tmp/work', '--ttl', '2h', '--json'],
      { ...baseOpts, stdout: initOut.stream, stderr: initErr.stream },
    );
    expect(initErr.read()).toBe('');
    expect(initCode).toBe(0);
    expect(createCalls[0]).toEqual({ sessionName: 'agent-a', cwd: '/tmp/work', ttlMs: 7_200_000 });
    const initJson = JSON.parse(initOut.read()) as { ok: boolean; session: string; cwd: string };
    expect(initJson.ok).toBe(true);
    expect(initJson.session).toBe('agent-a');
    expect(initJson.cwd).toBe('/tmp/work');

    // 2. Subsequent zterm shell exec runs in agent-a without re-passing --cwd
    const execOut = createBufferStream();
    const execCode = await runMain(
      ['shell', 'exec', '--device', 'coder2', '--session', 'agent-a', '--json', '--', 'ls', '-la'],
      { ...baseOpts, stdout: execOut.stream, stderr: createBufferStream().stream },
    );
    expect(execCode).toBe(0);
    expect(execCommands[1]).toEqual({ session: 'agent-a', command: 'ls -la' });

    // 3. zterm shell cd switches persistent cwd on an existing session
    const cdOut = createBufferStream();
    const cdCode = await runMain(
      ['shell', 'cd', '--device', 'coder2', '--session', 'agent-a', '/var/log', '--json'],
      { ...baseOpts, stdout: cdOut.stream, stderr: createBufferStream().stream },
    );
    expect(cdCode).toBe(0);
    expect(execCommands[2]).toEqual({ session: 'agent-a', command: "cd '/var/log' && pwd" });

    // 4. zterm session list --json returns structured session list
    const listOut = createBufferStream();
    const listCode = await runMain(
      ['session', 'list', '--device', 'coder2', '--json'],
      { ...baseOpts, stdout: listOut.stream, stderr: createBufferStream().stream },
    );
    expect(listCode).toBe(0);
    const listJson = JSON.parse(listOut.read()) as { ok: boolean; sessions: Array<{ name: string }> };
    expect(listJson.ok).toBe(true);
    expect(listJson.sessions.map((s) => s.name)).toContain('agent-a');
  });

  it('rebinds stale slot stableId by name, auto-creates reaped slot session, and keeps exact live slot untouched', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'zterm-slot-rebind-test-'));
    dirs.push(homeDir);
    const store = new SharedConfigStore({ homeDir });
    const seedSlot = (stableId: string, name = 'main') => ({
      alias: 'coder2',
      account: { relayBaseUrl: 'https://relay.example.com', userId: 'u1' },
      server: {
        deviceId: 'coder2',
        daemonHostId: 'coder2',
        displayName: 'coder2 | Linux | tmux | 0.1.6',
      },
      session: { backend: 'tmux' as const, stableId, name },
      widthMode: 'adaptive-phone' as const,
    });
    await store.update((config) => {
      config.zterm = {
        cli: {
          server: { relayBaseUrl: 'https://relay.example.com' },
          auth: {
            userId: 'u1',
            username: 'jason',
            loginId: 'l1',
            authGeneration: 1,
            accessToken: 'tok-access',
            authenticatedAt: '2026-12-20T00:00:00.000Z',
          },
          slots: {
            '1': seedSlot('tmux:stale-1', 'main'),
          },
        },
      };
      return { value: undefined, changed: true };
    });

    const directory = {
      schemaVersion: 1,
      user: { id: 'u1', username: 'jason' },
      devices: [
        {
          deviceId: 'coder2',
          deviceName: 'coder2 | Linux | tmux | 0.1.6',
          platform: 'linux',
          daemon: {
            hostId: 'coder2',
            presence: { connected: true },
            endpoints: [{ host: '100.64.0.2', port: 3333, kind: 'tailscale' }],
          },
        },
      ],
    };
    const accountClient = {
      me: vi.fn(async () => ({
        relayBaseUrl: 'https://relay.example.com',
        user: { id: 'u1', username: 'jason' },
        directory,
      })),
      directory: vi.fn(async () => directory),
    };

    let sessionsOnHost = [
      { name: 'main', backend: 'tmux' as const, stableId: 'tmux:live-2' },
    ];
    const mockConn = {
      listSessions: vi.fn(async () => ({
        sessions: sessionsOnHost.map((s) => s.name),
        sessionCatalog: sessionsOnHost.map((s) => ({
          ...s,
          title: s.name,
          cols: 120,
          rows: 36,
        })),
      })),
      createSession: vi.fn(async (input: { sessionName: string }) => {
        const created = {
          name: input.sessionName,
          backend: 'tmux' as const,
          stableId: 'tmux:recreated-3',
        };
        sessionsOnHost = [created];
        return {
          sessions: [created.name],
          sessionCatalog: [{ ...created, title: created.name, cols: 120, rows: 36 }],
        };
      }),
      updateSessionTtl: vi.fn(async () => ({ sessions: ['main'] })),
      close: vi.fn(async () => undefined),
    };

    const runExecMock = vi.fn(async (opts: { binding: { session: { stableId: string; name: string } }; stdout: Writable }) => {
      opts.stdout.write(`ok:${opts.binding.session.stableId}\n`);
      return { exitCode: 0 };
    });

    const baseOpts = {
      store,
      accountClient: accountClient as unknown as NonNullable<Parameters<typeof runMain>[1]>['accountClient'],
      connectionFactory: (async () => mockConn) as unknown as NonNullable<Parameters<typeof runMain>[1]>['connectionFactory'],
      runExec: runExecMock as unknown as NonNullable<Parameters<typeof runMain>[1]>['runExec'],
    };

    // Case 1: Stale stableId, live main exists -> rebind by name & update slot
    const out1 = createBufferStream();
    expect(await runMain(['exec', '1', '--', 'echo', 'hi'], { ...baseOpts, stdout: out1.stream, stderr: createBufferStream().stream })).toBe(0);
    expect(out1.read()).toBe('ok:tmux:live-2\n');
    let snap = await store.read();
    expect((snap.config as any).zterm.cli.slots['1'].session.stableId).toBe('tmux:live-2');

    // Case 2: Exact stableId is live -> executes without rewriting config
    const updateSpy = vi.spyOn(store, 'update');
    const out2 = createBufferStream();
    expect(await runMain(['exec', '1', '--', 'echo', 'hi'], { ...baseOpts, stdout: out2.stream, stderr: createBufferStream().stream })).toBe(0);
    expect(out2.read()).toBe('ok:tmux:live-2\n');
    expect(updateSpy).not.toHaveBeenCalled();
    updateSpy.mockRestore();

    // Case 3: Bound session was reaped (0 sessions) -> auto-create main & refresh slot
    sessionsOnHost = [];
    const out3 = createBufferStream();
    expect(await runMain(['exec', '1', '--', 'echo', 'hi'], { ...baseOpts, stdout: out3.stream, stderr: createBufferStream().stream })).toBe(0);
    expect(mockConn.createSession).toHaveBeenCalledWith({ sessionName: 'main' }, expect.any(AbortSignal));
    expect(out3.read()).toBe('ok:tmux:recreated-3\n');
    snap = await store.read();
    expect((snap.config as any).zterm.cli.slots['1'].session.stableId).toBe('tmux:recreated-3');
  });
});
