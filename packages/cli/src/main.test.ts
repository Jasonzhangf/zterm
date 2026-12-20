import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getEventListeners } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AccountClient,
  type AccountClientFetch,
  type AuthenticatedAccount,
} from './account-client.js';
import type {
  SessionChannel,
  SessionConnection,
  SessionConnectionEvent,
} from './connection.js';
import { runMain } from './main.js';
import type { PromptPort } from './prompts.js';
import type { CliSlotBinding } from './slot-store.js';
import type { SyncedSlot } from '../../shared/src/connection/cli-slot-config.js';
import {
  SharedConfigStore,
  getSharedConfigPath,
} from '../../shared/src/node/shared-config.js';

class TestPrompts implements PromptPort {
  text = vi.fn(async () => '');
  password = vi.fn(async () => '');
  async select<T>(
    _message: string,
    choices: readonly { label: string; value: T }[],
  ): Promise<T> {
    const first = choices[0];
    if (!first) throw new Error('test prompt has no choices');
    return first.value;
  }
  confirm = vi.fn(async () => false);
}

class TestPromptInput extends PassThrough {
  isTTY = true;
  isRaw = false;

  setRawMode(value: boolean) {
    this.isRaw = value;
    return this;
  }
}

function outputCapture() {
  let text = '';
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      text += chunk.toString();
      callback();
    },
  });
  return {
    stream,
    read: () => text,
  };
}

async function waitForOutput(
  capture: ReturnType<typeof outputCapture>,
  pattern: RegExp,
  timeoutMs = 1_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pattern.test(capture.read())) return;
    await delay(10);
  }
  throw new Error(`timed out waiting for ${pattern}: ${capture.read()}`);
}

function account(accessToken = 'account-access-secret'): AuthenticatedAccount {
  return {
    relayBaseUrl: 'https://relay.example.test/zterm/',
    accessToken,
    user: {
      id: 'user-1',
      username: 'jason',
    },
    directory: {
      schemaVersion: 1,
      user: {
        id: 'user-1',
        username: 'jason',
      },
      devices: [],
      updatedAt: '2026-10-20T00:00:00.000Z',
    },
  };
}

function boundBinding(): CliSlotBinding {
  return {
    account: {
      relayBaseUrl: 'https://relay.example.test/zterm/',
      userId: 'user-1',
    },
    server: {
      deviceId: 'device-1',
      daemonHostId: 'daemon-1',
      displayName: 'Mac Studio',
    },
    session: {
      backend: 'tmux',
      stableId: 'stable-1',
      name: 'work',
    },
    widthMode: 'adaptive-phone',
  };
}

const CLOUD_RELAY = 'https://relay.example.test/zterm/';
const CLOUD_SECRET = 'account-access-secret';

function cloudAuth(userId = 'user-1') {
  return {
    loginId: `login-${userId}`,
    userId,
    username: 'jason',
    accessToken: CLOUD_SECRET,
    authenticatedAt: '2026-10-20T00:00:00.000Z',
  };
}

function slotFor(
  slot: number,
  options: {
    alias?: string;
    name?: string;
    displayName?: string;
    userId?: string;
    widthMode?: CliSlotBinding['widthMode'];
  } = {},
): CliSlotBinding {
  const name = options.name ?? 'work';
  return {
    ...(options.alias === undefined ? {} : { alias: options.alias }),
    account: {
      relayBaseUrl: CLOUD_RELAY,
      userId: options.userId ?? 'user-1',
    },
    server: {
      deviceId: `device-${slot}`,
      daemonHostId: `daemon-${slot}`,
      displayName: options.displayName ?? 'Mac Studio',
    },
    session: {
      backend: 'tmux',
      stableId: `stable-${slot}-${name}`,
      name,
    },
    widthMode: options.widthMode ?? 'adaptive-phone',
  };
}

function syncedFor(
  slot: number,
  options: Parameters<typeof slotFor>[1] = {},
): SyncedSlot {
  const local = slotFor(slot, options);
  return {
    slot,
    ...(local.alias === undefined ? {} : { alias: local.alias }),
    server: local.server,
    session: local.session,
    widthMode: local.widthMode,
  };
}

function cloudOk(slots: SyncedSlot[], userId = 'user-1') {
  return {
    ok: true,
    schemaVersion: 1,
    user: { id: userId },
    config: { configured: true, slots },
  };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function seedSlots(
  store: SharedConfigStore,
  slots: Record<string, CliSlotBinding>,
  loggedIn = true,
) {
  await store.update((config) => {
    config.zterm = {
      cli: {
        server: { relayBaseUrl: CLOUD_RELAY },
        ...(loggedIn ? { auth: cloudAuth() } : {}),
        slots,
      },
    };
    return { value: undefined, changed: true };
  });
}

function configText(homeDir: string): string | undefined {
  try {
    return readFileSync(getSharedConfigPath(homeDir), 'utf8');
  } catch {
    return undefined;
  }
}

function configSlots(homeDir: string): Record<string, CliSlotBinding> {
  const config = JSON.parse(readFileSync(getSharedConfigPath(homeDir), 'utf8'));
  return config.zterm.cli.slots;
}

function accountWithBoundServer(): AuthenticatedAccount {
  const value = account();
  return {
    ...value,
    directory: {
      ...value.directory,
      devices: [{
        deviceId: 'device-1',
        deviceName: 'Mac Studio',
        platform: 'darwin',
        appVersion: '1.0.0',
        client: {
          connected: true,
          lastSeenAt: '2026-10-20T00:00:00.000Z',
        },
        daemon: {
          hostId: 'daemon-1',
          version: '1.0.0',
          presence: {
            connected: true,
            lastSeenAt: '2026-10-20T00:00:00.000Z',
          },
          endpoints: [],
          sessions: [],
          lastPublishedAt: '2026-10-20T00:00:00.000Z',
        },
      }],
    },
  };
}

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    cleanup();
  }
});

function testStore() {
  const homeDir = mkdtempSync(join(tmpdir(), 'zterm-cli-main-'));
  cleanups.push(() => rmSync(homeDir, { recursive: true, force: true }));
  return {
    homeDir,
    store: new SharedConfigStore({ homeDir }),
  };
}

