import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { BridgeServerMessage, RemoteWindowActiveEncoderGroup, RemoteWindowStreamTargetManifest } from '@zterm/shared';
import { MacRemoteWindowClient } from './MacRemoteWindowClient';
import {
  MacRemoteWindowStage,
  MAC_REMOTE_WINDOW_STAGE_STORAGE_TABLE,
  classifyMacStageActiveElement,
  decideMacStageFocusClaim,
  resolveTargetActiveGroupStatus,
  type MacPanelTargetMenuState,
} from './MacRemoteWindowStage';

const target = {
  streamTargetId: 'window',
  inputTarget: { kind: 'macos-window', targetId: 'window' },
  inputRoute: 'os-event',
  focusPolicy: 'bring-to-focus',
  videoTarget: { kind: 'app-window', title: 'Fixture', pid: 42, windowId: '7',
    windowBoundsTopLeftPx: { x: 0, y: 0, width: 200, height: 100 } },
} as RemoteWindowStreamTargetManifest;

function harness() {
  const listeners = new Set<(message: BridgeServerMessage) => void>();
  const send = vi.fn((_message: unknown) => true);
  return {
    transport: { onServerMessage: (listener: (message: BridgeServerMessage) => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    }, sendRawJson: send, getState: () => ({ connection: { status: 'connected' } }) },
    emit: (message: unknown) => act(() => listeners.forEach(listener => listener(message as BridgeServerMessage))),
    send,
    frames: (type: string) => send.mock.calls.map(([message]) => message as { type: string; payload: Record<string, unknown> })
      .filter(message => message.type === type),
  };
}

