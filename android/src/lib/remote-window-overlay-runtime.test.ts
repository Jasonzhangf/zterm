import { describe, expect, it } from 'vitest';
import { applyRemoteWindowStreamEvent } from '@zterm/shared';
import type { RemoteWindowOverlayState } from './remote-window-overlay-runtime';
import {
  applyRemoteWindowCaptureStarted,
  applyRemoteWindowFirstDecodedFrame,
  applyRemoteWindowTargetCatalog,
  applyRemoteWindowTargetCatalogSnapshot,
  attachRemoteWindowStreamReceiver,
  attachSameAppCompositeWindows,
  canResizeRemoteWindowTarget,
  beginRemoteWindowStreamHandoff,
  beginRemoteWindowStreamSetup,
  beginRemoteWindowTargetEnumeration,
  closeRemoteWindowOverlay,
  settleRemoteWindowOverlayStop,
  commitRemoteWindowStreamHandoff,
  enterRemoteWindowFullscreen,
  failRemoteWindowStream,
  failRemoteWindowTargetCatalog,
  initialRemoteWindowOverlayState,
  resolveFreshRemoteWindowTarget,
  selectRemoteWindowTarget,
  shrinkRemoteWindowOverlay,
  upsertRemoteWindowCatalogTarget,
} from './remote-window-overlay-runtime';
import type { RemoteWindowStreamTargetManifest } from './types';

function makeTarget(id: string, kind: 'app-window' | 'iterm2-pane'): RemoteWindowStreamTargetManifest {
  return {
    streamTargetId: id,
    videoTarget: {
      kind,
      appBundleId: kind === 'iterm2-pane' ? 'com.googlecode.iterm2' : 'com.apple.TextEdit',
      pid: 123,
      windowId: 'window-1',
      title: kind === 'iterm2-pane' ? 'iTerm2 pane' : 'TextEdit',
      windowBoundsTopLeftPx: { x: 10, y: 20, width: 800, height: 600 },
      cropRectTopLeftPx: { x: 10, y: 40, width: 800, height: 560 },
      contentTopInsetPx: kind === 'iterm2-pane' ? 20 : undefined,
    },
    inputTarget: kind === 'iterm2-pane'
      ? { kind: 'tmux-pane', itermSessionId: 'iterm-1', tty: '/dev/ttys001', tmuxSession: 'zterm', tmuxWindowId: '@1', tmuxPaneId: '%2' }
      : { kind: 'app-window' },
    streamMode: 'interactive',
    focusPolicy: 'bring-to-focus',
    inputRoute: kind === 'iterm2-pane' ? 'tmux-input' : 'os-event',
    capture: {
      source: 'ScreenCaptureKit',
      coordinateSpace: 'macos-top-left-px',
      scale: 1,
      createdAt: '2026-07-19T00:00:00.000Z',
    },
  };
}

