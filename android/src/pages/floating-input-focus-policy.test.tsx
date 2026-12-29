// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ACTIVE_INPUT_DOCK_POLICY_TABLE,
  FLOATING_FOCUS_TRANSITION_TABLE,
  decideActiveInputDockOwner,
  reduceFloatingInputFocus,
} from './floating-input-focus-policy';
import {
  FloatingDockBinding,
  WorkspaceControls,
  WorkspaceControlsProvider,
  WorkspaceDockBinding,
} from '../components/terminal/WorkspaceControls';
import type { RemoteWindowBottomDocksProps } from '../components/terminal/RemoteWindowBottomDocks';
import type { RemoteWindowStreamTargetManifest } from '../lib/types';

function makeTarget(id: string, title: string): RemoteWindowStreamTargetManifest {
  return {
    streamTargetId: id,
    streamMode: 'interactive',
    capture: {
      source: 'ScreenCaptureKit',
      coordinateSpace: 'windows-top-left-px',
      displayBoundsTopLeftPx: { x: 0, y: 0, width: 1280, height: 720 },
    },
    videoTarget: {
      kind: 'app-window',
      pid: 1,
      windowId: id,
      appBundleId: 'com.test.app',
      ownerName: title,
      title,
      windowBoundsTopLeftPx: { x: 0, y: 0, width: 1280, height: 720 },
      cropRectTopLeftPx: { x: 0, y: 0, width: 1280, height: 720 },
    },
    inputTarget: { kind: 'app-window', targetId: id },
    focusPolicy: 'window',
    inputRoute: 'direct',
  } as unknown as RemoteWindowStreamTargetManifest;
}

function makeDockProps(sessionId: string, streamId: string, targetId: string, sendInput: RemoteWindowBottomDocksProps['sendInput']): RemoteWindowBottomDocksProps {
  const target = makeTarget(targetId, targetId);
  return {
    activeSessionId: sessionId,
    streamId,
    activeTarget: target,
    targets: [target],
    imeOpen: false,
    bottomInsetPx: 0,
    bottomChromeInsetPx: 0,
    pasteShortcut: 'ctrl+v',
    quickBarExpanded: false,
    onToggleQuickBar: vi.fn(),
    quickBarPillButtonRef: createRef<HTMLButtonElement>(),
    quickBarPillHandlers: {} as RemoteWindowBottomDocksProps['quickBarPillHandlers'],
    suppressQuickBarPillClickRef: { current: false },
    quickBarDockRef: createRef<HTMLDivElement>(),
    suppressBackgroundCloseUntilRef: { current: 0 },
    onRequestKeyboard: vi.fn(),
    onSelectTarget: vi.fn(),
    sendInput,
    renderStreamQuickBar: () => null,
  };
}