afterEach(() => { cleanup(); localStorage.clear(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function stubMacStreamPlayback() {
  vi.useFakeTimers();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.stubGlobal('PointerEvent', class extends MouseEvent {
    pointerId: number;
    constructor(type: string, init: PointerEventInit) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
    }
  });
  vi.stubGlobal('RTCPeerConnection', class {
    ontrack?: (event: unknown) => void;
    remoteDescription = null;
    setRemoteDescription() {
      this.ontrack?.({ track: { kind: 'video' }, receiver: {}, streams: [{ getTracks: () => [] }] });
      return Promise.resolve();
    }
    createAnswer() { return Promise.resolve({ type: 'answer', sdp: 'fixture' }); }
    setLocalDescription() { return Promise.resolve(); }
    close() {}
  });
}

it('keeps the live slots when the host refuses a crop switch from the target menu', async () => {
  stubMacStreamPlayback();
  const h = harness(), changed = vi.fn(), layout = vi.fn();
  let menuState: MacPanelTargetMenuState | null = null;
  const other = { ...target, streamTargetId: 'second', videoTarget: { ...target.videoTarget, title: 'Second', windowId: '8' } };
  const { getByRole } = render(<MacRemoteWindowStage open embedded thumbHostKey="focus-receipt-test" transport={h.transport}
    onPanelTargetMenuStateChange={(s) => { menuState = s; }}
    onActiveTargetChange={changed} onTiledSlotsChange={layout} onClose={() => {}} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  h.emit({ type: 'remote-window-targets-response', payload: { targets: [target, other] } });
  const choose = (name: string) => {
    act(() => { menuState?.editCurrentGroup?.(); });
    fireEvent.click(getByRole('button', { name }));
  };
  choose('Fixture');
  const { payload } = h.frames('remote-window-stream-start-v2-request').at(-1)!;
  const slots = [target, other].map((t, i) => ({ targetId: t.streamTargetId, pid: 42,
    windowId: Number(t.videoTarget.windowId), nx: i / 2, ny: 0, nw: .5, nh: 1 }));
  await act(async () => h.emit({ type: 'remote-window-stream-offer-v2', payload: {
    ...payload, offer: { type: 'offer', sdp: 'fixture' }, tiledLayout: { cols: 2, rows: 1, slots },
  } }));
  layout.mockClear();
  choose('Second');
  const focus = h.frames('remote-window-stream-update-focus').at(-1)!;
  await act(async () => h.emit({ type: 'remote-window-stream-switched',
    payload: { ...focus.payload, switched: false, reason: 'workspace_focus_failed' } }));
  expect(changed).toHaveBeenLastCalledWith(target);
  expect(layout).not.toHaveBeenCalledWith([]);
  expect(getByRole('alert').textContent).toContain('主机未切换');
});

it('starts the exact display or window chosen in the stream view menu', async () => {
  stubMacStreamPlayback();
  const h = harness();
  let menuState: MacPanelTargetMenuState | null = null;
  const primary = {
    ...target,
    streamTargetId: 'app-window:0:display:1',
    videoTarget: { ...target.videoTarget, pid: 0, windowId: 'display:1', title: '显示器 1' },
  } as RemoteWindowStreamTargetManifest;
  const secondary = {
    ...primary,
    streamTargetId: 'app-window:0:display:2',
    videoTarget: { ...primary.videoTarget, windowId: 'display:2', title: '显示器 2', windowBoundsTopLeftPx: { x: -1280, y: 0, width: 1280, height: 800 } },
  } as RemoteWindowStreamTargetManifest;
  const otherWindow = {
    ...target,
    streamTargetId: 'app-window:42:8',
    videoTarget: { ...target.videoTarget, windowId: '8', title: '另一个窗口' },
  } as RemoteWindowStreamTargetManifest;
  const { getByRole } = render(<MacRemoteWindowStage open embedded transport={h.transport} onPanelTargetMenuStateChange={(s) => { menuState = s; }} onClose={() => {}} />);
  const acceptOffer = async () => {
    const { payload } = h.frames('remote-window-stream-start-v2-request').at(-1)!;
    await act(async () => h.emit({ type: 'remote-window-stream-offer-v2', payload: { ...payload, offer: { type: 'offer', sdp: 'fixture' } } }));
  };
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  h.emit({ type: 'remote-window-targets-response', payload: { targets: [primary, secondary, target, otherWindow] } });
  expect(h.frames('remote-window-stream-start-v2-request')).toHaveLength(0);
  act(() => { menuState?.editCurrentGroup?.(); });
  fireEvent.click(getByRole('button', { name: /显示器 2/ }));
  expect(h.frames('remote-window-stream-start-v2-request').at(-1)?.payload.target).toEqual(secondary);
  expect(h.frames('remote-window-stream-switch-target')).toHaveLength(0);
  await acceptOffer();
  act(() => { menuState?.editCurrentGroup?.(); });
  fireEvent.click(getByRole('button', { name: '另一个窗口' }));
  expect(h.frames('remote-window-stream-start-v2-request').at(-1)?.payload.target).toEqual(otherWindow);
});

it('exposes minimal 4-corner controls, stream config menu, and collapsed floating quickbar toggle without side rails', () => {
  const h = harness();
  const onClose = vi.fn();
  const onOpenTransferHub = vi.fn();
  const { getByRole, getByTestId, queryByTestId } = render(
    <MacRemoteWindowStage open embedded transport={h.transport} onOpenTransferHub={onOpenTransferHub} onClose={onClose} />,
  );

  expect(queryByTestId('mac-stream-keys-left')).toBeNull();
  expect(queryByTestId('mac-stream-keys-right')).toBeNull();
  expect(queryByTestId('mac-stream-menu-tools')).toBeNull();
  expect(queryByTestId('mac-stream-menu-input')).toBeNull();
  expect(queryByTestId('mac-stream-menu-layout')).toBeNull();

  const configBtn = getByTestId('mac-stream-config-toggle');
  expect(configBtn.textContent).toContain('串流配置');
  expect(configBtn.getAttribute('aria-expanded')).toBe('false');
  expect(getByTestId('mac-stream-corner-top-left').getAttribute('data-expand-direction')).toBe('down');
  expect(queryByTestId('mac-stream-menu-config')).toBeNull();

  const rail = within(getByTestId('mac-remote-right-utility-rail'));
  // Embedded pane hides redundant inner Top-Left Target button.
  expect(rail.queryByTestId('mac-rail-apps-mode')).toBeNull();
  // Bottom-Left keeps ONLY pure network controls (no duplicate quality/gear).
  expect(rail.getByTestId('mac-rail-net-stats')).toBeTruthy();
  expect(rail.getByTestId('mac-rail-route-policy')).toBeTruthy();
  expect(rail.getByTestId('mac-rail-link-test')).toBeTruthy();
  expect(rail.queryByTestId('mac-rail-quality-preset')).toBeNull();
  expect(rail.queryByTestId('mac-rail-control-center')).toBeNull();
  // Bottom-Right keeps input controls + Transfer Hub button + compact Keys toggle.
  expect(rail.getByTestId('mac-keyboard-mode-toggle')).toBeTruthy();
  expect(rail.getByRole('button', { name: '语音虚拟麦克风' })).toBeTruthy();
  fireEvent.click(rail.getByTestId('mac-rail-transfer-hub'));
  expect(onOpenTransferHub).toHaveBeenCalledTimes(1);
  expect(rail.getByTestId('mac-corner-input-toggle').textContent).toContain('按键');

  const quickbar = getByTestId('mac-floating-quickbar');
  expect(quickbar.getAttribute('data-collapsed')).toBe('true');
  expect(getByTestId('mac-quickbar-toggle').getAttribute('aria-expanded')).toBe('false');

  // Single-stream Top-Right config shows awaiting-host-sync when host omits streamControl.
  fireEvent.click(configBtn);
  const configMenu = getByTestId('mac-stream-menu-config');
  expect(configMenu.getAttribute('data-config-scope')).toBe('single-stream');
  expect(within(configMenu).getByTestId('mac-stream-config-awaiting-host')).toBeTruthy();
  expect(within(configMenu).queryByTestId('mac-stream-config-edit-group')).toBeNull();
  expect(within(configMenu).queryByTestId('mac-host-control-atlasBandwidthStrategy')).toBeNull();
  expect(within(configMenu).queryByTestId('mac-host-control-preferredCodec')).toBeNull();
  expect(getByRole('button', { name: '关闭串流标签' })).toBeTruthy();
  fireEvent.click(getByRole('button', { name: '关闭串流标签' }));
  expect(onClose).toHaveBeenCalledTimes(1);

  fireEvent.click(getByTestId('mac-quickbar-toggle'));
  expect(quickbar.getAttribute('data-collapsed')).toBe('false');
  expect(quickbar.querySelector('[data-testid="mac-quickbar-row-1"]')).not.toBeNull();
  expect(quickbar.querySelector('[data-testid="mac-quickbar-clipboard-dialog-toggle"]')).not.toBeNull();
  expect(quickbar.querySelector('[data-testid="mac-quickbar-send-file-reveal"]')).not.toBeNull();
  expect(quickbar.querySelector('[data-testid="mac-quickbar-window-picker"]')).toBeNull();
  expect(quickbar.querySelector('[data-testid="mac-quickbar-file-transfer-toggle"]')).toBeNull();
  fireEvent.click(getByTestId('mac-quickbar-stage-relayout'));
  expect(h.frames('remote-window-stage-relayout-request')).toHaveLength(1);

  fireEvent.keyDown(quickbar, { key: 'Enter', code: 'Enter' });
  fireEvent.wheel(quickbar, { deltaY: 40 });
  expect(h.frames('remote-window-input')).toHaveLength(0);

  fireEvent.click(getByTestId('mac-quickbar-collapse'));
  expect(quickbar.getAttribute('data-collapsed')).toBe('true');
});

it('renders host-authoritative streamControl schema options for macOS and Windows hosts', async () => {
  stubMacStreamPlayback();
  const h = harness();
  const other = { ...target, streamTargetId: 'window-2', videoTarget: { ...target.videoTarget, title: 'Second', windowId: '8' } };
  const macControl = {
    schemaVersion: 1,
    revision: 1,
    digest: 'mac-d1',
    capabilities: ['remote-window-stream', 'codec:h264', 'codec:hevc'],
    groupControls: [
      {
        key: 'atlasBandwidthStrategy',
        label: '组合带宽与分辨率策略',
        scope: 'group' as const,
        kind: 'enum' as const,
        options: [
          { value: 'primary-high-fps', label: '同分辨率 · 非焦点降帧（默认）' },
          { value: 'primary-quarter', label: '主清从 1/4（省带宽）' },
          { value: 'primary-quarter-low-fps', label: '主清从 1/4 + 降帧' },
        ],
        currentValue: 'primary-high-fps',
      },
      {
        key: 'stageFontTier',
        label: '组合字号档位',
        scope: 'group' as const,
        kind: 'enum' as const,
        options: [
          { value: 'small', label: '小' },
          { value: 'medium', label: '中' },
          { value: 'large', label: '大' },
        ],
        currentValue: 'small',
      },
    ],
    streamControls: [
      {
        key: 'preferredCodec',
        label: '编码器',
        scope: 'stream' as const,
        kind: 'enum' as const,
        options: [
          { value: 'preset', label: '跟随预设' },
          { value: 'h264', label: 'H.264' },
          { value: 'hevc', label: 'H.265 / HEVC' },
        ],
        currentValue: 'preset',
      },
      {
        key: 'maxFrameRateFps',
        label: '帧率上限',
        scope: 'stream' as const,
        kind: 'enum' as const,
        options: [
          { value: '30', label: '30 fps' },
          { value: '60', label: '60 fps' },
          { value: '120', label: '120 fps' },
        ],
        currentValue: '60',
      },
    ],
    virtualDisplayPresets: [],
  };
  const { getByTestId, queryByTestId, rerender } = render(
    <MacRemoteWindowStage
      open
      embedded
      slotCrop={{ targetId: target.streamTargetId, pid: 42, windowId: 7, nx: 0, ny: 0, nw: 0.5, nh: 1, title: 'Fixture' }}
      hostEndpoint={{ bridgeHost: '10.0.0.1', bridgePort: 3333, streamControl: macControl }}
      transport={h.transport}
      onClose={() => {}}
    />,
  );
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  h.emit({ type: 'remote-window-targets-response', payload: { targets: [target, other] } });

  fireEvent.click(getByTestId('mac-stream-config-toggle'));
  const menu = getByTestId('mac-stream-menu-config');
  expect(menu.getAttribute('data-config-scope')).toBe('combined-group');
  expect(within(menu).getByTestId('mac-stream-config-edit-group')).toBeTruthy();
  const codecSelect = within(menu).getByTestId('mac-host-control-preferredCodec') as HTMLSelectElement;
  expect(Array.from(codecSelect.options).map((o) => o.value)).toEqual(['preset', 'h264', 'hevc']);
  const strategySelect = within(menu).getByTestId('mac-host-control-atlasBandwidthStrategy') as HTMLSelectElement;
  fireEvent.change(strategySelect, { target: { value: 'primary-quarter-low-fps' } });
  expect(h.frames('remote-window-stage-font-scale-request').at(-1)?.payload.atlasBandwidthStrategy).toBe('primary-quarter-low-fps');

  // Switch host schema to Windows (H.264 only, 30/60 fps) -> client renders only Host options.
  const winControl = {
    ...macControl,
    revision: 2,
    digest: 'win-d2',
    capabilities: ['remote-window-stream', 'codec:h264'],
    streamControls: [
      {
        ...macControl.streamControls[0]!,
        options: [
          { value: 'preset', label: '跟随预设' },
          { value: 'h264', label: 'H.264' },
        ],
      },
      {
        ...macControl.streamControls[1]!,
        options: [
          { value: '30', label: '30 fps' },
          { value: '60', label: '60 fps' },
        ],
      },
    ],
  };
  rerender(
    <MacRemoteWindowStage
      open
      embedded
      slotCrop={{ targetId: target.streamTargetId, pid: 42, windowId: 7, nx: 0, ny: 0, nw: 0.5, nh: 1, title: 'Fixture' }}
      hostEndpoint={{ bridgeHost: '10.0.0.2', bridgePort: 3333, streamControl: winControl }}
      transport={h.transport}
      onClose={() => {}}
    />,
  );
  const winCodecSelect = within(getByTestId('mac-stream-menu-config')).getByTestId('mac-host-control-preferredCodec') as HTMLSelectElement;
  expect(Array.from(winCodecSelect.options).map((o) => o.value)).toEqual(['preset', 'h264']);

  // Clicking edit group closes Top-Right config and opens focused app picker.
  fireEvent.click(within(getByTestId('mac-stream-menu-config')).getByTestId('mac-stream-config-edit-group'));
  expect(queryByTestId('mac-stream-menu-config')).toBeNull();
  expect(getByTestId('mac-remote-window-apps-menu')).toBeTruthy();
});

it('settles pointer and wheel input on its originating host when switching A to B and back', async () => {
  stubMacStreamPlayback();
  const a = harness();
  const b = harness();
  const targetB = {
    ...target,
    videoTarget: { ...target.videoTarget, windowBoundsTopLeftPx: { x: 420, y: -120, width: 200, height: 100 } },
  } as RemoteWindowStreamTargetManifest;
  const stage = (h: typeof a, id: string) => (
    <MacRemoteWindowStage open transport={h.transport} persistKey={id} onClose={() => {}} />
  );
  const { container, rerender, getByTestId } = render(stage(a, 'host-a-input-test'));
  const connect = async (h: typeof a, selected: RemoteWindowStreamTargetManifest) => {
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    h.emit({ type: 'remote-window-targets-response', payload: { targets: [selected] } });
    const start = h.frames('remote-window-stream-start-v2-request').at(-1)!;
    await act(async () => h.emit({
      type: 'remote-window-stream-offer-v2',
      payload: { ...start.payload, offer: { type: 'offer', sdp: 'fixture' } },
    }));
    const video = container.querySelector('video')!;
    const surface = container.querySelector('[data-testid="mac-remote-window-surface"]') as HTMLDivElement;
    const rect = () => ({ left: 0, top: 0, width: 200, height: 100 }) as DOMRect;
    Object.defineProperties(video, { videoWidth: { value: 200, configurable: true }, videoHeight: { value: 100, configurable: true } });
    video.getBoundingClientRect = rect;
    surface.getBoundingClientRect = rect;
    surface.setPointerCapture = vi.fn();
    return surface;
  };
  const events = (h: typeof a) => h.frames('remote-window-input').map(frame => frame.payload.event);

  const stageBody = container.querySelector('[data-layout-contract="four-corners-by-container-width"]')!;
  const inputToolbar = getByTestId('mac-floating-quickbar');
  expect(stageBody.contains(inputToolbar)).toBe(true);
  fireEvent.click(getByTestId('mac-quickbar-toggle'));
  expect(Array.from(inputToolbar.querySelectorAll('[data-testid="mac-quickbar-category-nav"] button')).some((button) => button.textContent?.trim() === 'Esc' && (button as HTMLButtonElement).disabled)).toBe(true);

  const surfaceA = await connect(a, target);
  const enterShortcut = Array.from(inputToolbar.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Enter')!;
  expect(enterShortcut.disabled).toBe(false);
  fireEvent.click(enterShortcut);
  expect(events(a)).toContainEqual(expect.objectContaining({ kind: 'key', phase: 'down', key: 'Enter' }));
  const escapeShortcut = Array.from(inputToolbar.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Esc')!;
  fireEvent.wheel(inputToolbar, { clientX: 10, clientY: 10, deltaY: 20 });
  fireEvent.keyDown(escapeShortcut, { key: 'Tab', code: 'Tab' });
  fireEvent.keyUp(escapeShortcut, { key: 'Tab', code: 'Tab' });
  expect(events(a).some((event) => event.kind === 'scroll' || (event.kind === 'key' && event.key === 'Tab'))).toBe(false);
  fireEvent.click(escapeShortcut);
  expect(events(a)).toContainEqual(expect.objectContaining({ kind: 'key', phase: 'down', key: 'Escape' }));
  fireEvent.click(getByTestId('mac-quickbar-collapse'));
  expect(inputToolbar.getAttribute('data-collapsed')).toBe('true');
  fireEvent.pointerDown(surfaceA, { pointerId: 7, clientX: 100, clientY: 50, buttons: 1 });
  fireEvent.wheel(surfaceA, { clientX: 100, clientY: 50, deltaY: 10 });
  rerender(stage(b, 'host-b-input-test'));
  expect(events(a)).toContainEqual(expect.objectContaining({ kind: 'pointer', phase: 'up', pointerId: 7, x: 100, y: 50 }));
  const surfaceB = await connect(b, targetB);
  fireEvent.pointerUp(surfaceB, { pointerId: 7, clientX: 100, clientY: 50 });
  expect(events(b)).not.toContainEqual(expect.objectContaining({ kind: 'pointer', phase: 'up' }));
  expect(events(b)).not.toContainEqual(expect.objectContaining({ kind: 'scroll', phase: 'end' }));
  fireEvent.pointerDown(surfaceB, { pointerId: 8, clientX: 100, clientY: 50, buttons: 1 });
  expect(events(b)).toContainEqual(expect.objectContaining({ kind: 'pointer', phase: 'down', x: 520, y: -70 }));
  rerender(stage(a, 'host-a-input-test'));
  const returned = await connect(a, target);
  fireEvent.pointerDown(returned, { pointerId: 9, clientX: 100, clientY: 50, buttons: 1 });
  expect(events(a)).toContainEqual(expect.objectContaining({ kind: 'pointer', phase: 'down', pointerId: 9, x: 100, y: 50 }));
});

it('keeps the same stream available for retry until the matching stop reply confirms release', () => {
  vi.useFakeTimers();
  const h = harness();
  const client = new MacRemoteWindowClient(h.transport);
  client.startStream(target, { width: 200, height: 100 });
  client.stopStream();
  const first = h.frames('remote-window-stream-stop-request').at(-1)!;
  h.emit({ type: 'remote-window-stream-status', payload: { ...first.payload, requestId: 'stale', phase: 'stopped', cleanup: { status: 'released' } } });
  expect(client.getSnapshot().phase).toBe('stopping');
  vi.advanceTimersByTime(12000);
  expect(client.getSnapshot().phase).toBe('cleanup-pending');
  h.send.mockReturnValueOnce(false);
  client.stopStream();
  expect(client.getSnapshot().phase).toBe('cleanup-pending');
  client.startStream(target, { width: 200, height: 100 });
  expect(h.frames('remote-window-stream-start-v2-request')).toHaveLength(1);
  client.stopStream();
  const retry = h.frames('remote-window-stream-stop-request').at(-1)!;
  expect(retry.payload.streamId).toBe(first.payload.streamId);
  expect(retry.payload.requestId).not.toBe(first.payload.requestId);
  h.emit({ type: 'remote-window-stream-status', payload: { ...retry.payload, phase: 'stopped', cleanup: { status: 'absent' } } });
  expect(client.getSnapshot()).toMatchObject({ phase: 'stopped', streamId: null });
  client.dispose();
});

it('prompts for another source after a matching rejection and ignores late rejections', async () => {
  stubMacStreamPlayback();
  const h = harness();
  const client = new MacRemoteWindowClient(h.transport, false);
  const size = { width: 200, height: 100 };
  const missingDisplay = {
    ...target,
    streamTargetId: 'app-window:0:display:3',
    videoTarget: { ...target.videoTarget, windowId: 'display:3', pid: 0 },
  } as RemoteWindowStreamTargetManifest;
  try {
    client.startStream(missingDisplay, size);
    const rejected = h.frames('remote-window-stream-start-v2-request').at(-1)!.payload;
    const sourceError = {
      type: 'remote-window-error',
      payload: {
        streamId: rejected.streamId,
        requestId: rejected.requestId,
        code: 'remote_window_source_unavailable',
        message: '所选显示器已断开。请刷新来源列表。',
      },
    };
    client.requestTargets();
    h.emit({ type: 'remote-window-targets-response', payload: { targets: [target] } });
    expect(client.getSnapshot().phase).toBe('connecting');
    h.emit(sourceError);
    expect(client.getSnapshot()).toMatchObject({
      phase: 'error', activeTarget: null, error: sourceError.payload.message,
    });
    await vi.advanceTimersByTimeAsync(12_000);
    expect(h.frames('remote-window-stream-start-v2-request')).toHaveLength(1);
    client.requestTargets();
    h.emit({ type: 'remote-window-targets-response', payload: { targets: [target] } });
    client.startStream(target, size);
    const replacement = h.frames('remote-window-stream-start-v2-request').at(-1)!.payload;
    await act(async () => h.emit({
      type: 'remote-window-stream-offer-v2',
      payload: { ...replacement, offer: { type: 'offer', sdp: 'fixture' } },
    }));
    h.emit(sourceError);
    expect(client.getSnapshot()).toMatchObject({
      phase: 'streaming', streamId: replacement.streamId, activeTarget: target,
    });
  } finally {
    client.dispose();
  }
});

it.each(['pointerup', 'pointercancel', 'lostpointercapture'])('releases a captured remote button once after %s outside the video', async (ending) => {
  vi.useFakeTimers();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  class Pointer extends MouseEvent {
    pointerId: number;
    constructor(type: string, init: PointerEventInit) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
    }
  }
  vi.stubGlobal('PointerEvent', Pointer);
  vi.stubGlobal('RTCPeerConnection', class {
    ontrack?: (event: unknown) => void;
    remoteDescription = null;
    setRemoteDescription() {
      this.ontrack?.({ track: { kind: 'video' }, receiver: {}, streams: [{ getTracks: () => [] }] });
      return Promise.resolve();
    }
    createAnswer() { return Promise.resolve({ type: 'answer', sdp: 'fixture' }); }
    setLocalDescription() { return Promise.resolve(); }
    close() {}
  });
  const h = harness();
  const { container } = render(<MacRemoteWindowStage open transport={h.transport} onClose={() => {}} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  h.emit({ type: 'remote-window-targets-response', payload: { targets: [target] } });
  const start = h.frames('remote-window-stream-start-v2-request').at(-1)!;
  await act(async () => h.emit({ type: 'remote-window-stream-offer-v2', payload: { ...start.payload, offer: { type: 'offer', sdp: 'fixture' } } }));
  const video = container.querySelector('video')!;
  const surface = container.querySelector('[data-testid="mac-remote-window-surface"]') as HTMLDivElement;
  Object.defineProperties(video, { videoWidth: { value: 200 }, videoHeight: { value: 100 } });
  const rect = () => ({ left: 0, top: 0, width: 200, height: 100 }) as DOMRect;
  video.getBoundingClientRect = rect;
  surface.getBoundingClientRect = rect;
  surface.setPointerCapture = vi.fn();
  fireEvent.pointerDown(surface, { pointerId: 7, clientX: 100, clientY: 50, buttons: 1 });
  expect(surface.setPointerCapture).toHaveBeenCalledWith(7);
  fireEvent(surface, new PointerEvent(ending, { bubbles: true, pointerId: 7, clientX: 250, clientY: 110 }));
  fireEvent.lostPointerCapture(surface, { pointerId: 7 });
  const inputEvents = h.frames('remote-window-input').map(message => message.payload.event as Record<string, unknown>);
  expect(inputEvents.filter(event => event.phase === 'up')).toEqual([
    expect.objectContaining({ pointerId: 7, button: 'left', buttons: 0, normalizedX: 0.5, normalizedY: 0.5 }),
  ]);
});

it('provides explicit fullscreen, back, Escape dismiss, and stop-status restart controls without dropping target', async () => {
  stubMacStreamPlayback();
  const h = harness();
  const stageEl = { current: null as HTMLDivElement | null };
  let menuState: MacPanelTargetMenuState | null = null;
  const { container, getByRole, getByTestId, queryByTestId } = render(
    <MacRemoteWindowStage open embedded transport={h.transport} onPanelTargetMenuStateChange={(s) => { menuState = s; }} onClose={() => {}} />,
  );
  stageEl.current = container.querySelector('[data-testid="mac-remote-window-stage"]') as HTMLDivElement;

  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  h.emit({ type: 'remote-window-targets-response', payload: { targets: [target] } });
  act(() => { menuState?.editCurrentGroup?.(); });
  fireEvent.click(getByRole('button', { name: 'Fixture' }));
  const start = h.frames('remote-window-stream-start-v2-request').at(-1)!;
  await act(async () => h.emit({
    type: 'remote-window-stream-offer-v2',
    payload: { ...start.payload, offer: { type: 'offer', sdp: 'fixture' } },
  }));

  fireEvent.click(getByTestId('mac-stream-config-toggle'));
  expect(getByTestId('mac-stream-menu-config')).toBeTruthy();
  fireEvent.click(getByRole('button', { name: '全屏' }));
  expect(stageEl.current.getAttribute('data-screen-mode')).toBe('immersive');
  expect(getByTestId('mac-stream-exit-fullscreen')).toBeTruthy();

  fireEvent.keyDown(stageEl.current, { key: 'Escape', code: 'Escape' });
  expect(stageEl.current.getAttribute('data-screen-mode')).toBe('normal');
  expect(queryByTestId('mac-stream-exit-fullscreen')).toBeNull();

  fireEvent.click(getByTestId('mac-stream-config-toggle'));
  fireEvent.keyDown(stageEl.current, { key: 'Escape', code: 'Escape' });
  expect(queryByTestId('mac-stream-menu-config')).toBeNull();

  fireEvent.click(getByTestId('mac-stream-config-toggle'));
  fireEvent.click(getByRole('button', { name: '停止串流' }));
  expect(getByTestId('mac-stream-stop-status').textContent).toContain('正在停止串流');
  await act(async () => { await vi.advanceTimersByTimeAsync(12000); });
  expect(getByTestId('mac-stream-stop-status').textContent).toContain('远端尚未确认释放串流资源');

  const countBeforeRetry = h.frames('remote-window-stream-start-v2-request').length;
  fireEvent.click(within(getByTestId('mac-stream-stop-status')).getByRole('button', { name: '重新串流' }));
  expect(h.frames('remote-window-stream-start-v2-request')).toHaveLength(countBeforeRetry + 1);
  expect(queryByTestId('mac-stream-stop-status')).toBeNull();
});

it('binds stage surfaces, floating quickbar, and right utility rail to shared shell palette roles', async () => {
  const { readFileSync } = await import('node:fs');
  const { resolve } = await import('node:path');
  const h = harness();
  const { container, getByTestId } = render(<MacRemoteWindowStage open embedded transport={h.transport} onClose={() => {}} />);
  const stage = container.querySelector('[data-testid="mac-remote-window-stage"]') as HTMLDivElement;
  const surface = container.querySelector('[data-testid="mac-remote-window-surface"]') as HTMLDivElement;
  const rail = getByTestId('mac-remote-right-utility-rail') as HTMLElement;
  const quickbar = getByTestId('mac-floating-quickbar') as HTMLElement;
  expect(stage.style.background).toBe('var(--shell-panelBg)');
  expect(stage.style.color).toBe('var(--shell-panelText)');
  expect(surface.style.background).toBe('var(--shell-panelBg)');
  expect(rail.style.background).toBe('var(--shell-panelSurface)');
  expect(rail.style.color).toBe('var(--shell-panelText)');
  expect(quickbar.style.background).toBe('var(--shell-panelSurface)');
  expect(quickbar.style.color).toBe('var(--shell-panelText)');

  const css = readFileSync(resolve(process.cwd(), 'src/styles.css'), 'utf8');
  expect(css).toContain('.mac-floating-quickbar .mac-secondary-button');
  expect(css).toMatch(/\.mac-floating-quickbar\s+\.mac-secondary-button\s*\{[^}]*background:\s*var\(--shell-panelBg\);[^}]*color:\s*var\(--shell-panelText\);/s);
  expect(css).toMatch(/\.mac-remote-right-rail\s+\.mac-secondary-button\s*\{[^}]*background:\s*var\(--shell-panelBg\);[^}]*color:\s*var\(--shell-panelText\);/s);

  const shotCss = readFileSync(resolve(process.cwd(), 'src/app/mac-panel-screenshot.css'), 'utf8');
  expect(shotCss).toMatch(/\.mac-terminal-surface:has\(\.mac-remote-stage\)\s*>\s*\.mac-shot-menu\s*\{[^}]*right:\s*74px;/s);
  expect(shotCss).toMatch(/\.mac-shot-card\s*\{[^}]*background:\s*var\(--shell-panelSurface\);/s);
});

it('expands floating shortcuts, deduplicates display targets, and keeps right-rail network selection and link diagnostics accessible', async () => {
  stubMacStreamPlayback();
  vi.stubGlobal('ztermMac', {
    network: {
      listInterfaces: vi.fn().mockResolvedValue([
        { name: 'en0', address: '192.168.1.42', kind: 'wifi' },
        { name: 'utun4', address: '100.77.11.20', kind: 'tailscale' },
      ]),
    },
  });
  const h = harness();
  const display1 = {
    ...target,
    streamTargetId: 'app-window:0:display:1',
    videoTarget: { ...target.videoTarget, pid: 0, windowId: 'display:1', title: '主显示器 (1920x1080)' },
  } as RemoteWindowStreamTargetManifest;
  const duplicateDisplay1 = {
    ...display1,
    streamTargetId: 'desktop:display:1',
  } as RemoteWindowStreamTargetManifest;
  let menuState: MacPanelTargetMenuState | null = null;
  const { getByTestId } = render(
    <MacRemoteWindowStage open embedded transport={h.transport} onPanelTargetMenuStateChange={(s) => { menuState = s; }} onClose={() => {}} />,
  );
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  h.emit({ type: 'remote-window-targets-response', payload: { targets: [display1, duplicateDisplay1, target] } });

  fireEvent.click(getByTestId('mac-quickbar-toggle'));
  const quickbar = within(getByTestId('mac-floating-quickbar'));
  for (const label of ['Esc', '⇧Tab', 'Space', 'Home', 'End', 'PgUp', 'PgDn', 'Del']) {
    expect(quickbar.getByRole('button', { name: label })).toBeTruthy();
  }
  for (const label of ['^L', '^A', '^E', '^R', '⌘X', '⌘Z', '⇧⌘Z', '⌘S', '⌘F', '⌘W', '⌘T', '⌘R', '⌘Tab', '⌘Space', '⇧⌘4 截屏']) {
    expect(quickbar.getByRole('button', { name: label })).toBeTruthy();
  }
  expect(quickbar.getByTestId('mac-quickbar-add-shortcut')).toBeTruthy();

  act(() => { menuState?.editCurrentGroup?.(); });
  const appsMenu = within(getByTestId('mac-remote-window-apps-menu'));
  expect(appsMenu.getAllByRole('button', { name: /主显示器/ })).toHaveLength(1);

  const rail = within(getByTestId('mac-remote-right-utility-rail'));
  fireEvent.click(rail.getByTestId('mac-rail-net-stats'));
  const netCard = within(getByTestId('mac-remote-window-net-stats-card'));
  const ifaceSelect = netCard.getByTestId('mac-remote-window-interface-select') as HTMLSelectElement;
  expect(ifaceSelect).toBeTruthy();
  fireEvent.change(ifaceSelect, { target: { value: '100.77.11.20' } });

  fireEvent.click(rail.getByTestId('mac-rail-route-policy'));
  const routeMenu = within(getByTestId('mac-rail-route-menu'));
  expect(routeMenu.getByTestId('mac-rail-route-option-direct-only')).toBeTruthy();
  expect(routeMenu.getByTestId('mac-rail-route-option-relay-only')).toBeTruthy();
  fireEvent.click(routeMenu.getByTestId('mac-rail-route-option-direct-only'));
  expect(rail.getByTestId('mac-rail-route-policy').textContent).toContain('仅直连');

  fireEvent.click(rail.getByTestId('mac-rail-link-test'));
  const linkPanel = within(getByTestId('mac-rail-link-test-panel'));
  expect(linkPanel.getByTestId('mac-rail-link-test-run')).toBeTruthy();
  expect(linkPanel.getByTestId('mac-rail-link-test-upload')).toBeTruthy();

  // Duplicate quality & gear buttons removed from Bottom-Left corner.
  expect(rail.queryByTestId('mac-rail-quality-preset')).toBeNull();
  expect(rail.queryByTestId('mac-rail-control-center')).toBeNull();
});

it('toggles hardware keycode pass-through mode and tags printable keys for VMs', async () => {
  stubMacStreamPlayback();
  const h = harness();
  const { container, getByTestId } = render(
    <MacRemoteWindowStage open persistKey="mac-hw-keycode-test" transport={h.transport} onClose={() => {}} />,
  );
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  h.emit({ type: 'remote-window-targets-response', payload: { targets: [target] } });
  const start = h.frames('remote-window-stream-start-v2-request').at(-1)!;
  await act(async () => h.emit({
    type: 'remote-window-stream-offer-v2',
    payload: { ...start.payload, offer: { type: 'offer', sdp: 'fixture' } },
  }));

  const surface = container.querySelector('[data-testid="mac-remote-window-surface"]') as HTMLDivElement;
  const toggle = getByTestId('mac-keyboard-mode-toggle');
  expect(toggle.textContent).toContain('键码:自动');

  // Auto mode lets printable character flow to hidden IME textarea instead of keyDown bypass.
  fireEvent.keyDown(surface, { key: 'a', code: 'KeyA' });
  expect(h.frames('remote-window-input')).toHaveLength(0);

  fireEvent.click(toggle);
  expect(toggle.textContent).toContain('键码:直通');

  fireEvent.keyDown(surface, { key: 'a', code: 'KeyA' });
  fireEvent.keyUp(surface, { key: 'a', code: 'KeyA' });
  const events = h.frames('remote-window-input').map((frame) => frame.payload.event);
  expect(events).toContainEqual(expect.objectContaining({
    kind: 'key',
    phase: 'down',
    key: 'a',
    code: 'KeyA',
    hardwareKeycode: true,
  }));
  expect(events).toContainEqual(expect.objectContaining({
    kind: 'key',
    phase: 'up',
    key: 'a',
    code: 'KeyA',
    hardwareKeycode: true,
  }));
});

it('auto-starts a single unambiguous display target even in embedded mode', async () => {
  stubMacStreamPlayback();
  const h = harness();
  const display1 = {
    ...target,
    streamTargetId: 'app-window:0:display:1',
    videoTarget: { ...target.videoTarget, pid: 0, windowId: 'display:1', title: '主显示器 (1920x1080)' },
  } as RemoteWindowStreamTargetManifest;
  const duplicateDisplay1 = {
    ...display1,
    streamTargetId: 'desktop:display:1',
  } as RemoteWindowStreamTargetManifest;
  render(<MacRemoteWindowStage open embedded streamSourceKind="fullscreen" transport={h.transport} onClose={() => {}} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  h.emit({ type: 'remote-window-targets-response', payload: { targets: [display1, duplicateDisplay1, target] } });

  const starts = h.frames('remote-window-stream-start-v2-request');
  expect(starts).toHaveLength(1);
  expect((starts[0]?.payload.target as RemoteWindowStreamTargetManifest).videoTarget.windowId).toBe('display:1');
});

it('renders the source picker card instead of a black canvas when embedded awaits multi-display selection', async () => {
  stubMacStreamPlayback();
  const h = harness();
  const primary = {
    ...target,
    streamTargetId: 'app-window:0:display:1',
    videoTarget: { ...target.videoTarget, pid: 0, windowId: 'display:1', title: '显示器 1' },
  } as RemoteWindowStreamTargetManifest;
  const secondary = {
    ...primary,
    streamTargetId: 'app-window:0:display:2',
    videoTarget: { ...primary.videoTarget, windowId: 'display:2', title: '显示器 2' },
  } as RemoteWindowStreamTargetManifest;
  const { getByTestId, queryByTestId } = render(
    <MacRemoteWindowStage open embedded transport={h.transport} onClose={() => {}} />,
  );
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  h.emit({ type: 'remote-window-targets-response', payload: { targets: [primary, secondary, target] } });

  expect(h.frames('remote-window-stream-start-v2-request')).toHaveLength(0);
  const card = within(getByTestId('mac-stream-source-picker-card'));
  fireEvent.click(card.getByRole('button', { name: '全屏桌面 · 显示器 2' }));
  expect(h.frames('remote-window-stream-start-v2-request')).toHaveLength(1);
  expect(h.frames('remote-window-stream-start-v2-request').at(-1)?.payload.target).toEqual(secondary);
  await act(async () => h.emit({
    type: 'remote-window-stream-offer-v2',
    payload: { ...h.frames('remote-window-stream-start-v2-request').at(-1)!.payload, offer: { type: 'offer', sdp: 'fixture' } },
  }));
  expect(queryByTestId('mac-stream-source-picker-card')).toBeNull();
});

it('launches portrait presets and single-app adapted virtual displays from the target menu', async () => {
  stubMacStreamPlayback();
  const h = harness();
  const display1 = {
    ...target,
    streamTargetId: 'app-window:0:display:1',
    videoTarget: { ...target.videoTarget, pid: 0, windowId: 'display:1', title: '显示器 1' },
  } as RemoteWindowStreamTargetManifest;
  const virtualTemplate = {
    ...target,
    streamTargetId: 'app-window:0:display:virtual:800x1280',
    videoTarget: {
      ...target.videoTarget,
      pid: 0,
      appBundleId: 'com.zterm.virtual-display',
      windowId: 'display:virtual:800x1280',
      title: '触控扩展屏',
    },
  } as RemoteWindowStreamTargetManifest;
  const appWin = {
    ...target,
    streamTargetId: 'app-window:21652:2753030',
    videoTarget: { ...target.videoTarget, pid: 21652, ownerName: 'WeChat', windowId: '2753030', title: '微信' },
  } as RemoteWindowStreamTargetManifest;

  let menuState: MacPanelTargetMenuState | null = null;
  const { getByRole, getByTestId, getByLabelText } = render(
    <MacRemoteWindowStage open embedded streamSourceKind="fullscreen" transport={h.transport} onPanelTargetMenuStateChange={(s) => { menuState = s; }} onClose={() => {}} />,
  );
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  h.emit({ type: 'remote-window-targets-response', payload: { targets: [display1, appWin, virtualTemplate] } });
  // Virtual template does not count as a second physical monitor, so display:1 auto-starts cleanly.
  expect(h.frames('remote-window-stream-start-v2-request')).toHaveLength(1);

  act(() => { menuState?.editCurrentGroup?.(); });
  expect(getByTestId('mac-virtual-display-section')).toBeTruthy();

  fireEvent.click(getByTestId('mac-virtual-preset-portrait-600x720'));
  let req = h.frames('remote-window-stream-start-v2-request').at(-1)!.payload;
  expect((req.target as RemoteWindowStreamTargetManifest).videoTarget.windowId).toBe('display:virtual:600x720');
  expect(req.selectedTargets).toBeUndefined();

  act(() => { menuState?.editCurrentGroup?.(); });
  fireEvent.change(getByLabelText('虚拟屏适配应用'), { target: { value: appWin.streamTargetId } });
  fireEvent.click(getByTestId('mac-virtual-preset-portrait-800x1000'));
  req = h.frames('remote-window-stream-start-v2-request').at(-1)!.payload;
  expect((req.target as RemoteWindowStreamTargetManifest).videoTarget.windowId).toBe('display:virtual:800x1000');
  expect(req.selectedTargets).toEqual([appWin]);

  act(() => { menuState?.editCurrentGroup?.(); });
  fireEvent.change(getByTestId('mac-virtual-width-input'), { target: { value: '1440' } });
  fireEvent.change(getByTestId('mac-virtual-height-input'), { target: { value: '2560' } });
  fireEvent.click(getByTestId('mac-virtual-launch-custom'));
  req = h.frames('remote-window-stream-start-v2-request').at(-1)!.payload;
  expect((req.target as RemoteWindowStreamTargetManifest).videoTarget.windowId).toBe('display:virtual:1440x2560');

  const countBeforeInvalid = h.frames('remote-window-stream-start-v2-request').length;
  act(() => { menuState?.editCurrentGroup?.(); });
  fireEvent.change(getByTestId('mac-virtual-width-input'), { target: { value: '333' } });
  fireEvent.click(getByTestId('mac-virtual-launch-custom'));
  expect(getByRole('alert').textContent).toContain('320–4096');
  expect(h.frames('remote-window-stream-start-v2-request')).toHaveLength(countBeforeInvalid);
});

it('exposes host switchback button so wrong host selection can fall back cleanly', async () => {
  stubMacStreamPlayback();
  const h = harness();
  const onSwitchHost = vi.fn();
  const display1 = {
    ...target,
    streamTargetId: 'app-window:0:display:1',
    videoTarget: { ...target.videoTarget, pid: 0, windowId: 'display:1', title: '显示器 1' },
  } as RemoteWindowStreamTargetManifest;
  const display2 = {
    ...display1,
    streamTargetId: 'app-window:0:display:2',
    videoTarget: { ...display1.videoTarget, windowId: 'display:2', title: '显示器 2' },
  } as RemoteWindowStreamTargetManifest;

  const { getByTestId } = render(
    <MacRemoteWindowStage
      open
      embedded
      transport={h.transport}
      onClose={() => {}}
      onSwitchHost={onSwitchHost}
    />,
  );
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  h.emit({ type: 'remote-window-targets-response', payload: { targets: [display1, display2] } });

  const switchBtn = getByTestId('mac-stream-switch-host-button');
  expect(switchBtn).toBeTruthy();
  fireEvent.click(switchBtn);
  expect(onSwitchHost).toHaveBeenCalledTimes(1);
});

it('does not treat another pane remote IME textarea as local editable when active pane claims focus', () => {
  const selfIme = document.createElement('textarea');
  selfIme.dataset.remoteImeInput = 'true';
  const otherRemoteIme = document.createElement('textarea');
  otherRemoteIme.dataset.remoteImeInput = 'true';
  const localInput = document.createElement('input');

  expect(classifyMacStageActiveElement(selfIme, selfIme)).toBe('self-ime');
  expect(classifyMacStageActiveElement(otherRemoteIme, selfIme)).toBe('other-remote-ime');
  expect(classifyMacStageActiveElement(localInput, selfIme)).toBe('local-editable');
  expect(classifyMacStageActiveElement(document.body, selfIme)).toBe('other');

  expect(decideMacStageFocusClaim(true, 'other-remote-ime')).toEqual({
    isActiveStage: true,
    activeElementKind: 'other-remote-ime',
    localEditableFocused: false,
    shouldClaimImeFocus: true,
  });
  expect(decideMacStageFocusClaim(false, 'other-remote-ime')).toEqual({
    isActiveStage: false,
    activeElementKind: 'other-remote-ime',
    localEditableFocused: false,
    shouldClaimImeFocus: false,
  });
  expect(decideMacStageFocusClaim(true, 'local-editable').localEditableFocused).toBe(true);
});

it('lists all >12 app windows and lets users join or edit active encoder groups or start standalone streams', async () => {
  stubMacStreamPlayback();
  const h = harness();
  const display1 = {
    ...target,
    streamTargetId: 'app-window:0:display:1',
    videoTarget: { ...target.videoTarget, pid: 0, windowId: 'display:1', title: '主显示器' },
  } as RemoteWindowStreamTargetManifest;
  const display2 = {
    ...display1,
    streamTargetId: 'app-window:0:display:2',
    videoTarget: { ...display1.videoTarget, windowId: 'display:2', title: '显示器 2' },
  } as RemoteWindowStreamTargetManifest;
  const appWindows: RemoteWindowStreamTargetManifest[] = Array.from({ length: 14 }, (_, idx) => ({
    ...target,
    streamTargetId: `app-window:${100 + idx}:${2000 + idx}`,
    videoTarget: {
      ...target.videoTarget,
      pid: 100 + idx,
      windowId: String(2000 + idx),
      ownerName: `AppOwner${idx}`,
      title: `WindowTitle${idx}`,
    },
  }));
  const activeGroups: RemoteWindowActiveEncoderGroup[] = [
    {
      groupId: 'app-group:-11:1:0',
      kind: 'app-group',
      title: 'App 组合 (2 个窗口)',
      subscriberCount: 1,
      streamIds: ['existing-group-stream'],
      width: 1800,
      height: 1000,
      fps: 30,
      bitrateBps: 8_000_000,
      members: [
        { targetId: appWindows[12]!.streamTargetId, pid: 112, windowId: '2012', title: 'AppOwner12 · WindowTitle12' },
        { targetId: appWindows[13]!.streamTargetId, pid: 113, windowId: '2013', title: 'AppOwner13 · WindowTitle13' },
      ],
    },
  ];

  expect(resolveTargetActiveGroupStatus(appWindows[12]!.streamTargetId, activeGroups).label).toBe('组合中');
  expect(resolveTargetActiveGroupStatus(appWindows[0]!.streamTargetId, activeGroups).label).toBe('');

  const { getByTestId, queryByTestId } = render(
    <MacRemoteWindowStage open embedded transport={h.transport} onClose={() => {}} />,
  );
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  h.emit({
    type: 'remote-window-targets-response',
    payload: { targets: [display1, display2, ...appWindows], activeGroups },
  });

  const card = within(getByTestId('mac-stream-source-picker-card'));
  // Windows 13 and 14 (index 12 & 13, past legacy 6/12 caps) must appear with distinct titles
  expect(card.getByText('AppOwner12')).toBeTruthy();
  expect(card.getByText('WindowTitle12')).toBeTruthy();
  expect(card.getByText('AppOwner13')).toBeTruthy();
  expect(card.getByText('WindowTitle13')).toBeTruthy();
  expect(card.queryByTestId('mac-active-encoder-groups')).toBeNull();

  // 1) Joining the active App Group from the source list menu sends its exact ordered selectedTargets
  fireEvent.click(card.getByRole('button', { name: '打开来源列表' }));
  expect(within(getByTestId('mac-remote-window-apps-menu')).getByTestId('mac-apps-menu-active-groups')).toBeTruthy();
  fireEvent.click(getByTestId('mac-join-group-app-group:-11:1:0'));
  const groupStart = h.frames('remote-window-stream-start-v2-request').at(-1)!.payload;
  expect(groupStart.workspaceAtlas).toBe(true);
  expect(groupStart.workspaceAtlasSlots).toEqual([1, 2]);
  expect((groupStart.target as RemoteWindowStreamTargetManifest).geometryPolicy).toBe('preserve');
  expect((groupStart.selectedTargets as RemoteWindowStreamTargetManifest[]).map((t) => t.streamTargetId)).toEqual([
    appWindows[12]!.streamTargetId,
    appWindows[13]!.streamTargetId,
  ]);

  // 2) Starting standalone from picker emits single window with no selectedTargets
  await act(async () => {
    h.emit({ type: 'remote-window-stream-stopped', payload: { streamId: groupStart.streamId } });
  });
  // Re-open picker on edit test by resetting via clean render with isolated storage key
  cleanup();
  localStorage.clear();
  const h2 = harness();
  const view2 = render(<MacRemoteWindowStage open embedded persistKey="picker-group-v2" transport={h2.transport} onClose={() => {}} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  h2.emit({
    type: 'remote-window-targets-response',
    payload: { targets: [display1, display2, ...appWindows], activeGroups },
  });
  fireEvent.click(view2.getByRole('button', { name: '打开来源列表' }));
  fireEvent.click(view2.getByTestId('mac-edit-group-app-group:-11:1:0'));
  const appsMenu = view2.getByTestId('mac-remote-window-apps-menu');
  expect(appsMenu).toBeTruthy();
  expect(view2.queryByTestId('mac-stream-source-picker-card')).toBeNull();
  expect(within(appsMenu).getByTestId('mac-apps-menu-active-groups')).toBeTruthy();

  cleanup();
  localStorage.clear();
  const h3 = harness();
  const view3 = render(<MacRemoteWindowStage open embedded persistKey="picker-group-v3" transport={h3.transport} onClose={() => {}} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  h3.emit({
    type: 'remote-window-targets-response',
    payload: { targets: [display1, display2, ...appWindows], activeGroups },
  });
  fireEvent.click(view3.getByTestId(`mac-picker-standalone-${appWindows[13]!.streamTargetId}`));
  const standaloneStart = h3.frames('remote-window-stream-start-v2-request').at(-1)!.payload;
  expect((standaloneStart.target as RemoteWindowStreamTargetManifest).streamTargetId).toBe(appWindows[13]!.streamTargetId);
  expect((standaloneStart.selectedTargets as RemoteWindowStreamTargetManifest[]).map((t) => t.streamTargetId)).toEqual([
    appWindows[13]!.streamTargetId,
  ]);
});

it('holds frozen overlay when atlasBounds aspect mismatches decoded video dimensions and clears once aligned', async () => {
  const h = harness();
  const winA: RemoteWindowStreamTargetManifest = {
    streamTargetId: 'app-window:10:101',
    videoTarget: { kind: 'app-window', pid: 10, windowId: '101', ownerName: 'Chrome', title: 'Chrome' },
    inputTarget: { kind: 'app-window', pid: 10, windowId: '101' },
    focusPolicy: 'activate-app',
    inputRoute: 'accessibility',
    capture: { source: 'ScreenCaptureKit', width: 900, height: 1000, frameRate: 30 },
    workspaceAtlas: true,
    workspaceAtlasSlots: true,
  };
  const winB: RemoteWindowStreamTargetManifest = {
    streamTargetId: 'app-window:20:202',
    videoTarget: { kind: 'app-window', pid: 20, windowId: '202', ownerName: 'Antigravity', title: 'Antigravity' },
    inputTarget: { kind: 'app-window', pid: 20, windowId: '202' },
    focusPolicy: 'activate-app',
    inputRoute: 'accessibility',
    capture: { source: 'ScreenCaptureKit', width: 900, height: 1000, frameRate: 30 },
    workspaceAtlas: true,
    workspaceAtlasSlots: true,
  };
  vi.useFakeTimers();
  try {
    const view = render(
      <MacRemoteWindowStage open embedded persistKey="atlas-freeze-mac" transport={h.transport} onClose={() => {}} />,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    const activeGroups: RemoteWindowActiveEncoderGroup[] = [
      {
        groupId: 'app-group:-10:1:0',
        kind: 'app-group',
        title: 'App 组合 (2 个窗口)',
        subscriberCount: 1,
        streamIds: ['atlas-group-stream'],
        width: 1800,
        height: 1000,
        fps: 30,
        bitrateBps: 8_000_000,
        members: [
          { targetId: winA.streamTargetId, pid: 10, windowId: '101', title: 'Chrome' },
          { targetId: winB.streamTargetId, pid: 20, windowId: '202', title: 'Antigravity' },
        ],
      },
    ];
    h.emit({ type: 'remote-window-targets-response', payload: { targets: [winA, winB], activeGroups } });
    fireEvent.click(view.getByRole('button', { name: '打开来源列表' }));
    fireEvent.click(view.getByTestId('mac-join-group-app-group:-10:1:0'));
    const startReq = h.frames('remote-window-stream-start-v2-request').at(-1);
    expect(startReq).toBeTruthy();
    const streamId = String(startReq!.payload.streamId);
    await act(async () => {
      h.emit({
        type: 'remote-window-stream-offer-v2',
        payload: {
          streamId,
          requestId: String(startReq?.payload?.requestId ?? ''),
          offer: { type: 'offer', sdp: 'v=0' },
          tiledLayout: {
            cols: 2,
            rows: 1,
            slots: [
              { pid: 10, windowId: 101, targetId: winA.streamTargetId, nx: 0, ny: 0, nw: 0.5, nh: 1 },
              { pid: 20, windowId: 202, targetId: winB.streamTargetId, nx: 0.5, ny: 0, nw: 0.5, nh: 1 },
            ],
            maskRects: [],
          },
          atlasBounds: { w: 1800, h: 1000 },
        },
      });
    });
    await act(async () => {
      h.emit({
        type: 'remote-window-atlas-layout',
        payload: {
          streamId,
          layoutRev: 2,
          atlasBounds: { x: 0, y: 0, w: 1800, h: 1000 },
          tiledLayout: {
            cols: 2,
            rows: 1,
            slots: [
              { pid: 10, windowId: 101, targetId: winA.streamTargetId, nx: 0, ny: 0, nw: 0.5, nh: 1 },
              { pid: 20, windowId: 202, targetId: winB.streamTargetId, nx: 0.5, ny: 0, nw: 0.5, nh: 1 },
            ],
            maskRects: [],
          },
        },
      });
    });
    const video = view.container.querySelector('video')!;
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 1800 });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 2000 });
    fireEvent.loadedMetadata(video);
    expect(view.queryByTestId('mac-atlas-frozen-overlay')).toBeTruthy();

    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 1800 });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 1000 });
    fireEvent(video, new Event('resize'));
    expect(view.queryByTestId('mac-atlas-frozen-overlay')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('toggles corner menus reliably across repeated clicks, cross-switches in 1 click, and never leaks pointer events', () => {
  const h = harness();
  const { getByTestId, queryByTestId } = render(
    <MacRemoteWindowStage open embedded transport={h.transport} onClose={() => {}} />,
  );

  const configToggle = getByTestId('mac-stream-config-toggle');
  const inputToggle = getByTestId('mac-corner-input-toggle');

  // 4 consecutive open -> close -> open -> close clicks on stream config
  for (let i = 0; i < 2; i += 1) {
    fireEvent.pointerDown(configToggle, { button: 0, pointerId: 1 + i * 2 });
    fireEvent.mouseDown(configToggle, { button: 0 });
    fireEvent.click(configToggle);
    expect(getByTestId('mac-stream-menu-config')).toBeTruthy();

    fireEvent.pointerDown(configToggle, { button: 0, pointerId: 2 + i * 2 });
    fireEvent.mouseDown(configToggle, { button: 0 });
    fireEvent.click(configToggle);
    expect(queryByTestId('mac-stream-menu-config')).toBeNull();
  }

  // Open stream config, then cross-switch to input popover in 1 click
  fireEvent.click(configToggle);
  expect(getByTestId('mac-stream-menu-config')).toBeTruthy();
  fireEvent.pointerDown(inputToggle, { button: 0, pointerId: 9 });
  fireEvent.mouseDown(inputToggle, { button: 0 });
  fireEvent.click(inputToggle);
  expect(queryByTestId('mac-stream-menu-config')).toBeNull();
  expect(getByTestId('mac-corner-input-popover')).toBeTruthy();

  const leakedPointerFrames = h.frames('remote-window-input').filter((frame) => {
    const payload = frame.payload as { event?: { kind?: string } } | undefined;
    return payload?.event?.kind === 'pointer';
  });
  expect(leakedPointerFrames).toHaveLength(0);

  // Outside click closes popover cleanly
  fireEvent.pointerDown(getByTestId('mac-remote-window-surface'), { button: 0, pointerId: 10 });
  expect(queryByTestId('mac-corner-input-popover')).toBeNull();
});

it('never auto-joins a live app group for a restored fullscreen display tab and skips steady-state video drawImage readback', async () => {
  const h = harness();
  const displayTarget: RemoteWindowStreamTargetManifest = {
    streamTargetId: 'app-window:0:display:1',
    videoTarget: { kind: 'desktop-display', pid: 0, windowId: 'display:1', title: 'Main Display' },
    inputTarget: { kind: 'desktop-display', pid: 0, windowId: 'display:1' },
    focusPolicy: 'none',
    inputRoute: 'cg-event',
    capture: { source: 'ScreenCaptureKit', width: 1920, height: 1080, frameRate: 60 },
  };
  const winA: RemoteWindowStreamTargetManifest = {
    streamTargetId: 'app-window:10:101',
    videoTarget: { kind: 'app-window', pid: 10, windowId: '101', ownerName: 'Chrome', title: 'Chrome' },
    inputTarget: { kind: 'app-window', pid: 10, windowId: '101' },
    focusPolicy: 'activate-app',
    inputRoute: 'accessibility',
    capture: { source: 'ScreenCaptureKit', width: 900, height: 1000, frameRate: 30 },
    workspaceAtlas: true,
    workspaceAtlasSlots: true,
  };
  const winB: RemoteWindowStreamTargetManifest = {
    streamTargetId: 'app-window:20:202',
    videoTarget: { kind: 'app-window', pid: 20, windowId: '202', ownerName: 'Antigravity', title: 'Antigravity' },
    inputTarget: { kind: 'app-window', pid: 20, windowId: '202' },
    focusPolicy: 'activate-app',
    inputRoute: 'accessibility',
    capture: { source: 'ScreenCaptureKit', width: 900, height: 1000, frameRate: 30 },
    workspaceAtlas: true,
    workspaceAtlasSlots: true,
  };
  const activeGroups: RemoteWindowActiveEncoderGroup[] = [
    {
      groupId: 'app-group:-10:1:0',
      kind: 'app-group',
      title: 'App Group',
      subscriberCount: 1,
      streamIds: ['live-group-stream'],
      width: 1800,
      height: 1000,
      fps: 30,
      bitrateBps: 8_000_000,
      members: [
        { targetId: winA.streamTargetId, pid: 10, windowId: '101', title: 'Chrome' },
        { targetId: winB.streamTargetId, pid: 20, windowId: '202', title: 'Antigravity' },
      ],
    },
  ];
  const drawImageSpy = vi.fn();
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
    clearRect: vi.fn(),
    drawImage: drawImageSpy,
  })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  vi.useFakeTimers();
  try {
    const view = render(
      <MacRemoteWindowStage
        open
        embedded
        persistKey="fullscreen-display-restore"
        dedicatedTargetId="app-window:0:display:1"
        transport={h.transport}
        onClose={() => {}}
      />,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    h.emit({ type: 'remote-window-targets-response', payload: { targets: [displayTarget, winA, winB], activeGroups } });
    const startReq = h.frames('remote-window-stream-start-v2-request').at(-1);
    expect(startReq).toBeTruthy();
    expect((startReq!.payload.target as RemoteWindowStreamTargetManifest).streamTargetId).toBe('app-window:0:display:1');
    expect(startReq!.payload.joinGroupId).toBeUndefined();
    expect(startReq!.payload.selectedTargets ?? []).toEqual([]);

    const video = view.container.querySelector('video')!;
    Object.defineProperty(video, 'readyState', { configurable: true, value: 2 });
    Object.defineProperty(video, 'videoWidth', { configurable: true, value: 1920 });
    Object.defineProperty(video, 'videoHeight', { configurable: true, value: 1080 });
    fireEvent.loadedMetadata(video);
    fireEvent(video, new Event('resize'));
    expect(drawImageSpy).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
    HTMLCanvasElement.prototype.getContext = origGetContext;
  }
});

it('persists fullscreen desktop source when switching a restored app-group tab to a display', async () => {
  stubMacStreamPlayback();
  const h = harness();
  const displayTarget: RemoteWindowStreamTargetManifest = {
    streamTargetId: 'app-window:0:display:4',
    videoTarget: { kind: 'desktop-display', pid: 0, windowId: 'display:4', title: 'Main Display (3840×2160)' },
    inputTarget: { kind: 'desktop-display', pid: 0, windowId: 'display:4' },
    focusPolicy: 'none',
    inputRoute: 'cg-event',
    capture: { source: 'ScreenCaptureKit', width: 3840, height: 2160, frameRate: 60 },
  };
  const appA: RemoteWindowStreamTargetManifest = {
    streamTargetId: 'app-window:10:101',
    videoTarget: { kind: 'app-window', pid: 10, windowId: '101', ownerName: 'Google Chrome', appBundleId: 'com.google.Chrome', title: 'Chrome' },
    inputTarget: { kind: 'app-window', pid: 10, windowId: '101' },
    focusPolicy: 'activate-app',
    inputRoute: 'accessibility',
    capture: { source: 'ScreenCaptureKit', width: 900, height: 1000, frameRate: 30 },
    workspaceAtlas: true,
    workspaceAtlasSlots: true,
  };
  const appB: RemoteWindowStreamTargetManifest = {
    streamTargetId: 'app-window:20:202',
    videoTarget: { kind: 'app-window', pid: 20, windowId: '202', ownerName: 'Antigravity', appBundleId: 'com.google.antigravity', title: 'Antigravity' },
    inputTarget: { kind: 'app-window', pid: 20, windowId: '202' },
    focusPolicy: 'activate-app',
    inputRoute: 'accessibility',
    capture: { source: 'ScreenCaptureKit', width: 900, height: 1000, frameRate: 30 },
    workspaceAtlas: true,
    workspaceAtlasSlots: true,
  };
  const activeGroups: RemoteWindowActiveEncoderGroup[] = [
    {
      groupId: 'app-group:-11:999:0',
      kind: 'app-group',
      title: 'Saved Group',
      subscriberCount: 1,
      streamIds: ['live-group-stream'],
      width: 1800,
      height: 1000,
      fps: 30,
      bitrateBps: 8_000_000,
      members: [
        { targetId: appA.streamTargetId, pid: 10, windowId: '101', title: 'Chrome' },
        { targetId: appB.streamTargetId, pid: 20, windowId: '202', title: 'Antigravity' },
      ],
    },
  ];
  let menuState: MacPanelTargetMenuState | null = null;
  const onTargetChange = vi.fn();
  try {
    render(
      <MacRemoteWindowStage
        open
        embedded
        persistKey="group-to-fullscreen-persist"
        streamSourceKind="group"
        dedicatedTargetId={appA.streamTargetId}
        preferredSelectedTargetIds={[appA.streamTargetId, appB.streamTargetId]}
        transport={h.transport}
        onPanelTargetMenuStateChange={(s) => { menuState = s; }}
        onRemoteStreamTargetChange={onTargetChange}
        onClose={() => {}}
      />,
    );
    await act(async () => { await vi.advanceTimersByTimeAsync(200); });
    h.emit({ type: 'remote-window-targets-response', payload: { targets: [displayTarget, appA, appB], activeGroups } });
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    const groupStart = h.frames('remote-window-stream-start-v2-request').at(-1);
    expect(groupStart?.payload.joinGroupId).toBeUndefined();
    expect((groupStart?.payload.selectedTargets ?? []).map((t: any) => t.streamTargetId))
      .toEqual([appA.streamTargetId, appB.streamTargetId]);
    onTargetChange.mockClear();
    act(() => { menuState?.selectDisplay(displayTarget); });
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });
    expect(onTargetChange).toHaveBeenLastCalledWith(expect.objectContaining({
      targetId: displayTarget.streamTargetId,
      sourceKind: 'fullscreen',
      mode: 'desktop',
      isolation: 'standalone',
    }));
  } finally {
    vi.useRealTimers();
  }
});

