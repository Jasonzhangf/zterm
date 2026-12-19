import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';

const { mockUserDataDir } = vi.hoisted(() => {
  const fs = require('node:fs') as typeof import('node:fs');
  const os = require('node:os') as typeof import('node:os');
  const path = require('node:path') as typeof import('node:path');
  return { mockUserDataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'zterm-mac-ota-test-')) };
});
vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.0.0',
    getAppPath: () => '/test/isolated-ota-app',
    getPath: () => mockUserDataDir,
  },
}));

import {
  checkForMacUpdates,
  computeMacVersionCode,
  getMacUpdateOtaSnapshot,
  getStagedMacUpdate,
  stageMacUpdateSilently,
} from './mac-updater.js';

it('admits one check before probing and exposes a failed first check followed by a successful retry', async () => {
  const probe = vi.fn(async () => new Response('', { status: 503 }));
  vi.stubGlobal('fetch', probe);
  try {
    const first = checkForMacUpdates();
    const during = getMacUpdateOtaSnapshot().state;
    const issued = probe.mock.calls.length;
    const duplicate = checkForMacUpdates();
    const [failure, busy] = await Promise.all([first, duplicate]);
    expect(during).toBe('CHECKING');
    expect(issued).toBeGreaterThan(0);
    expect(probe).toHaveBeenCalledTimes(issued);
    expect(busy.status).toBe('error');
    expect(failure.status).toBe('error');
    expect(getMacUpdateOtaSnapshot()).toMatchObject({ state: 'ERROR', errorMessage: failure.error });
    probe.mockImplementation(async () => Response.json({
      versionName: '2', versionCode: 1, packageUrl: 'https://example.invalid/update.zip',
    }));
    expect((await checkForMacUpdates()).status).toBe('up-to-date');
    expect(getMacUpdateOtaSnapshot()).toMatchObject({ state: 'UP_TO_DATE', errorMessage: null });
  } finally {
    vi.unstubAllGlobals();
  }
});

it('stages updates silently on disk and cleans up obsolete staged metadata after upgrade', async () => {
  const nextVersionCode = computeMacVersionCode(999);
  const fetchMock = vi.fn(async () => new Response(new Uint8Array([1, 2, 3, 4]), {
    status: 200,
    headers: { 'content-length': '4' },
  }));
  vi.stubGlobal('fetch', fetchMock);
  try {
    const staged = await stageMacUpdateSilently({
      versionName: '1.0.0.999',
      versionCode: nextVersionCode,
      resolvedPackageUrl: 'https://example.invalid/zterm-999.tar.gz',
      releaseNotes: 'test notes',
    });
    expect(staged).not.toBeNull();
    expect(staged?.versionCode).toBe(nextVersionCode);
    expect(existsSync(staged!.archivePath)).toBe(true);
    expect(readFileSync(staged!.archivePath)).toEqual(Buffer.from([1, 2, 3, 4]));

    // Calling stage again for the same version reuses the staged archive without re-fetching.
    const reused = await stageMacUpdateSilently({
      versionName: '1.0.0.999',
      versionCode: nextVersionCode,
      resolvedPackageUrl: 'https://example.invalid/zterm-999.tar.gz',
    });
    expect(reused?.archivePath).toBe(staged?.archivePath);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getStagedMacUpdate()?.versionCode).toBe(nextVersionCode);

    // Overwrite meta with an older versionCode to simulate post-upgrade launch cleanup.
    const metaPath = join(mockUserDataDir, 'staged-update', 'staged-meta.json');
    writeFileSync(metaPath, JSON.stringify({ ...staged, versionCode: 1 }), 'utf8');
    expect(getStagedMacUpdate()).toBeNull();
    expect(existsSync(join(mockUserDataDir, 'staged-update'))).toBe(false);
  } finally {
    vi.unstubAllGlobals();
    rmSync(mockUserDataDir, { recursive: true, force: true });
  }
});
