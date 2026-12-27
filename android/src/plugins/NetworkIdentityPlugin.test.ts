import { expect, it, vi } from 'vitest';
import { readNativeLocalNetworkAddresses } from './NetworkIdentityPlugin';

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => true },
  registerPlugin: () => ({ localAddresses: async () => { throw new Error('bridge unavailable'); } }),
}));

it('does not infer connectivity from navigator after native failure', async () => {
  await expect(readNativeLocalNetworkAddresses()).resolves.toEqual({
    connected: false, connectionType: 'unknown', addresses: [],
  });
});