it('global network priority segmented switch lives inside the network stats popover without a standalone canvas overlay', async () => {
  const h = harness();
  const { getByTestId, queryByTestId } = render(
    <MacRemoteWindowStage open embedded transport={h.transport} onClose={() => {}} />,
  );

  expect(queryByTestId('mac-toggle-network-priority')).toBeNull();

  fireEvent.click(getByTestId('mac-rail-net-stats'));
  const cardLan = getByTestId('mac-net-stats-priority-lan');
  const cardWan = getByTestId('mac-net-stats-priority-wan');
  expect(cardWan.getAttribute('aria-pressed')).toBe('true');
  expect(cardLan.getAttribute('aria-pressed')).toBe('false');

  fireEvent.click(cardLan);
  expect(getByTestId('mac-net-stats-priority-lan').getAttribute('aria-pressed')).toBe('true');
  expect(getByTestId('mac-net-stats-priority-wan').getAttribute('aria-pressed')).toBe('false');

  fireEvent.click(cardWan);
  expect(getByTestId('mac-net-stats-priority-wan').getAttribute('aria-pressed')).toBe('true');
  expect(getByTestId('mac-net-stats-priority-lan').getAttribute('aria-pressed')).toBe('false');
});

async function mountStreamingMacStageWithShortcuts(targetManifest: RemoteWindowStreamTargetManifest) {
  stubMacStreamPlayback();
  let interceptedHandler: ((p: {
    phase: 'down' | 'up';
    key: string;
    code: string;
    metaKey: boolean;
    ctrlKey: boolean;
    altKey: boolean;
    shiftKey: boolean;
    clipboardText?: string;
  }) => void) | null = null;
  let clipboardText = '';
  const prevZtermMac = (window as unknown as { ztermMac?: unknown }).ztermMac;
  (window as unknown as { ztermMac?: unknown }).ztermMac = {
    clipboard: {
      readText: vi.fn(async () => clipboardText),
      writeText: vi.fn(async (next: string) => { clipboardText = next; }),
      readImagePngBase64: vi.fn(async () => null),
      writeImagePngBase64: vi.fn(async () => {}),
    },
    remoteWindow: {
      setShortcutCapture: vi.fn(),
      onInterceptedKey: vi.fn((cb) => {
        interceptedHandler = cb;
        return () => { interceptedHandler = null; };
      }),
    },
  };
  const h = harness();
  const view = render(
    <MacRemoteWindowStage
      open
      active
      embedded
      persistKey={`voice-test-${targetManifest.streamTargetId}`}
      dedicatedTargetId={targetManifest.streamTargetId}
      transport={h.transport}
      onClose={() => {}}
    />,
  );
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  h.emit({ type: 'remote-window-targets-response', payload: { targets: [targetManifest] } });
  const startReq = h.frames('remote-window-stream-start-v2-request').at(-1)!;
  const streamId = String(startReq.payload.streamId ?? 'rw-voice-stream-1');
  await act(async () => {
    h.emit({
      type: 'remote-window-stream-offer-v2',
      payload: {
        ...startReq.payload,
        streamId,
        offer: { type: 'offer', sdp: 'fixture' },
      },
    });
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(20); });
  return {
    h,
    view,
    streamId,
    setClipboardText: (next: string) => { clipboardText = next; },
    emitInterceptedKey: (payload: {
      phase: 'down' | 'up';
      key: string;
      code: string;
      metaKey: boolean;
      ctrlKey: boolean;
      altKey: boolean;
      shiftKey: boolean;
      clipboardText?: string;
    }) => {
      act(() => { interceptedHandler?.(payload); });
    },
    cleanup: () => {
      view.unmount();
      (window as unknown as { ztermMac?: unknown }).ztermMac = prevZtermMac;
    },
  };
}