describe('zterm public main contract', () => {
  it('serves help and version without reading or creating shared config', async () => {
    const { homeDir, store } = testStore();
    const stdout = outputCapture();
    const stderr = outputCapture();

    await expect(runMain(['--help'], {
      store,
      stdout: stdout.stream,
      stderr: stderr.stream,
      signal: new AbortController().signal,
    })).resolves.toBe(0);
    expect(stdout.read()).toContain('zterm <slot>');
    expect(stdout.read()).toContain('zterm list');
    expect(stdout.read()).toContain('zterm daemon install');
    expect(stdout.read()).toContain('zterm help [api]');
    expect(stdout.read()).toContain('~/.zterm/daemon-runtime.json');
    expect(stderr.read()).toBe('');

    for (const argv of [['help', 'api'], ['api', '--help'], ['--help', 'api']]) {
      const apiDocStdout = outputCapture();
      await expect(runMain(argv, {
        store,
        stdout: apiDocStdout.stream,
        stderr: stderr.stream,
        signal: new AbortController().signal,
      })).resolves.toBe(0);
      expect(apiDocStdout.read()).toContain('ZTerm Interconnect Public API (v1)');
      expect(apiDocStdout.read()).toContain('/v1/messages/send');
      expect(apiDocStdout.read()).toContain('/api/auth/refresh');
      expect(stderr.read()).toBe('');
    }

    const versionStdout = outputCapture();
    await expect(runMain(['--version'], {
      store,
      stdout: versionStdout.stream,
      stderr: stderr.stream,
      signal: new AbortController().signal,
    })).resolves.toBe(0);
    expect(versionStdout.read()).toMatch(/^zterm \d+\.\d+\.\d+\n$/);
    expect(() => readFileSync(getSharedConfigPath(homeDir), 'utf8')).toThrow();
  });

  it('rejects an invalid numbered slot with usage exit code 2', async () => {
    const { store } = testStore();
    const stdout = outputCapture();
    const stderr = outputCapture();

    const exitCode = await runMain(['0'], {
      store,
      stdout: stdout.stream,
      stderr: stderr.stream,
      signal: new AbortController().signal,
    });

    expect(exitCode).toBe(2);
    expect(stdout.read()).toBe('');
    expect(stderr.read()).toContain('槽位编号必须是大于等于 1 的整数');
  });

  it('lists slots and Relay devices with IPs and bindings via zterm list', async () => {
    const { store } = testStore();
    await seedSlots(store, {
      '21': slotFor(21, { alias: 'router' }),
    });
    const fetchImpl = vi.fn(async () => jsonResponse({
      user: { id: 'user-1', username: 'jason' },
      directory: {
        schemaVersion: 1,
        user: { id: 'user-1', username: 'jason' },
        updatedAt: '2026-10-20T00:00:00.000Z',
        devices: [
          {
            deviceId: 'device-21',
            deviceName: 'coder2 | Ubuntu 22.04 x64 | tmux | 0.1.6',
            platform: 'linux',
            appVersion: '0.1.6',
            client: { connected: false, lastSeenAt: '2026-10-20T00:00:00.000Z' },
            daemon: {
              hostId: 'daemon-21',
              version: '0.1.6',
              presence: { connected: true, lastSeenAt: '2026-10-20T00:00:00.000Z' },
              endpoints: [
                {
                  id: 'ts',
                  kind: 'tailscale',
                  host: '100.77.236.86',
                  port: 4312,
                  authRequired: true,
                  lastSeenAt: '2026-10-20T00:00:00.000Z',
                },
              ],
              sessions: [{ name: 'main', updatedAt: '2026-10-20T00:00:00.000Z' }],
              lastPublishedAt: '2026-10-20T00:00:00.000Z',
            },
          },
        ],
      },
    }));
    const stdout = outputCapture();
    const stderr = outputCapture();

    const exitCode = await runMain(['list'], {
      store,
      accountClient: new AccountClient(fetchImpl),
      stdout: stdout.stream,
      stderr: stderr.stream,
      signal: new AbortController().signal,
    });

    expect(exitCode).toBe(0);
    expect(stderr.read()).toBe('');
    const out = stdout.read();
    expect(out).toContain('槽位 21 · router');
    expect(out).toContain('online | tailscale:100.77.236.86:4312');
    expect(out).toContain('coder2 | Ubuntu 22.04 x64 | tmux | 0.1.6');
    expect(out).toContain('slots: 21(router)');
    expect(out).toContain('sessions: main');
  });

  it('lists an empty local slot store without login or a config write', async () => {
    const { homeDir, store } = testStore();
    const stdout = outputCapture();

    const exitCode = await runMain(['slot', 'list'], {
      store,
      stdout: stdout.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    });

    expect(exitCode).toBe(0);
    expect(stdout.read()).toContain('没有已配置的槽位');
    expect(() => readFileSync(getSharedConfigPath(homeDir), 'utf8')).toThrow();
  });

  it('returns the local no-slot failure for a no-argument launch', async () => {
    const { homeDir, store } = testStore();
    const stdout = outputCapture();
    const stderr = outputCapture();

    const exitCode = await runMain([], {
      store,
      prompts: new TestPrompts(),
      stdout: stdout.stream,
      stderr: stderr.stream,
      signal: new AbortController().signal,
    });

    expect(exitCode).toBe(1);
    expect(stdout.read()).toBe('');
    expect(stderr.read()).toContain('没有已配置的槽位');
    expect(() => readFileSync(getSharedConfigPath(homeDir), 'utf8')).toThrow();
  });

  it('returns a real auth-required failure for slot set without login', async () => {
    const { store } = testStore();
    const stderr = outputCapture();

    const exitCode = await runMain(['slot', 'set', '1'], {
      store,
      prompts: new TestPrompts(),
      stdout: outputCapture().stream,
      stderr: stderr.stream,
      signal: new AbortController().signal,
    });

    expect(exitCode).toBe(1);
    expect(stderr.read()).toContain('尚未登录');
    expect(stderr.read()).toContain('zterm login');
  });

  it('wires config login and local logout without projecting secrets', async () => {
    const { homeDir, store } = testStore();
    const secret = 'account-access-secret';
    await store.update((config) => {
      config.zterm = {
        cli: {
          server: { relayBaseUrl: 'https://relay.example.test/zterm/' },
          loginInput: { username: 'jason', password: 'one-shot-secret' },
        },
      };
      return { value: undefined, changed: true };
    });
    const accountClient = {
      login: vi.fn(async () => account(secret)),
      me: vi.fn(),
      directory: vi.fn(),
    } as unknown as Pick<AccountClient, 'login' | 'me' | 'directory'>;
    const loginStdout = outputCapture();

    const loginExit = await runMain(['login', '--from-config'], {
      store,
      accountClient,
      prompts: new TestPrompts(),
      stdout: loginStdout.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    });

    expect(loginExit).toBe(0);
    expect(loginStdout.read()).toContain('登录成功');
    expect(loginStdout.read()).not.toContain(secret);
    expect(loginStdout.read()).not.toContain('one-shot-secret');
    const configAfterLogin = readFileSync(getSharedConfigPath(homeDir), 'utf8');
    expect(configAfterLogin).toContain(secret);
    expect(configAfterLogin).not.toContain('one-shot-secret');

    const logoutStdout = outputCapture();
    const logoutExit = await runMain(['logout'], {
      store,
      stdout: logoutStdout.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    });

    expect(logoutExit).toBe(0);
    expect(logoutStdout.read()).toContain('已清除本机 CLI 登录态');
    expect(readFileSync(getSharedConfigPath(homeDir), 'utf8')).not.toContain(secret);
  });

  it('cancels the default login prompt through the resolved command signal', async () => {
    const { store } = testStore();
    await store.update((config) => {
      config.zterm = {
        cli: {
          server: { relayBaseUrl: 'http://127.0.0.1:9/zterm/' },
        },
      };
      return { value: undefined, changed: true };
    });
    const controller = new AbortController();
    const input = new TestPromptInput();
    const stdout = outputCapture();
    const stderr = outputCapture();
    const accountClient = {
      login: vi.fn(),
      me: vi.fn(),
      directory: vi.fn(),
    } as unknown as Pick<AccountClient, 'login' | 'me' | 'directory'>;

    const pending = runMain(['login'], {
      store,
      accountClient,
      stdin: input,
      stdout: stdout.stream,
      stderr: stderr.stream,
      signal: controller.signal,
    });
    await waitForOutput(stdout, /账号/);
    controller.abort();

    const outcome = await Promise.race([
      pending,
      delay(500).then(() => 'timeout' as const),
    ]);
    if (outcome === 'timeout') {
      input.end();
      await pending.catch(() => undefined);
    }

    expect(outcome).toBe(130);
    expect(accountClient.login).not.toHaveBeenCalled();
    expect(input.listenerCount('keypress')).toBe(0);
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0);
    expect(stderr.read()).toContain('登录已取消');
  });

  it('preserves daemon status exit semantics and output', async () => {
    const { store } = testStore();
    const stdout = outputCapture();
    const stderr = outputCapture();
    const daemonStatus = vi.fn(async () => ({
      command: 'zterm-daemon',
      args: ['status'],
      exitCode: 3,
      signal: null,
      stdout: 'service failed\n',
      stderr: 'detail\n',
      state: 'observed' as const,
    }));

    const exitCode = await runMain(['daemon', 'status'], {
      store,
      daemonStatus,
      stdout: stdout.stream,
      stderr: stderr.stream,
      signal: new AbortController().signal,
    });

    expect(exitCode).toBe(3);
    expect(stdout.read()).toBe('service failed\n');
    expect(stderr.read()).toBe('detail\n');
    expect(daemonStatus).toHaveBeenCalledTimes(1);
  });

  it.each([
    { exitCode: 0, fail: false, stderrText: '' },
    { exitCode: 1, fail: true, stderrText: '无法连接槽位绑定的 session。\n' },
  ])('launches the exact numbered slot and closes its connection on exit $exitCode', async ({ exitCode, fail, stderrText }) => {
    const { store } = testStore();
    const binding = boundBinding();
    const secret = 'account-access-secret';
    await store.update((config) => {
      config.zterm = {
        cli: {
          server: { relayBaseUrl: binding.account.relayBaseUrl },
          auth: {
            loginId: 'login-1',
            userId: binding.account.userId,
            username: 'jason',
            accessToken: secret,
            authenticatedAt: '2026-10-20T00:00:00.000Z',
          },
          slots: { '1': binding },
        },
      };
      return { value: undefined, changed: true };
    });

    const accountClient = {
      login: vi.fn(),
      me: vi.fn(async () => accountWithBoundServer()),
      directory: vi.fn(async () => accountWithBoundServer().directory),
    } as unknown as Pick<AccountClient, 'login' | 'me' | 'directory'>;
    const close = vi.fn();
    const connection = { close } as unknown as SessionConnection;
    const connectionFactory = vi.fn(async () => connection);
    const runTerminal = vi.fn(async () => {
      if (fail) throw new Error('terminal launch failed');
      return { exitCode: 0 };
    });
    const stdout = outputCapture();
    const stderr = outputCapture();

    const result = await runMain(['1'], {
      store,
      accountClient,
      connectionFactory,
      runTerminal,
      stdout: stdout.stream,
      stderr: stderr.stream,
      signal: new AbortController().signal,
    });

    expect(result).toBe(exitCode);
    expect(accountClient.me).toHaveBeenCalledWith({
      relayBaseUrl: binding.account.relayBaseUrl,
      accessToken: secret,
    }, expect.any(AbortSignal));
    expect(connectionFactory).toHaveBeenCalledWith(
      accountWithBoundServer(),
      {
        deviceId: binding.server.deviceId,
        daemonHostId: binding.server.daemonHostId,
      },
      expect.any(AbortSignal),
    );
    expect(runTerminal).toHaveBeenCalledWith({
      store,
      binding,
      connection,
      signal: expect.any(AbortSignal),
    });
    expect(close).toHaveBeenCalledWith('main-terminal-complete');
    expect(stdout.read()).toBe('');
    expect(stderr.read()).toBe(stderrText);
  });

  it('projects a snapshot through renderer and closes slot-set connections on success', async () => {
    const { store } = testStore();
    const binding = boundBinding();
    const auth = {
      relayBaseUrl: binding.account.relayBaseUrl,
      loginId: 'login-1',
      userId: binding.account.userId,
      username: 'jason',
      accessToken: 'account-access-secret',
      authenticatedAt: '2026-10-20T00:00:00.000Z',
    };
    await store.update((config) => {
      config.zterm = {
        cli: {
          server: { relayBaseUrl: binding.account.relayBaseUrl },
          auth,
        },
      };
      return { value: undefined, changed: true };
    });
    const directory = accountWithBoundServer().directory;
    const accountClient = {
      login: vi.fn(),
      me: vi.fn(async () => accountWithBoundServer()),
      directory: vi.fn(async () => directory),
    } as unknown as Pick<AccountClient, 'login' | 'me' | 'directory'>;
    let actionSelections = 0;
    const select = vi.fn(async <T>(
      message: string,
      choices: readonly { label: string; value: T }[],
    ): Promise<T> => {
      if (message === '配置槽位 1') {
        actionSelections += 1;
        return choices[actionSelections === 1 ? 1 : 0]!.value;
      }
      return choices[0]!.value;
    }) as PromptPort['select'];
    const prompts: PromptPort = {
      text: vi.fn(async () => ''),
      password: vi.fn(async () => ''),
      select,
      confirm: vi.fn(async () => false),
    };
    const close = vi.fn();
    const channel = { close } as unknown as SessionChannel;
    const listeners = new Set<(event: SessionConnectionEvent) => void>();
    const connection = {
      state: 'ready',
      listSessions: vi.fn(async () => ({
        sessions: ['work'],
        sessionCatalog: [{
          name: 'work',
          backend: 'tmux',
          stableId: 'stable-1',
        }],
      })),
      readSnapshot: vi.fn(async () => ({
        status: 'available',
        backend: 'tmux',
        stableId: 'stable-1',
        head: {
          revision: 1,
          bufferStartIndex: 0,
          bufferLines: 1,
          latestEndIndex: 1,
        },
        body: {
          revision: 1,
          startIndex: 0,
          endIndex: 1,
          rows: 1,
          cols: 8,
          lines: [{
            i: 0,
            t: 'preview',
          }],
        },
      })),
      close,
      onEvent: vi.fn((listener: (event: SessionConnectionEvent) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }),
      openExisting: vi.fn(async () => channel),
    } as unknown as SessionConnection;
    const connectionFactory = vi.fn(async () => connection);
    const stdout = outputCapture();

    const exitCode = await runMain(['slot', 'set', '1', '--width-mode', 'mirror-fixed'], {
      store,
      accountClient,
      prompts,
      connectionFactory,
      stdout: stdout.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    });

    expect(exitCode).toBe(0);
    expect(connectionFactory).toHaveBeenCalledWith(
      accountWithBoundServer(),
      {
        deviceId: binding.server.deviceId,
        daemonHostId: binding.server.daemonHostId,
      },
      expect.any(AbortSignal),
    );
    expect(connection.readSnapshot).toHaveBeenCalledWith({
      backend: 'tmux',
      stableId: 'stable-1',
      maxLines: 80,
    });
    expect(stdout.read()).toContain('\x1b[0m\x1b[?25h');
    expect(stdout.read()).toContain('预览：work · tmux');
    expect(stdout.read().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')).toContain('preview');
    expect(close).toHaveBeenCalledWith('slot-configure-complete');
  });

  it('preserves daemon config exit semantics and output', async () => {
    const { store } = testStore();
    const stdout = outputCapture();
    const stderr = outputCapture();
    const daemonConfig = vi.fn(async () => ({
      command: 'zterm-daemon',
      args: ['config'],
      exitCode: 4,
      signal: null,
      stdout: '{"server":{"port":3333}}\n',
      stderr: 'config warning\n',
      state: 'observed' as const,
    }));

    const exitCode = await runMain(['daemon', 'config'], {
      store,
      daemonConfig,
      stdout: stdout.stream,
      stderr: stderr.stream,
      signal: new AbortController().signal,
    });

    expect(exitCode).toBe(4);
    expect(stdout.read()).toBe('{"server":{"port":3333}}\n');
    expect(stderr.read()).toBe('config warning\n');
    expect(daemonConfig).toHaveBeenCalledTimes(1);
  });

  it('accepts daemon install options in either order', async () => {
    const { store } = testStore();
    const daemonInstall = vi.fn(async () => ({
      phase: 'verify' as const,
      installedVersion: '1.2.3',
      payloadPackage: '@jsonstudio/zterm-daemon-darwin-arm64',
      commandAvailable: true,
      filesWritten: [],
      previousEntryPreserved: 'unknown' as const,
    }));

    for (const args of [
      ['daemon', 'install', '--version', '1.2.3', '--registry', 'https://npm.example/'],
      ['daemon', 'install', '--registry', 'https://npm.example/', '--version', '1.2.3'],
    ]) {
      const exitCode = await runMain(args, {
        store,
        daemonInstall,
        stdout: outputCapture().stream,
        stderr: outputCapture().stream,
        signal: new AbortController().signal,
      });
      expect(exitCode).toBe(0);
    }

    expect(daemonInstall).toHaveBeenNthCalledWith(1, {
      version: '1.2.3',
      registry: 'https://npm.example/',
      signal: expect.any(AbortSignal),
    });
    expect(daemonInstall).toHaveBeenNthCalledWith(2, {
      version: '1.2.3',
      registry: 'https://npm.example/',
      signal: expect.any(AbortSignal),
    });
  });

  it('prints installation-only completion without claiming a service state', async () => {
    const { store } = testStore();
    const daemonInstall = vi.fn(async () => ({
      phase: 'verify' as const,
      installedVersion: '1.2.3',
      payloadPackage: '@jsonstudio/zterm-daemon-darwin-arm64',
      commandAvailable: true,
      filesWritten: [],
      previousEntryPreserved: 'unknown' as const,
    }));
    const stdout = outputCapture();

    const exitCode = await runMain(['daemon', 'install'], {
      store,
      daemonInstall,
      stdout: stdout.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    });

    expect(exitCode).toBe(0);
    const output = stdout.read();
    expect(output).toContain('daemon 安装完成：1.2.3');
    expect(output).toContain('安装命令未执行服务激活；现有服务状态保持不变。');
    expect(output).not.toContain('服务已启动');
  });

  it('rejects the removed --no-start option before installer dispatch', async () => {
    const { store } = testStore();
    const daemonInstall = vi.fn();
    const stderr = outputCapture();

    const exitCode = await runMain(['daemon', 'install', '--no-start'], {
      store,
      daemonInstall,
      stdout: outputCapture().stream,
      stderr: stderr.stream,
      signal: new AbortController().signal,
    });

    expect(exitCode).toBe(2);
    expect(stderr.read()).toContain(
      '--no-start 已移除：daemon install 现在只安装和验证，不执行服务激活。',
    );
    expect(daemonInstall).not.toHaveBeenCalled();
  });

  it('preserves an explicit daemon installation failure', async () => {
    const { store } = testStore();
    const daemonInstall = vi.fn(async () => ({
      phase: 'verify' as const,
      installedVersion: '1.2.3',
      payloadPackage: '@jsonstudio/zterm-daemon-darwin-arm64',
      commandAvailable: true,
      filesWritten: ['/usr/local/lib/node_modules/@jsonstudio/zterm-daemon'],
      previousEntryPreserved: 'unknown' as const,
      error: {
        code: 'daemon_entry_verification_failed',
        message: 'official daemon command did not report 1.2.3',
      },
    }));
    const stderr = outputCapture();

    const exitCode = await runMain(['daemon', 'install'], {
      store,
      daemonInstall,
      stdout: outputCapture().stream,
      stderr: stderr.stream,
      signal: new AbortController().signal,
    });

    expect(exitCode).toBe(1);
    expect(stderr.read()).toContain('official daemon command did not report 1.2.3');
  });

  it('delegates upgrade registry selection and preserves the unchanged state', async () => {
    const { store } = testStore();
    const stdout = outputCapture();
    const upgrade = vi.fn(async () => ({
      beforeVersion: '0.1.0',
      installationState: 'unchanged' as const,
    }));

    const exitCode = await runMain(['upgrade', '--registry', 'https://npm.example/'], {
      store,
      upgrade,
      stdout: stdout.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    });

    expect(exitCode).toBe(0);
    expect(upgrade).toHaveBeenCalledWith({
      registry: 'https://npm.example/',
      signal: expect.any(AbortSignal),
    });
    expect(stdout.read()).toBe('CLI 已是版本 0.1.0。\n');
  });

  it('restores missing CLI auth from daemon relay credentials after upgrade without losing daemon config', async () => {
    const { store } = testStore();
    await store.update((config) => {
      config.mobile = {
        relay: {
          relayUrl: CLOUD_RELAY,
          username: 'jason',
          password: 'daemon-password-secret',
        },
      };
      return { value: undefined, changed: true };
    });
    const stdout = outputCapture();
    const upgrade = vi.fn(async () => ({
      beforeVersion: '0.1.8',
      requestedVersion: '0.1.9',
      observedVersion: '0.1.9',
      installationState: 'updated' as const,
    }));
    const accountClient = {
      login: vi.fn(async () => account('upgraded-token')),
      me: vi.fn(async () => ({
        relayBaseUrl: CLOUD_RELAY,
        user: { id: 'user-1', username: 'jason' },
        accessToken: 'upgraded-token',
      })),
      directory: vi.fn(async () => ({
        schemaVersion: 1,
        user: { id: 'user-1', username: 'jason' },
        devices: [],
        updatedAt: '2026-12-20T00:00:00.000Z',
      })),
    } as unknown as Pick<AccountClient, 'login' | 'me' | 'directory'>;

    const exitCode = await runMain(['upgrade'], {
      store,
      upgrade,
      accountClient,
      stdout: stdout.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    });

    expect(exitCode).toBe(0);
    expect(stdout.read()).toContain('CLI 已升级：0.1.8 -> 0.1.9');
    expect(stdout.read()).toContain('已自动补齐并保持本机 CLI 登录态。');
    const after = await store.read();
    expect((after.config as any).zterm.cli.auth.accessToken).toBe('upgraded-token');
    expect((after.config as any).mobile.relay.password).toBe('daemon-password-secret');
  });

  it('serves slot help without any network request or config write', async () => {
    const { homeDir, store } = testStore();
    const fetchImpl = vi.fn(async () => {
      throw new Error('unexpected network request');
    });
    const cases: Array<[string[], RegExp]> = [
      [['slot', '--help'], /zterm slot rename <slot> <name>/],
      [['slot', 'list', '--help'], /zterm slot list/],
      [['slot', 'rename', '--help'], /zterm slot rename <slot> <name>/],
      [['slot', 'pull', '--help'], /zterm slot pull --all/],
      [['slot', 'push', '--help'], /zterm slot push --all/],
    ];

    for (const [args, pattern] of cases) {
      const stdout = outputCapture();
      const stderr = outputCapture();
      await expect(runMain(args, {
        store,
        accountClient: new AccountClient(fetchImpl),
        stdout: stdout.stream,
        stderr: stderr.stream,
        signal: new AbortController().signal,
      })).resolves.toBe(0);
      expect(stdout.read()).toMatch(pattern);
      expect(stderr.read()).toBe('');
    }

    const topLevel = outputCapture();
    await expect(runMain(['--help'], {
      store,
      stdout: topLevel.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    })).resolves.toBe(0);
    expect(topLevel.read()).toContain('zterm slot pull --all');
    expect(topLevel.read()).toContain('zterm slot push --all');
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(configText(homeDir)).toBeUndefined();
  });

  it('uses one label projection for slot list and the no-argument selector', async () => {
    const { store } = testStore();
    await seedSlots(store, {
      '1': slotFor(1, { alias: '工作台' }),
      '2': slotFor(2, { name: 'build', displayName: 'MacBook Air' }),
    });
    const listStdout = outputCapture();
    const listExit = await runMain(['slot', 'list'], {
      store,
      stdout: listStdout.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    });

    expect(listExit).toBe(0);
    expect(listStdout.read()).toContain(
      '槽位 1 · 工作台 · Mac Studio / work',
    );
    expect(listStdout.read()).toContain(
      '槽位 2 · MacBook Air / build',
    );

    let labels: string[] = [];
    const select = vi.fn(async <T>(
      _message: string,
      choices: readonly { label: string; value: T }[],
    ): Promise<T> => {
      labels = choices.map((choice) => choice.label);
      return choices[0]!.value;
    }) as PromptPort['select'];
    const prompts: PromptPort = {
      text: vi.fn(async () => ''),
      password: vi.fn(async () => ''),
      select,
      confirm: vi.fn(async () => false),
    };
    const selectorExit = await runMain([], {
      store,
      prompts,
      stdout: outputCapture().stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    });

    expect(selectorExit).toBe(1);
    expect(labels).toEqual([
      '槽位 1 · 工作台 · Mac Studio / work',
      '槽位 2 · MacBook Air / build',
    ]);
  });

  it('renames the alias only and works while logged out', async () => {
    const { homeDir, store } = testStore();
    const original = slotFor(1);
    await seedSlots(store, { '1': original }, false);
    const accountClient = {
      login: vi.fn(),
      me: vi.fn(),
      directory: vi.fn(),
    } as unknown as Pick<AccountClient, 'login' | 'me' | 'directory'>;
    const stdout = outputCapture();

    const exitCode = await runMain(['slot', 'rename', '1', '工作台'], {
      store,
      accountClient,
      stdout: stdout.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    });

    expect(exitCode).toBe(0);
    expect(stdout.read()).toContain('已保存槽位 1 的别名：工作台');
    expect(configSlots(homeDir)['1']).toEqual({ ...original, alias: '工作台' });
    expect(JSON.parse(configText(homeDir)!).zterm.cli.auth).toBeUndefined();
    expect(accountClient.login).not.toHaveBeenCalled();
    expect(accountClient.me).not.toHaveBeenCalled();
    expect(accountClient.directory).not.toHaveBeenCalled();
  });

  it('rejects rename usage, missing slots, and invalid aliases without mutation', async () => {
    const { homeDir, store } = testStore();
    await seedSlots(store, { '1': slotFor(1) }, false);
    const before = configText(homeDir);

    for (const args of [
      ['slot', 'rename'],
      ['slot', 'rename', '1'],
      ['slot', 'rename', '0', 'x'],
      ['slot', 'rename', '1', 'two', 'words'],
    ]) {
      const stdout = outputCapture();
      const stderr = outputCapture();
      await expect(runMain(args, {
        store,
        stdout: stdout.stream,
        stderr: stderr.stream,
        signal: new AbortController().signal,
      })).resolves.toBe(2);
      expect(stdout.read()).toBe('');
      expect(stderr.read()).toContain('用法错误');
    }
    expect(configText(homeDir)).toBe(before);

    const missingStderr = outputCapture();
    await expect(runMain(['slot', 'rename', '2', 'x'], {
      store,
      stdout: outputCapture().stream,
      stderr: missingStderr.stream,
      signal: new AbortController().signal,
    })).resolves.toBe(1);
    expect(missingStderr.read()).toContain('槽位 2 未配置');
    expect(configText(homeDir)).toBe(before);

    const invalidStderr = outputCapture();
    await expect(runMain(['slot', 'rename', '1', '   '], {
      store,
      stdout: outputCapture().stream,
      stderr: invalidStderr.stream,
      signal: new AbortController().signal,
    })).resolves.toBe(1);
    expect(invalidStderr.read()).toContain('槽位别名无效');
    expect(configText(homeDir)).toBe(before);
  });

  it('pulls one slot through the real account client and reports the overwrite', async () => {
    const { homeDir, store } = testStore();
    await seedSlots(store, {
      '1': slotFor(1, { name: 'local' }),
      '2': slotFor(2, { name: 'keep' }),
    });
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const accountClient = new AccountClient(async (url, init) => {
      calls.push({ url, init });
      return jsonResponse(cloudOk([
        syncedFor(1, { name: 'cloud', alias: '工作台' }),
      ]));
    });
    const stdout = outputCapture();

    const exitCode = await runMain(['slot', 'pull', '1'], {
      store,
      accountClient,
      stdout: stdout.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    });

    expect(exitCode).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${CLOUD_RELAY}api/cli/slots`);
    expect(calls[0]!.init.method).toBe('GET');
    expect(stdout.read()).toContain('已用云端槽位 1 覆盖本地槽位 1');
    const slots = configSlots(homeDir);
    expect(slots['1']).toMatchObject({
      alias: '工作台',
      account: { relayBaseUrl: CLOUD_RELAY, userId: 'user-1' },
      session: { name: 'cloud' },
    });
    expect(slots['2']!.session.name).toBe('keep');
  });

  it('pulls an explicitly empty cloud scope and reports the local clear', async () => {
    const { homeDir, store } = testStore();
    await seedSlots(store, {
      '1': slotFor(1),
      '2': slotFor(2, { userId: 'user-2' }),
    });
    const stdout = outputCapture();

    const exitCode = await runMain(['slot', 'pull', '--all'], {
      store,
      accountClient: new AccountClient(async () => jsonResponse(cloudOk([]))),
      stdout: stdout.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    });

    expect(exitCode).toBe(0);
    expect(stdout.read()).toContain('已清空当前账号的本地槽位（共 0 个）');
    expect(Object.keys(configSlots(homeDir))).toEqual(['2']);
  });

  it('pushes one slot as a whitelisted cloud binding', async () => {
    const { store } = testStore();
    const local = slotFor(1, { alias: '工作台' });
    await seedSlots(store, { '1': local });
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const stdout = outputCapture();

    const exitCode = await runMain(['slot', 'push', '1'], {
      store,
      accountClient: new AccountClient(async (url, init) => {
        calls.push({ url, init });
        return jsonResponse(cloudOk([syncedFor(1, { alias: '工作台' })]));
      }),
      stdout: stdout.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    });

    expect(exitCode).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${CLOUD_RELAY}api/cli/slots/1`);
    expect(calls[0]!.init.method).toBe('PUT');
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body).toEqual({
      schemaVersion: 1,
      binding: {
        alias: '工作台',
        server: local.server,
        session: local.session,
        widthMode: local.widthMode,
      },
    });
    expect(body.binding).not.toHaveProperty('slot');
    expect(JSON.stringify(body)).not.toContain('account');
    expect(stdout.read()).toContain('已用本地槽位 1 覆盖当前账号的云端槽位 1');
  });

  it('pushes all current-account slots and clears an empty account cloud scope', async () => {
    const first = testStore();
    await seedSlots(first.store, {
      '1': slotFor(1),
      '2': slotFor(2, { userId: 'user-2' }),
    });
    const firstCalls: Array<{ url: string; init: RequestInit }> = [];
    const firstStdout = outputCapture();

    const firstExit = await runMain(['slot', 'push', '--all'], {
      store: first.store,
      accountClient: new AccountClient(async (url, init) => {
        firstCalls.push({ url, init });
        return jsonResponse(cloudOk([]));
      }),
      stdout: firstStdout.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    });

    expect(firstExit).toBe(0);
    expect(firstCalls).toHaveLength(1);
    expect(firstCalls[0]!.url).toBe(`${CLOUD_RELAY}api/cli/slots`);
    const firstBody = JSON.parse(String(firstCalls[0]!.init.body));
    expect(firstBody.slots.map((slot: SyncedSlot) => slot.slot)).toEqual([1]);
    expect(firstStdout.read()).toContain(
      '已用当前账号的本地槽位覆盖云端槽位：共 1 个',
    );

    const empty = testStore();
    await seedSlots(empty.store, {
      '2': slotFor(2, { userId: 'user-2' }),
    });
    const emptyCalls: Array<{ url: string; init: RequestInit }> = [];
    const emptyStdout = outputCapture();

    const emptyExit = await runMain(['slot', 'push', '--all'], {
      store: empty.store,
      accountClient: new AccountClient(async (url, init) => {
        emptyCalls.push({ url, init });
        return jsonResponse(cloudOk([]));
      }),
      stdout: emptyStdout.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    });

    expect(emptyExit).toBe(0);
    const emptyBody = JSON.parse(String(emptyCalls[0]!.init.body));
    expect(emptyBody.slots).toEqual([]);
    expect(emptyStdout.read()).toContain('已清空当前账号的云端槽位（共 0 个）');
  });

  it('rejects bare, mixed, duplicate, out-of-range, and trailing arguments before any request', async () => {
    const { homeDir, store } = testStore();
    await seedSlots(store, { '1': slotFor(1) });
    const before = configText(homeDir);
    const fetchImpl = vi.fn(async () => jsonResponse(cloudOk([])));
    const cases: string[][] = [
      ['slot', 'pull'],
      ['slot', 'push'],
      ['slot', 'pull', '1', '--all'],
      ['slot', 'push', '1', '--all'],
      ['slot', 'pull', '--all', '--all'],
      ['slot', 'push', '--all', '--all'],
      ['slot', 'pull', '1', '2'],
      ['slot', 'pull', '0'],
      ['slot', 'push', '0'],
      ['slot', 'pull', '1.5'],
      ['slot', 'push', 'abc'],
      ['slot', 'pull', '1', 'extra'],
      ['slot', 'push', '--bogus'],
      ['slot', 'pull', '1', '--help'],
      ['slot', 'push', '--help', 'extra'],
    ];

    for (const args of cases) {
      const stdout = outputCapture();
      const stderr = outputCapture();
      await expect(runMain(args, {
        store,
        accountClient: new AccountClient(fetchImpl),
        stdout: stdout.stream,
        stderr: stderr.stream,
        signal: new AbortController().signal,
      })).resolves.toBe(2);
      expect(stdout.read()).toBe('');
      expect(stderr.read()).toContain('用法错误');
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(configText(homeDir)).toBe(before);
    }
  });

  it('maps sync failures to exit 1 with actionable messages', async () => {
    {
      const { store } = testStore();
      await seedSlots(store, { '1': slotFor(1) });
      const stderr = outputCapture();
      await expect(runMain(['slot', 'pull', '1'], {
        store,
        accountClient: new AccountClient(async () => jsonResponse({
          ok: true,
          schemaVersion: 1,
          user: { id: 'user-1' },
          config: { configured: false },
        })),
        stdout: outputCapture().stream,
        stderr: stderr.stream,
        signal: new AbortController().signal,
      })).resolves.toBe(1);
      expect(stderr.read()).toContain('云端尚未配置槽位');
    }

    {
      const { store } = testStore();
      await seedSlots(store, { '1': slotFor(1) });
      const stderr = outputCapture();
      await expect(runMain(['slot', 'pull', '1'], {
        store,
        accountClient: new AccountClient(async () => jsonResponse({
          ok: false,
          error: { code: 'not_found' },
        }, 404)),
        stdout: outputCapture().stream,
        stderr: stderr.stream,
        signal: new AbortController().signal,
      })).resolves.toBe(1);
      expect(stderr.read()).toContain('云槽同步接口不可用');
    }

    {
      const { store } = testStore();
      await seedSlots(store, { '1': slotFor(1) });
      const stderr = outputCapture();
      await expect(runMain(['slot', 'pull', '1'], {
        store,
        accountClient: {
          login: vi.fn(),
          me: vi.fn(),
          directory: vi.fn(),
        } as unknown as Pick<AccountClient, 'login' | 'me' | 'directory'>,
        stdout: outputCapture().stream,
        stderr: stderr.stream,
        signal: new AbortController().signal,
      })).resolves.toBe(1);
      expect(stderr.read()).toContain('不支持云端槽位同步');
    }

    {
      const { store } = testStore();
      await seedSlots(store, { '1': slotFor(1) });
      const stderr = outputCapture();
      await expect(runMain(['slot', 'push', '1'], {
        store,
        accountClient: new AccountClient(async () => {
          throw new Error('socket hang up');
        }),
        stdout: outputCapture().stream,
        stderr: stderr.stream,
        signal: new AbortController().signal,
      })).resolves.toBe(1);
      expect(stderr.read()).toContain('云端写入结果无法确认');
    }

    {
      const { store } = testStore();
      await seedSlots(store, { '1': slotFor(1) }, false);
      const pullStderr = outputCapture();
      await expect(runMain(['slot', 'pull', '1'], {
        store,
        accountClient: new AccountClient(async () => jsonResponse(cloudOk([]))),
        stdout: outputCapture().stream,
        stderr: pullStderr.stream,
        signal: new AbortController().signal,
      })).resolves.toBe(1);
      expect(pullStderr.read()).toContain('未登录');

      const pushStderr = outputCapture();
      await expect(runMain(['slot', 'push', '--all'], {
        store,
        accountClient: new AccountClient(async () => jsonResponse(cloudOk([]))),
        stdout: outputCapture().stream,
        stderr: pushStderr.stream,
        signal: new AbortController().signal,
      })).resolves.toBe(1);
      expect(pushStderr.read()).toContain('未登录');
    }

    {
      const { store } = testStore();
      await seedSlots(store, { '1': slotFor(1) });
      const stderr = outputCapture();
      await expect(runMain(['slot', 'push', '2'], {
        store,
        accountClient: new AccountClient(async () => jsonResponse(cloudOk([]))),
        stdout: outputCapture().stream,
        stderr: stderr.stream,
        signal: new AbortController().signal,
      })).resolves.toBe(1);
      expect(stderr.read()).toContain('本地槽位 2 未配置');
    }

    {
      const { store } = testStore();
      await seedSlots(store, { '1': slotFor(1) });
      const stderr = outputCapture();
      await expect(runMain(['slot', 'pull', '1'], {
        store,
        accountClient: new AccountClient(async () => jsonResponse(cloudOk([]))),
        stdout: outputCapture().stream,
        stderr: stderr.stream,
        signal: new AbortController().signal,
      })).resolves.toBe(1);
      expect(stderr.read()).toContain('云端没有槽位 1');
    }
  });

  it('supports non-interactive zterm slot set with --device, --session, and --alias', async () => {
    const { homeDir, store } = testStore();
    await seedSlots(store, {});
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/me')) {
        return jsonResponse({ user: { id: 'user-1', username: 'jason' } });
      }
      return jsonResponse({
        user: { id: 'user-1', username: 'jason' },
        directory: {
          schemaVersion: 1,
          user: { id: 'user-1', username: 'jason' },
          updatedAt: '2026-10-20T00:00:00.000Z',
          devices: [
            {
              deviceId: 'opwrt-1',
              deviceName: 'opwrt-1 | OpenWrt x86_64 | ash | lite-0.1.6',
              platform: 'linux',
              appVersion: '0.1.6',
              client: { connected: false, lastSeenAt: '2026-10-20T00:00:00.000Z' },
              daemon: {
                hostId: 'opwrt-1',
                version: '0.1.6',
                presence: { connected: true, lastSeenAt: '2026-10-20T00:00:00.000Z' },
                endpoints: [],
                sessions: [{ name: 'main', updatedAt: '2026-10-20T00:00:00.000Z' }],
                lastPublishedAt: '2026-10-20T00:00:00.000Z',
              },
            },
          ],
        },
      });
    });
    const fakeConnection = {
      listSessions: vi.fn(async () => ({
        sessions: ['main'],
        sessionCatalog: [{ name: 'main', backend: 'tmux', stableId: 'stable-opwrt-main' }],
      })),
      readSnapshot: vi.fn(),
      close: vi.fn(),
    };
    const stdout = outputCapture();
    const stderr = outputCapture();

    const exitCode = await runMain(
      ['slot', 'set', '2', '--device', 'opwrt-1', '--session', 'main', '--alias', 'opwrt-1'],
      {
        store,
        accountClient: new AccountClient(fetchImpl),
        connectionFactory: (async () => fakeConnection as unknown as Awaited<ReturnType<typeof import('./application-connection.js').createApplicationConnection>>),
        stdout: stdout.stream,
        stderr: stderr.stream,
        signal: new AbortController().signal,
      },
    );

    expect(exitCode).toBe(0);
    expect(stderr.read()).toBe('');
    expect(stdout.read()).toContain('已保存槽位 2');
    expect(configSlots(homeDir)['2']).toMatchObject({
      alias: 'opwrt-1',
      server: { deviceId: 'opwrt-1', daemonHostId: 'opwrt-1' },
      session: { backend: 'tmux', stableId: 'stable-opwrt-main', name: 'main' },
    });
  });

  it('supports session commands and selects PowerShell for a Windows exec target with a custom name', async () => {
    const { store } = testStore();
    await seedSlots(store, {
      '2': {
        ...slotFor(2, { alias: 'coder2', name: 'main' }),
        server: {
          deviceId: 'coder2',
          daemonHostId: 'coder2',
          displayName: 'coder2 | Ubuntu 22.04 x64 | tmux | 0.1.6',
        },
      },
    });
    const fetchImpl = vi.fn(async () => jsonResponse({
      user: { id: 'user-1', username: 'jason' },
      directory: {
        schemaVersion: 1,
        user: { id: 'user-1', username: 'jason' },
        updatedAt: '2026-10-20T00:00:00.000Z',
        devices: [
          {
            deviceId: 'coder2',
            deviceName: 'Build workstation',
            platform: 'win32',
            appVersion: '0.1.6',
            client: { connected: false, lastSeenAt: '2026-10-20T00:00:00.000Z' },
            daemon: {
              hostId: 'coder2',
              version: '0.1.6',
              presence: { connected: true, lastSeenAt: '2026-10-20T00:00:00.000Z' },
              endpoints: [],
              sessions: [{ name: 'main', updatedAt: '2026-10-20T00:00:00.000Z' }],
              lastPublishedAt: '2026-10-20T00:00:00.000Z',
            },
          },
        ],
      },
    }));
    const fakeConn = {
      listSessions: vi.fn(async () => ({
        sessions: ['main', 'work'],
        sessionCatalog: [
          { name: 'main', backend: 'tmux', stableId: 's-main' },
          { name: 'work', backend: 'tmux', stableId: 's-work' },
        ],
      })),
      createSession: vi.fn(async () => ({
        sessions: ['main', 'work'],
        sessionCatalog: [
          { name: 'main', backend: 'tmux', stableId: 's-main' },
          { name: 'work', backend: 'tmux', stableId: 's-work' },
        ],
      })),
      killSession: vi.fn(async () => ({
        sessions: ['main'],
        sessionCatalog: [{ name: 'main', backend: 'tmux', stableId: 's-main' }],
      })),
      renameSession: vi.fn(async () => ({
        sessions: ['main', 'work-v2'],
        sessionCatalog: [
          { name: 'main', backend: 'tmux', stableId: 's-main' },
          { name: 'work-v2', backend: 'tmux', stableId: 's-work' },
        ],
      })),
      close: vi.fn(),
    };

    const createOut = outputCapture();
    await expect(runMain(['session', 'create', '--device', 'coder2', 'work', '--cwd', '/tmp'], {
      store,
      accountClient: new AccountClient(fetchImpl),
      connectionFactory: (async () => fakeConn as unknown as Awaited<ReturnType<typeof import('./application-connection.js').createApplicationConnection>>),
      stdout: createOut.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    })).resolves.toBe(0);
    expect(fakeConn.createSession).toHaveBeenCalledWith(
      { sessionName: 'work', cwd: '/tmp' },
      expect.any(AbortSignal),
    );
    expect(createOut.read()).toContain('已创建 session：work');

    const renameOut = outputCapture();
    await expect(runMain(['session', 'rename', '--device', 'coder2', 'work', 'work-v2'], {
      store,
      accountClient: new AccountClient(fetchImpl),
      connectionFactory: (async () => fakeConn as unknown as Awaited<ReturnType<typeof import('./application-connection.js').createApplicationConnection>>),
      stdout: renameOut.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    })).resolves.toBe(0);
    expect(fakeConn.renameSession).toHaveBeenCalledWith(
      { sessionName: 'work', nextSessionName: 'work-v2' },
      expect.any(AbortSignal),
    );
    expect(renameOut.read()).toContain('已重命名 session：work -> work-v2');

    const delOut = outputCapture();
    await expect(runMain(['session', 'delete', '--device', 'coder2', 'work'], {
      store,
      accountClient: new AccountClient(fetchImpl),
      connectionFactory: (async () => fakeConn as unknown as Awaited<ReturnType<typeof import('./application-connection.js').createApplicationConnection>>),
      stdout: delOut.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    })).resolves.toBe(0);
    expect(fakeConn.killSession).toHaveBeenCalledWith(
      { sessionName: 'work' },
      expect.any(AbortSignal),
    );
    expect(delOut.read()).toContain('已删除 session：work');

    const runExecMock = vi.fn(async (opts: Parameters<typeof import('./exec-session.js').runExecSession>[0]) => {
      opts.stdout.write('ok\n');
      return { exitCode: 0 };
    });
    const execOut = outputCapture();
    const execOptions = {
      store,
      accountClient: new AccountClient(fetchImpl),
      connectionFactory: (async () => fakeConn as unknown as Awaited<ReturnType<typeof import('./application-connection.js').createApplicationConnection>>),
      runExec: runExecMock,
      stdout: execOut.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    };
    await expect(runMain(['exec', '2', '--session', 'work', '--timeout', '5000', '--', 'echo', 'ok'], execOptions)).resolves.toBe(0);
    expect(runExecMock).toHaveBeenNthCalledWith(1, expect.objectContaining({
      command: 'echo ok',
      shell: 'powershell',
      timeoutMs: 5000,
      binding: expect.objectContaining({
        session: { backend: 'tmux', stableId: 's-work', name: 'work' },
      }),
    }));
    expect(execOut.read()).toBe('ok\n');

    await expect(runMain(['exec', '--device', 'Build workstation', '--session', 'main', '--', 'Get-Date'], execOptions)).resolves.toBe(0);
    expect(runExecMock).toHaveBeenNthCalledWith(2, expect.objectContaining({
      command: 'Get-Date',
      shell: 'powershell',
      binding: expect.objectContaining({
        session: { backend: 'tmux', stableId: 's-main', name: 'main' },
      }),
    }));
  });

  it('shows and installs the bundled zterm-cli skill into a project directory', async () => {
    const { homeDir, store } = testStore();
    const showOut = outputCapture();
    await expect(runMain(['skill', 'show'], {
      store,
      stdout: showOut.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    })).resolves.toBe(0);
    expect(showOut.read()).toContain('name: zterm-cli');

    const installOut = outputCapture();
    await expect(runMain(['skill', 'install', '--target', 'project', '--dir', homeDir], {
      store,
      stdout: installOut.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    })).resolves.toBe(0);
    expect(installOut.read()).toContain('已安装 zterm-cli skill');
    expect(installOut.read()).toContain('已安装 zterm-file-hub skill');
    const installed = readFileSync(`${homeDir}/.agents/skills/zterm-cli/SKILL.md`, 'utf8');
    expect(installed).toContain('zterm session rename');
    const installedHubSkill = readFileSync(`${homeDir}/.agents/skills/zterm-file-hub/SKILL.md`, 'utf8');
    expect(installedHubSkill).toContain('zterm hub put');

    const showHubOut = outputCapture();
    await expect(runMain(['skill', 'show', 'zterm-file-hub'], {
      store,
      stdout: showHubOut.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    })).resolves.toBe(0);
    expect(showHubOut.read()).toContain('name: zterm-file-hub');
  });

  it('rejects prototype-named unknown commands with usage exit code 2', async () => {
    const { store } = testStore();
    for (const cmd of ['__proto__', 'toString', 'constructor']) {
      const stderr = outputCapture();
      const exitCode = await runMain([cmd], {
        store,
        stdout: outputCapture().stream,
        stderr: stderr.stream,
        signal: new AbortController().signal,
      });
      expect(exitCode).toBe(2);
      expect(stderr.read()).toContain(`未知命令：${cmd}`);
    }
  });

  it('supports session --ttl, session ttl, session prune, and exec shared main reuse', async () => {
    const { store } = testStore();
    await seedSlots(store, {
      '1': slotFor(1, { alias: 'coder2', name: 'main' }),
    });
    const fetchImpl = vi.fn(async () => jsonResponse({
      user: { id: 'user-1', username: 'jason' },
      directory: {
        schemaVersion: 1,
        user: { id: 'user-1', username: 'jason' },
        updatedAt: '2026-10-20T00:00:00.000Z',
        devices: [
          {
            deviceId: 'd-coder2',
            deviceName: 'coder2',
            platform: 'linux',
            appVersion: '0.1.6',
            client: { connected: false, lastSeenAt: '2026-10-20T00:00:00.000Z' },
            daemon: {
              hostId: 'coder2',
              version: '0.1.6',
              presence: { connected: true, lastSeenAt: '2026-10-20T00:00:00.000Z' },
              endpoints: [],
              sessions: [
                { name: 'main', updatedAt: '2026-10-20T00:00:00.000Z' },
                { name: 'work', updatedAt: '2026-10-20T00:00:00.000Z' },
              ],
              lastPublishedAt: '2026-10-20T00:00:00.000Z',
            },
          },
        ],
      },
    })) as typeof fetch;

    const fakeConn = {
      listSessions: vi.fn(async () => ({
        sessions: ['main', 'work'],
        sessionCatalog: [
          { name: 'main', backend: 'tmux', stableId: 's-main', cwd: '/root' },
          { name: 'work', backend: 'tmux', stableId: 's-work', cwd: '/root' },
        ],
      })),
      createSession: vi.fn(async () => ({
        sessions: ['main', 'work', 'diag'],
        sessionCatalog: [
          { name: 'main', backend: 'tmux', stableId: 's-main', cwd: '/root' },
          { name: 'work', backend: 'tmux', stableId: 's-work', cwd: '/root' },
          { name: 'diag', backend: 'tmux', stableId: 's-diag', cwd: '/root' },
        ],
      })),
      updateSessionTtl: vi.fn(async () => ({
        sessions: ['main', 'work'],
        sessionCatalog: [
          { name: 'main', backend: 'tmux', stableId: 's-main', cwd: '/root' },
          { name: 'work', backend: 'tmux', stableId: 's-work', cwd: '/root' },
        ],
      })),
      killSession: vi.fn(async () => ({
        sessions: ['main'],
        sessionCatalog: [{ name: 'main', backend: 'tmux', stableId: 's-main', cwd: '/root' }],
      })),
      close: vi.fn(async () => {}),
    };
    const connFactory = (async () => fakeConn as unknown as Awaited<ReturnType<typeof import('./application-connection.js').createApplicationConnection>>);

    const createErr = outputCapture();
    const createCode = await runMain(['session', 'create', '--device', 'coder2', 'diag', '--ttl', '2h'], {
      store,
      accountClient: new AccountClient(fetchImpl),
      connectionFactory: connFactory,
      stdout: outputCapture().stream,
      stderr: createErr.stream,
      signal: new AbortController().signal,
    });
    expect(createErr.read()).toBe('');
    expect(createCode).toBe(0);
    expect(fakeConn.createSession).toHaveBeenCalledWith(
      { sessionName: 'diag', ttlMs: 7_200_000 },
      expect.any(AbortSignal),
    );

    await expect(runMain(['session', 'ttl', '--device', 'coder2', 'work', '4h'], {
      store,
      accountClient: new AccountClient(fetchImpl),
      connectionFactory: connFactory,
      stdout: outputCapture().stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    })).resolves.toBe(0);
    expect(fakeConn.updateSessionTtl).toHaveBeenCalledWith(
      { sessionName: 'work', ttlMs: 14_400_000 },
      expect.any(AbortSignal),
    );

    const pruneOut = outputCapture();
    await expect(runMain(['session', 'prune', '--device', 'coder2', '--keep', 'main'], {
      store,
      accountClient: new AccountClient(fetchImpl),
      connectionFactory: connFactory,
      stdout: pruneOut.stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    })).resolves.toBe(0);
    expect(fakeConn.killSession).toHaveBeenCalledWith({ sessionName: 'work' }, expect.any(AbortSignal));
    expect(pruneOut.read()).toContain('已回收 session：work');

    const runExecMock = vi.fn(async (opts: Parameters<typeof import('./exec-session.js').runExecSession>[0]) => {
      opts.stdout.write('ok\n');
      return { exitCode: 0 };
    });
    await expect(runMain(['exec', '--device', 'coder2', '--', 'pwd'], {
      store,
      accountClient: new AccountClient(fetchImpl),
      connectionFactory: connFactory,
      runExec: runExecMock,
      stdout: outputCapture().stream,
      stderr: outputCapture().stream,
      signal: new AbortController().signal,
    })).resolves.toBe(0);
    expect(runExecMock).toHaveBeenCalledWith(expect.objectContaining({
      binding: expect.objectContaining({
        session: { backend: 'tmux', stableId: 's-main', name: 'main' },
      }),
    }));
  });
});