describe('remote window overlay runtime', () => {
  it('correlates stop settlement across picker reopen and ignores a stale stream outcome', () => {
    const target = makeTarget('app-stop', 'app-window');
    const picker = applyRemoteWindowTargetCatalog(beginRemoteWindowTargetEnumeration(initialRemoteWindowOverlayState).state, 1, { requestId: 'catalog', targets: [target] });
    const starting = beginRemoteWindowStreamSetup(selectRemoteWindowTarget(picker, target.streamTargetId), 'old');
    const closed = closeRemoteWindowOverlay(starting, true);
    expect(closed).toMatchObject({ phase: 'closed', streamFsm: { state: 'CLEANUP_PENDING', streamId: 'old' } });
    const enumeration = beginRemoteWindowTargetEnumeration(closed);
    const reopened = selectRemoteWindowTarget(applyRemoteWindowTargetCatalog(enumeration.state, enumeration.requestEpoch, { requestId: 'reopen', targets: [target] }), target.streamTargetId);
    expect(beginRemoteWindowStreamSetup(reopened, 'new')).toBe(reopened);
    const settled = settleRemoteWindowOverlayStop(reopened, closed.streamFsm!, true);
    const next = beginRemoteWindowStreamSetup(settled, 'new');
    expect(next).toMatchObject({ streamId: 'new', streamFsm: { state: 'CONNECTING', streamId: 'new' } });
    expect(settleRemoteWindowOverlayStop(next, closed.streamFsm!, false)).toBe(next);
    const nextClosed = closeRemoteWindowOverlay(next, true);
    expect(settleRemoteWindowOverlayStop(nextClosed, closed.streamFsm!, true)).toBe(nextClosed);
    expect(settleRemoteWindowOverlayStop(nextClosed, nextClosed.streamFsm!, false)).toMatchObject({ streamFsm: { state: 'IDLE', streamId: null } });
  });

  it('preserves the old projection when shared admission rejects cleanup reentry', () => {
    const target = makeTarget('app-1', 'app-window');
    const picker = applyRemoteWindowTargetCatalog(beginRemoteWindowTargetEnumeration(initialRemoteWindowOverlayState).state, 1, { requestId: 'catalog', targets: [target] });
    const starting = beginRemoteWindowStreamSetup(selectRemoteWindowTarget(picker, target.streamTargetId), 'old');
    const cleanup = { ...starting, streamFsm: applyRemoteWindowStreamEvent(starting.streamFsm!, { type: 'STOP_REQUESTED', awaitCleanup: true }, { nowMs: 0, hasTarget: true }).memory };
    expect(beginRemoteWindowStreamSetup(cleanup, 'new')).toBe(cleanup);
    expect(beginRemoteWindowStreamHandoff(cleanup, { epoch: 1, previousStreamId: 'old', pendingStreamId: 'new', targetId: target.streamTargetId, status: 'starting' })).toBe(cleanup);
    const confirmed = { ...cleanup, streamFsm: applyRemoteWindowStreamEvent(cleanup.streamFsm!, { type: 'CLEANUP_CONFIRMED' }, { nowMs: 0, hasTarget: true }).memory };
    expect(beginRemoteWindowStreamSetup(confirmed, 'new')).toMatchObject({ streamId: 'new', streamStatus: 'starting', streamFsm: { state: 'CONNECTING', streamId: 'new' } });
  });

  it('keeps occupied ordinary starts rejected without inferring takeover', () => {
    const target = makeTarget('app-1', 'app-window');
    const picker = applyRemoteWindowTargetCatalog(beginRemoteWindowTargetEnumeration(initialRemoteWindowOverlayState).state, 1, { requestId: 'catalog', targets: [target] });
    const starting = beginRemoteWindowStreamSetup(selectRemoteWindowTarget(picker, target.streamTargetId), 'old');
    const occupied = { ...starting, streamFsm: applyRemoteWindowStreamEvent(starting.streamFsm!, { type: 'STREAM_OCCUPIED', message: 'busy' }, { nowMs: 0, hasTarget: true }).memory };
    expect(beginRemoteWindowStreamSetup(occupied, 'new')).toBe(occupied);
    expect(beginRemoteWindowStreamSetup(occupied, 'new', true)).toMatchObject({ streamId: 'new', streamStatus: 'starting', streamFsm: { state: 'CONNECTING', occupiedByOther: false } });
  });
  it('does not resize iTerm2 targets because their window geometry controls shell size', () => {
    const itermWindow = {
      ...makeTarget('iterm-window', 'app-window'),
      videoTarget: {
        ...makeTarget('iterm-window', 'app-window').videoTarget,
        appBundleId: 'com.googlecode.iterm2',
      },
    };
    expect(canResizeRemoteWindowTarget(itermWindow)).toBe(false);
    expect(canResizeRemoteWindowTarget(makeTarget('textedit', 'app-window'))).toBe(true);
    expect(canResizeRemoteWindowTarget(makeTarget('iterm-pane', 'iterm2-pane'))).toBe(false);
  });

  it('resolves a recreated app window only when its refreshed app identity is unique', () => {
    const staleTarget = {
      ...makeTarget('app-window:20594:3834', 'app-window'),
      videoTarget: {
        ...makeTarget('app-window:20594:3834', 'app-window').videoTarget,
        appBundleId: 'com.agentbrowser.app',
        pid: 20594,
        windowId: '3834',
      },
    };
    const freshTarget = {
      ...staleTarget,
      streamTargetId: 'app-window:20594:4001',
      videoTarget: { ...staleTarget.videoTarget, windowId: '4001' },
    };
    const secondFreshTarget = {
      ...freshTarget,
      streamTargetId: 'app-window:20594:4002',
      videoTarget: { ...freshTarget.videoTarget, windowId: '4002' },
    };

    expect(resolveFreshRemoteWindowTarget(staleTarget, [freshTarget])).toBe(freshTarget);
    expect(resolveFreshRemoteWindowTarget(staleTarget, [])).toBeNull();
    expect(resolveFreshRemoteWindowTarget(staleTarget, [freshTarget, secondFreshTarget])).toBeNull();
  });
  it('opens picker state from a daemon catalog without starting fake video', () => {
    const started = beginRemoteWindowTargetEnumeration(initialRemoteWindowOverlayState);
    const target = makeTarget('app-1', 'app-window');
    const next = applyRemoteWindowTargetCatalog(started.state, started.requestEpoch, {
      requestId: 'rw-1',
      targets: [target],
      errors: [{ requestId: 'rw-1', code: 'iterm2_api_unavailable', message: 'iTerm2 unavailable' }],
    });

    expect(next).toMatchObject({
      phase: 'pickerOpen',
      targets: [target],
      errors: [{ code: 'iterm2_api_unavailable' }],
    });

    const locked = selectRemoteWindowTarget(next, 'app-1');
    expect(locked).toMatchObject({
      phase: 'targetLocked',
      mode: 'floating',
      streamStarted: false,
      target,
    });

    const browser = selectRemoteWindowTarget(next, 'app-1', 'fullscreen');
    expect(browser).toMatchObject({ phase: 'targetLocked', mode: 'fullscreen', target });
  });

  it('drops stale catalog responses by request epoch', () => {
    const first = beginRemoteWindowTargetEnumeration(initialRemoteWindowOverlayState);
    const second = beginRemoteWindowTargetEnumeration(first.state);
    const next = applyRemoteWindowTargetCatalog(second.state, first.requestEpoch, {
      requestId: 'rw-stale',
      targets: [makeTarget('stale', 'app-window')],
    });

    expect(next).toBe(second.state);
  });

  it('keeps fullscreen shrink separate from close teardown', () => {
    const started = beginRemoteWindowTargetEnumeration(initialRemoteWindowOverlayState);
    const picker = applyRemoteWindowTargetCatalog(started.state, started.requestEpoch, {
      requestId: 'rw-1',
      targets: [makeTarget('pane-1', 'iterm2-pane')],
    });
    const locked = selectRemoteWindowTarget(picker, 'pane-1');
    const fullscreen = enterRemoteWindowFullscreen(locked);
    const floating = shrinkRemoteWindowOverlay(fullscreen);
    const closed = closeRemoteWindowOverlay(fullscreen);

    expect(fullscreen).toMatchObject({ phase: 'targetLocked', mode: 'fullscreen' });
    expect(floating).toMatchObject({ phase: 'targetLocked', mode: 'floating' });
    expect(closed).toMatchObject({ phase: 'closed' });
    expect(closed.requestEpoch).toBe(fullscreen.requestEpoch + 1);
  });

  it('starts and attaches a real stream without changing target projection', () => {
    const started = beginRemoteWindowTargetEnumeration(initialRemoteWindowOverlayState);
    const target = makeTarget('pane-1', 'iterm2-pane');
    const picker = applyRemoteWindowTargetCatalog(started.state, started.requestEpoch, {
      requestId: 'rw-1',
      targets: [target],
    });
    const locked = selectRemoteWindowTarget(picker, 'pane-1');
    const streamStarting = beginRemoteWindowStreamSetup(locked, 'stream-1');
    const fullscreen = enterRemoteWindowFullscreen(streamStarting);
    const attached = attachRemoteWindowStreamReceiver(fullscreen, 'stream-1');
    const floating = shrinkRemoteWindowOverlay(attached);

    expect(streamStarting).toMatchObject({
      phase: 'targetLocked',
      streamId: 'stream-1',
      streamStarted: false,
      streamStatus: 'starting',
      target,
    });
    expect(attached).toMatchObject({
      phase: 'targetLocked',
      mode: 'fullscreen',
      streamId: 'stream-1',
      streamStarted: true,
      streamStatus: 'awaiting-first-data',
      target,
    });
    expect(floating).toMatchObject({
      phase: 'targetLocked',
      mode: 'floating',
      streamId: 'stream-1',
      streamStarted: true,
    });
  });

  it('locks an iTerm2 app window without auto-attaching same-process utility siblings', () => {
    const started = beginRemoteWindowTargetEnumeration(initialRemoteWindowOverlayState);
    const primary = {
      ...makeTarget('app-primary', 'app-window'),
      videoTarget: {
        ...makeTarget('app-primary', 'app-window').videoTarget,
        appBundleId: 'com.googlecode.iterm2',
        ownerName: 'iTerm2',
        title: 'Default (tmux)',
      },
    };
    const sibling = {
      ...makeTarget('app-sibling', 'app-window'),
      videoTarget: {
        ...makeTarget('app-sibling', 'app-window').videoTarget,
        appBundleId: 'com.googlecode.iterm2',
        ownerName: 'iTerm2',
        title: 'Profiles',
        windowId: 'window-2',
      },
    };
    const picker = applyRemoteWindowTargetCatalog(started.state, started.requestEpoch, {
      requestId: 'rw-siblings',
      targets: [primary, sibling],
    });

    const locked = selectRemoteWindowTarget(picker, primary.streamTargetId);

    expect(locked).toMatchObject({ phase: 'targetLocked', target: primary });
    expect(locked.phase === 'targetLocked' ? locked.target.compositeWindows : undefined).toBeUndefined();
  });

  it('allows a handoff canvas stream to commit when focus startup fails', () => {
    const started = beginRemoteWindowTargetEnumeration(initialRemoteWindowOverlayState);
    const currentTarget = makeTarget('app-1', 'app-window');
    const nextTarget = makeTarget('app-2', 'app-window');
    const picker = applyRemoteWindowTargetCatalog(started.state, started.requestEpoch, {
      requestId: 'rw-1',
      targets: [currentTarget, nextTarget],
    });
    const locked = attachRemoteWindowStreamReceiver(
      beginRemoteWindowStreamSetup(selectRemoteWindowTarget(picker, 'app-1'), 'current-focus'),
      'current-focus',
    );
    const handoff = {
      epoch: 1,
      previousStreamId: 'current-focus',
      pendingStreamId: 'next-focus',
      acceptedStreamIds: ['next-canvas', 'next-focus'],
      targetId: 'app-2',
      status: 'starting' as const,
    };

    const pending = beginRemoteWindowStreamHandoff(locked, handoff);
    const committed = commitRemoteWindowStreamHandoff(pending, handoff, 'next-canvas');

    expect(committed).toMatchObject({
      phase: 'targetLocked',
      target: nextTarget,
      streamId: 'next-canvas',
      streamStarted: true,
      streamStatus: 'awaiting-first-data',
      streamHandoff: null,
    });
  });

  it('updates the locked target from an active catalog snapshot without restarting the stream', () => {
    const started = beginRemoteWindowTargetEnumeration(initialRemoteWindowOverlayState);
    const target = makeTarget('app-1', 'app-window');
    const picker = applyRemoteWindowTargetCatalog(started.state, started.requestEpoch, {
      requestId: 'rw-1',
      targets: [target],
    });
    const locked = attachRemoteWindowStreamReceiver(
      beginRemoteWindowStreamSetup(selectRemoteWindowTarget(picker, 'app-1'), 'stream-1'),
      'stream-1',
    );
    const resized = {
      ...target,
      videoTarget: {
        ...target.videoTarget,
        windowBoundsTopLeftPx: { x: 10, y: 20, width: 800, height: 1200 },
        cropRectTopLeftPx: { x: 10, y: 20, width: 800, height: 1200 },
      },
    };

    const synced = applyRemoteWindowTargetCatalogSnapshot(locked, {
      requestId: 'rw-sync',
      targets: [resized, makeTarget('app-2', 'app-window')],
    });

    expect(synced).toMatchObject({
      phase: 'targetLocked',
      streamId: 'stream-1',
      streamStarted: true,
      streamStatus: 'awaiting-first-data',
      target: resized,
    });
    expect(synced.phase === 'targetLocked' ? synced.targets.map((item) => item.streamTargetId) : []).toEqual(['app-1', 'app-2']);
  });

  it('keeps the active stream target when an active catalog snapshot no longer contains it', () => {
    const started = beginRemoteWindowTargetEnumeration(initialRemoteWindowOverlayState);
    const target = makeTarget('app-1', 'app-window');
    const picker = applyRemoteWindowTargetCatalog(started.state, started.requestEpoch, {
      requestId: 'rw-1',
      targets: [target],
    });
    const locked = attachRemoteWindowStreamReceiver(
      beginRemoteWindowStreamSetup(selectRemoteWindowTarget(picker, 'app-1'), 'stream-1'),
      'stream-1',
    );

    const synced = applyRemoteWindowTargetCatalogSnapshot(locked, {
      requestId: 'rw-sync',
      targets: [makeTarget('app-2', 'app-window')],
    });

    expect(synced).toMatchObject({
      phase: 'targetLocked',
      streamId: 'stream-1',
      streamStarted: true,
      target,
    });
    expect(synced.phase === 'targetLocked' ? synced.targets.map((item) => item.streamTargetId) : []).toEqual(['app-2']);
  });

  it('surfaces stream setup errors explicitly without falling back to screenshot or terminal buffer preview', () => {
    const started = beginRemoteWindowTargetEnumeration(initialRemoteWindowOverlayState);
    const picker = applyRemoteWindowTargetCatalog(started.state, started.requestEpoch, {
      requestId: 'rw-1',
      targets: [makeTarget('pane-1', 'iterm2-pane')],
    });
    const locked = beginRemoteWindowStreamSetup(selectRemoteWindowTarget(picker, 'pane-1'), 'stream-1');
    const error = Object.assign(new Error('ScreenCaptureKit capture start failure'), {
      failureStage: 'focus-capture-start' as const,
    });
    const failed = failRemoteWindowStream(locked, 'stream-1', error);

    expect(failed).toMatchObject({
      phase: 'targetLocked',
      streamId: 'stream-1',
      streamStarted: false,
      streamStatus: 'error',
      streamErrorMessage: 'ScreenCaptureKit capture start failure',
      streamFailureStage: 'focus-capture-start',
    });
  });

  it('upserts resize ACK targets into catalog snapshots when the previous catalog missed the target', () => {
    const target = makeTarget('app-resized', 'app-window');
    const payload = upsertRemoteWindowCatalogTarget({
      requestId: 'rw-cached',
      targets: [makeTarget('app-other', 'app-window')],
    }, target);

    expect(payload.targets.map((item) => item.streamTargetId)).toEqual(['app-resized', 'app-other']);
    expect(payload.targets[0]).toBe(target);
  });

  it('ignores late stream events for closed or different stream ids', () => {
    const started = beginRemoteWindowTargetEnumeration(initialRemoteWindowOverlayState);
    const picker = applyRemoteWindowTargetCatalog(started.state, started.requestEpoch, {
      requestId: 'rw-1',
      targets: [makeTarget('pane-1', 'iterm2-pane')],
    });
    const locked = beginRemoteWindowStreamSetup(selectRemoteWindowTarget(picker, 'pane-1'), 'stream-1');
    const wrongStream = attachRemoteWindowStreamReceiver(locked, 'stream-other');
    const closed = closeRemoteWindowOverlay(locked);
    const lateAttached = attachRemoteWindowStreamReceiver(closed, 'stream-1');

    expect(wrongStream).toBe(locked);
    expect(lateAttached).toBe(closed);
  });

  it('surfaces catalog failure explicitly instead of treating it as an empty success', () => {
    const started = beginRemoteWindowTargetEnumeration(initialRemoteWindowOverlayState);
    const failed = failRemoteWindowTargetCatalog(started.state, started.requestEpoch, new Error('permission missing'));

    expect(failed).toMatchObject({
      phase: 'pickerOpen',
      targets: [],
      errorMessage: 'permission missing',
    });
  });
});

