// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

const mockAddListener = vi.hoisted(() => vi.fn());
vi.mock('@capacitor/app', () => ({
  App: {
    addListener: mockAddListener,
  },
}));

import { dispatchWorkspaceEditorBack, useWorkspaceEditorBack } from './useWorkspaceEditorBack';
import { useRemoteWindowBackNavigation } from '../components/terminal/useRemoteWindowBackNavigation';

afterEach(() => {
  cleanup();
  mockAddListener.mockReset();
});

it('owns one history entry through step changes, uses latest callback and releases on close', async () => {
  history.replaceState({ page: 'terminal' }, '');
  const old = vi.fn();
  const latest = vi.fn();
  const view = renderHook(({ open, back }) => useWorkspaceEditorBack(open, false, back), {
    initialProps: { open: true, back: old }, wrapper: StrictMode,
  });
  const entry = history.state;
  expect(entry).not.toEqual({ page: 'terminal' });
  view.rerender({ open: true, back: latest });
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(old).not.toHaveBeenCalled();
  expect(latest).toHaveBeenCalledTimes(1);
  act(() => history.back());
  await waitFor(() => expect(latest).toHaveBeenCalledTimes(2));
  expect(history.state).toEqual(entry);
  view.rerender({ open: false, back: latest });
  await waitFor(() => expect(history.state).toEqual({ page: 'terminal' }));
  expect(dispatchWorkspaceEditorBack()).toBe(false);
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(latest).toHaveBeenCalledTimes(2);
});

it('does not reinsert an entry when hardware back closes the editor', async () => {
  history.replaceState({ page: 'terminal' }, '');
  const back = vi.fn((): void => { view.rerender(false); });
  const view = renderHook((open) => useWorkspaceEditorBack(open, false, back), { initialProps: true });
  act(() => history.back());
  await waitFor(() => expect(back).toHaveBeenCalledTimes(1));
  expect(history.state).toEqual({ page: 'terminal' });
  expect(dispatchWorkspaceEditorBack()).toBe(false);
});

it('suppresses embedded remote-window backButton and Escape listeners when ownedByWorkspaceBack is true', async () => {
  let backListener: (() => boolean | void) | null = null;
  mockAddListener.mockImplementation(async (_event: string, cb: () => boolean | void) => {
    backListener = cb;
    return { remove: vi.fn() };
  });
  const exitLocalStream = vi.fn();
  const lockedToolbarRef = { current: null };

  const owned = renderHook(() => useRemoteWindowBackNavigation({
    active: true,
    ownedByWorkspaceBack: true,
    lockedToolbarRef,
    fullscreen: false,
    shrinkFullscreen: vi.fn(),
    exitLocalStream,
  }));
  expect(mockAddListener).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: 'Escape' });
  expect(exitLocalStream).not.toHaveBeenCalled();
  owned.unmount();

  const standalone = renderHook(() => useRemoteWindowBackNavigation({
    active: true,
    ownedByWorkspaceBack: false,
    lockedToolbarRef,
    fullscreen: false,
    shrinkFullscreen: vi.fn(),
    exitLocalStream,
  }));
  await waitFor(() => expect(mockAddListener).toHaveBeenCalledWith('backButton', expect.any(Function)));
  act(() => { backListener?.(); });
  expect(exitLocalStream).toHaveBeenCalledTimes(1);
  standalone.unmount();
});
