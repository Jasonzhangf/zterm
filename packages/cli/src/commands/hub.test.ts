import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runMain } from '../main.js';
import { SharedConfigStore } from '../../../shared/src/node/shared-config.js';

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

describe('zterm hub blackbox CLI flow', () => {
  let workDir = '';
  let prevMountEnv: string | undefined;

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'zterm-hub-cli-test-'));
    prevMountEnv = process.env.ZTERM_HUB_MOUNT_DIR;
    process.env.ZTERM_HUB_MOUNT_DIR = join(workDir, 't2s-hub');
  });

  afterEach(async () => {
    if (prevMountEnv === undefined) {
      delete process.env.ZTERM_HUB_MOUNT_DIR;
    } else {
      process.env.ZTERM_HUB_MOUNT_DIR = prevMountEnv;
    }
    if (workDir) {
      await rm(workDir, { recursive: true, force: true });
    }
  });

  it('puts, lists, gets, and removes a file via T2S hub mount', async () => {
    const store = new SharedConfigStore({ homeDir: join(workDir, 'home') });
    const sourceFile = join(workDir, 'demo-report.txt');
    const outDir = join(workDir, 'downloads');
    await writeFile(sourceFile, 'hello-zterm-file-hub\n', 'utf8');

    const putOut = createBufferStream();
    const putErr = createBufferStream();
    const putCode = await runMain(
      ['hub', 'put', sourceFile, '--to', 'all', '--route', 't2s', '--message', 'release notes', '--json'],
      { store, stdout: putOut.stream, stderr: putErr.stream },
    );
    expect(putErr.read()).toBe('');
    expect(putCode).toBe(0);

    const putJson = JSON.parse(putOut.read()) as {
      ok: boolean;
      routePlan: { route: string; usesT2sHub: boolean };
      item: { itemId: string; fileName: string; storageKind: string; hubRelPath: string };
    };
    expect(putJson.ok).toBe(true);
    expect(putJson.routePlan.route).toBe('t2s-shared-hub');
    expect(putJson.routePlan.usesT2sHub).toBe(true);
    expect(putJson.item.storageKind).toBe('t2s-hub');
    expect(putJson.item.hubRelPath).toBe('share/demo-report.txt');
    expect(await readFile(join(workDir, 't2s-hub', 'share', 'demo-report.txt'), 'utf8')).toBe('hello-zterm-file-hub\n');

    const listOut = createBufferStream();
    const listErr = createBufferStream();
    const listCode = await runMain(['hub', 'list', '--json'], {
      store,
      stdout: listOut.stream,
      stderr: listErr.stream,
    });
    expect(listErr.read()).toBe('');
    expect(listCode).toBe(0);
    const listJson = JSON.parse(listOut.read()) as {
      ok: boolean;
      manifest: { items: Array<{ itemId: string; fileName: string }> };
    };
    expect(listJson.manifest.items.some((i) => i.itemId === putJson.item.itemId)).toBe(true);

    const getOut = createBufferStream();
    const getErr = createBufferStream();
    const getCode = await runMain(['hub', 'get', putJson.item.itemId, '--out', outDir, '--json'], {
      store,
      stdout: getOut.stream,
      stderr: getErr.stream,
    });
    expect(getErr.read()).toBe('');
    expect(getCode).toBe(0);
    const pulled = await readFile(join(outDir, 'demo-report.txt'), 'utf8');
    expect(pulled).toBe('hello-zterm-file-hub\n');

    const rmOut = createBufferStream();
    const rmErr = createBufferStream();
    const rmCode = await runMain(['hub', 'rm', putJson.item.itemId, '--json'], {
      store,
      stdout: rmOut.stream,
      stderr: rmErr.stream,
    });
    expect(rmErr.read()).toBe('');
    expect(rmCode).toBe(0);

    const listAfterOut = createBufferStream();
    const listAfterCode = await runMain(['hub', 'list', '--json'], {
      store,
      stdout: listAfterOut.stream,
      stderr: createBufferStream().stream,
    });
    expect(listAfterCode).toBe(0);
    const listAfterJson = JSON.parse(listAfterOut.read()) as {
      manifest: { items: Array<{ itemId: string }> };
    };
    expect(listAfterJson.manifest.items).toHaveLength(0);
  });

  it('registers storage devices, configures default share path, and lands files in share/', async () => {
    const store = new SharedConfigStore({ homeDir: join(workDir, 'home-storage') });
    const mountHubRoot = join(workDir, 'mounted-nas', 'zterm-hub');

    const regOut = createBufferStream();
    const regErr = createBufferStream();
    const regCode = await runMain(
      [
        'hub',
        'storage',
        'register',
        't2s-nas',
        '--root',
        '/data/zterm-hub',
        '--kind',
        'nas',
        '--share-dir',
        'share',
        '--mount',
        mountHubRoot,
        '--label',
        'T2S NAS',
        '--default',
        '--json',
      ],
      { store, stdout: regOut.stream, stderr: regErr.stream },
    );
    expect(regErr.read()).toBe('');
    expect(regCode).toBe(0);
    const regJson = JSON.parse(regOut.read()) as {
      ok: boolean;
      device: { deviceId: string; storageKind: string; shareDirName: string };
      config: { defaultStorageDeviceId: string; defaultStorageRoot: string; localMountRoot: string };
    };
    expect(regJson.ok).toBe(true);
    expect(regJson.device.deviceId).toBe('t2s-nas');
    expect(regJson.config.defaultStorageDeviceId).toBe('t2s-nas');
    expect(regJson.config.defaultStorageRoot).toBe('/data/zterm-hub');

    const listOut = createBufferStream();
    expect(await runMain(['hub', 'storage', 'list', '--json'], { store, stdout: listOut.stream, stderr: createBufferStream().stream })).toBe(0);
    const storageListJson = JSON.parse(listOut.read()) as {
      devices: Array<{ deviceId: string; displayName: string }>;
    };
    expect(storageListJson.devices[0]?.deviceId).toBe('t2s-nas');

    const cfgOut = createBufferStream();
    expect(await runMain(['hub', 'config', 'set', '--share-dir', 'team-share', '--json'], { store, stdout: cfgOut.stream, stderr: createBufferStream().stream })).toBe(0);
    const cfgJson = JSON.parse(cfgOut.read()) as { config: { shareDirName: string } };
    expect(cfgJson.config.shareDirName).toBe('team-share');

    // Clear env override so mounted localMountRoot from config is resolved via storage selection policy.
    delete process.env.ZTERM_HUB_MOUNT_DIR;
    const { mkdir } = await import('node:fs/promises');
    await mkdir(mountHubRoot, { recursive: true });
    const src = join(workDir, 'asset.txt');
    await writeFile(src, 'shared-via-config\n', 'utf8');

    const putOut = createBufferStream();
    const putErr = createBufferStream();
    const putCode = await runMain(['hub', 'put', src, '--route', 'hub', '--json'], {
      store,
      stdout: putOut.stream,
      stderr: putErr.stream,
    });
    expect(putErr.read()).toBe('');
    expect(putCode).toBe(0);
    const putJson = JSON.parse(putOut.read()) as {
      item: { hubRelPath: string; storageDeviceId: string };
    };
    expect(putJson.item.storageDeviceId).toBe('t2s-nas');
    expect(putJson.item.hubRelPath).toBe('team-share/asset.txt');
    expect(await readFile(join(mountHubRoot, 'team-share', 'asset.txt'), 'utf8')).toBe('shared-via-config\n');
  });

  it('lists and pulls historical files in share/ even when hub-manifest.json is absent', async () => {
    const store = new SharedConfigStore({ homeDir: join(workDir, 'home-history') });
    const { mkdir } = await import('node:fs/promises');
    const shareDir = join(workDir, 't2s-hub', 'share');
    await mkdir(shareDir, { recursive: true });
    await writeFile(join(shareDir, 'historical-pack.bin'), 'historical-share-content\n', 'utf8');

    const listOut = createBufferStream();
    const listErr = createBufferStream();
    const listCode = await runMain(['hub', 'list', '--json'], {
      store,
      stdout: listOut.stream,
      stderr: listErr.stream,
    });
    expect(listErr.read()).toBe('');
    expect(listCode).toBe(0);
    const listJson = JSON.parse(listOut.read()) as {
      ok: boolean;
      manifest: { items: Array<{ itemId: string; fileName: string; hubRelPath: string }> };
    };
    expect(listJson.manifest.items.some((i) => i.itemId === 'share:historical-pack.bin')).toBe(true);

    const outDir = join(workDir, 'downloads-history');
    const getOut = createBufferStream();
    const getErr = createBufferStream();
    const getCode = await runMain(['hub', 'get', 'historical-pack.bin', '--out', outDir, '--json'], {
      store,
      stdout: getOut.stream,
      stderr: getErr.stream,
    });
    expect(getErr.read()).toBe('');
    expect(getCode).toBe(0);
    expect(await readFile(join(outDir, 'historical-pack.bin'), 'utf8')).toBe('historical-share-content\n');
  });
});
