import { describe, expect, it } from 'vitest';
import { applyAppUpdateOtaEvent, createInitialAppUpdateOtaMemory } from './app-update-ota-fsm';
import { applyFileTransferEvent, createInitialFileTransferMemory, enabledFileTransferOperations } from './file-transfer-fsm';
import { applyRemoteWindowStreamEvent, createInitialRemoteWindowStreamMemory, enabledRemoteWindowStreamOperations } from './remote-window-stream-fsm';
import { applyViewportZoomPanEvent, createInitialViewportZoomPanMemory, enabledViewportZoomPanOperations } from './viewport-zoom-pan-fsm';
import { applyNetworkRouteEvent, createInitialNetworkRouteMemory } from '../remote-window/network-route-fsm';
import {
  canSessionSendConnectedControl,
  canSessionSyncBufferOverTransport,
  isSessionOpenRuntimeEntry,
  projectFileTransferView,
  projectNetworkRouteView,
  projectOtaButtonView,
  projectStreamLifecycleView,
  projectTransportSessionStatusView,
  projectTuiRuntimeConnectionState,
  projectViewportZoomView,
} from './ui-projection-tables';

describe('declarative UI projection tables', () => {
  it('projects OTA button label, tone, and enabled action purely by table lookup', () => {
    let mem = createInitialAppUpdateOtaMemory('0.1.0.51', 100);
    expect(projectOtaButtonView(mem)).toMatchObject({
      label: '检查更新 v0.1.0.51',
      action: 'check',
      disabled: false,
    });

    mem = applyAppUpdateOtaEvent(mem, { type: 'CHECK_START' }, { nowMs: 200 }).memory;
    expect(projectOtaButtonView(mem)).toMatchObject({ label: '检查中…', disabled: true, action: 'none' });

    mem = applyAppUpdateOtaEvent(
      mem,
      { type: 'CHECK_AVAILABLE', versionName: '0.1.0.52', versionCode: 1100000520, packageUrl: 'https://x/pkg.tar.gz' },
      { nowMs: 300 },
    ).memory;
    expect(projectOtaButtonView(mem)).toMatchObject({
      label: '⬆ 升级 0.1.0.52',
      action: 'downloadAndInstall',
      disabled: false,
      tone: 'info',
    });
  });

  it('projects route, stream, viewport, and file transfer views from FSM memory + enabledOps', () => {
    let route = createInitialNetworkRouteMemory('auto', 100);
    route = applyNetworkRouteEvent(route, { type: 'USER_START' }, { nowMs: 150 }).memory;
    route = applyNetworkRouteEvent(route, { type: 'ICE_CONNECTED', path: { kind: 'lan', label: 'LAN' } }, { nowMs: 200 }).memory;
    expect(projectNetworkRouteView(route)).toEqual({
      badgeLabel: '直连 / 局域网',
      tone: 'success',
      isFallbackRelay: false,
    });

    let stream = createInitialRemoteWindowStreamMemory(100);
    stream = applyRemoteWindowStreamEvent(stream, { type: 'START_STREAM', targetId: 'w1', streamId: 's1' }, { nowMs: 200, hasTarget: true }).memory;
    stream = applyRemoteWindowStreamEvent(stream, { type: 'STREAM_OCCUPIED' }, { nowMs: 300, hasTarget: true }).memory;
    const streamView = projectStreamLifecycleView(stream, enabledRemoteWindowStreamOperations(stream, { nowMs: 310, hasTarget: true }));
    expect(streamView.showTakeoverButton).toBe(true);
    expect(streamView.showRetryButton).toBe(false);

    const vp = applyViewportZoomPanEvent(createInitialViewportZoomPanMemory(100), { type: 'ZOOM_TO', scale: 2 }, 200).memory;
    const vpView = projectViewportZoomView(vp, enabledViewportZoomPanOperations(vp));
    expect(vpView).toMatchObject({ modeLabel: '缩放浏览', canPan: true, canResetZoom: true });

    let tx = createInitialFileTransferMemory('t1', 'download', 100);
    tx = applyFileTransferEvent(tx, { type: 'START', totalBytes: 512 }, { nowMs: 200 }).memory;
    tx = applyFileTransferEvent(tx, { type: 'PAUSE' }, { nowMs: 300 }).memory;
    const txView = projectFileTransferView(tx, enabledFileTransferOperations(tx));
    expect(txView).toMatchObject({ statusLabel: '已暂停', canResume: true, canRetry: false });
  });

  it('projects transport status and session runtime capabilities through WASM chips', () => {
    expect(projectTransportSessionStatusView('connected')).toEqual({ label: 'connected', tone: 'success' });
    expect(canSessionSyncBufferOverTransport({ state: 'connected' })).toBe(true);
    expect(isSessionOpenRuntimeEntry({ state: 'closed' })).toBe(false);
    expect(canSessionSendConnectedControl({ state: 'connecting' })).toBe(false);
    expect(projectTuiRuntimeConnectionState({ state: 'reconnecting' })).toBe('disconnected');
    expect(projectTuiRuntimeConnectionState(null)).toBe('disconnected');
  });
});