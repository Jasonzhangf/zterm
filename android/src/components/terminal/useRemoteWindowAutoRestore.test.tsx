// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { readRemoteStreamHistory } from '@zterm/shared';
import { readLastStreamSession } from '../../pages/connections-page-helpers';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRemoteWindowAutoRestore, writeLastActiveRemoteStream } from './useRemoteWindowBackNavigation';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';

const app = (id: string, bundle: string): RemoteWindowStreamTargetManifest => ({
  streamTargetId: id,
  videoTarget: { kind: 'app-window', appBundleId: bundle, pid: 12, windowId: id, title: bundle,
    windowBoundsTopLeftPx: { x: 0, y: 0, width: 800, height: 600 } },
  inputTarget: { kind: 'app-window' }, streamMode: 'interactive', focusPolicy: 'bring-to-focus', inputRoute: 'os-event',
  capture: { source: 'ScreenCaptureKit', coordinateSpace: 'macos-top-left-px', scale: 1, createdAt: '2026-12-12' },
});
const antigravity = app('ag', 'com.google.antigravity');
const editor = app('editor', 'com.apple.TextEdit');
const picker = (targets = [antigravity, editor]): RemoteWindowOverlayState => ({
  phase: 'pickerOpen', requestEpoch: 1, targets, errors: [],
});
const playing = (target: RemoteWindowStreamTargetManifest, status = 'streaming') => ({
  phase: 'targetLocked', target, targets: [antigravity, editor], requestEpoch: 1,
  streamId: 'stream', streamStarted: true, streamStatus: status,
}) as RemoteWindowOverlayState;

function mount(hostId: string, state: RemoteWindowOverlayState, sessionId = 'session-new', explicitSelection = false) {
  const onAutoRestore = vi.fn();
  const onRestoreTarget = vi.fn();
  const hook = renderHook(({ state, sessionId, explicitSelection }) => useRemoteWindowAutoRestore({
    activeSessionId: sessionId, hostId, state, phase: state.phase,
    embedded: false, explicitSelection, onAutoRestore, onRestoreTarget,
  }), { initialProps: { state, sessionId, explicitSelection } });
  return { ...hook, onAutoRestore, onRestoreTarget };
}

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe('public Android restoration lifecycle', () => {
  it('restores the confirmed window among siblings and never trusts a reused ID from another App', () => {
    mount('host-air', playing(editor)).unmount();
    const sibling = app('sibling', 'com.apple.TextEdit');
    const next = mount('host-air', { phase: 'closed', requestEpoch: 0 });
    act(() => next.rerender({ state: picker([sibling, editor]), sessionId: 'session-new', explicitSelection: false }));
    expect(next.onRestoreTarget.mock.calls).toEqual([[editor]]);
    next.unmount();
    const reopened = mount('host-air', { phase: 'closed', requestEpoch: 0 });
    act(() => reopened.rerender({ state: picker([app('editor', 'other.App'), sibling]), sessionId: 'session-new', explicitSelection: false }));
    expect(reopened.onRestoreTarget.mock.calls).toEqual([[sibling]]);
  });
  it('restores the successful App after remount, new session, window IDs and reversed catalog', () => {
    const first = mount('host-air', playing(editor), 'old-session');
    first.unmount();
    expect(readRemoteStreamHistory()[0]).toMatchObject({ hostKey: 'host-air', targetId: 'editor' });
    expect(readLastStreamSession()).toMatchObject({ machineKey: 'host-air', appBundleId: 'com.apple.TextEdit' });
    const next = mount('host-air', { phase: 'closed', requestEpoch: 0 });
    expect(next.onAutoRestore).toHaveBeenCalledTimes(1);
    const restarted = app('editor-after-restart', 'com.apple.TextEdit');
    act(() => next.rerender({ state: picker([restarted, antigravity]), sessionId: 'session-new', explicitSelection: false }));
    expect(next.onRestoreTarget.mock.calls).toEqual([[restarted]]);
    act(() => next.rerender({ state: picker([antigravity, restarted]), sessionId: 'session-new', explicitSelection: false }));
    expect(next.onRestoreTarget).toHaveBeenCalledTimes(1);
  });

  it('keeps hosts independent when the remembered App disappeared', () => {
    mount('host-air', playing(editor)).unmount();
    mount('host-studio', playing(antigravity)).unmount();
    const air = mount('host-air', { phase: 'closed', requestEpoch: 0 });
    act(() => air.rerender({ state: picker([app('other', 'com.example.Other'), antigravity]), sessionId: 'session-new', explicitSelection: false }));
    expect(air.onRestoreTarget).not.toHaveBeenCalled();
    const studio = mount('host-studio', { phase: 'closed', requestEpoch: 0 });
    act(() => studio.rerender({ state: picker([editor, antigravity]), sessionId: 'session-new', explicitSelection: false }));
    expect(studio.onRestoreTarget.mock.calls).toEqual([[antigravity]]);
    const unknown = mount('unseen-host', { phase: 'closed', requestEpoch: 0 });
    expect(unknown.onAutoRestore).not.toHaveBeenCalled();
  });

  it('does not remember receiver attachment, failed starts, or pending handoff over the last success', () => {
    mount('host-air', playing(editor)).unmount();
    mount('host-air', playing(antigravity, 'awaiting-first-frame')).unmount();
    mount('host-air', playing(antigravity, 'error')).unmount();
    mount('host-air', { ...playing(antigravity), streamHandoff: { pendingStreamId: 'pending' } } as RemoteWindowOverlayState).unmount();
    const next = mount('host-air', { phase: 'closed', requestEpoch: 0 });
    act(() => next.rerender({ state: picker(), sessionId: 'session-new', explicitSelection: false }));
    expect(next.onRestoreTarget.mock.calls).toEqual([[editor]]);
  });

  it('lets explicit selection win over a pending restored catalog', () => {
    mount('host-air', playing(editor)).unmount();
    const next = mount('host-air', { phase: 'closed', requestEpoch: 0 });
    act(() => next.rerender({ state: picker(), sessionId: 'session-new', explicitSelection: true }));
    expect(next.onRestoreTarget).not.toHaveBeenCalled();
    act(() => next.rerender({ state: picker(), sessionId: 'session-new', explicitSelection: false }));
    expect(next.onRestoreTarget).not.toHaveBeenCalled();
  });

  it('keeps the picker when both remembered App and Antigravity are absent', () => {
    mount('host-air', playing(editor)).unmount();
    const next = mount('host-air', { phase: 'closed', requestEpoch: 0 });
    act(() => next.rerender({ state: picker([app('other', 'com.example.Other')]), sessionId: 'session-new', explicitSelection: false }));
    expect(next.onRestoreTarget).not.toHaveBeenCalled();
  });

  it('honors explicit close and shows the picker for a legacy session with no App identity', () => {
    mount('host-air', playing(editor), 'same-session').unmount();
    writeLastActiveRemoteStream('same-session', false, 'host-air');
    const closed = mount('host-air', { phase: 'closed', requestEpoch: 0 }, 'same-session');
    expect(closed.onAutoRestore).not.toHaveBeenCalled();
    closed.unmount();
    writeLastActiveRemoteStream('legacy-session', true);
    const legacy = mount('host-legacy', { phase: 'closed', requestEpoch: 0 }, 'legacy-session');
    expect(legacy.onAutoRestore).toHaveBeenCalledTimes(1);
    act(() => legacy.rerender({ state: picker([editor, antigravity]), sessionId: 'legacy-session', explicitSelection: false }));
    expect(legacy.onRestoreTarget).not.toHaveBeenCalled();
  });
});
