import { spawn, type ChildProcess } from 'child_process';
import { createServer as createNetServer } from 'net';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';

interface RelayFixture {
  child: ChildProcess;
  port: number;
  tempRoot: string;
  baseUrl: string;
  output: string[];
}

let currentFixture: RelayFixture | null = null;
let fixtureSequence = 0;

function uniqueName(label: string) {
  fixtureSequence += 1;
  return `qp-api-${label}-${process.pid}-${Date.now()}-${fixtureSequence}`;
}

function availablePort() {
  return new Promise<number>((resolve, reject) => {
    const server = createNetServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('failed to allocate quick phrases API test port')));
        return;
      }
      const port = address.port;
      server.close((error) => error ? reject(error) : resolve(port));
    });
  });
}

async function waitForHttpOk(url: string, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = 'not attempted';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`relay server did not become healthy: ${lastError}`);
}

async function stopChild(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.off('exit', onExit);
      reject(new Error('relay child did not exit after SIGTERM'));
    }, 8_000);
    timeout.unref?.();
    const onExit = () => {
      clearTimeout(timeout);
      resolve();
    };
    child.once('exit', onExit);
    child.kill('SIGTERM');
  });
}

async function stopRelayFixture(fixture: RelayFixture, removeTempRoot: boolean) {
  await stopChild(fixture.child);
  if (removeTempRoot) rmSync(fixture.tempRoot, { recursive: true, force: true });
}

