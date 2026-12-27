import { describe, expect, it } from 'vitest';
import type { RemoteWindowStreamTargetManifest } from '../lib/types';
import {
  computeAdaptiveVirtualDisplaySize,
  computePhoneVirtualDisplaySize,
  measureStreamContainerViewport,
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

    const phoneSize = computePhoneVirtualDisplaySize(412, 915);
    expect(phoneSize.width % 2).toBe(0);
    expect(phoneSize.height % 2).toBe(0);
    expect(phoneSize.height).toBeGreaterThan(phoneSize.width);

    const appTarget = makeTarget('app-window:21652:2753030', '2753030', 'win32:weixin.exe', 21652);
    const adapted = resolveWorkspaceVirtualDisplaySize(virtual, { width: 900, height: 1950 }, appTarget);
    expect(adapted?.streamTargetId).toBe('app-window:0:display:virtual:900x1950');
    expect(adapted?.adaptedAppTarget).toEqual(appTarget);

    const browserTarget = makeTarget('app-window:500:700', '700', 'com.google.Chrome', 500);
    const resolvedBrowserVirtual = resolveWorkspaceStreamTarget(
      [virtual, browserTarget],
      'app-window:0:display:virtual:900x1950',
      'host-browser',
      {
        adaptedAppRef: browserTarget.streamTargetId,
        adaptedAppBundleId: browserTarget.videoTarget.appBundleId,
      },
    );
    expect(resolvedBrowserVirtual?.streamTargetId).toBe('app-window:0:display:virtual:900x1950');
    expect(resolvedBrowserVirtual?.adaptedAppTarget).toEqual(browserTarget);
    expect(resolveWorkspaceStreamTarget(
      [virtual],
      'app-window:0:display:virtual:900x1950',
      'host-browser',
      { adaptedAppRef: browserTarget.streamTargetId, adaptedAppBundleId: browserTarget.videoTarget.appBundleId },
    )).toBeNull();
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

it('keeps and rebinds saved slots whose legacy title lacks a middot separator', () => {
  const deepseekLive = makeTarget('app-window:12194:1040', '1040', 'com.deepseek.dsh', 12194);
  deepseekLive.videoTarget.ownerName = 'DeepSeek Harness';
  const deepseekRestarted = makeTarget('app-window:19999:2040', '2040', 'com.deepseek.dsh', 19999);
  deepseekRestarted.videoTarget.ownerName = 'DeepSeek Harness';
  const legacySaved = {
    title: '移植浏览器并编译鸿蒙版 当前环境没有给我任何工具（无网 — DeepSeek Harness',
  };
  expect(resolveWorkspaceStreamTarget([deepseekLive], 'app-window:12194:1040', 'stream', legacySaved))
    .toBe(deepseekLive);
  expect(resolveWorkspaceStreamTarget([deepseekRestarted], 'app-window:12194:1040', 'stream', legacySaved))
    .toBe(deepseekRestarted);

  const chromeLive = makeTarget('app-window:1640:18842', '18842', 'com.google.Chrome', 1640);
  chromeLive.videoTarget.ownerName = 'Google Chrome';
  const unrelated = makeTarget('app-window:999:1', '1', 'com.example.Other', 999);
  unrelated.videoTarget.ownerName = 'Other';
  const plainSaved = { title: 'HumanAgent' };
  expect(resolveWorkspaceStreamTarget([chromeLive], 'app-window:1640:18842', 'stream', plainSaved))
    .toBe(chromeLive);
  expect(resolveWorkspaceStreamTarget([unrelated], 'app-window:1640:18842', 'stream', plainSaved))
    .toBeNull();
});

it('accepts auto-launch browser targets with pid 0 and Ego Lite bundle ID', () => {
  const egoAuto = makeTarget('app-window:0:browser:auto', 'browser:auto', 'com.citrolabs.ego.lite', 0);
  egoAuto.videoTarget.ownerName = 'Ego Lite';
  const chromeAuto = makeTarget('app-window:0:browser:auto', 'browser:auto', 'com.google.Chrome', 0);
  chromeAuto.videoTarget.ownerName = 'Google Chrome';
  const virtual = makeTarget('app-window:0:display:virtual:1280x800', 'display:virtual:1280x800', 'com.zterm.virtual-display', 0);

  expect(resolveWorkspaceStreamTarget([egoAuto], 'app-window:0:browser:auto', 'host-browser')).toBe(egoAuto);
  expect(resolveWorkspaceStreamTarget([chromeAuto], 'app-window:0:browser:auto', 'host-browser')).toBe(chromeAuto);

  const adapted = resolveWorkspaceVirtualDisplaySize(virtual, { width: 900, height: 1950 }, egoAuto);
  expect(adapted?.streamTargetId).toBe('app-window:0:display:virtual:900x1950');
  expect(adapted?.adaptedAppTarget).toEqual(egoAuto);
});

it('rebinds multi-PID and cross-machine apps by canonical app name without bundle restriction', () => {
  const antiGravityPidA = makeTarget('app-window:5100:11', 'Antigravity', '', 5100);
  antiGravityPidA.videoTarget.ownerName = 'Anti Gravity';
  antiGravityPidA.videoTarget.title = 'zterm workspace';
  const antiGravityPidB = makeTarget('app-window:5200:22', 'Antigravity', '', 5200);
  antiGravityPidB.videoTarget.ownerName = 'Antigravity';
  antiGravityPidB.videoTarget.title = 'other repo';

  const geminiLinux = makeTarget('app-window:6100:33', 'Gemini', 'unknown-app', 6100);
  geminiLinux.videoTarget.ownerName = 'Gemini';
  geminiLinux.videoTarget.title = 'Gemini Chat';

  // Even without matching bundleId and across multiple PIDs, canonical app identity + title hint binds reliably.
  expect(
    resolveWorkspaceStreamTarget(
      [antiGravityPidB, antiGravityPidA],
      'app-window:100:2',
      'stream',
      { ownerName: 'Antigravity', title: 'zterm workspace' },
    ),
  ).toBe(antiGravityPidA);

  expect(
    resolveWorkspaceStreamTarget(
      [antiGravityPidA, geminiLinux],
      'app-window:777:888',
      'stream',
      { ownerName: 'Gemini Desktop', appBundleId: 'com.google.gemini', title: 'Gemini Chat' },
    ),
  ).toBe(geminiLinux);
});

it('rebinds an off-screen exact window match to a live on-screen sibling and keeps it when none is free', () => {
  const offscreenProfiles = makeTarget('app-window:443:51', '51', 'com.googlecode.iterm2', 443);
  offscreenProfiles.videoTarget.ownerName = 'iTerm2';
  offscreenProfiles.videoTarget.title = 'Profiles';
  offscreenProfiles.videoTarget.isOnScreen = false;

  const onscreenMain = makeTarget('app-window:443:40', '40', 'com.googlecode.iterm2', 443);
  onscreenMain.videoTarget.ownerName = 'iTerm2';
  onscreenMain.videoTarget.title = 'Default (rccv3) — ~';
  onscreenMain.videoTarget.isOnScreen = true;

  // Even without saved appBundleId/ownerName, enrich from the off-screen exact catalog row.
  expect(
    resolveWorkspaceStreamTarget(
      [offscreenProfiles, onscreenMain],
      'app-window:443:51',
      'stream',
      { title: 'Profiles' },
    ),
  ).toBe(onscreenMain);

  // When only the off-screen window exists (genuinely minimized single window), keep it.
  expect(
    resolveWorkspaceStreamTarget(
      [offscreenProfiles],
      'app-window:443:51',
      'stream',
      { title: 'Profiles' },
    ),
  ).toBe(offscreenProfiles);

  // When the live on-screen sibling is already reserved by another slot, keep the off-screen exact match.
  expect(
    resolveWorkspaceStreamTarget(
      [offscreenProfiles, onscreenMain],
      'app-window:443:51',
      'stream',
      { title: 'Profiles' },
      new Set(['app-window:443:40']),
    ),
  ).toBe(offscreenProfiles);
});

it('measures the real mounted stream container element instead of falling back to full window height', () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevDocument = (globalThis as { document?: unknown }).document;
  try {
    (globalThis as { window?: unknown }).window = { innerWidth: 412, innerHeight: 915 };
    (globalThis as { document?: unknown }).document = {
      querySelectorAll: () => [],
    };
    // Without a mounted pane, portrait phone fallback estimates stage height (~67%) rather than full 915px.
    expect(measureStreamContainerViewport()).toEqual({ width: 412, height: 613 });

    const el = { clientWidth: 412, clientHeight: 560 } as unknown as HTMLElement;
    expect(measureStreamContainerViewport(el)).toEqual({ width: 412, height: 560 });

    const smallPane = { clientWidth: 180, clientHeight: 160 } as unknown as HTMLElement;
    const activePane = { clientWidth: 412, clientHeight: 580 } as unknown as HTMLElement;
    (globalThis as { document?: unknown }).document = {
      querySelectorAll: () => [smallPane, activePane],
    };
    expect(measureStreamContainerViewport()).toEqual({ width: 412, height: 580 });
  } finally {
    (globalThis as { window?: unknown }).window = prevWindow;
    (globalThis as { document?: unknown }).document = prevDocument;
  }
});

