// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildHarmonyContinuationSnapshot,
  consumeHarmonyContinuationSnapshot,
  parseHarmonyContinuationSnapshot,
  publishHarmonyContinuationSnapshot,
} from './harmony-continuation';
import type { AndroidWorkspaceState } from './types';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('harmony-continuation', () => {
  it('builds a secret-free continuation snapshot and publishes/consumes via ZTermHarmonyContinuation', () => {
    const dirtyWorkspace = {
      activePaneId: 'pane-1',
      quadLayout: 'bottom' as const,
      panes: [
        {
          id: 'pane-1',
          size: 1,
          activeTabId: 'tab-1',
          extraSecret: 'must-strip',
          tabs: [
            {
              id: 'tab-1',
              sessionId: 'stream-1',
              content: {
                kind: 'stream' as const,
                connectionRef: 'host-1',
                targetRef: 'window-10',
                title: 'Editor',
                appBundleId: 'com.example.editor',
                authToken: 'secret-token',
              } as never,
            },
          ],
        },
      ],
    } as unknown as AndroidWorkspaceState;

    const snapshot = buildHarmonyContinuationSnapshot({
      route: 'terminal',
      workspaceId: 'workspace-1',
      workspace: dirtyWorkspace,
    });
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain('secret-token');
    expect(serialized).not.toContain('must-strip');

    let stored = '';
    vi.stubGlobal('ZTermHarmonyContinuation', {
      publishSnapshot(json: string) {
        stored = json;
      },
      consumePending() {
        const next = stored;
        stored = '';
        return next;
      },
    });

    publishHarmonyContinuationSnapshot(snapshot);
    expect(stored).toBe(serialized);

    const restored = consumeHarmonyContinuationSnapshot();
    expect(restored).toEqual(snapshot);
    expect(consumeHarmonyContinuationSnapshot()).toBeNull();
  });

  it('rejects malformed or incomplete continuation payloads', () => {
    expect(parseHarmonyContinuationSnapshot('')).toBeNull();
    expect(parseHarmonyContinuationSnapshot('{bad-json')).toBeNull();
    expect(parseHarmonyContinuationSnapshot(JSON.stringify({ version: 2 }))).toBeNull();
    expect(parseHarmonyContinuationSnapshot(JSON.stringify({
      version: 1,
      route: 'terminal',
      workspaceId: 'workspace-1',
      workspace: { activePaneId: '', panes: [] },
    }))).toBeNull();
  });
});
