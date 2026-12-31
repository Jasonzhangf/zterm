import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readLocalDaemonConfig } from './local-daemon-config.js';

describe('readLocalDaemonConfig', () => {
  it('reads valid config.json and trims authToken', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'zterm-daemon-cfg-'));
    try {
      await writeFile(join(dir, 'config.json'), JSON.stringify({ port: 4444, authToken: '  tok-abc  ' }), 'utf8');
      expect(await readLocalDaemonConfig(dir)).toEqual({ port: 4444, authToken: 'tok-abc' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('falls back cleanly when missing or invalid', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'zterm-daemon-cfg-'));
    try {
      expect(await readLocalDaemonConfig(dir)).toEqual({ port: 3333, authToken: '' });
      await writeFile(join(dir, 'config.json'), '{not-json', 'utf8');
      expect(await readLocalDaemonConfig(dir)).toEqual({ port: 3333, authToken: '' });
      await writeFile(join(dir, 'config.json'), JSON.stringify({ port: -1, authToken: 42 }), 'utf8');
      expect(await readLocalDaemonConfig(dir)).toEqual({ port: 3333, authToken: '' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
