import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runSyncCommand } from './sync.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

describe('zterm sync incremental file-level CLI', () => {
  it('incrementally publishes and pulls ONLY changed files (no tar/gzip), deletes removed files, and preserves --preserve paths', async () => {
    const root = await makeTempDir('zterm-sync-inc-');
    const srcDir = join(root, 'src-skills');
    const hubDir = join(root, 'hub-t2s');
    const destDir = join(root, 'dest-skills');

    await mkdir(join(srcDir, 'alpha'), { recursive: true });
    await mkdir(join(srcDir, 'beta'), { recursive: true });
    await writeFile(join(srcDir, 'alpha', 'SKILL.md'), '# Alpha v1\n', 'utf8');
    await writeFile(join(srcDir, 'beta', 'SKILL.md'), '# Beta v1\n', 'utf8');

    // Local .system file that must never be touched
    await mkdir(join(destDir, '.system'), { recursive: true });
    await writeFile(join(destDir, '.system', 'local.txt'), 'keep-me', 'utf8');

    // Initial publish (2 files)
    const out1: string[] = [];
    expect(
      await runSyncCommand(
        ['publish', '--source', srcDir, '--target', hubDir, '--name', 'skills', '--json'],
        { stdout: { write: (c) => out1.push(c) }, stderr: { write: () => {} } },
      ),
    ).toBe(0);
    const pub1 = JSON.parse(out1.join(''));
    expect(pub1.uploadedFiles).toBe(2);
    expect(pub1.deletedFiles).toBe(0);

    // Initial pull (2 files downloaded)
    const pullOut1: string[] = [];
    expect(
      await runSyncCommand(
        ['pull', '--source', hubDir, '--dest', destDir, '--preserve', '.system', '--json'],
        { stdout: { write: (c) => pullOut1.push(c) }, stderr: { write: () => {} } },
      ),
    ).toBe(0);
    const p1 = JSON.parse(pullOut1.join(''));
    expect(p1.downloadedFiles).toBe(2);
    expect(await readFile(join(destDir, '.system', 'local.txt'), 'utf8')).toBe('keep-me');

    // Edit ONLY alpha and delete beta -> incremental publish must upload ONLY 1 file and delete 1
    await writeFile(join(srcDir, 'alpha', 'SKILL.md'), '# Alpha v2\n', 'utf8');
    await rm(join(srcDir, 'beta', 'SKILL.md'));

    const out2: string[] = [];
    expect(
      await runSyncCommand(
        ['publish', '--source', srcDir, '--target', hubDir, '--name', 'skills', '--json'],
        { stdout: { write: (c) => out2.push(c) }, stderr: { write: () => {} } },
      ),
    ).toBe(0);
    const pub2 = JSON.parse(out2.join(''));
    expect(pub2.changed).toBe(true);
    expect(pub2.uploadedFiles).toBe(1);
    expect(pub2.deletedFiles).toBe(1);

    // Incremental pull must download ONLY 1 file, delete 1, and keep .system
    const pullOut2: string[] = [];
    expect(
      await runSyncCommand(
        ['pull', '--source', hubDir, '--dest', destDir, '--preserve', '.system', '--json'],
        { stdout: { write: (c) => pullOut2.push(c) }, stderr: { write: () => {} } },
      ),
    ).toBe(0);
    const p2 = JSON.parse(pullOut2.join(''));
    expect(p2.updated).toBe(true);
    expect(p2.downloadedFiles).toBe(1);
    expect(p2.deletedFiles).toBe(1);
    expect(await readFile(join(destDir, 'alpha', 'SKILL.md'), 'utf8')).toBe('# Alpha v2\n');
    expect(await stat(join(destDir, 'beta', 'SKILL.md')).catch(() => null)).toBeNull();
    expect(await readFile(join(destDir, '.system', 'local.txt'), 'utf8')).toBe('keep-me');
  });

  it('resumes an interrupted per-file HTTP Range download from partial bytes and verifies SHA-256', async () => {
    const root = await makeTempDir('zterm-sync-resume-');
    const srcDir = join(root, 'src');
    const hubDir = join(root, 'hub');
    const destDir = join(root, 'dest');

    await mkdir(srcDir, { recursive: true });
    const bigPayload = randomBytes(48 * 1024);
    await writeFile(join(srcDir, 'model.bin'), bigPayload);

    expect(
      await runSyncCommand(
        ['publish', '--source', srcDir, '--target', hubDir, '--name', 'models', '--json'],
        { stdout: { write: () => {} }, stderr: { write: () => {} } },
      ),
    ).toBe(0);

    const manifestRaw = await readFile(join(hubDir, 'latest', 'manifest.json'), 'utf8');

    let failAfterFirstChunk = true;
    let chunkCount = 0;
    const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (url.endsWith('/latest/manifest.json')) {
        return new Response(manifestRaw, { status: 200 });
      }
      if (url.endsWith('/latest/files/model.bin')) {
        if (init?.method === 'HEAD') {
          return new Response(null, {
            status: 200,
            headers: { 'Content-Length': String(bigPayload.length), 'Accept-Ranges': 'bytes' },
          });
        }
        const rangeHeader = (init?.headers as Record<string, string> | undefined)?.Range || '';
        const match = rangeHeader.match(/^bytes=(\d+)-(\d+)$/);
        if (match) {
          const start = Number(match[1]);
          const end = Math.min(bigPayload.length - 1, Number(match[2]));
          chunkCount += 1;
          if (failAfterFirstChunk && chunkCount >= 2) {
            throw new Error('simulated network drop mid-file');
          }
          return new Response(bigPayload.subarray(start, end + 1), {
            status: 206,
            headers: {
              'Content-Range': `bytes ${start}-${end}/${bigPayload.length}`,
              'Content-Length': String(end - start + 1),
            },
          });
        }
        return new Response(bigPayload, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    expect(
      await runSyncCommand(
        [
          'pull',
          '--source',
          'http://100.77.11.8:5005/models',
          '--dest',
          destDir,
          '--chunk-kb',
          '16',
          '--retries',
          '1',
          '--json',
        ],
        {
          stdout: { write: () => {} },
          stderr: { write: () => {} },
          fetchImpl: fakeFetch as unknown as typeof fetch,
        },
      ),
    ).toBe(1);

    failAfterFirstChunk = false;
    const okOut: string[] = [];
    expect(
      await runSyncCommand(
        [
          'pull',
          '--source',
          'http://100.77.11.8:5005/models',
          '--dest',
          destDir,
          '--chunk-kb',
          '16',
          '--retries',
          '2',
          '--json',
        ],
        {
          stdout: { write: (c) => okOut.push(c) },
          stderr: { write: () => {} },
          fetchImpl: fakeFetch as unknown as typeof fetch,
        },
      ),
    ).toBe(0);
    const parsed = JSON.parse(okOut.join(''));
    expect(parsed.ok).toBe(true);
    expect(parsed.resumedBytes).toBeGreaterThan(0);
    expect(Buffer.compare(await readFile(join(destDir, 'model.bin')), bigPayload)).toBe(0);
  });

  it('supports multiple independent folder schedule jobs', async () => {
    const home = await makeTempDir('zterm-sync-multi-');
    const env = { ZTERM_HOME: home, ZTERM_SYNC_SKIP_OS_SCHEDULE: '1' };

    expect(
      await runSyncCommand(
        ['schedule', 'add', '--id', 'folder-skills', '--mode', 'publish', '--source', '~/.agents/skills', '--target', '~/Mounts/T2S/skills', '--interval', '30', '--json'],
        { stdout: { write: () => {} }, stderr: { write: () => {} }, env },
      ),
    ).toBe(0);
    expect(
      await runSyncCommand(
        ['schedule', 'add', '--id', 'folder-docs', '--mode', 'publish', '--source', '~/Documents/shared', '--target', '~/Mounts/T2S/shared-docs', '--interval', '60', '--json'],
        { stdout: { write: () => {} }, stderr: { write: () => {} }, env },
      ),
    ).toBe(0);

    const listOut: string[] = [];
    expect(
      await runSyncCommand(['schedule', 'list', '--json'], {
        stdout: { write: (c) => listOut.push(c) },
        stderr: { write: () => {} },
        env,
      }),
    ).toBe(0);
    expect(JSON.parse(listOut.join('')).jobs.map((j: { id: string }) => j.id)).toEqual([
      'folder-skills',
      'folder-docs',
    ]);
  });
});
