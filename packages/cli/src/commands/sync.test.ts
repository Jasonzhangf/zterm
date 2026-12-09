import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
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

describe('zterm sync CLI command', () => {
  it('publishes a folder, skips unchanged republish, and pulls with --preserve', async () => {
    const root = await makeTempDir('zterm-sync-e2e-');
    const srcDir = join(root, 'src-skills');
    const hubDir = join(root, 'hub-t2s');
    const destDir = join(root, 'dest-skills');

    await mkdir(join(srcDir, 'alpha'), { recursive: true });
    await writeFile(join(srcDir, 'alpha', 'SKILL.md'), '# Alpha Skill v1\n', 'utf8');

    // Pre-existing local .system directory that must be preserved on pull
    await mkdir(join(destDir, '.system'), { recursive: true });
    await writeFile(join(destDir, '.system', 'local.txt'), 'keep-me', 'utf8');

    const out1: string[] = [];
    const code1 = await runSyncCommand(
      ['publish', '--source', srcDir, '--target', hubDir, '--name', 'skills', '--json'],
      { stdout: { write: (c) => out1.push(c) }, stderr: { write: () => {} } },
    );
    expect(code1).toBe(0);
    const pub1 = JSON.parse(out1.join(''));
    expect(pub1.ok).toBe(true);
    expect(pub1.changed).toBe(true);
    expect(pub1.totalFiles).toBe(1);

    // Second publish without changes should skip cleanly
    const out2: string[] = [];
    const code2 = await runSyncCommand(
      ['publish', '--source', srcDir, '--target', hubDir, '--name', 'skills', '--json'],
      { stdout: { write: (c) => out2.push(c) }, stderr: { write: () => {} } },
    );
    expect(code2).toBe(0);
    expect(JSON.parse(out2.join('')).changed).toBe(false);

    // Pull to destDir preserving .system
    const out3: string[] = [];
    const code3 = await runSyncCommand(
      ['pull', '--source', hubDir, '--dest', destDir, '--preserve', '.system', '--json'],
      { stdout: { write: (c) => out3.push(c) }, stderr: { write: () => {} } },
    );
    expect(code3).toBe(0);
    const pull1 = JSON.parse(out3.join(''));
    expect(pull1.ok).toBe(true);
    expect(pull1.updated).toBe(true);
    expect(await readFile(join(destDir, 'alpha', 'SKILL.md'), 'utf8')).toBe('# Alpha Skill v1\n');
    expect(await readFile(join(destDir, '.system', 'local.txt'), 'utf8')).toBe('keep-me');

    // Second pull when already up to date skips download
    const out4: string[] = [];
    const code4 = await runSyncCommand(
      ['pull', '--source', hubDir, '--dest', destDir, '--preserve', '.system', '--json'],
      { stdout: { write: (c) => out4.push(c) }, stderr: { write: () => {} } },
    );
    expect(code4).toBe(0);
    expect(JSON.parse(out4.join('')).updated).toBe(false);
  });

  it('resumes an interrupted HTTP Range chunked download from partial bytes and verifies SHA-256', async () => {
    const root = await makeTempDir('zterm-sync-resume-');
    const srcDir = join(root, 'src');
    const hubDir = join(root, 'hub');
    const destDir = join(root, 'dest');

    await mkdir(srcDir, { recursive: true });
    // Generate ~40KB incompressible payload so .tar.gz spans multiple 16KB Range chunks
    await writeFile(join(srcDir, 'payload.bin'), randomBytes(40 * 1024));
    await writeFile(join(srcDir, 'readme.txt'), 'resumable-ok', 'utf8');

    const pubOut: string[] = [];
    expect(
      await runSyncCommand(
        ['publish', '--source', srcDir, '--target', hubDir, '--name', 'bundle', '--json'],
        { stdout: { write: (c) => pubOut.push(c) }, stderr: { write: () => {} } },
      ),
    ).toBe(0);

    const manifestRaw = await readFile(join(hubDir, 'latest', 'manifest.json'), 'utf8');
    const manifest = JSON.parse(manifestRaw);
    const archiveBuf = await readFile(join(hubDir, 'latest', manifest.archiveFile));

    // Simulate HTTP server supporting Range that drops connection after 1st chunk on first run
    let failAfterFirstChunk = true;
    let chunkCount = 0;
    const fakeFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (url.endsWith('/latest/manifest.json')) {
        return new Response(manifestRaw, { status: 200 });
      }
      if (url.endsWith(`/latest/${manifest.archiveFile}`)) {
        if (init?.method === 'HEAD') {
          return new Response(null, {
            status: 200,
            headers: { 'Content-Length': String(archiveBuf.length), 'Accept-Ranges': 'bytes' },
          });
        }
        const rangeHeader = (init?.headers as Record<string, string> | undefined)?.Range || '';
        const match = rangeHeader.match(/^bytes=(\d+)-(\d+)$/);
        if (match) {
          const start = Number(match[1]);
          const end = Math.min(archiveBuf.length - 1, Number(match[2]));
          chunkCount += 1;
          if (failAfterFirstChunk && chunkCount >= 2) {
            throw new Error('simulated network drop mid-download');
          }
          return new Response(archiveBuf.subarray(start, end + 1), {
            status: 206,
            headers: {
              'Content-Range': `bytes ${start}-${end}/${archiveBuf.length}`,
              'Content-Length': String(end - start + 1),
            },
          });
        }
        return new Response(archiveBuf, { status: 200 });
      }
      return new Response('not found', { status: 404 });
    };

    // First pull fails after 1st chunk (leaving partial .part file on disk)
    const errOut: string[] = [];
    const failedCode = await runSyncCommand(
      [
        'pull',
        '--source',
        'http://100.77.11.8:5005/bundle',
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
        stderr: { write: (c) => errOut.push(c) },
        fetchImpl: fakeFetch as unknown as typeof fetch,
      },
    );
    expect(failedCode).toBe(1);

    // Second pull resumes cleanly from partial bytes!
    failAfterFirstChunk = false;
    const okOut: string[] = [];
    const okCode = await runSyncCommand(
      [
        'pull',
        '--source',
        'http://100.77.11.8:5005/bundle',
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
    );
    expect(okCode).toBe(0);
    const parsed = JSON.parse(okOut.join(''));
    expect(parsed.ok).toBe(true);
    expect(parsed.updated).toBe(true);
    expect(parsed.resumedBytes).toBeGreaterThan(0);
    expect(await readFile(join(destDir, 'readme.txt'), 'utf8')).toBe('resumable-ok');
  });

  it('manages schedule jobs (add, list, remove) cleanly', async () => {
    const home = await makeTempDir('zterm-sync-home-');
    const env = { ZTERM_HOME: home, ZTERM_SYNC_SKIP_OS_SCHEDULE: '1' };

    const addOut: string[] = [];
    expect(
      await runSyncCommand(
        [
          'schedule',
          'add',
          '--id',
          'global-skills',
          '--mode',
          'publish',
          '--source',
          '~/.agents/skills',
          '--target',
          '~/Mounts/t2s-nvme11/skills',
          '--interval',
          '30',
          '--json',
        ],
        { stdout: { write: (c) => addOut.push(c) }, stderr: { write: () => {} }, env },
      ),
    ).toBe(0);
    expect(JSON.parse(addOut.join('')).job.id).toBe('global-skills');

    const listOut: string[] = [];
    expect(
      await runSyncCommand(['schedule', 'list', '--json'], {
        stdout: { write: (c) => listOut.push(c) },
        stderr: { write: () => {} },
        env,
      }),
    ).toBe(0);
    expect(JSON.parse(listOut.join('')).jobs).toHaveLength(1);

    const rmOut: string[] = [];
    expect(
      await runSyncCommand(['schedule', 'remove', '--id', 'global-skills', '--json'], {
        stdout: { write: (c) => rmOut.push(c) },
        stderr: { write: () => {} },
        env,
      }),
    ).toBe(0);
    expect(JSON.parse(rmOut.join('')).removedId).toBe('global-skills');
  });
});