it('still sends remote-clipboard-paste for Chatterfly Cmd+V even after window.focus synced the same clipboard signature', async () => {
  const ctx = await mountStreamingMacStageWithShortcuts(target);
  try {
    const voiceText = '你好这是语音转文字测试';
    ctx.setClipboardText(voiceText);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(ctx.h.frames('remote-clipboard-set').length).toBeGreaterThan(0);

    const beforePasteCount = ctx.h.frames('remote-clipboard-paste').length;
    const beforeKeyCount = ctx.h.frames('remote-window-input').length;

    ctx.emitInterceptedKey({
      phase: 'down',
      key: 'v',
      code: 'KeyV',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      clipboardText: voiceText,
    });
    ctx.emitInterceptedKey({
      phase: 'up',
      key: 'v',
      code: 'KeyV',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
    });

    const pastes = ctx.h.frames('remote-clipboard-paste').slice(beforePasteCount);
    expect(pastes).toHaveLength(1);
    expect(pastes[0].payload).toMatchObject({
      text: voiceText,
      streamId: ctx.streamId,
      targetId: target.streamTargetId,
      pasteShortcut: 'cmd+v',
    });
    const newKeys = ctx.h.frames('remote-window-input').slice(beforeKeyCount).filter((f) => {
      const ev = (f.payload as { event?: { kind?: string; code?: string } } | undefined)?.event;
      return ev?.kind === 'key' && ev.code === 'KeyV';
    });
    expect(newKeys).toHaveLength(0);
  } finally {
    ctx.cleanup();
  }
});

