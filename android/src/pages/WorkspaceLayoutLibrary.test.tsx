// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadWorkspaceLayout, saveWorkspaceLayout } from '../lib/workspace-persistence';
import { setQuadLayout } from '../lib/workspace-split-tree';
import { WorkspaceHomeCloudLayouts, WorkspaceLayoutLibrary } from './WorkspaceLayoutLibrary';

const layout = { panes: [{ id: 'a', size: 1, activeTabId: 't', tabs: [{ id: 't', sessionId: 'terminal' }] }], activePaneId: 'a' };
const quad = setQuadLayout({
  activePaneId: 'a',
  panes: [
    layout.panes[0]!,
    { id: 'b', size: 1, activeTabId: 't2', tabs: [{ id: 't2', sessionId: 'terminal-2' }] },
  ],
}, 'left');

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function open(onLoad = vi.fn()) {
  render(<WorkspaceLayoutLibrary layout={layout} onLoad={onLoad} />);
  return within(screen.getByRole('group', { name: '保存和加载布局' }));
}

it('saves a named snapshot and confirms before replacing an existing one', () => {
  saveWorkspaceLayout('原布局', quad);
  const library = open();
  const name = library.getByRole('textbox', { name: '布局名称' });
  fireEvent.change(name, { target: { value: ' 新布局 ' } });
  fireEvent.click(library.getByRole('button', { name: '保存布局' }));
  expect(loadWorkspaceLayout('新布局')).toEqual(layout);
  expect(library.getByRole('button', { name: '新布局' })).toBeTruthy();
  fireEvent.change(name, { target: { value: '原布局' } });
  fireEvent.click(library.getByRole('button', { name: '保存布局' }));
  expect(loadWorkspaceLayout('原布局')).toEqual(quad);
  fireEvent.click(library.getByRole('button', { name: '取消覆盖' }));
  expect(loadWorkspaceLayout('原布局')).toEqual(quad);
  fireEvent.click(library.getByRole('button', { name: '保存布局' }));
  expect(loadWorkspaceLayout('原布局')).toEqual(quad);
  fireEvent.click(library.getByRole('button', { name: '确认覆盖' }));
  expect(loadWorkspaceLayout('原布局')).toEqual(layout);
});

it('hands off one independent snapshot per tap with no intermediate dialog', () => {
  saveWorkspaceLayout('办公', quad);
  const onLoad = vi.fn();
  const library = open(onLoad);
  expect(onLoad).not.toHaveBeenCalled();
  fireEvent.click(library.getByRole('button', { name: '办公' }));
  expect(onLoad).toHaveBeenCalledWith(quad);
  expect(onLoad).toHaveBeenCalledOnce();
  onLoad.mock.calls[0]![0].panes.length = 0;
  expect(loadWorkspaceLayout('办公')).toEqual(quad);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('keeps the name after a storage error and reports the failure', () => {
  const library = open();
  vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw new Error('空间不足'); });
  fireEvent.change(library.getByRole('textbox'), { target: { value: '布局' } });
  fireEvent.click(library.getByRole('button', { name: '保存布局' }));
  expect(library.getByDisplayValue('布局')).toBeTruthy();
  expect(library.getByRole('alert').textContent).toContain('空间不足');
  expect(loadWorkspaceLayout('布局')).toBeNull();
});

