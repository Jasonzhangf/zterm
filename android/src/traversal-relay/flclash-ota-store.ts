import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';

const formats = {
  android: { binary: 'apk', store: 'https://play.google.com/store/apps/details?id=' },
  harmony: { binary: 'hap', store: 'https://appgallery.huawei.com/app/detail?id=' },
} as const;
const token = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const fields = ['platform', 'packageName', 'versionCode', 'arch', 'channel', 'kind'];
export class ReleaseError extends Error {
  constructor(readonly statusCode: number, readonly code: string) { super(code); }
}
function invalid(): never { throw new ReleaseError(400, 'invalid_release'); }

export function parseTarget(params: URLSearchParams) {
  const { platform, packageName, versionCode, arch, channel, kind } = Object.fromEntries(params);
  if (params.size !== fields.length || !fields.every(key => params.has(key))) invalid();
  if (!(platform === 'android' || platform === 'harmony')) invalid();
  if (kind !== 'store' && kind !== formats[platform].binary) invalid();
  if (!/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/.test(packageName)
    || !token.test(arch) || !token.test(channel)
    || !/^[1-9]\d*$/.test(versionCode) || !Number.isSafeInteger(Number(versionCode))) invalid();
  return { platform: platform as keyof typeof formats, packageName, versionCode: Number(versionCode), arch, channel, kind };
}

type Target = ReturnType<typeof parseTarget>;
type Payload = { sha256: string } | { storeUrl: string };
type Release = Target & ({ sha256: string; sizeBytes: number } | { storeUrl: string });

export function parsePublication(params: URLSearchParams) {
  const axes = new URLSearchParams(params);
  const field = params.get('kind') === 'store' ? 'storeUrl' : 'sha256';
  const values = axes.getAll(field);
  if (values.length !== 1) invalid();
  axes.delete(field);
  const payload: Payload = field === 'storeUrl' ? { storeUrl: values[0] } : { sha256: values[0] };
  return { target: parseTarget(axes), payload };
}

async function stageRelease(stage: string, target: Target, payload: Payload, body: Readable, limit: number): Promise<Release> {
  // Early rejection must leave the HTTP socket open for the error response.
  const chunks = body.iterator({ destroyOnReturn: false });
  if ('storeUrl' in payload) {
    if (target.kind !== 'store' || payload.storeUrl !== formats[target.platform].store + target.packageName) invalid();
    if (!(await chunks.next()).done) invalid();
    return { ...target, storeUrl: payload.storeUrl };
  }
  if (target.kind === 'store' || !/^[0-9a-f]{64}$/.test(payload.sha256)) invalid();
  const hash = createHash('sha256');
  let sizeBytes = 0;
  const file = await open(join(stage, 'artifact'), 'wx', 0o600);
  try {
    for await (const chunk of chunks) {
      sizeBytes += chunk.byteLength;
      if (sizeBytes > limit) throw new ReleaseError(413, 'release_too_large');
      hash.update(chunk);
      await file.writeFile(chunk);
    }
  } finally {
    await file.close();
  }
  const sha256 = hash.digest('hex');
  if (!sizeBytes || sha256 !== payload.sha256) invalid();
  return { ...target, sha256, sizeBytes };
}

export function createReleaseStore(root: string, limit = 512 * 1024 * 1024,
  commit: (stage: string, destination: string) => Promise<void> = rename) {
  function directory(t: Target) {
    const tuple = [t.platform, t.packageName, t.versionCode, t.arch, t.channel, t.kind];
    return join(root, createHash('sha256').update(JSON.stringify(tuple)).digest('hex'));
  }
  async function publish(target: Target, payload: Payload, body: Readable) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    const stage = await mkdtemp(join(root, '.pending-'));
    try {
      const release = await stageRelease(stage, target, payload, body, limit);
      await writeFile(join(stage, 'release.json'), JSON.stringify(release), { mode: 0o600 });
      // Every committed directory is non-empty. rename cannot replace a prior winner.
      await commit(stage, directory(target));
      return release;
    } catch (error) {
      await rm(stage, { recursive: true, force: true });
      const { code, syscall } = error as NodeJS.ErrnoException;
      if (syscall === 'rename' && (code === 'ENOTEMPTY' || code === 'EEXIST')) {
        throw new ReleaseError(409, 'release_exists');
      }
      throw error;
    }
  }
  async function query(target: Target): Promise<Release> {
    try {
      return JSON.parse(await readFile(join(directory(target), 'release.json'), 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new ReleaseError(404, 'release_not_found');
      throw error;
    }
  }
  async function artifact(target: Target) {
    const release = await query(target);
    if ('storeUrl' in release) throw new ReleaseError(404, 'artifact_not_found');
    return { path: join(directory(target), 'artifact'), sizeBytes: release.sizeBytes };
  }
  return { publish, query, artifact };
}