it('forwards raw Cmd+V after an unresolved remote Cmd+C until local clipboard text changes, and omits target for desktop displays', async () => {
  const desktopTarget: RemoteWindowStreamTargetManifest = {
    streamTargetId: 'app-window:0:display:4',
    videoTarget: { kind: 'desktop-display', pid: 0, windowId: 'display:4', title: 'Main Display' },
    inputTarget: { kind: 'desktop-display', pid: 0, windowId: 'display:4' },
    focusPolicy: 'none',
    inputRoute: 'cg-event',
    capture: { source: 'ScreenCaptureKit', width: 1920, height: 1080, frameRate: 60 },
  };
  const ctx = await mountStreamingMacStageWithShortcuts(desktopTarget);
  try {
    ctx.setClipboardText('old local');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
      window.dispatchEvent(new Event('focus'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(ctx.h.frames('remote-clipboard-set').length).toBeGreaterThan(0);

    // User copies on remote (e.g. an image or remote selection)
    ctx.emitInterceptedKey({
      phase: 'up',
      key: 'c',
      code: 'KeyC',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
    });

    const beforePaste1 = ctx.h.frames('remote-clipboard-paste').length;
    ctx.emitInterceptedKey({
      phase: 'down',
      key: 'v',
      code: 'KeyV',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      clipboardText: 'old local',
    });
    expect(ctx.h.frames('remote-clipboard-paste').slice(beforePaste1)).toHaveLength(0);

    // Now Chatterfly writes new voice text and posts Cmd+V
    ctx.emitInterceptedKey({
      phase: 'down',
      key: 'v',
      code: 'KeyV',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      clipboardText: '新的语音内容',
    });
    const pastes = ctx.h.frames('remote-clipboard-paste').slice(beforePaste1);
    expect(pastes).toHaveLength(1);
    expect(pastes[0].payload).toEqual({
      text: '新的语音内容',
      pasteShortcut: 'cmd+v',
    });
  } finally {
    ctx.cleanup();
  }
});

it('commits insertFromComposition when not composing without double-sending on compositionend, and flushes pending composition on blur', async () => {
  const ctx = await mountStreamingMacStageWithShortcuts(target);
  try {
    const ime = ctx.view.container.querySelector('textarea[data-remote-ime-input="true"]') as HTMLTextAreaElement;
    expect(ime).toBeTruthy();

    const before1 = ctx.h.frames('remote-window-input').length;
    ime.value = '语音直输';
    act(() => {
      const ev = new InputEvent('input', { bubbles: true, inputType: 'insertFromComposition', data: '语音直输' });
      Object.defineProperty(ev, 'isComposing', { value: false });
      ime.dispatchEvent(ev);
    });
    act(() => {
      const endEv = new CompositionEvent('compositionend', { bubbles: true, data: '语音直输' });
      ime.dispatchEvent(endEv);
    });
    const committed1 = ctx.h.frames('remote-window-input').slice(before1).filter((f) => {
      const ev = (f.payload as { event?: { kind?: string; text?: string } } | undefined)?.event;
      return ev?.kind === 'key' && ev.text === '语音直输';
    });
    expect(committed1).toHaveLength(1);

    const before2 = ctx.h.frames('remote-window-input').length;
    act(() => {
      ime.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      ime.value = '失焦前语音';
      window.dispatchEvent(new Event('blur'));
    });
    const committed2 = ctx.h.frames('remote-window-input').slice(before2).filter((f) => {
      const ev = (f.payload as { event?: { kind?: string; text?: string } } | undefined)?.event;
      return ev?.kind === 'key' && ev.text === '失焦前语音';
    });
    expect(committed2).toHaveLength(1);
    expect(ime.value).toBe('');
  } finally {
    ctx.cleanup();
  }
});

it('defers in-progress native IME composition even when the input event omits isComposing and only sends the committed text', async () => {
  const ctx = await mountStreamingMacStageWithShortcuts(target);
  try {
    const ime = ctx.view.container.querySelector('textarea[data-remote-ime-input="true"]') as HTMLTextAreaElement;
    expect(ime).toBeTruthy();
    const before = ctx.h.frames('remote-window-input').length;

    act(() => {
      ime.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      ime.value = 'ni';
      const composingEv = new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'ni' });
      Object.defineProperty(composingEv, 'isComposing', { value: false });
      ime.dispatchEvent(composingEv);
    });
    let sent = ctx.h.frames('remote-window-input').slice(before).filter((f) => {
      const ev = (f.payload as { event?: { kind?: string; text?: string } } | undefined)?.event;
      return ev?.kind === 'key' && Boolean(ev.text);
    });
    expect(sent).toHaveLength(0);
    expect(ime.value).toBe('ni');

    act(() => {
      ime.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你' }));
    });
    sent = ctx.h.frames('remote-window-input').slice(before).filter((f) => {
      const ev = (f.payload as { event?: { kind?: string; text?: string } } | undefined)?.event;
      return ev?.kind === 'key' && Boolean(ev.text);
    });
    expect(sent.map((f) => (f.payload as { event?: { text?: string } }).event?.text)).toEqual(['你']);

    // A new composition starts a new commit epoch: typing the same character
    // twice quickly must send it twice instead of being swallowed by dedupe.
    act(() => {
      ime.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      ime.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '你' }));
    });
    sent = ctx.h.frames('remote-window-input').slice(before).filter((f) => {
      const ev = (f.payload as { event?: { kind?: string; text?: string } } | undefined)?.event;
      return ev?.kind === 'key' && Boolean(ev.text);
    });
    expect(sent.map((f) => (f.payload as { event?: { text?: string } }).event?.text)).toEqual(['你', '你']);
  } finally {
    ctx.cleanup();
  }
});

