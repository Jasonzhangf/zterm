import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createReleaseStore, parseTarget } from './flclash-ota-store';

const axes = { platform: 'android', packageName: 'org.example.test', arch: 'arm64-v8a', channel: 'test', versionCode: '1', kind: 'apk' };
const target = parseTarget(new URLSearchParams(axes));
const next = { ...target, versionCode: 2 };
const bytes = Buffer.from('abc');
const sha256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const body = () => Readable.from([bytes.subarray(0, 1), bytes.subarray(1)]);
let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'ota-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

it('rejects bad digests and over-limit chunks and removes all staging', async () => {
  const store = createReleaseStore(root, 3);
  await expect(store.publish(target, { sha256: '0'.repeat(64) }, body())).rejects.toMatchObject({ statusCode: 400 });
  await expect(store.publish(target, { sha256 }, Readable.from([bytes, bytes]))).rejects.toMatchObject({ statusCode: 413 });
  expect(await readdir(root)).toEqual([]);
  expect(await store.publish(target, { sha256 }, body())).toEqual({ ...target, sha256, sizeBytes: 3 });
});

it('keeps staging invisible and removes it after a real rename failure without affecting prior bytes', async () => {
  const store = createReleaseStore(root);
  await store.publish(target, { sha256 }, body());
  const before = await readdir(root);
  const failing = createReleaseStore(root, 3, async (stage, destination) => {
    expect(await readFile(join(stage, 'artifact'))).toEqual(bytes);
    await expect(store.query(next)).rejects.toMatchObject({ statusCode: 404 });
    await expect(store.artifact(next)).rejects.toMatchObject({ statusCode: 404 });
    await rename(stage, join(destination, 'missing', 'release'));
  });
  await expect(failing.publish(next, { sha256 }, body())).rejects.toMatchObject({ code: 'ENOENT', syscall: 'rename' });
  expect(await readdir(root)).toEqual(before);
  await expect(store.query(next)).rejects.toMatchObject({ statusCode: 404 });
  expect(await readFile((await store.artifact(target)).path)).toEqual(bytes);
});

it('allows only one concurrent commit, with matching metadata and bytes', async () => {
  const results = await Promise.allSettled(['abc', 'xyz'].map(text => createReleaseStore(root).publish(target,
    { sha256: createHash('sha256').update(text).digest('hex') }, Readable.from([Buffer.from(text)]))));
  expect(results.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(results).toContainEqual({ status: 'rejected', reason: expect.objectContaining({ statusCode: 409 }) });
  const store = createReleaseStore(root);
  const actual = await readFile((await store.artifact(target)).path);
  expect((await store.query(target))).toMatchObject({ sha256: createHash('sha256').update(actual).digest('hex') });
  expect(await readdir(root)).toHaveLength(1);
});

it('rejects crossed platforms and duplicate dimensions', () => {
  expect(() => parseTarget(new URLSearchParams({ ...axes, kind: 'hap' }))).toThrow();
  const duplicate = new URLSearchParams(axes);
  duplicate.append('arch', axes.arch);
  expect(() => parseTarget(duplicate)).toThrow();
});

it('accepts only exact store targets without bytes and serves no artifact', async () => {
  const store = createReleaseStore(root);
  const link = parseTarget(new URLSearchParams({ ...axes, kind: 'store' }));
  const storeUrl = `https://play.google.com/store/apps/details?id=${link.packageName}`;
  await expect(store.publish(link, { storeUrl: storeUrl + '.other' }, Readable.from([]))).rejects.toMatchObject({ statusCode: 400 });
  await expect(store.publish(link, { storeUrl }, body())).rejects.toMatchObject({ statusCode: 400 });
  await store.publish(link, { storeUrl }, Readable.from([]));
  expect(await store.query(link)).toEqual({ ...link, storeUrl });
  await expect(store.artifact(link)).rejects.toMatchObject({ statusCode: 404 });
});