describe('remote window composite layout', () => {
  function makeTarget(overrides: Record<string, unknown> = {}) {
    return {
      streamTargetId: 'app-window:1:100',
      videoTarget: {
        kind: 'app-window',
        appBundleId: 'com.tencent.xinWeChat',
        pid: 100,
        windowId: '100',
        title: 'WeChat',
        windowBoundsTopLeftPx: { x: 10, y: 20, width: 800, height: 600 },
        cropRectTopLeftPx: { x: 10, y: 20, width: 800, height: 600 },
      },
      inputTarget: { kind: 'app-window' },
      capture: {
        source: 'ScreenCaptureKit',
        coordinateSpace: 'macos-top-left-px',
        scale: 1,
        createdAt: '2026-08-08T00:00:00.000Z',
      },
      ...overrides,
    } as RemoteWindowStreamTargetManifest;
  }

  it('does not attach windows from other apps even with shared/missing bundle id', () => {
    const wechat = makeTarget({
      streamTargetId: 'app-window:1:100',
      videoTarget: {
        kind: 'app-window',
        appBundleId: 'com.tencent.xinWeChat',
        ownerName: '微信',
        pid: 100,
        windowId: '100',
        title: 'WeChat',
        windowBoundsTopLeftPx: { x: 10, y: 20, width: 800, height: 600 },
        cropRectTopLeftPx: { x: 10, y: 20, width: 800, height: 600 },
      },
      inputTarget: { kind: 'app-window' },
      capture: {
        source: 'ScreenCaptureKit',
        coordinateSpace: 'macos-top-left-px',
        scale: 1,
        createdAt: '2026-08-08T00:00:00.000Z',
      },
    });
    // 小红书独立 app：即使 catalog 误报相同 bundle id，ownerName 不同也不得聚合
    const xiaohongshu = makeTarget({
      streamTargetId: 'app-window:2:200',
      videoTarget: {
        kind: 'app-window',
        appBundleId: 'com.tencent.xinWeChat',
        ownerName: '小红书',
        pid: 200,
        windowId: '200',
        title: '小红书',
        windowBoundsTopLeftPx: { x: 900, y: 20, width: 400, height: 500 },
        cropRectTopLeftPx: { x: 900, y: 20, width: 400, height: 500 },
      },
      inputTarget: { kind: 'app-window' },
      capture: {
        source: 'ScreenCaptureKit',
        coordinateSpace: 'macos-top-left-px',
        scale: 1,
        createdAt: '2026-08-08T00:00:00.000Z',
      },
    });
    const attached = attachSameAppCompositeWindows(wechat, [wechat, xiaohongshu]);
    expect(attached.compositeWindows ?? []).toHaveLength(0);
  });

  it('attaches same app windows when bundle id and ownerName both match', () => {
    const wechatMain = makeTarget({
      streamTargetId: 'app-window:1:100',
      videoTarget: {
        kind: 'app-window',
        appBundleId: 'com.tencent.xinWeChat',
        ownerName: '微信',
        pid: 100,
        windowId: '100',
        title: 'WeChat',
        windowBoundsTopLeftPx: { x: 10, y: 20, width: 800, height: 600 },
        cropRectTopLeftPx: { x: 10, y: 20, width: 800, height: 600 },
      },
      inputTarget: { kind: 'app-window' },
      capture: {
        source: 'ScreenCaptureKit',
        coordinateSpace: 'macos-top-left-px',
        scale: 1,
        createdAt: '2026-08-08T00:00:00.000Z',
      },
    });
    const wechatPreview = makeTarget({
      streamTargetId: 'app-window:1:200',
      videoTarget: {
        kind: 'app-window',
        appBundleId: 'com.tencent.xinWeChat',
        ownerName: '微信',
        pid: 100,
        windowId: '200',
        title: 'Preview',
        windowBoundsTopLeftPx: { x: 900, y: 20, width: 400, height: 500 },
        cropRectTopLeftPx: { x: 900, y: 20, width: 400, height: 500 },
      },
      inputTarget: { kind: 'app-window' },
      capture: {
        source: 'ScreenCaptureKit',
        coordinateSpace: 'macos-top-left-px',
        scale: 1,
        createdAt: '2026-08-08T00:00:00.000Z',
      },
    });
    const attached = attachSameAppCompositeWindows(wechatMain, [wechatMain, wechatPreview]);
    expect(attached.compositeWindows ?? []).toHaveLength(1);
    expect(attached.compositeWindows![0]).toMatchObject({ windowId: '200', ownerName: '微信' });
  });

  it('does not synthesize the primary window as its own composite child', () => {
    const target = makeTarget();
    const attached = attachSameAppCompositeWindows(target, [target]);
    expect(attached.compositeWindows).toBeUndefined();
  });

  it('excludes sibling windows outside the active transmission page (secondary monitor, different pid, or tiny chrome)', () => {
    const displayBounds = { x: 0, y: 0, width: 1920, height: 1080 };
    const main = makeTarget({
      streamTargetId: 'app-window:100:1',
      capture: {
        source: 'ScreenCaptureKit',
        coordinateSpace: 'macos-top-left-px',
        scale: 1,
        createdAt: '2026-08-08T00:00:00.000Z',
        displayBoundsTopLeftPx: displayBounds,
      },
    });
    const samePagePopup = makeTarget({
      streamTargetId: 'app-window:100:2',
      videoTarget: {
        kind: 'app-window',
        appBundleId: 'com.tencent.xinWeChat',
        pid: 100,
        windowId: '2',
        title: 'Popup On Same Display',
        windowBoundsTopLeftPx: { x: 820, y: 40, width: 420, height: 360 },
        cropRectTopLeftPx: { x: 820, y: 40, width: 420, height: 360 },
      },
    });
    const otherMonitorWin = makeTarget({
      streamTargetId: 'app-window:100:3',
      videoTarget: {
        kind: 'app-window',
        appBundleId: 'com.tencent.xinWeChat',
        pid: 100,
        windowId: '3',
        title: 'Other Monitor Window',
        windowBoundsTopLeftPx: { x: 2150, y: 40, width: 800, height: 600 },
        cropRectTopLeftPx: { x: 2150, y: 40, width: 800, height: 600 },
      },
    });
    const otherPidWin = makeTarget({
      streamTargetId: 'app-window:999:4',
      videoTarget: {
        kind: 'app-window',
        appBundleId: 'com.tencent.xinWeChat',
        pid: 999,
        windowId: '4',
        title: 'Different Process Window',
        windowBoundsTopLeftPx: { x: 200, y: 40, width: 600, height: 500 },
        cropRectTopLeftPx: { x: 200, y: 40, width: 600, height: 500 },
      },
    });
    const attached = attachSameAppCompositeWindows(main, [main, samePagePopup, otherMonitorWin, otherPidWin]);
    expect(attached.compositeWindows?.map((w) => w.windowId)).toEqual(['2']);
  });
});