it('retains IME verification echo for Chatterfly AX probes, deduplicates back-to-back voice commits, and clears on keydown/compositionstart/timer/paste', async () => {
  const ctx = await mountStreamingMacStageWithShortcuts(target);
  try {
    const ime = ctx.view.container.querySelector('textarea[data-remote-ime-input="true"]') as HTMLTextAreaElement;
    expect(ime).toBeTruthy();

    // First voice insertText commit keeps value echoed in textarea for AX verification.
    const before1 = ctx.h.frames('remote-window-input').length;
    ime.value = '第一句';
    act(() => {
      ime.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '第一句' }));
    });
    expect(ime.value).toBe('第一句');
    const sent1 = ctx.h.frames('remote-window-input').slice(before1).filter((f) => {
      const ev = (f.payload as { event?: { kind?: string; text?: string } } | undefined)?.event;
      return ev?.kind === 'key' && ev.text;
    });
    expect(sent1).toHaveLength(1);
    expect((sent1[0].payload as { event?: { text?: string } }).event?.text).toBe('第一句');

    // Back-to-back voice insertText appends onto echoed text -> only delta is sent once.
    const before2 = ctx.h.frames('remote-window-input').length;
    ime.value = '第一句第二句';
    act(() => {
      ime.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '第二句' }));
    });
    expect(ime.value).toBe('第二句');
    const sent2 = ctx.h.frames('remote-window-input').slice(before2).filter((f) => {
      const ev = (f.payload as { event?: { kind?: string; text?: string } } | undefined)?.event;
      return ev?.kind === 'key' && ev.text;
    });
    expect(sent2).toHaveLength(1);
    expect((sent2[0].payload as { event?: { text?: string } }).event?.text).toBe('第二句');

    // Subsequent keydown clears echo before sending/passing the key.
    fireEvent.keyDown(ime, { key: 'a', code: 'KeyA' });
    expect(ime.value).toBe('');

    // compositionstart also clears any active echo.
    ime.value = '待清理';
    act(() => {
      ime.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '待清理' }));
    });
    expect(ime.value).toBe('待清理');
    act(() => {
      ime.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    });
    expect(ime.value).toBe('');
    act(() => {
      ime.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '' }));
    });

    // Intercepted Cmd+V paste populates verification echo and timer clears it after 1500ms.
    ctx.emitInterceptedKey({
      phase: 'down',
      key: 'v',
      code: 'KeyV',
      metaKey: true,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      clipboardText: '粘贴语音验证',
    });
    expect(ime.value).toBe('粘贴语音验证');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(ime.value).toBe('');
  } finally {
    ctx.cleanup();
  }
});

