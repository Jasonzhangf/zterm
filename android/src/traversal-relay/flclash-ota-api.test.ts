import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const host = '127.0.0.1';
const releases = '/api/apps/flclash/ota/releases';
const artifact = '/api/apps/flclash/ota/artifact';
const apk = { platform: 'android', packageName: 'org.example.flclash', versionCode: 17, arch: 'arm64-v8a', channel: 'stable', kind: 'apk' };
const hap = { ...apk, platform: 'harmony', kind: 'hap' };
const store = { ...apk, kind: 'store' };
const storeUrl = `https://play.google.com/store/apps/details?id=${apk.packageName}`;
const bytes = Uint8Array.of(80, 75, 0, 255, 3, 4);
const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const query = (fields: Record<string, string | number>) =>
  new URLSearchParams(Object.entries(fields).map(([key, value]) => [key, String(value)])).toString();

async function bind(port: number) {
  const server = createServer().listen(port, host);
  await once(server, 'listening');
  const address = server.address();
  const closed = once(server, 'close');
  server.close();
  await closed;
  if (!address || typeof address === 'string') throw new Error('expected TCP listener');
  return address.port;
}

let base: string;
let root: string;
let stop: (() => Promise<void>) | undefined;
async function launch() {
  const port = await bind(0);
  base = `http://${host}:${port}/relay`;
  const data = join(root, 'data');
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/traversal-relay/server.ts'], {
    env: {
      PATH: process.env.PATH, HOME: root, TMPDIR: root, TSX_DISABLE_CACHE: '1',
      ZTERM_TRAVERSAL_HOST: host, ZTERM_TRAVERSAL_PORT: String(port), ZTERM_TRAVERSAL_BASE_PATH: '/relay',
      ZTERM_TRAVERSAL_DATA_DIR: data, ZTERM_TRAVERSAL_STORE_PATH: join(data, 'store.json'),
      ZTERM_TRAVERSAL_UPDATES_DIR: join(root, 'updates'), ZTERM_FLCLASH_OTA_GRANTS_PATH: join(root, 'grants.json'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
  stop = async () => {
    stop = undefined;
    child.kill('SIGTERM');
    const timer = setTimeout(() => child.kill('SIGKILL'), 2000);
    await closed;
    clearTimeout(timer);
    await bind(port);
  };
  let output = '';
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Relay startup timeout: ${output}`)), 10000);
    child.once('error', reject);
    child.once('close', () => {
      clearTimeout(timer);
      reject(new Error(`Relay stopped before listening: ${output}`));
    });
    child.stderr.on('data', chunk => { output += chunk; });
    child.stdout.on('data', chunk => {
      output += chunk;
      if (output.includes(`listening on ${base}`)) {
        clearTimeout(timer);
        resolve();
      }
    });
  });
  expect((await request('/health')).status).toBe(200);
}

function request(path: string, token?: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (token) headers.set('authorization', `Bearer ${token}`);
  return fetch(base + path, { ...init, headers, redirect: 'error', signal: AbortSignal.timeout(4000) });
}

async function account(role: string) {
  const body = JSON.stringify({ username: `ota-${role}`, password: randomUUID() });
  const init = { method: 'POST', headers: { 'content-type': 'application/json' }, body };
  const registered = await request('/api/auth/register', undefined, init);
  expect(registered.status).toBe(201);
  const { user } = await registered.json();
  expect(user.id).toMatch(/.+/);
  return { userId: user.id as string, login: async (): Promise<string> => {
    const response = await request('/api/auth/login', undefined, init);
    expect(response.status).toBe(200);
    const { accessToken } = await response.json();
    expect(accessToken).toMatch(/.+/);
    return accessToken;
  } };
}

let reader: string, publisher: string, outsider: string, otherApp: string, otherScope: string;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'relay-flclash-'));
  mkdirSync(join(root, 'updates'));
  writeFileSync(join(root, 'updates/latest.json'), JSON.stringify({ versionCode: 1, apkUrl: 'noop.apk' }));
  writeFileSync(join(root, 'updates/noop.apk'), 'noop');
  const grantsPath = join(root, 'grants.json');
  writeFileSync(grantsPath, JSON.stringify({ schemaVersion: 1, grants: [] }));
  await launch();
  const read = await account('reader');
  const publish = await account('publisher');
  const none = await account('none');
  const app = await account('other-app');
  const scope = await account('other-scope');
  await stop!();
  writeFileSync(grantsPath, JSON.stringify({ schemaVersion: 1, grants: [
    { userId: read.userId, appId: 'flclash', scope: 'read' },
    { userId: publish.userId, appId: 'flclash', scope: 'publish' },
    { userId: app.userId, appId: 'zterm', scope: 'read' },
    { userId: app.userId, appId: 'zterm', scope: 'publish' },
    { userId: scope.userId, appId: 'flclash', scope: 'read-extra' },
  ] }));
  await launch();
  reader = await read.login();
  publisher = await publish.login();
  outsider = await none.login();
  otherApp = await app.login();
  otherScope = await scope.login();
}, 30000);

afterAll(async () => {
  try { await stop?.(); } finally { if (root) rmSync(root, { recursive: true }); }
});

async function readBack(target: typeof apk, data: Uint8Array) {
  const result = { ok: true, release: { ...target, sha256: digest(data), sizeBytes: data.length } };
  const manifest = await request(`${releases}?${query(target)}`, reader);
  expect(manifest.status).toBe(200);
  expect(await manifest.json()).toEqual(result);
  const download = await request(`${artifact}?${query(target)}`, reader);
  expect(download.status).toBe(200);
  const received = new Uint8Array(await download.arrayBuffer());
  expect(received).toEqual(data);
  expect(digest(received)).toBe(result.release.sha256);
}

async function publishBinary(target: typeof apk, body: typeof bytes) {
  const sha256 = digest(body);
  const response = await request(`${releases}?${query({ ...target, sha256 })}`, publisher, { method: 'POST', body });
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({ ok: true, release: { ...target, sha256, sizeBytes: body.length } });
  await readBack(target, body);
}

describe('FlClash private OTA over Relay HTTP', () => {
  it.each([
    ['GET', releases], ['GET', artifact], ['POST', releases],
  ])('%s %s requires explicit bearer and exact app, user and scope before parsing', async (method, path) => {
    const posting = method === 'POST';
    const init = posting ? { method, body: bytes } : { method };
    const url = `${path}?${query(posting ? { ...apk, sha256: digest(bytes) } : apk)}`;
    const valid = posting ? publisher : reader;
    expect((await request(url, undefined, init)).status).toBe(401);
    expect((await request(url, 'invalid', init)).status).toBe(401);
    expect((await request(`${url}&token=${encodeURIComponent(valid)}`, undefined, init)).status).toBe(401);
    for (const denied of [outsider, otherApp, otherScope, posting ? reader : publisher]) {
      expect((await request(url, denied, init)).status).toBe(403);
      expect((await request(path, denied, init)).status).toBe(403);
    }
  });

  it('round trips distinct APK and HAP bytes and rejects missing, repeated and inexact axes', async () => {
    await publishBinary(apk, bytes);
    await publishBinary(hap, Uint8Array.of(0, 1, 2, 128));
    await readBack(apk, bytes);
    for (const path of [releases, artifact]) {
      for (const key of Object.keys(apk)) {
        const params = new URLSearchParams(query(apk));
        params.append(key, params.get(key)!);
        expect((await request(`${path}?${params}`, reader)).status).toBe(400);
        params.delete(key);
        expect((await request(`${path}?${params}`, reader)).status).toBe(400);
      }
      for (const change of [{ packageName: 'org.example.other' }, { versionCode: 16 }, { arch: 'x86_64' }, { channel: 'beta' }, { kind: 'store' }]) {
        expect((await request(`${path}?${query({ ...apk, ...change })}`, reader)).status).toBe(404);
      }
      for (const change of [{ platform: 'harmony' }, { kind: 'hap' }, { versionCode: 0 }, { versionCode: '17x' }]) {
        expect((await request(`${path}?${query({ ...apk, ...change })}`, reader)).status).toBe(400);
      }
    }
  });

  it('rejects corrupt and conflicting uploads without exposing a partial release or changing old bytes', async () => {
    const old = { ...apk, versionCode: 30 };
    const next = { ...old, versionCode: 31 };
    await publishBinary(old, bytes);
    const body = Uint8Array.of(7, 8, 9);
    const upload = (target: typeof apk, sha256: string) => request(`${releases}?${query({ ...target, sha256 })}`, publisher, { method: 'POST', body });
    expect((await upload(next, digest(bytes))).status).toBe(400);
    for (const path of [releases, artifact]) {
      expect((await request(`${path}?${query(next)}`, reader)).status).toBe(404);
    }
    expect((await upload(old, digest(body))).status).toBe(409);
    await readBack(old, bytes);
    await publishBinary(next, body);
  });

  it('publishes only a matching official store link; no binary or cross-platform fallback', async () => {
    const target = { ...store, versionCode: 40 };
    const post = (link: string) => request(`${releases}?${query({ ...target, storeUrl: link })}`, publisher, { method: 'POST' });
    for (const bad of [storeUrl.replace('https:', 'http:'), storeUrl.replace('google.com', 'example.org'), storeUrl + '.other']) {
      expect((await post(bad)).status).toBe(400);
    }
    const response = await post(storeUrl);
    expect(response.status).toBe(201);
    const expected = { ok: true, release: { ...target, storeUrl } };
    expect(await response.json()).toEqual(expected);
    const manifest = await request(`${releases}?${query(target)}`, reader);
    expect(manifest.status).toBe(200);
    expect(await manifest.json()).toEqual(expected);
    expect((await request(`${artifact}?${query(target)}`, reader)).status).toBe(404);
    expect((await request(`${releases}?${query({ ...target, platform: 'harmony' })}`, reader)).status).toBe(404);
  });

  it('preserves public updates GET, HEAD and byte ranges', async () => {
    const manifest = await request('/updates/latest.json');
    expect(manifest.status).toBe(200);
    expect(await manifest.json()).toEqual({ versionCode: 1, apkUrl: 'noop.apk' });
    const head = await request('/updates/latest.json', undefined, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');
    const full = await request('/updates/noop.apk');
    expect(full.status).toBe(200);
    expect(await full.text()).toBe('noop');
    const apkHead = await request('/updates/noop.apk', undefined, { method: 'HEAD' });
    expect(apkHead.status).toBe(200);
    expect(apkHead.headers.get('content-length')).toBe('4');
    expect(await apkHead.text()).toBe('');
    const range = await request('/updates/noop.apk', undefined, { headers: { range: 'bytes=0-1' } });
    expect(range.headers.get('content-range')).toBe('bytes 0-1/4');
    expect(range.status).toBe(206);
    expect(range.headers.get('accept-ranges')).toBe('bytes');
    expect(await range.text()).toBe('no');
  });
});
