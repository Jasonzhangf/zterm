import { afterEach, describe, expect, it, vi } from 'vitest';
import { requireFlClashOtaAccess } from './flclash-ota-access';

const { readConfig } = vi.hoisted(() => ({ readConfig: vi.fn() }));
vi.mock('node:fs/promises', async (original) => ({
  ...await original<typeof import('node:fs/promises')>(), readFile: readConfig,
}));

const grant = { userId: 'relay-1', appId: 'flclash', scope: 'read' };
const forbidden = { statusCode: 403, code: 'flclash_ota_forbidden' };
function configure(grants: unknown[], schemaVersion = 1) {
  vi.stubEnv('ZTERM_FLCLASH_OTA_GRANTS_PATH', '/relay/grants.json');
  readConfig.mockResolvedValue(JSON.stringify({ schemaVersion, grants }));
}

afterEach(() => {
  vi.unstubAllEnvs();
  readConfig.mockReset();
});

describe('Relay FlClash OTA grant table', () => {
  it('swaps read for publish without retaining or implying the other permission', async () => {
    configure([grant, { ...grant, scope: 'read-extra' }]);
    await expect(requireFlClashOtaAccess('relay-1', 'GET')).resolves.toBeUndefined();
    expect(readConfig).toHaveBeenCalledWith('/relay/grants.json', 'utf8');
    await expect(requireFlClashOtaAccess('relay-1', 'POST')).rejects.toMatchObject(forbidden);
    configure([{ ...grant, scope: 'publish' }]);
    await expect(requireFlClashOtaAccess('relay-1', 'POST')).resolves.toBeUndefined();
    await expect(requireFlClashOtaAccess('relay-1', 'GET')).rejects.toMatchObject(forbidden);
  });

  it('does not combine partial matches or treat grant fields as wildcards', async () => {
    configure([
      { ...grant, userId: 'relay-2' }, { ...grant, appId: 'zterm' }, { ...grant, scope: 'read-extra' },
      { ...grant, userId: '*' }, { ...grant, appId: '*' }, { ...grant, scope: '*' },
    ]);
    await expect(requireFlClashOtaAccess('relay-1', 'GET')).rejects.toMatchObject(forbidden);
  });

  it.each([
    ['null root', null],
    ['string version', { schemaVersion: '1', grants: [grant] }],
    ['non-array grants', { schemaVersion: 1, grants: grant }],
    ['null row', { schemaVersion: 1, grants: [grant, null] }],
    ['non-string app', { schemaVersion: 1, grants: [grant, { ...grant, appId: ['flclash'] }] }],
    ['missing scope', { schemaVersion: 1, grants: [grant, { userId: 'another', appId: 'flclash' }] }],
  ] as const)('rejects the entire table for %s', async (_, config) => {
    configure([grant]);
    readConfig.mockResolvedValueOnce(JSON.stringify(config));
    await expect(requireFlClashOtaAccess('relay-1', 'GET')).rejects.toMatchObject(forbidden);
  });

  it('denies missing, unreadable, malformed and unsupported configuration', async () => {
    vi.stubEnv('ZTERM_FLCLASH_OTA_GRANTS_PATH', '');
    const check = () => expect(requireFlClashOtaAccess('relay-1', 'GET')).rejects.toMatchObject(forbidden);
    await check();
    delete process.env.ZTERM_FLCLASH_OTA_GRANTS_PATH;
    await check();
    expect(readConfig).not.toHaveBeenCalled();
    configure([grant], 2);
    readConfig.mockRejectedValueOnce(new Error('unreadable')).mockResolvedValueOnce('{');
    await check();
    await check();
    await check();
    configure([grant, { ...grant, userId: null }]);
    await check();
    configure([]);
    await check();
  });
});
