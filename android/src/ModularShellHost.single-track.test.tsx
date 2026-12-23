// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ModularShellHost,
  resolveSingleTrackSurface,
  SINGLE_TRACK_SURFACE_TABLE,
  type SingleTrackShellSurface,
  type SingleTrackSurfaceSpec,
} from './ModularShellHost';

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe('ModularShellHost single-track real workspace', () => {
  it('resolves workspace and monitor surfaces from table and reacts to table swaps', () => {
    expect(resolveSingleTrackSurface('workspace')).toEqual({
      workspaceBlocked: false,
      monitorVisible: false,
    });
    expect(resolveSingleTrackSurface('monitor')).toEqual({
      workspaceBlocked: true,
      monitorVisible: true,
    });
    const swappedTable: Readonly<Record<SingleTrackShellSurface, SingleTrackSurfaceSpec>> = Object.freeze({
      workspace: Object.freeze({ workspaceBlocked: true, monitorVisible: true }),
      monitor: Object.freeze({ workspaceBlocked: false, monitorVisible: false }),
    });
    expect(resolveSingleTrackSurface('workspace', swappedTable)).toEqual({
      workspaceBlocked: true,
      monitorVisible: true,
    });
    expect(SINGLE_TRACK_SURFACE_TABLE.workspace.monitorVisible).toBe(false);
  });

  it('boots directly into the real workspace without mocks or dual-track buttons and toggles Monitor cleanly', async () => {
    render(<ModularShellHost singleTrack viewportOverride={{ widthPx: 390, heightPx: 844 }} />);

    const home = await screen.findByTestId('workspace-home');
    expect(home).toBeTruthy();
    expect(screen.queryByTestId('mock-tui-stage')).toBeNull();
    expect(screen.queryByTestId('mock-stream-stage')).toBeNull();
    expect(screen.queryByTestId('enter-modular-shell-btn')).toBeNull();

    fireEvent.click(screen.getByTestId('workspace-home-monitor'));
    await waitFor(() => {
      expect(screen.getByTestId('single-track-monitor-overlay')).toBeTruthy();
    });
    // Real workspace stays mounted while Monitor is open.
    expect(screen.getByTestId('workspace-home')).toBe(home);

    fireEvent.click(screen.getByTestId('single-track-return-workspace-btn'));
    await waitFor(() => {
      expect(screen.queryByTestId('single-track-monitor-overlay')).toBeNull();
    });
    expect(screen.getByTestId('workspace-home')).toBe(home);
  });
});
