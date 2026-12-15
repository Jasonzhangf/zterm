import { describe, expect, it } from 'vitest';
import type { RemoteWindowStreamTargetManifest } from '../lib/types';
import {
  resolveWorkspaceStreamTarget,
  resolveWorkspaceVirtualDisplaySize,
  validateWorkspaceVirtualDisplaySize,
} from './workspace-stream-target';

function makeTarget(id: string, windowId = id, appBundleId = 'com.google.Chrome', pid = 42): RemoteWindowStreamTargetManifest {
  return {
    streamTargetId: id, streamMode: 'interactive', inputRoute: 'os-event', focusPolicy: 'no-focus-steal',
    videoTarget: { kind: 'app-window', windowId, pid, appBundleId, title: id,
      windowBoundsTopLeftPx: { x: 0, y: 0, width: 1280, height: 800 } },
    inputTarget: { kind: 'app-window' },
    capture: { source: 'ScreenCaptureKit', coordinateSpace: 'macos-top-left-px', scale: 2, createdAt: '2026-12-12T00:00:00Z' },
  };
}

describe('workspace stream target resolution', () => {
  it('resolves one exact target and rejects missing or duplicate stable identities', () => {
    const target = makeTarget('target-a');
    expect(resolveWorkspaceStreamTarget([target], 'target-a', 'stream')).toBe(target);
    expect(resolveWorkspaceStreamTarget([], 'target-a', 'stream')).toBeNull();
    expect(resolveWorkspaceStreamTarget([target, { ...target }], 'target-a', 'stream')).toBeNull();
  });

  it('accepts only remotely classified browser targets for browser workspaces', () => {
    const browser = makeTarget('browser');
    const app = makeTarget('app', 'app', 'com.example.Editor');
    expect(resolveWorkspaceStreamTarget([browser], 'browser', 'host-browser')).toBe(browser);
    expect(resolveWorkspaceStreamTarget([app], 'app', 'host-browser')).toBeNull();
  });

  it('validates virtual display sizes, area, explicit target identity, and never rewrites a physical display', () => {
    for (const size of [{ width: 320, height: 320 }, { width: 4096, height: 2048 }]) {
      expect(validateWorkspaceVirtualDisplaySize(size)).toBeNull();
    }
    for (const size of [{ width: 320.1, height: 800 }, { width: 2 ** 32 + 320, height: 800 }, { width: 319, height: 800 }, { width: 321, height: 800 }, { width: 4098, height: 800 }, { width: 4096, height: 4096 }]) {
      expect(validateWorkspaceVirtualDisplaySize(size)).not.toBeNull();
    }
    const virtual = { ...makeTarget('app-window:0:display:virtual:1280x800', 'display:virtual:1280x800', 'com.zterm.virtual-display', 0), videoTarget: { ...makeTarget('x').videoTarget, windowId: 'display:virtual:1280x800', pid: 0, appBundleId: 'com.zterm.virtual-display' } };
    const resolved = resolveWorkspaceVirtualDisplaySize(virtual, { width: 1440, height: 2560 });
    expect(resolved?.streamTargetId).toBe('app-window:0:display:virtual:1440x2560');
    expect(resolved?.videoTarget.windowId).toBe('display:virtual:1440x2560');
    expect(resolved?.videoTarget.windowBoundsTopLeftPx).toEqual({ x: 0, y: 0, width: 1440, height: 2560 });
    const id = 'app-window:0:display:virtual:1440x2560';
    expect(resolveWorkspaceStreamTarget([virtual], id, 'stream')).toMatchObject({
      streamTargetId: id, videoTarget: { cropRectTopLeftPx: { width: 1440, height: 2560 } },
      capture: { displayBoundsTopLeftPx: { width: 1440, height: 2560 } },
    });
    expect(resolveWorkspaceStreamTarget([virtual], id, 'host-browser')).toBeNull();
    expect(resolveWorkspaceStreamTarget([], id, 'stream')).toBeNull();
    expect(resolveWorkspaceStreamTarget([virtual, virtual], id, 'stream')).toBeNull();
    expect(resolveWorkspaceStreamTarget([virtual], id + '1', 'stream')).toBeNull();
    expect(resolveWorkspaceStreamTarget([virtual], virtual.streamTargetId, 'host-browser')).toBeNull();
    expect(resolveWorkspaceVirtualDisplaySize(makeTarget('physical', 'display:1', 'com.apple.finder'), { width: 1280, height: 800 })).toBeNull();
  });
});

it('resolves by application after restart and never follows an ID recycled by another application', () => {
  const old = 'app-window:11:99';
  const other = makeTarget(old, '99', 'org.other', 11);
  const live = makeTarget('app-window:34:123', '123', 'org.chat', 34);
  live.videoTarget.ownerName = 'ChatGPT';
  const another = makeTarget('app-window:34:124', '124', 'org.chat', 34);
  const saved = { appBundleId: 'org.chat', ownerName: 'ChatGPT' };
  expect(resolveWorkspaceStreamTarget([other, live], old, 'stream', saved)).toBe(live);
  other.videoTarget.ownerName = 'Other';
  expect(resolveWorkspaceStreamTarget([other, live], old, 'stream', { title: 'ChatGPT · Chat' })).toBe(live);
  expect(resolveWorkspaceStreamTarget([other], old, 'stream', saved)).toBeNull();
  expect(resolveWorkspaceStreamTarget([live], old, 'stream', { title: 'ChatGPT · Chat' })).toBe(live);
  expect(resolveWorkspaceStreamTarget([live, another], another.streamTargetId, 'stream', saved)).toBe(another);
  expect(resolveWorkspaceStreamTarget([live, another], old, 'stream', saved)).toBe(live);
  expect(resolveWorkspaceStreamTarget([live], old, 'host-browser', saved)).toBeNull();
});
