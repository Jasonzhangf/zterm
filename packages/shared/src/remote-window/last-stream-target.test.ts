import { describe, expect, it } from 'vitest';
import type { RemoteWindowStreamTargetManifest } from '../connection/remote-window-protocol';
import { matchRememberedStreamTarget, type RememberedStreamTarget } from './last-stream-target';

function makeTarget(id: string, ownerName: string, title: string, pid = 100): RemoteWindowStreamTargetManifest {
  return {
    streamTargetId: id,
    videoTarget: {
      kind: 'app-window',
      appBundleId: pid === 0 ? 'com.zterm.desktop' : `app.${ownerName.toLowerCase()}`,
      pid,
      windowId: pid === 0 ? 'display:1' : id,
      ownerName,
      title,
      windowBoundsTopLeftPx: { x: 0, y: 0, width: 900, height: 1000 },
      cropRectTopLeftPx: { x: 0, y: 0, width: 900, height: 1000 },
    },
    inputTarget: {
      kind: pid === 0 ? 'desktop-display' : 'app-window',
      pid,
      windowId: pid === 0 ? 'display:1' : id,
      appBundleId: pid === 0 ? 'com.zterm.desktop' : `app.${ownerName.toLowerCase()}`,
    } as RemoteWindowStreamTargetManifest['inputTarget'],
    capture: {
      source: 'ScreenCaptureKit',
      coordinateSpace: 'macos-top-left-px',
      scale: 1,
      createdAt: '2026-12-10T00:00:00Z',
    },
    capabilities: {
      supportedInputEvents: ['pointer-click'],
      supportsResize: true,
    },
  };
}

describe('last-stream-target matcher table', () => {
  const desktop = makeTarget('app-window:0:display:1', '桌面全屏', '主显示器', 0);
  const antigravity = makeTarget('app-window:500:9001', 'Antigravity', 'zterm', 500);
  const chatgpt = makeTarget('app-window:600:9002', 'ChatGPT', 'Chat', 600);

  it('matches exact streamTargetId first', () => {
    const remembered: RememberedStreamTarget = {
      streamTargetId: 'app-window:600:9002',
      ownerName: 'ChatGPT',
      title: 'Chat',
      updatedAtMs: 1,
    };
    expect(matchRememberedStreamTarget([desktop, antigravity, chatgpt], remembered)?.streamTargetId).toBe('app-window:600:9002');
  });

  it('matches by ownerName after app restart changes pid and windowId', () => {
    const remembered: RememberedStreamTarget = {
      streamTargetId: 'app-window:111:2222',
      ownerName: 'Antigravity',
      title: 'old-title',
      isDesktop: false,
      updatedAtMs: 1,
    };
    expect(matchRememberedStreamTarget([desktop, antigravity, chatgpt], remembered)?.streamTargetId).toBe('app-window:500:9001');
  });

  it('matches desktop display when remembered target was desktop', () => {
    const remembered: RememberedStreamTarget = {
      streamTargetId: 'app-window:0:display:99',
      isDesktop: true,
      updatedAtMs: 1,
    };
    expect(matchRememberedStreamTarget([antigravity, desktop], remembered)?.streamTargetId).toBe('app-window:0:display:1');
  });
});
