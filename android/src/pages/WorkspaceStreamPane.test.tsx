// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceStreamPane } from './WorkspaceStreamPane';

afterEach(() => { cleanup(); vi.useRealTimers(); });

it('keeps the pending control authoritative beyond 12 seconds and accepts late recovery', async () => {
  vi.useFakeTimers();
  const host = { id: 'host', daemonHostId: 'studio' };
  const onPrepareStreamHost = vi.fn(() => 'ctl');
  const requestTargets = vi.fn(async () => ({ targets: [] }));
  const pane = (state: string, lastError?: string) => <WorkspaceStreamPane {...{
    slot: 'book/pane', content: { kind: 'stream', connectionRef: 'host', targetRef: 'window' },
    workspaceHosts: [host], workspaceControls: state ? [{ ...host, id: 'ctl', state, lastError }] : [],
    overlay: { requestTargets }, onPrepareStreamHost,
    renderRemoteWindow: vi.fn(), onRequestRemoteWindowStreamStart: vi.fn(), select: vi.fn(),
  } as unknown as ComponentProps<typeof WorkspaceStreamPane>} />;
  const view = render(pane(''));
  expect(screen.queryByRole('alert')).toBeNull();
  act(() => vi.advanceTimersByTime(13000));
  expect(screen.getByRole('alert').textContent).toBe('连接主机超时');
  view.rerender(pane('connecting'));
  act(() => vi.advanceTimersByTime(20000));
  expect(screen.queryByRole('alert')).toBeNull();
  view.rerender(pane('disconnected', '网络不可用'));
  expect(screen.getByRole('alert').textContent).toBe('网络不可用');
  await act(async () => view.rerender(pane('connected')));
  expect(requestTargets).toHaveBeenCalledWith('ctl');
  expect(screen.getByRole('alert').textContent).toContain('上次的窗口已关闭');
  expect(onPrepareStreamHost).toHaveBeenCalledTimes(1);
});
