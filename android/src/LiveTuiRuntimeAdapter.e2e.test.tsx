// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WORKSPACE_PROFILE_KEY, type WorkspaceProfile } from '@zterm/shared/workspace/workspace-profile';
import { ModularShellHost } from './ModularShellHost';
import { STORAGE_KEYS, type Host } from './lib/types';
import { SessionProvider, useSession } from './contexts/SessionContext';
import { useLiveTuiRuntimePort } from './LiveTuiRuntimeAdapter';
import { DEFAULT_BRIDGE_SETTINGS } from './lib/bridge-settings';

const catalog = vi.hoisted(() => ({ host: null as Host | null }));
vi.mock('./hooks/useHostStorage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./hooks/useHostStorage')>();
  return { useHostStorage: () => {
    const storage = actual.useHostStorage();
    return catalog.host ? { ...storage, hosts: [catalog.host] } : storage;
  } };
});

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
  readonly frames: Array<Record<string, unknown>> = [];
  closeCalls = 0;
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
    this.frames.push(frame);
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
    this.closeCalls += 1;
    this.readyState = ProtocolFaithfulMuxWebSocket.CLOSED;
    this.emit('close', { code, reason, wasClean: true });
  }
}

const originalWebSocket = globalThis.WebSocket;

beforeEach(() => {
  catalog.host = null;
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


const routeHost: Host = {
  id: 'profile-route-host', createdAt: 1, name: 'Route host',
  bridgeHost: '127.0.0.1', bridgePort: 3001, daemonHostId: 'mac-studio-daemon',
  sessionName: 'default', authToken: 'old-token', authType: 'password', tags: [], pinned: false,
};

// A public adapter consumer retains SessionProvider while the saved host catalog
// changes, as it does when a user edits connection settings.
function ProfileRouteConsumer({ host }: { host: Host }) {
  const ctx = useSession();
  const runtime = useLiveTuiRuntimePort({ bridgeSettings: DEFAULT_BRIDGE_SETTINGS, setBridgeSettings: () => ({ ok: true, settings: DEFAULT_BRIDGE_SETTINGS, persistedKeys: [] }) });
  const [error, setError] = React.useState('');
  React.useEffect(() => {
    localStorage.setItem(STORAGE_KEYS.HOSTS, JSON.stringify([host]));
  }, [host]);
  return <>
    <button onClick={() => runtime.workspaceProfile.save('1x1')}>Save route profile</button>
    <button onClick={() => {
      try { runtime.workspaceProfile.restore(); setError(''); }
      catch (e) { setError(String(e)); }
    }}>Restore route profile</button>
    <button onClick={() => ctx.sendInput(ctx.state.activeSessionId!, 'route-input\r')}>Send route input</button>
    <output data-testid="original-route-compatible">{String(ctx.isSessionTransportRouteCompatible('old-route-session', routeHost))}</output>
    <output data-testid="route-error">{error}</output>
    <output data-testid="route-session">{ctx.state.activeSessionId}</output>
    <output data-testid="route-state">{ctx.state.sessions.find(s => s.id === ctx.state.activeSessionId)?.state}</output>
    <output data-testid="route-title">{ctx.state.sessions.find(s => s.id === ctx.state.activeSessionId)?.title}</output>
  </>;
}

function routeFixture(host: Host) {
  return <SessionProvider appForegroundActive bridgeSettings={DEFAULT_BRIDGE_SETTINGS}>
    <ProfileRouteConsumer host={host} />
  </SessionProvider>;
}

function hasRouteInput(socket: ProtocolFaithfulMuxWebSocket) {
  return socket.frames.some(frame => {
    if (frame.type !== 'mux-channel-message') return false;
    const { message } = frame.payload as { message: { type: string; payload: string | { data?: string } } };
    return message.type === 'input' && (message.payload === 'route-input\r'
      || (typeof message.payload === 'object' && message.payload.data === 'route-input\r'));
  });
}

async function startRouteFixture(host = routeHost) {
  catalog.host = host;
  localStorage.setItem(STORAGE_KEYS.HOSTS, JSON.stringify([host]));
  localStorage.setItem(STORAGE_KEYS.OPEN_TABS, JSON.stringify([{
    hostId: host.id, connectionName: host.name,
    ...host, sessionId: 'old-route-session', createdAt: 1,
  }]));
  localStorage.setItem(STORAGE_KEYS.ACTIVE_SESSION, 'old-route-session');
  const view = render(routeFixture(host));
  await waitFor(() => expect(ProtocolFaithfulMuxWebSocket.instances.some(socket => socket.frames.some(
    frame => frame.type === 'mux-channel-open',
  ))).toBe(true));
  fireEvent.click(screen.getByText('Send route input'));
  await waitFor(() => expect(ProtocolFaithfulMuxWebSocket.instances.some(hasRouteInput)).toBe(true));
  fireEvent.click(screen.getByText('Save route profile'));
  const profile = JSON.parse(localStorage.getItem(WORKSPACE_PROFILE_KEY)!) as WorkspaceProfile;
  profile.panes[0].tabs[0].title = 'Saved route title';
  localStorage.setItem(WORKSPACE_PROFILE_KEY, JSON.stringify(profile));
  const socket = ProtocolFaithfulMuxWebSocket.instances.find(hasRouteInput)!;
  socket.frames.length = 0;
  return { view, socket };
}

describe('Profile restore route and persistence public consumer', () => {
  it('keeps the healthy physical connection and applies the saved title when the route is unchanged', async () => {
    const { socket } = await startRouteFixture();
    const count = ProtocolFaithfulMuxWebSocket.instances.length;
    fireEvent.click(screen.getByText('Restore route profile'));
    fireEvent.click(screen.getByText('Send route input'));
    await waitFor(() => expect(hasRouteInput(socket)).toBe(true));
    expect(ProtocolFaithfulMuxWebSocket.instances).toHaveLength(count);
    expect(socket.closeCalls).toBe(0);
    expect(screen.getByTestId('route-title').textContent).toBe('Saved route title');
    expect(screen.getByTestId('route-session').textContent).toBe('old-route-session');
  });

  it.each([
    ['token', { authToken: 'rotated-token' }],
    ['endpoint', { bridgePort: 3002 }],
    ['route policy', { transportMode: 'websocket' as const }],
  ])('opens a new physical connection for changed %s and carries input on it', async (_label, changes) => {
    const { view, socket } = await startRouteFixture();
    const updatedHost = { ...routeHost, ...changes };
    localStorage.setItem(STORAGE_KEYS.HOSTS, JSON.stringify([updatedHost]));
    catalog.host = updatedHost;
    view.rerender(routeFixture(updatedHost));
    await screen.findByText('Restore route profile');
    fireEvent.click(screen.getByText('Restore route profile'));
    await waitFor(() => expect(socket.closeCalls).toBe(1));
    await waitFor(() => expect(ProtocolFaithfulMuxWebSocket.instances.some(candidate => candidate !== socket
      && candidate.frames.some(frame => frame.type === 'mux-channel-open'))).toBe(true));
    await waitFor(() => expect(screen.getByTestId('route-state').textContent).toBe('connected'));
    fireEvent.click(screen.getByText('Send route input'));
    await waitFor(() => expect(ProtocolFaithfulMuxWebSocket.instances.some(candidate => candidate !== socket && hasRouteInput(candidate))).toBe(true));
    const replacement = ProtocolFaithfulMuxWebSocket.instances.find(candidate => candidate !== socket && hasRouteInput(candidate))!;
    expect(new URL(replacement.url).searchParams.get('token')).toBe(updatedHost.authToken);
    if ('bridgePort' in changes) expect(replacement.url).toContain(':3002');
    expect(hasRouteInput(socket)).toBe(false);
    expect(screen.getByTestId('route-title').textContent).toBe('Saved route title');
    expect(protocolErrors).toEqual([]);
  });

  it('restores a saved tab using the newly preferred LAN candidate', async () => {
    const candidates = ['192.168.50.10', '192.168.50.11'].map(host => ({
      id: `lan:${host}`, kind: 'lan' as const, host, port: 3001,
      authRequired: true, lastSeenAt: '2026-12-03T00:00:00Z',
    }));
    const host = { ...routeHost, relayEndpointCandidates: candidates };
    const { view, socket } = await startRouteFixture(host);
    expect(new URL(socket.url).hostname).toBe(candidates[0].host);

    const updatedHost = { ...host, relayEndpointCandidates: [candidates[1], candidates[0]] };
    catalog.host = updatedHost;
    view.rerender(routeFixture(updatedHost));
    fireEvent.click(screen.getByText('Restore route profile'));
    await waitFor(() => expect(socket.closeCalls).toBe(1));
    await waitFor(() => expect(screen.getByTestId('route-state').textContent).toBe('connected'));
    fireEvent.click(screen.getByText('Send route input'));
    await waitFor(() => expect(ProtocolFaithfulMuxWebSocket.instances.find(socket => (
      hasRouteInput(socket) && new URL(socket.url).hostname === candidates[1].host
    ))).toBeDefined());
    expect(hasRouteInput(socket)).toBe(false);
    expect(protocolErrors).toEqual([]);
  });

  it.each([STORAGE_KEYS.OPEN_TABS, STORAGE_KEYS.ACTIVE_SESSION])('preserves the original runtime, channel, route and cold records when %s fails', async (key) => {
    const { view, socket } = await startRouteFixture();
    const updatedHost = { ...routeHost, authToken: 'rotated-token', bridgePort: 3002 };
    localStorage.setItem(STORAGE_KEYS.HOSTS, JSON.stringify([updatedHost]));
    catalog.host = updatedHost;
    view.rerender(routeFixture(updatedHost));
    const previousTabs = localStorage.getItem(STORAGE_KEYS.OPEN_TABS);
    const previousFocus = localStorage.getItem(STORAGE_KEYS.ACTIVE_SESSION);
    const socketCount = ProtocolFaithfulMuxWebSocket.instances.length;
    const beforeFrames = socket.frames.length;
    const setItem = localStorage.setItem;
    const blockedWrite = vi.spyOn(localStorage, 'setItem').mockImplementation(function (this: Storage, name, value) {
      if (name === key) throw new Error('route persistence denied');
      setItem.call(this, name, value);
    });
    try { fireEvent.click(screen.getByText('Restore route profile')); }
    finally { blockedWrite.mockRestore(); }
    expect(screen.getByTestId('route-error').textContent).toContain('route persistence denied');
    expect(localStorage.getItem(STORAGE_KEYS.OPEN_TABS)).toBe(previousTabs);
    expect(localStorage.getItem(STORAGE_KEYS.ACTIVE_SESSION)).toBe(previousFocus);
    expect(socket.closeCalls).toBe(0);
    expect(screen.getByTestId('original-route-compatible').textContent).toBe('true');
    expect(ProtocolFaithfulMuxWebSocket.instances).toHaveLength(socketCount);
    expect(socket.frames.slice(beforeFrames).filter(frame => frame.type === 'mux-channel-close')).toEqual([]);
    fireEvent.click(screen.getByText('Send route input'));
    await waitFor(() => expect(hasRouteInput(socket)).toBe(true));
    expect(screen.getByTestId('route-session').textContent).toBe('old-route-session');
    // Cold provider consumes the previous durable tab/focus records. Current
    // saved credentials still belong to the normal startup route resolver.
    view.unmount();
    render(routeFixture(updatedHost));
    await waitFor(() => expect(screen.getByTestId('route-state').textContent).toBe('connected'));
    expect(screen.getByTestId('route-session').textContent).toBe(previousFocus);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.OPEN_TABS)!)[0].sessionId).toBe(previousFocus);
    expect(protocolErrors).toEqual([]);
  });
});