async function startRelayFixture(existingTempRoot?: string): Promise<RelayFixture> {
  const tempRoot = existingTempRoot || mkdtempSync(join(tmpdir(), 'zterm-quick-phrases-api-test-'));
  const updatesDir = join(tempRoot, 'updates');
  const dataDir = join(tempRoot, 'data');
  mkdirSync(updatesDir, { recursive: true });
  writeFileSync(join(updatesDir, 'latest.json'), '{"versionCode":1,"apkUrl":"noop.apk"}\n');
  writeFileSync(join(updatesDir, 'noop.apk'), 'noop');

  const port = await availablePort();
  const output: string[] = [];
  const child = spawn(join(process.cwd(), 'node_modules', '.bin', 'tsx'), ['src/traversal-relay/server.ts'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      ZTERM_TRAVERSAL_HOST: '127.0.0.1',
      ZTERM_TRAVERSAL_PORT: String(port),
      ZTERM_TRAVERSAL_BASE_PATH: '/relay',
      ZTERM_TRAVERSAL_DATA_DIR: dataDir,
      ZTERM_TRAVERSAL_STORE_PATH: join(dataDir, 'store.json'),
      ZTERM_TRAVERSAL_UPDATES_DIR: updatesDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', (chunk) => output.push(String(chunk)));
  child.stderr?.on('data', (chunk) => output.push(String(chunk)));

  const fixture: RelayFixture = {
    child,
    port,
    tempRoot,
    baseUrl: `http://127.0.0.1:${port}/relay`,
    output,
  };
  try {
    await waitForHttpOk(`${fixture.baseUrl}/health`);
  } catch (error) {
    try {
      await stopRelayFixture(fixture, true);
    } catch {
      // Keep the fixture when the owned child cannot be stopped cleanly.
    }
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${output.join('')}`);
  }
  return fixture;
}

async function bootRelayFixture() {
  const fixture = await startRelayFixture();
  currentFixture = fixture;
  return fixture;
}

async function restartRelayFixture(fixture: RelayFixture) {
  await stopRelayFixture(fixture, false);
  return startRelayFixture(fixture.tempRoot);
}

async function apiRequest(
  fixture: RelayFixture,
  method: string,
  path: string,
  options: { token?: string; body?: unknown } = {},
) {
  const headers: Record<string, string> = {};
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  const body = options.body !== undefined ? JSON.stringify(options.body) : undefined;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${fixture.baseUrl}${path}`, { method, headers, body });
  const text = await response.text();
  let parsed: Record<string, any> | null = null;
  if (text.trim()) {
    try {
      parsed = JSON.parse(text) as Record<string, any>;
    } catch {
      parsed = null;
    }
  }
  return { status: response.status, body: parsed };
}

async function registerAndLogin(fixture: RelayFixture, label: string): Promise<{ id: string; token: string; username: string; password: string }> {
  const username = uniqueName(label);
  const password = `pw-${uniqueName(label)}`;
  const register = await apiRequest(fixture, 'POST', '/api/auth/register', { body: { username, password } });
  expect(register.status).toBe(201);
  const userId = register.body?.user?.id as string;
  const login = await apiRequest(fixture, 'POST', '/api/auth/login', { body: { username, password } });
  expect(login.status).toBe(200);
  return { id: userId, token: login.body?.accessToken as string, username, password };
}

afterEach(async () => {
  const fixture = currentFixture;
  currentFixture = null;
  if (fixture) await stopRelayFixture(fixture, true);
});

describe('relay quick phrases LWW sync API', () => {
  it('requires bearer auth, merges LWW by phraseId + updatedAtMs and persists tombstones', async () => {
    const fixture = await bootRelayFixture();

    const unauth = await apiRequest(fixture, 'GET', '/api/quick-phrases');
    expect(unauth.status).toBe(401);
    const unauthPut = await apiRequest(fixture, 'PUT', '/api/quick-phrases', { body: { phrases: [] } });
    expect(unauthPut.status).toBe(401);

    const account = await registerAndLogin(fixture, 'owner');
    const empty = await apiRequest(fixture, 'GET', '/api/quick-phrases', { token: account.token });
    expect(empty.status).toBe(200);
    expect(empty.body).toEqual({ ok: true, phrases: [] });

    const anchor = Date.now();
    const first = await apiRequest(fixture, 'PUT', '/api/quick-phrases', {
      token: account.token,
      body: {
        phrases: [
          {
            phraseId: 'phrase-a',
            title: 'Git 状态',
            content: 'git status -sb',
            shortcutCode: 'gs',
            createdAt: new Date(anchor).toISOString(),
            updatedAt: new Date(anchor + 1000).toISOString(),
            updatedAtMs: anchor + 1000,
          },
        ],
      },
    });
    expect(first.status).toBe(200);
    expect(first.body?.phrases).toHaveLength(1);
    expect(first.body?.phrases[0]).toMatchObject({ phraseId: 'phrase-a', shortcutCode: 'gs', updatedAtMs: anchor + 1000 });

    const stale = await apiRequest(fixture, 'PUT', '/api/quick-phrases', {
      token: account.token,
      body: {
        phrases: [
          {
            phraseId: 'phrase-a',
            title: '旧标题',
            content: 'old',
            createdAt: new Date(anchor).toISOString(),
            updatedAt: new Date(anchor + 500).toISOString(),
            updatedAtMs: anchor + 500,
          },
        ],
      },
    });
    expect(stale.status).toBe(200);
    expect(stale.body?.phrases[0]).toMatchObject({ title: 'Git 状态', content: 'git status -sb' });

    const tombstone = await apiRequest(fixture, 'PUT', '/api/quick-phrases', {
      token: account.token,
      body: {
        phrases: [
          {
            phraseId: 'phrase-a',
            title: 'Git 状态',
            content: 'git status -sb',
            createdAt: new Date(anchor).toISOString(),
            updatedAt: new Date(anchor + 5000).toISOString(),
            updatedAtMs: anchor + 5000,
            deleted: true,
          },
          {
            phraseId: 'phrase-b',
            title: '批准',
            content: '批准',
            createdAt: new Date(anchor).toISOString(),
            updatedAt: new Date(anchor + 2000).toISOString(),
            updatedAtMs: anchor + 2000,
          },
        ],
      },
    });
    expect(tombstone.status).toBe(200);
    const tomb = tombstone.body?.phrases.find((phrase: { phraseId: string }) => phrase.phraseId === 'phrase-a');
    expect(tomb.deleted).toBe(true);
    expect(tombstone.body?.phrases[0].phraseId).toBe('phrase-a');

    // A second account is fully isolated.
    const other = await registerAndLogin(fixture, 'other');
    const otherList = await apiRequest(fixture, 'GET', '/api/quick-phrases', { token: other.token });
    expect(otherList.body).toEqual({ ok: true, phrases: [] });

    // Rejects unknown body keys instead of silently accepting garbage.
    const badKey = await apiRequest(fixture, 'PUT', '/api/quick-phrases', {
      token: account.token,
      body: { phrases: [], extra: true },
    });
    expect(badKey.status).toBe(400);
    expect(badKey.body?.ok).toBe(false);

    // State survives a relay restart.
    const restarted = await restartRelayFixture(fixture);
    currentFixture = restarted;
    const login = await apiRequest(restarted, 'POST', '/api/auth/login', {
      body: { username: account.username, password: account.password },
    });
    expect(login.status).toBe(200);
    const persisted = await apiRequest(restarted, 'GET', '/api/quick-phrases', {
      token: login.body?.accessToken as string,
    });
    expect(persisted.status).toBe(200);
    expect(persisted.body?.phrases).toHaveLength(2);
    const tombAfterRestart = persisted.body?.phrases.find((phrase: { phraseId: string }) => phrase.phraseId === 'phrase-a');
    expect(tombAfterRestart.deleted).toBe(true);
  }, 30_000);

  it('broadcasts only allow-listed same-account push topics', async () => {
    const fixture = await bootRelayFixture();
    const account = await registerAndLogin(fixture, 'topic');

    const accepted = await apiRequest(fixture, 'POST', '/api/app/topic-push', {
      token: account.token,
      body: { topic: 'evo.lexicon.delta', body: { term: '周望君', pinyin: 'zhou wang jun' } },
    });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({ ok: true, topic: 'evo.lexicon.delta' });

    for (const topic of ['zterm.clipboard.push', 'zterm.quick-phrases.push']) {
      const ok = await apiRequest(fixture, 'POST', '/api/app/topic-push', {
        token: account.token,
        body: { topic, body: { items: [] } },
      });
      expect(ok.status).toBe(200);
    }

    const rejected = await apiRequest(fixture, 'POST', '/api/app/topic-push', {
      token: account.token,
      body: { topic: 'not.allowed', body: {} },
    });
    expect(rejected.status).toBe(400);
    expect(rejected.body?.error?.code).toBe('invalid_app_topic');

    const unauth = await apiRequest(fixture, 'POST', '/api/app/topic-push', {
      body: { topic: 'evo.lexicon.delta', body: {} },
    });
    expect(unauth.status).toBe(401);
  }, 20_000);
});
