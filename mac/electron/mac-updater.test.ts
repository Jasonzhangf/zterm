import { expect, it, vi } from 'vitest';
import { checkForMacUpdates, getMacUpdateOtaSnapshot } from './mac-updater.js';

vi.mock('electron', () => ({
  app: { getVersion: () => '1.0.0', getAppPath: () => '/test/isolated-ota-app' },
}));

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
