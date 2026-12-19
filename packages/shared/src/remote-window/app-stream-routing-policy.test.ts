import { describe, expect, it } from 'vitest';
import { decideAppStreamRouting } from './app-stream-routing-policy';

describe('decideAppStreamRouting', () => {
  it('keeps physical displays direct-solo and raw virtual display opening the sizer', () => {
    expect(decideAppStreamRouting({
      targetKind: 'display',
      existingHostAppCount: 2,
      hostSupportsVirtualDisplay: true,
      hostVirtualDisplayInUse: false,
      userChoice: 'unset',
    })).toBe('direct-solo');

    expect(decideAppStreamRouting({
      targetKind: 'virtual-display',
      existingHostAppCount: 0,
      hostSupportsVirtualDisplay: true,
      hostVirtualDisplayInUse: false,
      userChoice: 'unset',
    })).toBe('open-virtual-sizer');
  });

  it('adapts host-browser onto phone virtual display when available and unused, keeping app-window direct', () => {
    expect(decideAppStreamRouting({
      targetKind: 'host-browser',
      existingHostAppCount: 0,
      hostSupportsVirtualDisplay: true,
      hostVirtualDisplayInUse: false,
      userChoice: 'unset',
    })).toBe('standalone-virtual-display');

    expect(decideAppStreamRouting({
      targetKind: 'host-browser',
      existingHostAppCount: 1,
      hostSupportsVirtualDisplay: true,
      hostVirtualDisplayInUse: true,
      userChoice: 'unset',
    })).toBe('direct-solo-app');

    expect(decideAppStreamRouting({
      targetKind: 'host-browser',
      existingHostAppCount: 0,
      hostSupportsVirtualDisplay: false,
      hostVirtualDisplayInUse: false,
      userChoice: 'unset',
    })).toBe('direct-solo-app');

    expect(decideAppStreamRouting({
      targetKind: 'app-window',
      existingHostAppCount: 0,
      hostSupportsVirtualDisplay: true,
      hostVirtualDisplayInUse: false,
      userChoice: 'unset',
    })).toBe('direct-solo-app');

    expect(decideAppStreamRouting({
      targetKind: 'app-window',
      existingHostAppCount: 1,
      hostSupportsVirtualDisplay: true,
      hostVirtualDisplayInUse: false,
      userChoice: 'unset',
    })).toBe('direct-solo-app');
  });

  it('honors explicit merge-multi-app and standalone user choices', () => {
    expect(decideAppStreamRouting({
      targetKind: 'app-window',
      existingHostAppCount: 1,
      hostSupportsVirtualDisplay: true,
      hostVirtualDisplayInUse: false,
      userChoice: 'merge-multi-app',
    })).toBe('merge-multi-app');

    expect(decideAppStreamRouting({
      targetKind: 'host-browser',
      existingHostAppCount: 1,
      hostSupportsVirtualDisplay: true,
      hostVirtualDisplayInUse: false,
      userChoice: 'merge-multi-app',
    })).toBe('merge-multi-app');

    expect(decideAppStreamRouting({
      targetKind: 'app-window',
      existingHostAppCount: 1,
      hostSupportsVirtualDisplay: true,
      hostVirtualDisplayInUse: false,
      userChoice: 'standalone',
    })).toBe('direct-solo-app');
  });
});