it('survives keyboard resize without a modal or losing the name', () => {
  const library = open();
  fireEvent.change(library.getByRole('textbox'), { target: { value: '草稿' } });
  fireEvent(window, new Event('resize'));
  expect(screen.getByDisplayValue('草稿')).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('supports local rename/delete and cloud CRUD upload, download, rename, and delete', async () => {
  const fetchMock = vi.spyOn(globalThis, 'fetch');
  const cloudRecord = {
    schemaVersion: 1,
    id: 'cloud-1',
    name: 'CloudDesk',
    primaryItemId: 't',
    items: [
      {
        id: 't',
        host: { daemonHostId: 'daemon-1', hostname: 'studio.local', displayName: 'Studio' },
        target: { kind: 'terminal', sessionName: 'terminal', backend: 'tmux' },
      },
    ],
    version: 1,
    contentHash: 'abc123',
    updatedAt: 1000,
  };
  let remoteList = [cloudRecord];
  fetchMock.mockImplementation(async (url, init) => {
    const method = init?.method ?? 'GET';
    const targetUrl = String(url);
    if (method === 'GET' && targetUrl.endsWith('/api/layouts')) {
      return new Response(JSON.stringify({ ok: true, layouts: remoteList }), { status: 200 });
    }
    if (method === 'GET' && targetUrl.endsWith('/api/layouts/cloud-1')) {
      return new Response(JSON.stringify({ ok: true, layout: remoteList[0] }), { status: 200 });
    }
    if (method === 'PUT' && targetUrl.endsWith('/api/layouts/cloud-1')) {
      const body = JSON.parse(String(init?.body)) as { name: string };
      remoteList = [{ ...remoteList[0]!, name: body.name, version: 2 }];
      return new Response(JSON.stringify({ ok: true, layout: remoteList[0] }), { status: 200 });
    }
    if (method === 'DELETE' && targetUrl.includes('/api/layouts/cloud-1')) {
      remoteList = [];
      return new Response(JSON.stringify({ ok: true, deletedId: 'cloud-1' }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: false, error: { code: 'unexpected', message: 'unexpected' } }), { status: 500 });
  });

  saveWorkspaceLayout('OldName', layout);
  const onLoad = vi.fn();
  render(
    <WorkspaceLayoutLibrary
      layout={layout}
      onLoad={onLoad}
      relayBaseUrl="https://relay.example.com/relay/"
      relayAccessToken="tok-123"
    />,
  );
  const lib = within(screen.getByRole('group', { name: '保存和加载布局' }));

  // Local rename & delete
  fireEvent.click(lib.getByRole('button', { name: '重命名 OldName' }));
  fireEvent.change(lib.getByRole('textbox', { name: '重命名 OldName' }), { target: { value: 'NewName' } });
  fireEvent.click(lib.getByRole('button', { name: '保存名称' }));
  expect(lib.getByRole('button', { name: 'NewName' })).toBeTruthy();

  // Wait for cloud layout list
  expect(await lib.findByText(/CloudDesk/)).toBeTruthy();
  fireEvent.click(lib.getByRole('button', { name: '下载 CloudDesk' }));
  await vi.waitFor(() => expect(onLoad).toHaveBeenCalled());

  fireEvent.click(lib.getByRole('button', { name: '云端重命名 CloudDesk' }));
  fireEvent.change(lib.getByRole('textbox', { name: '云端重命名 CloudDesk' }), { target: { value: 'CloudDeskV2' } });
  fireEvent.click(lib.getByRole('button', { name: '确定' }));
  expect(await lib.findByRole('button', { name: '下载 CloudDeskV2' })).toBeTruthy();

  fireEvent.click(lib.getByRole('button', { name: '删除云端 CloudDeskV2' }));
  await vi.waitFor(() => expect(lib.queryByRole('button', { name: '下载 CloudDeskV2' })).toBeNull());

  fireEvent.click(lib.getByRole('button', { name: '删除本地布局 NewName' }));
  expect(loadWorkspaceLayout('NewName')).toBeNull();
});

it('WorkspaceHomeCloudLayouts loads cloud layouts when signed in, applies in one tap, and skips network when signed out', async () => {
  const fetchMock = vi.spyOn(globalThis, 'fetch');
  const onApplyLayout = vi.fn();
  const onOpenSettings = vi.fn();

  // Signed out -> no fetch, prompt visible
  const view = render(
    <WorkspaceHomeCloudLayouts onApplyLayout={onApplyLayout} onOpenSettings={onOpenSettings} />,
  );
  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: '去登录' }));
  expect(onOpenSettings).toHaveBeenCalledOnce();

  // Signed in -> fetches cloud layouts and applies in one tap
  const cloudRecord = {
    schemaVersion: 1,
    id: 'cloud-home-1',
    name: '上三下大工作台',
    primaryItemId: 'i1',
    items: [
      { id: 'i1', host: { daemonHostId: 'd1', displayName: 'Mac Studio' }, target: { kind: 'window', appName: 'Antigravity' } },
      { id: 'i2', host: { daemonHostId: 'd1', displayName: 'Mac Studio' }, target: { kind: 'terminal', sessionName: 'main', backend: 'tmux' } },
    ],
    version: 3,
    contentHash: 'hash-home',
    updatedAt: 2000,
  };
  fetchMock.mockImplementation(async (url) => {
    const targetUrl = String(url);
    if (targetUrl.endsWith('/api/layouts')) {
      return new Response(JSON.stringify({ ok: true, layouts: [cloudRecord] }), { status: 200 });
    }
    if (targetUrl.endsWith('/api/layouts/cloud-home-1')) {
      return new Response(JSON.stringify({ ok: true, layout: cloudRecord }), { status: 200 });
    }
    return new Response(JSON.stringify({ ok: false }), { status: 404 });
  });

  view.rerender(
    <WorkspaceHomeCloudLayouts
      relayBaseUrl="https://relay.example.com/relay/"
      relayAccessToken="tok-abc"
      onApplyLayout={onApplyLayout}
      onOpenSettings={onOpenSettings}
    />,
  );
  const card = await screen.findByTestId('workspace-home-cloud-card-cloud-home-1');
  expect(card.textContent).toContain('上三下大工作台');
  fireEvent.click(card);
  await vi.waitFor(() => expect(onApplyLayout).toHaveBeenCalledOnce());
  expect(onApplyLayout.mock.calls[0]![1]).toBe('上三下大工作台');
  expect(onApplyLayout.mock.calls[0]![0].quadLayout).toBe('bottom');
  expect(loadWorkspaceLayout('上三下大工作台')).toBeTruthy();
});

it('updates an existing saved preset in one click to include cross-host streams', () => {
  saveWorkspaceLayout('macstudio', quad);
  const mixedLayout = {
    activePaneId: 'm1',
    quadLayout: 'bottom' as const,
    panes: [
      { id: 'm1', size: 0.5, activeTabId: 'tm1', tabs: [{ id: 'tm1', sessionId: 'tm1', content: { kind: 'stream' as const, connectionRef: 'mac-host', targetRef: 'app-window:1:10', ownerName: 'Chrome', title: 'Chrome' } }] },
      { id: 'w1', size: 0.5, activeTabId: 'tw1', tabs: [{ id: 'tw1', sessionId: 'tw1', content: { kind: 'stream' as const, connectionRef: 'win-host', targetRef: 'app-window:0:display:1', title: '全屏桌面' } }] },
    ],
  };
  render(<WorkspaceLayoutLibrary layout={mixedLayout} onLoad={vi.fn()} />);
  const lib = within(screen.getByRole('group', { name: '保存和加载布局' }));
  fireEvent.click(lib.getByRole('button', { name: '更新本地布局 macstudio' }));
  const saved = loadWorkspaceLayout('macstudio');
  expect(saved?.panes).toHaveLength(2);
  expect(saved?.panes[1]?.tabs[0]?.content).toMatchObject({
    kind: 'stream',
    connectionRef: 'win-host',
    targetRef: 'app-window:0:display:1',
  });
});