describe('floating-input-focus-policy', () => {
  afterEach(() => {
    cleanup();
  });

  it('decides active dock owner from declarative table and respects table swaps', () => {
    expect(decideActiveInputDockOwner({
      floatingMode: 'expanded',
      floatingFocused: false,
      hasFloatingDock: true,
      hasWorkspaceDock: true,
      workspaceBlocked: false,
      shellOverlayBlocked: false,
    })).toBe('floating');

    expect(decideActiveInputDockOwner({
      floatingMode: 'window',
      floatingFocused: true,
      hasFloatingDock: true,
      hasWorkspaceDock: true,
      workspaceBlocked: false,
      shellOverlayBlocked: false,
    })).toBe('floating');

    expect(decideActiveInputDockOwner({
      floatingMode: 'window',
      floatingFocused: false,
      hasFloatingDock: true,
      hasWorkspaceDock: true,
      workspaceBlocked: false,
      shellOverlayBlocked: false,
    })).toBe('workspace');

    expect(decideActiveInputDockOwner({
      floatingMode: 'orb',
      floatingFocused: true,
      hasFloatingDock: true,
      hasWorkspaceDock: true,
      workspaceBlocked: false,
      shellOverlayBlocked: false,
    })).toBe('workspace');

    expect(decideActiveInputDockOwner({
      floatingMode: 'expanded',
      floatingFocused: true,
      hasFloatingDock: true,
      hasWorkspaceDock: true,
      workspaceBlocked: false,
      shellOverlayBlocked: true,
    })).toBe('none');

    // Table-swap proof
    const swapped = ACTIVE_INPUT_DOCK_POLICY_TABLE.map((row) =>
      row.floatingMode === 'expanded' ? { ...row, owner: 'workspace' as const } : row,
    );
    expect(decideActiveInputDockOwner({
      floatingMode: 'expanded',
      floatingFocused: true,
      hasFloatingDock: true,
      hasWorkspaceDock: true,
      workspaceBlocked: false,
      shellOverlayBlocked: false,
    }, swapped)).toBe('workspace');
  });

  it('reduces floating focus transitions from declarative table and respects table swaps', () => {
    expect(reduceFloatingInputFocus(false, 'open-floating', 'window')).toBe(true);
    expect(reduceFloatingInputFocus(true, 'interact-workspace', 'window')).toBe(false);
    expect(reduceFloatingInputFocus(true, 'interact-workspace', 'expanded')).toBe(true);
    expect(reduceFloatingInputFocus(false, 'interact-floating', 'window')).toBe(true);
    expect(reduceFloatingInputFocus(true, 'minimize-orb', 'orb')).toBe(false);
    expect(reduceFloatingInputFocus(true, 'close', 'closed')).toBe(false);

    const swapped = FLOATING_FOCUS_TRANSITION_TABLE.map((row) =>
      row.event === 'minimize-orb' ? { ...row, nextFocused: 'true' as const } : row,
    );
    expect(reduceFloatingInputFocus(false, 'minimize-orb', 'orb', swapped)).toBe(true);
  });

  it('mounts exactly one RemoteWindowBottomDocks at a time and routes input to floating vs workspace cleanly', () => {
    const wsSend = vi.fn();
    const floatSend = vi.fn();
    const wsDock = makeDockProps('sess-ws', 'stream-ws', 'target-ws', wsSend);
    const floatDock = makeDockProps('sess-float', 'stream-float', 'target-float', floatSend);

    const { rerender } = render(
      <WorkspaceControlsProvider
        blocked={false}
        shellOverlayBlocked={false}
        floatingMode="window"
        floatingFocused={true}
        onLayout={vi.fn()}
      >
        <WorkspaceDockBinding {...wsDock} />
        <FloatingDockBinding {...floatDock} />
        <WorkspaceControls />
      </WorkspaceControlsProvider>,
    );

    // Floating focused: EXACTLY ONE dock, mounted in zIndex:170 unified layer.
    expect(screen.getAllByTestId('remote-window-input-fav-toggle-pill')).toHaveLength(1);
    const layer = screen.getByTestId('workspace-floating-unified-dock-layer');
    expect(layer.style.zIndex).toBe('170');

    // Open composer and send -> routes ONLY to floating session.
    fireEvent.click(screen.getByTestId('remote-window-input-fav-toggle-pill'));
    const input = screen.getByTestId('remote-window-standalone-input');
    fireEvent.change(input, { target: { value: 'hello unified' } });
    fireEvent.click(screen.getByTestId('remote-window-standalone-send'));
    expect(floatSend).toHaveBeenCalledWith('sess-float', expect.objectContaining({
      streamId: 'stream-float',
      targetId: 'target-float',
      event: expect.objectContaining({ kind: 'key', text: 'hello unified' }),
    }));
    expect(wsSend).not.toHaveBeenCalled();

    // Tapping background workspace -> single dock switches immediately to workspace session.
    floatSend.mockClear();
    rerender(
      <WorkspaceControlsProvider
        blocked={false}
        shellOverlayBlocked={false}
        floatingMode="window"
        floatingFocused={false}
        onLayout={vi.fn()}
      >
        <WorkspaceDockBinding {...wsDock} />
        <FloatingDockBinding {...floatDock} />
        <WorkspaceControls />
      </WorkspaceControlsProvider>,
    );
    expect(screen.getAllByTestId('remote-window-input-fav-toggle-pill')).toHaveLength(1);
    expect(screen.queryByTestId('workspace-floating-unified-dock-layer')).toBeNull();

    fireEvent.click(screen.getByTestId('remote-window-input-fav-toggle-pill'));
    const wsInput = screen.getByTestId('remote-window-standalone-input');
    fireEvent.change(wsInput, { target: { value: 'hello workspace' } });
    fireEvent.click(screen.getByTestId('remote-window-standalone-send'));
    expect(wsSend).toHaveBeenCalledWith('sess-ws', expect.objectContaining({
      streamId: 'stream-ws',
      targetId: 'target-ws',
      event: expect.objectContaining({ kind: 'key', text: 'hello workspace' }),
    }));
    expect(floatSend).not.toHaveBeenCalled();

    // Minimizing to orb keeps single dock on workspace.
    rerender(
      <WorkspaceControlsProvider
        blocked={false}
        shellOverlayBlocked={false}
        floatingMode="orb"
        floatingFocused={false}
        onLayout={vi.fn()}
      >
        <WorkspaceDockBinding {...wsDock} />
        <FloatingDockBinding {...floatDock} />
        <WorkspaceControls />
      </WorkspaceControlsProvider>,
    );
    expect(screen.getAllByTestId('remote-window-input-fav-toggle-pill')).toHaveLength(1);
    expect(screen.queryByTestId('workspace-floating-unified-dock-layer')).toBeNull();
  });
});
