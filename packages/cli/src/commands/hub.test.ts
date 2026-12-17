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
      item: { itemId: string; fileName: string; storageKind: string };
    };
    expect(putJson.ok).toBe(true);
    expect(putJson.routePlan.route).toBe('t2s-shared-hub');
    expect(putJson.routePlan.usesT2sHub).toBe(true);
    expect(putJson.item.storageKind).toBe('t2s-hub');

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
});
