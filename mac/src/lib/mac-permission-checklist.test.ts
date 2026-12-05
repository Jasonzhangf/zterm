import { describe, expect, it, vi } from 'vitest';
import { createMacPermissionChecklistAdapter } from './mac-permission-checklist';

describe('mac-permission-checklist adapter', () => {
  it('checks and requests macOS permissions through the preload bridge', async () => {
    const bridge = {
      checkAll: vi.fn().mockResolvedValue({
        'screen-recording': { status: 'missing', detail: '需开启屏幕录制' },
        accessibility: { status: 'granted' },
        microphone: { status: 'missing' },
      }),
      request: vi.fn().mockResolvedValue({ status: 'granted' }),
    };

    const adapter = createMacPermissionChecklistAdapter(bridge);
    expect(adapter.enabled).toBe(true);

    const results = await adapter.checkAll();
    expect(results['screen-recording'].status).toBe('missing');
    expect(results.accessibility.status).toBe('granted');
    expect(results.microphone.status).toBe('missing');

    const req = await adapter.requestOne('screen-recording');
    expect(bridge.request).toHaveBeenCalledWith('screen-recording');
    expect(req.status).toBe('granted');
  });

  it('disables itself cleanly when preload bridge is absent', () => {
    const adapter = createMacPermissionChecklistAdapter(null);
    expect(adapter.enabled).toBe(false);
  });
});
