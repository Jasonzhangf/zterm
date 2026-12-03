// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WORKSPACE_PROFILE_KEY, type WorkspaceProfile } from '@zterm/shared/workspace/workspace-profile';
import { ModularShellHost } from '../../ModularShellHost';
import { STORAGE_KEYS } from '../types';

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const receivedClientFrames: Array<Record<string, unknown>> = [];
const protocolErrors: string[] = [];

class ProtocolFaithfulMuxWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: ProtocolFaithfulMuxWebSocket[] = [];

  readonly url: string;
  readyState = ProtocolFaithfulMuxWebSocket.CONNECTING;
  onopen: ((event?: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: ((event?: Event) => void) | null = null;
  onclose: ((event?: CloseEvent) => void) | null = null;
  private readonly openChannels = new Set<string>();
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
    ProtocolFaithfulMuxWebSocket.instances.push(this);
    queueMicrotask(() => {
      if (this.readyState === ProtocolFaithfulMuxWebSocket.CONNECTING) {
        this.readyState = ProtocolFaithfulMuxWebSocket.OPEN;
        this.emit('open', {});
      }
    });
  }

  addEventListener(type: string, listener: (event: unknown) => void) {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (event: unknown) => void) {
    this.listeners.get(type)?.delete(listener);
  }

  private emit(type: string, event: unknown) {
    if (type === 'open') this.onopen?.(event as Event);
    if (type === 'message') this.onmessage?.(event as MessageEvent);
    if (type === 'error') this.onerror?.(event as Event);
    if (type === 'close') this.onclose?.(event as CloseEvent);
    for (const listener of Array.from(this.listeners.get(type) ?? [])) {
      listener(event);
    }
  }

  private sendServerFrame(frame: Record<string, unknown>) {
    queueMicrotask(() => {
      if (this.readyState !== ProtocolFaithfulMuxWebSocket.OPEN) return;
      this.emit('message', { data: JSON.stringify(frame) });
    });
  }

  send(data: string | ArrayBuffer) {
    if (typeof data !== 'string') return;
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(data) as Record<string, unknown>;
    } catch {
      return;
    }
    receivedClientFrames.push(frame);
    const type = frame.type as string;
    const payload = (frame.payload ?? {}) as Record<string, unknown>;

    if (type === 'mux-hello') {
      this.sendServerFrame({
        type: 'mux-ready',
        payload: {
          version: 1,
          daemonHostId: 'mac-studio-daemon',
          capabilities: {
            version: 1,
            channelEnvelope: true,
            targetMessages: true,
          },
        },
      });
      return;
    }

    if (type === 'mux-channel-open') {
      const channelId = String(payload.channelId ?? '');
      // Delay mux-channel-opened slightly to reproduce real network latency
      // between mux-ready and mux-channel-opened (verifies no mux-channel-message
      // leaks while channel.state === 'opening').
      setTimeout(() => {
        if (this.readyState !== ProtocolFaithfulMuxWebSocket.OPEN) return;
        this.openChannels.add(channelId);
        this.sendServerFrame({
          type: 'mux-channel-opened',
          payload: {
            channelId,
            sessionName: String(payload.sessionName ?? 'default'),
            backend: 'tmux',
          },
        });

        const lineText = 'zterm-live-ok$ echo connected';
        this.sendServerFrame({
          type: 'mux-channel-message',
          payload: {
            channelId,
            message: {
              type: 'buffer-sync',
              payload: {
                revision: 1,
                totalLines: 1,
                startIndex: 0,
                endIndex: 1,
                cols: 80,
                rows: 24,
                cursorX: lineText.length,
                cursorY: 0,
                cursorKeysApp: false,
                lines: [{ i: 0, t: lineText }],
              },
            },
          },
        });
      }, 30);
      return;
    }

    if (type === 'mux-channel-message') {
      const channelId = String(payload.channelId ?? '');
      if (!this.openChannels.has(channelId)) {
        const msg = `mux channel ${channelId} is not open`;
        protocolErrors.push(msg);
        this.sendServerFrame({
          type: 'mux-error',
          payload: {
            code: 'mux_unknown_channel',
            message: msg,
            channelId,
          },
        });
        return;
      }

      const inner = (payload.message ?? {}) as Record<string, unknown>;
      const innerType = inner.type as string;
      const innerPayload = (inner.payload ?? {}) as Record<string, unknown>;
      if (
        innerType === 'buffer-sync-subscribe' ||
        innerType === 'buffer-range-request' ||
        innerType === 'buffer-sync-request'
      ) {
        const lineText = 'zterm-live-ok$ echo connected';
        this.sendServerFrame({
          type: 'mux-channel-message',
          payload: {
            channelId,
            message: {
              type: 'buffer-sync',
              payload: {
                revision: 2,
                totalLines: 1,
                startIndex: 0,
                endIndex: 1,
                cols: 80,
                rows: 24,
                cursorX: lineText.length,
                cursorY: 0,
                cursorKeysApp: false,
                requestId: innerPayload.requestId,
                lines: [{ i: 0, t: lineText }],
              },
            },
          },
        });
      }
      return;
    }

    if (type === 'mux-ping') {
      const sentAt = typeof payload.sentAt === 'number' ? payload.sentAt : Date.now();
      this.sendServerFrame({
        type: 'mux-pong',
        payload: { sentAt, receivedAt: Date.now() },
      });
    }
  }

  close(code = 1000, reason = 'closed') {
    if (this.readyState === ProtocolFaithfulMuxWebSocket.CLOSED) return;
    this.readyState = ProtocolFaithfulMuxWebSocket.CLOSED;
    this.emit('close', { code, reason, wasClean: true });
  }
}

