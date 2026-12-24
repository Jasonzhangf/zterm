import { describe, expect, it } from 'vitest';
import {
  computeSyncedLayoutContentHash,
  parseSyncedWindowGroupDraft,
  type SyncedWindowGroup,
} from '@zterm/shared/workspace/synced-layout';
import type { AndroidWorkspaceState, Host } from './types';
import {
  androidLayoutToSyncedDraft,
  getAndroidLayoutSyncStatus,
  syncedGroupToAndroidLayout,
} from './workspace-layout-sync';

const MAC_HOST: Host = {
  id: 'android-local-host-id',
  createdAt: 100,
  daemonHostId: 'daemon-studio-1',
  relayDeviceId: 'dev-studio-1',
  name: 'Mac Studio',
  bridgeHost: '100.77.0.10',
  bridgePort: 3333,
  sessionName: 'main',
  authType: 'password',
  tags: [],
  pinned: false,
};

describe('Android workspace layout sync conversions', () => {
  it('converts multi-pane stream layouts into portable drafts without local connection IDs', () => {
    const layout: AndroidWorkspaceState = {
      activePaneId: 'p2',
      quadLayout: 'bottom',
      panes: [
        {
          id: 'p1',
          size: 0.5,
          activeTabId: 't1',
          tabs: [
            {
              id: 't1',
              sessionId: 't1',
              content: {
                kind: 'stream',
                connectionRef: 'android-local-host-id',
                targetRef: 'win-1',
                appBundleId: 'com.openai.chat',
                ownerName: 'ChatGPT',
                title: 'Main Chat',
              },
            },
          ],
        },
        {
          id: 'p2',
          size: 0.5,
          activeTabId: 't2',
          tabs: [
            {
              id: 't2',
              sessionId: 'dev-shell',
              content: {
                kind: 'tui',
                sessionId: 'dev-shell',
                connectionRef: 'android-local-host-id',
              },
            },
          ],
        },
      ],
    };

    const draft = androidLayoutToSyncedDraft('Daily Work', layout, [MAC_HOST]);
    expect(draft.name).toBe('Daily Work');
    expect(draft.primaryItemId).toBe('t2');
    expect(draft.items).toHaveLength(2);
    expect(draft.items[0]?.target).toEqual({
      kind: 'window',
      appBundleId: 'com.openai.chat',
      appName: 'ChatGPT',
      windowTitle: 'Main Chat',
    });
    expect(draft.items[1]?.target).toEqual({
      kind: 'terminal',
      sessionName: 'dev-shell',
      backend: 'tmux',
    });
    expect(JSON.stringify(draft)).not.toContain('android-local-host-id');
    expect(JSON.stringify(draft)).toContain('daemon-studio-1');
  });

  it('interprets a 10-window synced group locally as quad bottom with focus preserved', () => {
    const items = Array.from({ length: 10 }, (_, idx) => ({
      id: `item-${idx + 1}`,
      host: {
        daemonHostId: 'daemon-studio-1',
        deviceId: 'dev-studio-1',
        hostname: '100.77.0.10',
      },
      target: {
        kind: 'window' as const,
        appBundleId: 'com.apple.Terminal',
        appName: 'Terminal',
        windowTitle: `Shell ${idx + 1}`,
      },
    }));
    const cloud: SyncedWindowGroup = {
      schemaVersion: 1,
      id: 'cloud-10',
      name: 'Ten Terminals',
      primaryItemId: 'item-6',
      items,
      version: 2,
      contentHash: computeSyncedLayoutContentHash({
        name: 'Ten Terminals',
        primaryItemId: 'item-6',
        items,
      }),
      updatedAt: 9000,
    };

    const restored = syncedGroupToAndroidLayout(cloud, [MAC_HOST]);
    expect(restored.quadLayout).toBe('bottom');
    expect(restored.panes).toHaveLength(10);
    expect(restored.activePaneId).toBe('pane-6-item-6');
    expect(restored.panes[0]?.tabs[0]?.content?.connectionRef).toBe('android-local-host-id');

    const status = getAndroidLayoutSyncStatus(
      cloud.name,
      restored,
      [MAC_HOST],
      {
        cloudId: cloud.id,
        lastSyncedVersion: cloud.version,
        lastSyncedHash: cloud.contentHash,
        syncedAt: 9100,
      },
      [cloud],
    );
    expect(status.status).toBe('synced');
  });

  it('extracts canonical appName from formatted titles and .app suffixes when creating synced drafts', () => {
    const layout: AndroidWorkspaceState = {
      activePaneId: 'p1',
      quadLayout: 'bottom',
      panes: [
        {
          id: 'p1',
          size: 0.5,
          activeTabId: 't1',
          tabs: [
            {
              id: 't1',
              sessionId: 't1',
              content: {
                kind: 'stream',
                connectionRef: 'android-local-host-id',
                targetRef: 'app-window:1640:18842',
                title: 'Google Chrome · HumanAgent',
              },
            },
          ],
        },
        {
          id: 'p2',
          size: 0.5,
          activeTabId: 't2',
          tabs: [
            {
              id: 't2',
              sessionId: 't2',
              content: {
                kind: 'stream',
                connectionRef: 'android-local-host-id',
                targetRef: 'app-window:443:51',
                ownerName: 'iTerm.app',
                title: 'Default (tmux)',
              },
            },
          ],
        },
      ],
    };

    const draft = androidLayoutToSyncedDraft('Browser & Shell', layout, [MAC_HOST]);
    expect(draft.items[0]?.target).toEqual({
      kind: 'window',
      appName: 'Google Chrome',
      windowTitle: 'Google Chrome · HumanAgent',
    });
    expect(draft.items[1]?.target).toEqual({
      kind: 'window',
      appName: 'iTerm',
      windowTitle: 'Default (tmux)',
    });
  });

  it('preserves cross-host Mac Studio windows plus tailscale-only Windows desktop streams through draft validation and reload', () => {
    const winHost: Host = {
      id: 'win-hw-local-id',
      createdAt: 200,
      name: 'HW Windows',
      bridgeHost: '',
      bridgePort: 3333,
      tailscaleHost: '100.77.0.99',
      sessionName: 'main',
      authType: 'password',
      tags: [],
      pinned: false,
    };
    const layout: AndroidWorkspaceState = {
      activePaneId: 'p1',
      quadLayout: 'bottom',
      panes: [
        ...['Chrome', 'Gemini', 'Antigravity', 'Doubao'].map((app, i) => ({
          id: `p${i + 1}`,
          size: 0.2,
          activeTabId: `t${i + 1}`,
          tabs: [{
            id: `t${i + 1}`,
            sessionId: `t${i + 1}`,
            content: {
              kind: 'stream' as const,
              connectionRef: MAC_HOST.id,
              targetRef: `app-window:${100 + i}:${200 + i}`,
              ownerName: app,
              title: app,
            },
          }],
        })),
        {
          id: 'p5',
          size: 0.2,
          activeTabId: 't5',
          tabs: [{
            id: 't5',
            sessionId: 't5',
            content: {
              kind: 'stream' as const,
              connectionRef: winHost.id,
              targetRef: 'app-window:0:display:1',
              title: '全屏桌面',
            },
          }],
        },
      ],
    };

    const draft = androidLayoutToSyncedDraft('macstudio', layout, [MAC_HOST, winHost]);
    const parsed = parseSyncedWindowGroupDraft(draft);
    expect(parsed.items).toHaveLength(5);
    expect(parsed.items[4]).toMatchObject({
      id: 't5',
      host: { hostname: '100.77.0.99', displayName: 'HW Windows' },
      target: { kind: 'display', displayName: 'app-window:0:display:1' },
    });

    const cloud: SyncedWindowGroup = {
      schemaVersion: 1,
      id: 'cloud-mixed',
      ...parsed,
      version: 1,
      contentHash: computeSyncedLayoutContentHash(parsed),
      updatedAt: 5000,
    };
    const restored = syncedGroupToAndroidLayout(cloud, [MAC_HOST, winHost]);
    expect(restored.panes).toHaveLength(5);
    expect(restored.panes[4]?.tabs[0]?.content).toMatchObject({
      kind: 'stream',
      connectionRef: winHost.id,
      targetRef: 'app-window:0:display:1',
      title: '全屏桌面',
    });
  });

  it('restores a Mac display layout using stable targetId instead of the human display title', () => {
    const cloud: SyncedWindowGroup = {
      schemaVersion: 2,
      id: 'cloud-mac-display-target',
      name: 'Mac Fullscreen',
      primaryItemId: 'item-display',
      items: [{
        id: 'item-display',
        host: { daemonHostId: 'daemon-mac', hostname: '100.77.0.99', displayName: 'Mac Studio' },
        target: { kind: 'display', displayName: 'Mac Studio · 显示器', targetId: 'display:1' },
      }],
      windows: [{ id: 'window-1', itemIds: ['item-display'], activeItemId: 'item-display' }],
      version: 1,
      contentHash: computeSyncedLayoutContentHash({
        name: 'Mac Fullscreen',
        primaryItemId: 'item-display',
        items: [{
          id: 'item-display',
          host: { daemonHostId: 'daemon-mac', hostname: '100.77.0.99', displayName: 'Mac Studio' },
          target: { kind: 'display', displayName: 'Mac Studio · 显示器', targetId: 'display:1' },
        }],
        windows: [{ id: 'window-1', itemIds: ['item-display'], activeItemId: 'item-display' }],
      }),
      updatedAt: 6000,
    };
    const restored = syncedGroupToAndroidLayout(cloud, [{
      id: 'mac-host',
      createdAt: 1,
      daemonHostId: 'daemon-mac',
      relayDeviceId: 'dev-mac',
      name: 'Mac Studio',
      bridgeHost: '100.77.0.99',
      bridgePort: 3333,
      sessionName: 'main',
      authToken: '',
      authType: 'password',
      tags: [],
      pinned: false,
    }]);
    expect(restored.panes[0]?.tabs[0]?.content).toMatchObject({
      kind: 'stream',
      targetRef: 'display:1',
    });
  });
});
