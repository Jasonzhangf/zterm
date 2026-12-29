// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
} from './WorkspaceControls';
import { RemoteWindowOverlayController } from './RemoteWindowOverlayController';
import { WorkspaceFloatingWindowOverlay } from '../../pages/WorkspaceFloatingWindowOverlay';
import type { RemoteWindowBottomDocksProps } from './RemoteWindowBottomDocks';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';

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

    // Floating focused: EXACTLY ONE dock, mounted in zIndex:170 unified layer OUTSIDE [data-workspace-controls].
    expect(screen.getAllByTestId('remote-window-input-fav-toggle-pill')).toHaveLength(1);
    const layer = screen.getByTestId('workspace-floating-unified-dock-layer');
    expect(layer.style.zIndex).toBe('170');
    expect(layer.closest('[data-workspace-controls]')).toBeNull();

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

  it('reports floating dock occlusion changes and clears to 0 when leaving floating owner', () => {
    const onOcclusion = vi.fn();
    const floatDock = makeDockProps('sess-float', 'stream-float', 'target-float', vi.fn());
    const wsDock = makeDockProps('sess-ws', 'stream-ws', 'target-ws', vi.fn());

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
        <WorkspaceControls onFloatingDockOcclusionChange={onOcclusion} />
      </WorkspaceControlsProvider>,
    );

    const layer = screen.getByTestId('workspace-floating-unified-dock-layer');
    expect(layer.closest('[data-workspace-controls]')).toBeNull();
    expect(onOcclusion).toHaveBeenCalled();

    onOcclusion.mockClear();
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
        <WorkspaceControls onFloatingDockOcclusionChange={onOcclusion} />
      </WorkspaceControlsProvider>,
    );
    expect(onOcclusion).toHaveBeenCalledWith(0);
  });

  it('lifts WorkspaceFloatingWindowOverlay above keyboardInsetPx + bottomDockOcclusionPx in window and expanded modes', () => {
    const entries = [{ key: 'ws1::p1', workspaceId: 'ws1', paneId: 'p1', title: 'Win' }];
    const { rerender } = render(
      <WorkspaceFloatingWindowOverlay
        entries={entries}
        activeKey="ws1::p1"
        mode="expanded"
        viewportWidth={390}
        viewportHeight={844}
        stableViewportHeight={844}
        keyboardInsetPx={320}
        bottomDockOcclusionPx={180}
        onSelectSource={vi.fn()}
        onDispatchEvent={vi.fn()}
      />,
    );

    const expandedWin = screen.getByTestId('workspace-floating-window');
    expect(expandedWin.style.bottom).toBe('320px');
    expect(expandedWin.style.height).toBe('auto');
    expect(screen.getByTestId('workspace-floating-body').style.paddingBottom).toBe('180px');

    rerender(
      <WorkspaceFloatingWindowOverlay
        entries={entries}
        activeKey="ws1::p1"
        mode="window"
        viewportWidth={390}
        viewportHeight={844}
        stableViewportHeight={844}
        keyboardInsetPx={320}
        bottomDockOcclusionPx={180}
        onSelectSource={vi.fn()}
        onDispatchEvent={vi.fn()}
      />,
    );
    const floatWin = screen.getByTestId('workspace-floating-window');
    const topPx = Number.parseFloat(floatWin.style.top);
    const heightPx = Number.parseFloat(floatWin.style.height);
    expect(topPx + heightPx).toBeLessThanOrEqual(844 - 320 - 180 - 8 + 1);
  });

  it('renders unified quick strip, file/image attach, dispatches input, and keeps corners open when floatingInputOwner is true and workspaceFocused is false', async () => {
    const target = makeTarget('target-float', 'FloatWin');
    const sendInput = vi.fn();
    const onImagePaste = vi.fn();
    const onFileAttach = vi.fn();
    const requestTargets = vi.fn(async () => ({ requestId: 'req-1', targets: [target] }));
    const startStream = vi.fn(async (_sessionId: string, _target: RemoteWindowStreamTargetManifest, streamId: string) => ({
      streamId,
      mediaStream: { id: streamId } as MediaStream,
      started: {
        requestId: 'start-1',
        streamId,
        targetId: target.streamTargetId,
        videoTarget: target.videoTarget,
        width: 1280,
        height: 720,
      } as never,
    }));

    render(
      <WorkspaceControlsProvider
        blocked={false}
        shellOverlayBlocked={false}
        floatingMode="window"
        floatingFocused={true}
        onLayout={vi.fn()}
      >
        <RemoteWindowOverlayController
          workspacePane
          workspaceFocused={false}
          floatingInputOwner
          workspaceSlotId="ws1::p1"
          activeSessionId="sess-float"
          requestTargets={requestTargets}
          startStream={startStream}
          sendInput={sendInput}
          onImagePaste={onImagePaste}
          onFileAttach={onFileAttach}
          pendingStreamLaunchIntent={{ nonce: 1, sessionId: 'sess-float', target }}
          renderStreamQuickBar={() => null}
        />
        <WorkspaceControls />
      </WorkspaceControlsProvider>,
    );

    await waitFor(() => expect(startStream).toHaveBeenCalled());
    const layer = screen.getByTestId('workspace-floating-unified-dock-layer');
    expect(layer.closest('[data-workspace-controls]')).toBeNull();
    expect(screen.getByTestId('remote-window-quickbar-toggle-pill')).toBeTruthy();
    expect(screen.getByTestId('remote-window-input-fav-toggle-pill')).toBeTruthy();
    expect(screen.getByTestId('remote-window-bottom-quick-phrases')).toBeTruthy();
    expect(screen.getByTestId('remote-window-quick-strip-image')).toBeTruthy();
    expect(screen.getByTestId('remote-window-quick-strip-file')).toBeTruthy();

    // Open tools corner and confirm it stays open despite workspaceFocused=false.
    fireEvent.click(screen.getByTestId('remote-window-quickbar-toggle-pill'));
    expect(screen.getByTestId('remote-window-corner-panel-tools')).toBeTruthy();

    // Open input corner and send text -> must NOT throw 输入连接未就绪 and MUST invoke sendInput.
    fireEvent.click(screen.getByTestId('remote-window-input-fav-toggle-pill'));
    const input = screen.getByTestId('remote-window-standalone-input');
    fireEvent.change(input, { target: { value: 'float-ok' } });
    fireEvent.click(screen.getByTestId('remote-window-standalone-send'));
    await waitFor(() => {
      expect(sendInput).toHaveBeenCalledWith('sess-float', expect.objectContaining({
        targetId: 'target-float',
        event: expect.objectContaining({ kind: 'key', text: 'float-ok' }),
      }));
    });
    expect(screen.queryByTestId('remote-window-input-error')).toBeNull();
  });
});