it('resolves saved desktop display references to a live Windows desktop target', () => {
  const winDesktop: RemoteWindowStreamTargetManifest = {
    streamTargetId: 'app-window:0:display:2',
    streamMode: 'interactive',
    inputRoute: 'os-event',
    focusPolicy: 'no-focus-steal',
    videoTarget: {
      kind: 'app-window',
      windowId: 'display:2',
      pid: 0,
      appBundleId: '',
      title: '全屏桌面',
      windowBoundsTopLeftPx: { x: 0, y: 0, width: 1920, height: 1080 },
    },
    inputTarget: { kind: 'app-window' },
    capture: { source: 'X11', coordinateSpace: 'x11-root-px', scale: 1, createdAt: '2026-12-23T00:00:00Z' },
  };
  expect(resolveWorkspaceStreamTarget([winDesktop], 'app-window:0:display:1', 'stream')).toBe(winDesktop);
  expect(resolveWorkspaceStreamTarget([winDesktop], 'display:1', 'stream')).toBe(winDesktop);
});

it('scales adaptive virtual display max long edge across phone, tablet, and HarmonyOS 2-in-1 desktop', () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = { devicePixelRatio: 2 };
  try {
    const phone = computeAdaptiveVirtualDisplaySize(412, 915, 'phone');
    const tablet = computeAdaptiveVirtualDisplaySize(900, 1200, 'tablet');
    const desktop = computeAdaptiveVirtualDisplaySize(1440, 900, '2in1');
    expect(Math.max(phone.width, phone.height)).toBeLessThanOrEqual(1280);
    expect(Math.max(tablet.width, tablet.height)).toBeGreaterThan(1280);
    expect(Math.max(tablet.width, tablet.height)).toBeLessThanOrEqual(1920);
    expect(Math.max(desktop.width, desktop.height)).toBeGreaterThan(1920);
    expect(Math.max(desktop.width, desktop.height)).toBeLessThanOrEqual(2560);
    expect(desktop.width).toBeGreaterThan(desktop.height);
    expect(desktop.width % 2).toBe(0);
    expect(desktop.height % 2).toBe(0);
  } finally {
    (globalThis as { window?: unknown }).window = prevWindow;
  }
});