it('shows pre-stream floating launch choice for virtual display and app windows without starting in current tab', async () => {
  stubMacStreamPlayback();
  const h = harness();
  const onLaunchFloating = vi.fn();
  const virtualTemplate = {
    streamTargetId: 'app-window:0:display:virtual:600x720',
    capture: { displayId: 0, displayBoundsTopLeftPx: { x: 0, y: 0, width: 600, height: 800 } },
    videoTarget: {
      kind: 'desktop-display',
      pid: 0,
      windowId: 'display:virtual:600x720',
      appBundleId: 'com.zterm.virtual-display',
      title: '触控扩展屏',
      windowBoundsTopLeftPx: { x: 0, y: 0, width: 600, height: 800 },
    },
    inputTarget: { kind: 'desktop-display', pid: 0, windowId: 'display:virtual:600x720' },
  } as RemoteWindowStreamTargetManifest;
  const appWin = {
    streamTargetId: 'app-window:42:9',
    inputTarget: { kind: 'macos-window', targetId: 'app-window:42:9' },
    inputRoute: 'os-event',
    focusPolicy: 'bring-to-focus',
    videoTarget: {
      kind: 'app-window',
      ownerName: 'Notes',
      title: 'Notes',
      pid: 42,
      windowId: '9',
      windowBoundsTopLeftPx: { x: 10, y: 10, width: 480, height: 640 },
    },
  } as RemoteWindowStreamTargetManifest;
  const hostEndpoint = {
    bridgeHost: '192.168.0.10',
    bridgePort: 3333,
    streamControl: {
      schemaVersion: 1,
      revision: 1,
      digest: 'sha256:test',
      virtualDisplayPresets: [{ label: '800×1066', width: 800, height: 1066 }],
      fields: [],
      encoderGroups: [],
    },
  };
  const { getByTestId, getByRole } = render(
    <MacRemoteWindowStage
      open
      embedded
      persistKey="prestream-float-choice-test"
      thumbHostKey="prestream-float-choice-test"
      hostEndpoint={hostEndpoint as any}
      transport={h.transport}
      onLaunchTargetInFloatingWindow={onLaunchFloating}
      onClose={() => {}}
    />,
  );
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  h.emit({ type: 'remote-window-targets-response', payload: { targets: [virtualTemplate, appWin] } });

  expect(getByTestId('mac-stream-source-picker-card')).toBeTruthy();
  expect(getByTestId('mac-picker-launch-mode-tab')).toBeTruthy();
  expect(getByTestId('mac-picker-launch-mode-floating')).toBeTruthy();

  fireEvent.click(getByTestId('mac-picker-launch-mode-floating'));
  fireEvent.click(getByTestId('mac-picker-virtual-600x720'));
  expect(onLaunchFloating).toHaveBeenCalledTimes(1);
  expect(onLaunchFloating).toHaveBeenLastCalledWith(
    expect.objectContaining({
      contentWidth: 600,
      contentHeight: 720,
      target: expect.objectContaining({ streamTargetId: 'app-window:0:display:virtual:600x720' }),
    }),
  );
  expect(h.frames('remote-window-stream-start-v2-request')).toHaveLength(0);

  fireEvent.click(getByRole('button', { name: 'Notes' }));
  expect(onLaunchFloating).toHaveBeenCalledTimes(2);
  expect(onLaunchFloating).toHaveBeenLastCalledWith(
    expect.objectContaining({
      contentWidth: 480,
      contentHeight: 640,
      target: expect.objectContaining({ streamTargetId: 'app-window:42:9' }),
    }),
  );
  expect(h.frames('remote-window-stream-start-v2-request')).toHaveLength(0);
});