describe('remote window session stage contract', () => {
  function lockedState() {
    const started = beginRemoteWindowTargetEnumeration(initialRemoteWindowOverlayState);
    const catalog = applyRemoteWindowTargetCatalog(started.state, started.requestEpoch, {
      requestId: 'rw-stage',
      targets: [makeTarget('app-stage', 'app-window')],
    });
    return selectRemoteWindowTarget(catalog, 'app-stage');
  }

  function stageOf(state: RemoteWindowOverlayState) {
    return state.phase === 'targetLocked' ? state.streamStatus : null;
  }

  it('runs awaiting-first-data then awaiting-first-frame before streaming', () => {
    const setup = beginRemoteWindowStreamSetup(lockedState(), 'stream-1');
    expect(stageOf(setup)).toBe('starting');
    const attached = attachRemoteWindowStreamReceiver(setup, 'stream-1');
    expect(stageOf(attached)).toBe('awaiting-first-data');
    const captured = applyRemoteWindowCaptureStarted(attached, 'stream-1');
    expect(stageOf(captured)).toBe('awaiting-first-frame');
    const streaming = applyRemoteWindowFirstDecodedFrame(captured, 'stream-1');
    expect(stageOf(streaming)).toBe('streaming');
  });

  it('accepts capture-started before the receiver attaches without skipping a stage', () => {
    const setup = beginRemoteWindowStreamSetup(lockedState(), 'stream-1');
    const captured = applyRemoteWindowCaptureStarted(setup, 'stream-1');
    expect(stageOf(captured)).toBe('awaiting-first-frame');
    const attached = attachRemoteWindowStreamReceiver(captured, 'stream-1');
    expect(stageOf(attached)).toBe('awaiting-first-frame');
    expect(stageOf(applyRemoteWindowFirstDecodedFrame(attached, 'stream-1'))).toBe('streaming');
  });

  it('keeps the confirmed capture stage when the start response re-begins the same stream', () => {
    // Controller order: begin at request time, daemon capture-started arrives
    // before the start promise resolves, then the resolved response re-begins
    // the same stream before attaching the receiver. The second begin must not
    // reset awaiting-first-frame, otherwise the single first-decoded-frame
    // event is ignored and the user stays on "waiting for data".
    const requested = beginRemoteWindowStreamSetup(lockedState(), 'stream-1');
    const captured = applyRemoteWindowCaptureStarted(requested, 'stream-1');
    expect(stageOf(captured)).toBe('awaiting-first-frame');
    const resolved = beginRemoteWindowStreamSetup(captured, 'stream-1');
    expect(stageOf(resolved)).toBe('awaiting-first-frame');
    const attached = attachRemoteWindowStreamReceiver(resolved, 'stream-1');
    expect(stageOf(attached)).toBe('awaiting-first-frame');
    expect(stageOf(applyRemoteWindowFirstDecodedFrame(attached, 'stream-1'))).toBe('streaming');
  });

  it('restarts setup after an error even when the stream id repeats', () => {
    const failed = beginRemoteWindowStreamSetup(lockedState(), 'stream-1');
    const errored = failRemoteWindowStream(failed, 'stream-1', new Error('start failed'));
    const retried = beginRemoteWindowStreamSetup(errored, 'stream-1');
    expect(stageOf(retried)).toBe('starting');
    expect(retried.phase === 'targetLocked' ? retried.streamErrorMessage : null).toBeNull();
  });

  it('ignores stage events that belong to another stream', () => {
    const attached = attachRemoteWindowStreamReceiver(
      beginRemoteWindowStreamSetup(lockedState(), 'stream-1'),
      'stream-1',
    );
    expect(applyRemoteWindowCaptureStarted(attached, 'stream-2')).toBe(attached);
    expect(applyRemoteWindowFirstDecodedFrame(attached, 'stream-2')).toBe(attached);
  });
});