const originalWebSocket = globalThis.WebSocket;

beforeEach(() => {
  receivedClientFrames.length = 0;
  protocolErrors.length = 0;
  ProtocolFaithfulMuxWebSocket.instances.length = 0;
  globalThis.WebSocket = ProtocolFaithfulMuxWebSocket as unknown as typeof WebSocket;
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  globalThis.WebSocket = originalWebSocket;
});

describe('LiveTuiRuntimeAdapter real mux protocol E2E (React.StrictMode)', () => {
  it('restores the selected tab through mux under React.StrictMode and sends input on its channel', async () => {
    window.localStorage.clear();
    window.localStorage.setItem(
      STORAGE_KEYS.HOSTS,
      JSON.stringify([
        {
          id: 'host-mac-studio',
          createdAt: 1700000000000,
          name: 'Mac Studio',
          bridgeHost: '127.0.0.1',
          bridgePort: 3001,
          sessionName: 'default',
          authType: 'password',
          tags: [],
          pinned: false,
        },
        {
          id: 'saved-lab',
          createdAt: 1700000000000,
          name: 'Lab',
          bridgeHost: '127.0.0.1',
          bridgePort: 3002,
          sessionName: 'new-tab-target',
          authType: 'password',
          tags: [],
          pinned: false,
        },
      ]),
    );
    window.localStorage.setItem(
      STORAGE_KEYS.OPEN_TABS,
      JSON.stringify([
        {
          sessionId: 'persisted-tab-1',
          hostId: 'host-mac-studio',
          connectionName: 'Mac Studio',
          bridgeHost: '127.0.0.1',
          bridgePort: 3001,
          sessionName: 'default',
          title: 'default',
          createdAt: 1700000000000,
        },
        {
          sessionId: 'persisted-tab-2',
          hostId: 'host-mac-studio',
          connectionName: 'Mac Studio',
          bridgeHost: '127.0.0.1',
          bridgePort: 3001,
          sessionName: 'workbench',
          title: 'workbench',
          createdAt: 1700000000001,
        },
      ]),
    );
    window.localStorage.setItem(STORAGE_KEYS.ACTIVE_SESSION, 'persisted-tab-2');

    render(
      <React.StrictMode>
        <ModularShellHost viewportOverride={{ widthPx: 1280, heightPx: 800 }} />
      </React.StrictMode>,
    );

    const liveStage = await screen.findByTestId('live-tui-terminal-stage', undefined, {
      timeout: 4500,
    });
    expect(liveStage.querySelector('.wterm')).toBeTruthy();

    await waitFor(
      () => {
        expect(screen.getByTestId('corner-trigger-tl').textContent).toContain('TUI · 实时');
        expect(screen.queryByTestId('live-tui-connection-banner')).toBeNull();
        expect(liveStage.textContent).toContain('zterm-live-ok$ echo connected');
      },
      { timeout: 3000 },
    );

    expect(protocolErrors).toEqual([]);
    const selectedChannel = receivedClientFrames
      .filter((frame) => frame.type === 'mux-channel-open')
      .map((frame) => frame.payload as { channelId: string; sessionName: string })
      .find((payload) => payload.sessionName === 'workbench');
    expect(selectedChannel?.channelId).toBe('channel:persisted-tab-2');

    fireEvent.click(screen.getByTestId('corner-trigger-br'));
    fireEvent.change(screen.getByTestId('tui-command-input'), { target: { value: 'pwd' } });
    fireEvent.click(screen.getByTestId('tui-send-command-btn'));

    await waitFor(() => {
      const hasPwd = receivedClientFrames.some((f) => {
        if (f.type !== 'mux-channel-message') return false;
        const p = f.payload as
          | { channelId?: string; message?: { type?: string; payload?: string | { data?: string } } }
          | undefined;
        if (!p || p.channelId !== selectedChannel?.channelId || p.message?.type !== 'input') return false;
        const inputPayload = p.message.payload;
        return inputPayload === 'pwd\r' || (typeof inputPayload === 'object' && inputPayload?.data === 'pwd\r');
      });
      expect(hasPwd).toBe(true);
    });

    fireEvent.click(screen.getByTestId('corner-trigger-tl'));
    fireEvent.click(screen.getByTestId('switch-layout-2x1'));
    expect(screen.getByTestId('shell-center-stage').getAttribute('data-layout')).toBe('2x1');
    fireEvent.click(screen.getByTestId('corner-trigger-tl'));
    fireEvent.click(screen.getByRole('button', { name: '保存工作台' }));
    expect(screen.getByText('工作台已保存。')).toBeTruthy();
    const saved = localStorage.getItem(WORKSPACE_PROFILE_KEY)!;
    const profile = JSON.parse(saved) as WorkspaceProfile;
    expect(profile.panes[0].activeTabId).toBe('tab-2');
    expect(profile.gridLayout).toBe('2x1');
    expect(saved).not.toContain('persisted-tab');
    expect(saved).not.toContain('authToken');

    const target = profile.panes[0].tabs[0].target;
    if (target.type !== 'remote-tui') throw new Error('Expected saved terminal tab');
    target.hostId = 'missing-host';
    localStorage.setItem(WORKSPACE_PROFILE_KEY, JSON.stringify(profile));
    fireEvent.click(screen.getByRole('button', { name: '恢复工作台' }));
    expect(screen.getByText(/请先添加.*使用的主机/)).toBeTruthy();
    expect(localStorage.getItem(STORAGE_KEYS.ACTIVE_SESSION)).toBe('persisted-tab-2');

    target.hostId = 'host-mac-studio';
    profile.panes[0].activeTabId = 'tab-1';
    profile.panes[0].tabs[0].title = 'Saved tab title';
    localStorage.setItem(WORKSPACE_PROFILE_KEY, JSON.stringify(profile));
    const previousTabList = localStorage.getItem(STORAGE_KEYS.OPEN_TABS);
    for (const key of [STORAGE_KEYS.OPEN_TABS, STORAGE_KEYS.ACTIVE_SESSION]) {
      const setItem = localStorage.setItem;
      const blockedWrite = vi.spyOn(localStorage, 'setItem').mockImplementation(function (this: Storage, name, value) {
        if (name === key) throw new Error('test legacy tab write failed');
        return setItem.call(this, name, value);
      });
      try {
        fireEvent.click(screen.getByRole('button', { name: '恢复工作台' }));
      } finally {
        blockedWrite.mockRestore();
      }
      expect(screen.getByText(/test legacy tab write failed/)).toBeTruthy();
      expect(localStorage.getItem(STORAGE_KEYS.OPEN_TABS)).toBe(previousTabList);
      expect(localStorage.getItem(STORAGE_KEYS.ACTIVE_SESSION)).toBe('persisted-tab-2');
      expect(liveStage.textContent).toContain('zterm-live-ok$ echo connected');
    }
    fireEvent.click(screen.getByTestId('switch-layout-1x1'));
    expect(screen.getByTestId('shell-center-stage').getAttribute('data-layout')).toBe('1x1');
    fireEvent.click(screen.getByTestId('corner-trigger-tl'));
    fireEvent.click(screen.getByRole('button', { name: '恢复工作台' }));
    await waitFor(() => expect(localStorage.getItem(STORAGE_KEYS.ACTIVE_SESSION)).toBe('persisted-tab-1'));
    await waitFor(() => expect(receivedClientFrames.some((frame) => (
      frame.type === 'mux-channel-open'
      && (frame.payload as { sessionName?: string }).sessionName === 'default'
    ))).toBe(true));
    expect(screen.getByText('工作台已恢复。')).toBeTruthy();
    expect(screen.getByTestId('shell-center-stage').getAttribute('data-layout')).toBe('2x1');
    fireEvent.click(screen.getByTestId('corner-trigger-tr'));
    expect(screen.getByTestId('tui-live-session-persisted-tab-1').textContent).toContain('Saved tab title');
    fireEvent.click(screen.getByRole('button', { name: '收起' }));
    fireEvent.click(screen.getByTestId('corner-trigger-tl'));

    fireEvent.click(screen.getByRole('button', { name: '新建 Tab' }));
    fireEvent.click(screen.getByRole('button', { name: '终端' }));
    expect(screen.getByText('选择主机')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '返回' }));
    expect(screen.getByText('选择类型')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(localStorage.getItem(STORAGE_KEYS.ACTIVE_SESSION)).toBe('persisted-tab-1');

    function chooseLab() {
      fireEvent.click(screen.getByRole('button', { name: '新建 Tab' }));
      fireEvent.click(screen.getByRole('button', { name: '终端' }));
      fireEvent.click(screen.getByRole('button', { name: 'Lab · new-tab-target' }));
    }
    chooseLab();
    const readTabs = () => JSON.parse(localStorage.getItem(STORAGE_KEYS.OPEN_TABS) || '[]');
    await waitFor(() => expect(readTabs()).toHaveLength(3));
    const newTab = readTabs().find((tab: { sessionName: string }) => tab.sessionName === 'new-tab-target');
    expect(newTab.hostId).toBe('saved-lab');
    await waitFor(() => expect(receivedClientFrames.some((frame) => (
      frame.type === 'mux-channel-open'
      && (frame.payload as { sessionName?: string }).sessionName === 'new-tab-target'
    ))).toBe(true));

    fireEvent.click(screen.getByTestId('corner-trigger-tl'));
    chooseLab();
    expect(readTabs()).toHaveLength(3);
    expect(localStorage.getItem(STORAGE_KEYS.ACTIVE_SESSION)).toBe(newTab.sessionId);
    fireEvent.click(screen.getByTestId('corner-trigger-tl'));
    fireEvent.click(screen.getByRole('button', { name: '保存工作台' }));
    expect(screen.getByText('工作台已保存。')).toBeTruthy();
  });
});