it('keeps live stream connected with zero startStream calls when toggling isFloatingWindow and defaults appScaleMode to actual', async () => {
  expect(MAC_REMOTE_WINDOW_STAGE_STORAGE_TABLE.appScaleMode.read()).toBe('actual');
  stubMacStreamPlayback();
  const h = harness();
  let menuState: MacPanelTargetMenuState | null = null;
  const view = render(
    <MacRemoteWindowStage
      open
      embedded
      isFloatingWindow={false}
      persistKey="zero-reconnect-float-toggle-test"
      thumbHostKey="zero-reconnect-float-toggle-test"
      transport={h.transport}
      onPanelTargetMenuStateChange={(s) => { menuState = s; }}
      onClose={() => {}}
    />,
  );
  await act(async () => { await vi.advanceTimersByTimeAsync(200); });
  h.emit({ type: 'remote-window-targets-response', payload: { targets: [target] } });
  act(() => { menuState?.editCurrentGroup?.(); });
  fireEvent.click(view.getByRole('button', { name: 'Fixture' }));
  const startsBefore = h.frames('remote-window-stream-start-v2-request');
  expect(startsBefore).toHaveLength(1);
  const startPayload = startsBefore[0]!.payload;
  await act(async () => h.emit({
    type: 'remote-window-stream-offer-v2',
    payload: { ...startPayload, offer: { type: 'offer', sdp: 'fixture' } },
  }));

  // Toggle normal -> floating -> normal in-place: zero extra startStream calls.
  view.rerender(
    <MacRemoteWindowStage
      open
      embedded
      isFloatingWindow={true}
      persistKey="zero-reconnect-float-toggle-test"
      thumbHostKey="zero-reconnect-float-toggle-test"
      transport={h.transport}
      onPanelTargetMenuStateChange={(s) => { menuState = s; }}
      onClose={() => {}}
    />,
  );
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  view.rerender(
    <MacRemoteWindowStage
      open
      embedded
      isFloatingWindow={false}
      persistKey="zero-reconnect-float-toggle-test"
      thumbHostKey="zero-reconnect-float-toggle-test"
      transport={h.transport}
      onPanelTargetMenuStateChange={(s) => { menuState = s; }}
      onClose={() => {}}
    />,
  );
  await act(async () => { await vi.advanceTimersByTimeAsync(100); });
  expect(h.frames('remote-window-stream-start-v2-request')).toHaveLength(1);
});
