// @vitest-environment jsdom
import { useState } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BUSINESS_FLOATING_WINDOW_TRANSITIONS,
  CLOSED_BUSINESS_FLOATING_STATE,
  WorkspaceFloatingWindowOverlay,
  computeAspectLockedFloatingBox,
  extractFloatingTargetIdentity,
  matchFloatingCandidate,
  readPersistedBusinessFloatingGeometry,
  readPersistedBusinessFloatingState,
  reduceBusinessFloatingWindowMode,
  writePersistedBusinessFloatingState,
  type BusinessFloatingEvent,
  type BusinessFloatingMode,
  type BusinessFloatingOpenMode,
  type BusinessFloatingTransitionRow,
} from './WorkspaceFloatingWindowOverlay';

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

function Harness() {
  const [state, setState] = useState<{
    mode: BusinessFloatingMode;
    lastOpenMode: BusinessFloatingOpenMode;
    activeKey: string;
  }>({
    mode: 'window',
    lastOpenMode: 'window',
    activeKey: 'ws-1::pane-landscape',
  });

  const dispatch = (event: Exclude<BusinessFloatingEvent, 'detach' | 'detach-orb' | 'switch-source'>) => {
    setState((prev) => {
      const next = reduceBusinessFloatingWindowMode(prev, event);
      return {
        mode: next.mode,
        lastOpenMode: next.lastOpenMode,
        activeKey: next.clearTarget ? '' : prev.activeKey,
      };
    });
  };

  return state.mode === 'closed' ? (
    <div data-testid="floating-closed">closed</div>
  ) : (
    <WorkspaceFloatingWindowOverlay
      entries={[
        {
          key: 'ws-1::pane-landscape',
          workspaceId: 'ws-1',
          paneId: 'pane-landscape',
          title: '桌面 16:9',
          sourceAspect: 16 / 9,
        },
        {
          key: 'ws-2::pane-portrait',
          workspaceId: 'ws-2',
          paneId: 'pane-portrait',
          title: '微信竖屏',
          subtitle: '窗口串流 · Android 主机',
          sourceAspect: 9 / 16,
        },
      ]}
      activeKey={state.activeKey}
      mode={state.mode}
      viewportWidth={1000}
      viewportHeight={900}
      onSelectSource={(key) => setState((prev) => ({ ...prev, activeKey: key }))}
      onDispatchEvent={dispatch}
      streamContent={<div data-testid="persistent-live-stream">LIVE</div>}
    />
  );
}

describe('BusinessFloatingWindowFSM (table-driven)', () => {
  it('follows the 3-state transition table across detach, expand, shrink, orb, switch-source, and close', () => {
    const s1 = reduceBusinessFloatingWindowMode({ mode: 'closed', lastOpenMode: 'window' }, 'detach');
    expect(s1).toEqual({ mode: 'window', lastOpenMode: 'window', clearTarget: false });

    const s2 = reduceBusinessFloatingWindowMode(s1, 'expand');
    expect(s2).toEqual({ mode: 'expanded', lastOpenMode: 'expanded', clearTarget: false });

    const s3 = reduceBusinessFloatingWindowMode(s2, 'switch-source');
    expect(s3).toEqual({ mode: 'expanded', lastOpenMode: 'expanded', clearTarget: false });

    const s4 = reduceBusinessFloatingWindowMode(s3, 'minimize-orb');
    expect(s4).toEqual({ mode: 'orb', lastOpenMode: 'expanded', clearTarget: false });

    const s5 = reduceBusinessFloatingWindowMode(s4, 'tap-orb');
    expect(s5).toEqual({ mode: 'expanded', lastOpenMode: 'expanded', clearTarget: false });

    const s6 = reduceBusinessFloatingWindowMode(s5, 'shrink-window');
    expect(s6).toEqual({ mode: 'window', lastOpenMode: 'window', clearTarget: false });

    const s7 = reduceBusinessFloatingWindowMode(s6, 'minimize-orb');
    expect(s7).toEqual({ mode: 'orb', lastOpenMode: 'window', clearTarget: false });

    const s8 = reduceBusinessFloatingWindowMode(s7, 'tap-orb');
    expect(s8).toEqual({ mode: 'window', lastOpenMode: 'window', clearTarget: false });

    const s9 = reduceBusinessFloatingWindowMode(s8, 'close');
    expect(s9).toEqual({ mode: 'closed', lastOpenMode: 'window', clearTarget: true });
  });

  it('changes behavior when the declarative transition table is swapped', () => {
    const customTable: readonly BusinessFloatingTransitionRow[] = [
      { mode: 'closed', event: 'detach', lastOpenMode: null, nextMode: 'expanded', nextLastOpenMode: 'expanded', clearTarget: false },
      ...BUSINESS_FLOATING_WINDOW_TRANSITIONS.slice(1),
    ];
    expect(reduceBusinessFloatingWindowMode({ mode: 'closed', lastOpenMode: 'window' }, 'detach', customTable))
      .toEqual({ mode: 'expanded', lastOpenMode: 'expanded', clearTarget: false });
  });
});

describe('WorkspaceFloatingWindowOverlay', () => {
  it('switches target, updates aspect ratio, keeps ONE persistent live surface across window/expanded/orb, and closes only on ×', () => {
    render(<Harness />);
    const liveSurfaceNode = screen.getByTestId('persistent-live-stream');
    const win = screen.getByTestId('workspace-floating-window') as HTMLElement;
    const initialW = Number.parseInt(win.style.width, 10);
    const initialH = Number.parseInt(win.style.height, 10);
    expect(win.getAttribute('data-floating-mode')).toBe('window');
    expect(initialW).toBeGreaterThan(initialH);

    // Switch source across tabs -> aspect ratio updates dynamically, surface stays mounted, subtitle shown.
    const switcher = screen.getByTestId('workspace-floating-source-switcher') as HTMLSelectElement;
    expect(switcher.options[switcher.selectedIndex]?.textContent).toBe('桌面 16:9');
    fireEvent.change(switcher, {
      target: { value: 'ws-2::pane-portrait' },
    });
    expect(switcher.options[switcher.selectedIndex]?.textContent).toBe('微信竖屏 · 窗口串流 · Android 主机');
    const portraitH = Number.parseInt((screen.getByTestId('workspace-floating-window') as HTMLElement).style.height, 10);
    expect(portraitH).toBeGreaterThan(initialH);
    expect(screen.getByTestId('persistent-live-stream')).toBe(liveSurfaceNode);

    // Resize floating window by dragging handle.
    const handle = screen.getByTestId('workspace-floating-resize-handle');
    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 500, clientY: 500 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 380, clientY: 500 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 380, clientY: 500 });
    const resizedW = Number.parseInt((screen.getByTestId('workspace-floating-window') as HTMLElement).style.width, 10);
    const resizedH = Number.parseInt((screen.getByTestId('workspace-floating-window') as HTMLElement).style.height, 10);
    expect(resizedW).toBeLessThan(initialW);

    // Expand -> stays in the SAME floating business entity (no promote/close button).
    fireEvent.click(screen.getByTestId('workspace-floating-expand'));
    expect(screen.getByTestId('workspace-floating-window').getAttribute('data-floating-mode')).toBe('expanded');
    expect(screen.queryByTestId('workspace-floating-promote')).toBeNull();
    expect(screen.getByTestId('persistent-live-stream')).toBe(liveSurfaceNode);

    // Collapse to orb from expanded -> keeps live surface mounted offscreen with ZTerm icon + label.
    fireEvent.click(screen.getByTestId('workspace-floating-minimize-orb'));
    const orb = screen.getByTestId('workspace-floating-orb');
    const orbIcon = orb.querySelector('img');
    expect(orbIcon?.getAttribute('src')).toBeTruthy();
    expect(orbIcon?.getAttribute('src')).not.toMatch(/^\/assets\//);
    expect(screen.getByTestId('workspace-floating-orb-label').textContent).toBe('微信竖屏');
    expect(screen.getByTestId('persistent-live-stream')).toBe(liveSurfaceNode);

    // Tap orb -> restores expanded (lastOpenMode === 'expanded').
    fireEvent.pointerDown(orb, { pointerId: 2, clientX: 900, clientY: 100 });
    fireEvent.pointerUp(orb, { pointerId: 2, clientX: 900, clientY: 100 });
    expect(screen.getByTestId('workspace-floating-window').getAttribute('data-floating-mode')).toBe('expanded');
    expect(screen.getByTestId('persistent-live-stream')).toBe(liveSurfaceNode);

    // Shrink back to floating window -> keeps exact resized width/height!
    fireEvent.click(screen.getByTestId('workspace-floating-shrink-window'));
    const restored = screen.getByTestId('workspace-floating-window') as HTMLElement;
    expect(restored.getAttribute('data-floating-mode')).toBe('window');
    expect(Number.parseInt(restored.style.width, 10)).toBe(resizedW);
    expect(Number.parseInt(restored.style.height, 10)).toBe(resizedH);
    expect(screen.getByTestId('persistent-live-stream')).toBe(liveSurfaceNode);

    // Only × closes the floating entity.
    fireEvent.click(screen.getByTestId('workspace-floating-close'));
    expect(screen.getByTestId('floating-closed')).toBeTruthy();
  });

  it('dispatches tap-orb directly from orb mode', () => {
    const onDispatchEvent = vi.fn();
    render(
      <WorkspaceFloatingWindowOverlay
        entries={[{ key: 'ws-1::pane-remote', workspaceId: 'ws-1', paneId: 'pane-remote', title: 'MacBook Air', sourceAspect: 16 / 10 }]}
        activeKey="ws-1::pane-remote"
        mode="orb"
        viewportWidth={400}
        viewportHeight={840}
        onSelectSource={vi.fn()}
        onDispatchEvent={onDispatchEvent}
      />,
    );
    const orb = screen.getByTestId('workspace-floating-orb');
    expect(screen.getByTestId('workspace-floating-orb-label').textContent).toBe('MacBook Air');
    fireEvent.pointerDown(orb, { pointerId: 3, clientX: 300, clientY: 120 });
    fireEvent.pointerUp(orb, { pointerId: 3, clientX: 300, clientY: 120 });
    expect(onDispatchEvent).toHaveBeenCalledWith('tap-orb');
  });

  it('locks floating window aspect ratio strictly across horizontal, vertical, diagonal, and clamped resizes', () => {
    const aspect = 16 / 9;
    const minBox = computeAspectLockedFloatingBox({ desiredWidth: 10, aspect, viewportWidth: 400, viewportHeight: 800 });
    const maxBox = computeAspectLockedFloatingBox({ desiredWidth: 1000, aspect, viewportWidth: 400, viewportHeight: 800 });
    expect(Math.abs(minBox.width / minBox.contentHeight - aspect)).toBeLessThanOrEqual(0.03);
    expect(Math.abs(maxBox.width / maxBox.contentHeight - aspect)).toBeLessThanOrEqual(0.03);
    expect(maxBox.width).toBeGreaterThan(minBox.width);

    const { rerender } = render(
      <WorkspaceFloatingWindowOverlay
        entries={[{ key: 'ws-1::pane-16x9', workspaceId: 'ws-1', paneId: 'pane-16x9', title: 'Browser', sourceAspect: aspect }]}
        activeKey="ws-1::pane-16x9"
        mode="window"
        viewportWidth={900}
        viewportHeight={900}
        onSelectSource={vi.fn()}
        onDispatchEvent={vi.fn()}
        streamContent={<div data-testid="ratio-stream">LIVE</div>}
      />,
    );
    const liveNode = screen.getByTestId('ratio-stream');
    const win = screen.getByTestId('workspace-floating-window') as HTMLElement;
    const handle = screen.getByTestId('workspace-floating-resize-handle');
    const readRatio = () => {
      const w = Number.parseInt(win.style.width, 10);
      const h = Number.parseInt(win.style.height, 10) - 36;
      return { w, h, ratio: w / h };
    };

    const start = readRatio();
    expect(Math.abs(start.ratio - aspect)).toBeLessThanOrEqual(0.03);

    // Horizontal drag
    fireEvent.pointerDown(handle, { pointerId: 11, clientX: 400, clientY: 300 });
    fireEvent.pointerMove(handle, { pointerId: 11, clientX: 520, clientY: 300 });
    fireEvent.pointerUp(handle, { pointerId: 11, clientX: 520, clientY: 300 });
    const afterH = readRatio();
    expect(afterH.w).toBeGreaterThan(start.w);
    expect(Math.abs(afterH.ratio - aspect)).toBeLessThanOrEqual(0.03);

    // Pure vertical drag scales width proportionally without distorting ratio
    fireEvent.pointerDown(handle, { pointerId: 12, clientX: 520, clientY: 300 });
    fireEvent.pointerMove(handle, { pointerId: 12, clientX: 520, clientY: 180 });
    fireEvent.pointerUp(handle, { pointerId: 12, clientX: 520, clientY: 180 });
    const afterV = readRatio();
    expect(afterV.w).toBeLessThan(afterH.w);
    expect(Math.abs(afterV.ratio - aspect)).toBeLessThanOrEqual(0.03);

    // Over-dragging past bounds still preserves exact ratio
    fireEvent.pointerDown(handle, { pointerId: 13, clientX: 520, clientY: 180 });
    fireEvent.pointerMove(handle, { pointerId: 13, clientX: 1600, clientY: 1600 });
    fireEvent.pointerUp(handle, { pointerId: 13, clientX: 1600, clientY: 1600 });
    expect(Math.abs(readRatio().ratio - aspect)).toBeLessThanOrEqual(0.03);

    // Updating measuredAspect updates locked ratio while keeping same live surface node
    rerender(
      <WorkspaceFloatingWindowOverlay
        entries={[{ key: 'ws-1::pane-16x9', workspaceId: 'ws-1', paneId: 'pane-16x9', title: 'Browser', sourceAspect: aspect }]}
        activeKey="ws-1::pane-16x9"
        mode="window"
        viewportWidth={900}
        viewportHeight={900}
        measuredAspect={0.5}
        onSelectSource={vi.fn()}
        onDispatchEvent={vi.fn()}
        streamContent={<div data-testid="ratio-stream">LIVE</div>}
      />,
    );
    expect(Math.abs(readRatio().ratio - 0.5)).toBeLessThanOrEqual(0.03);
    expect(screen.getByTestId('ratio-stream')).toBe(liveNode);

    rerender(
      <WorkspaceFloatingWindowOverlay
        entries={[{ key: 'ws-1::pane-16x9', workspaceId: 'ws-1', paneId: 'pane-16x9', title: 'Tall App', sourceAspect: 0.35 }]}
        activeKey="ws-1::pane-16x9"
        mode="window"
        viewportWidth={900}
        viewportHeight={900}
        measuredAspect={0.35}
        onSelectSource={vi.fn()}
        onDispatchEvent={vi.fn()}
        streamContent={<div data-testid="ratio-stream">LIVE</div>}
      />,
    );
    expect(Math.abs(readRatio().ratio - 0.35)).toBeLessThanOrEqual(0.03);
    expect(screen.getByTestId('ratio-stream')).toBe(liveNode);
  });

  it('persists floating/orb state, validates malformed entries, and matches candidate by stable identity fallback', () => {
    const sample = {
      mode: 'orb' as const,
      lastOpenMode: 'window' as const,
      targetKey: 'ws-1::pane-1',
      targetIdentity: extractFloatingTargetIdentity({
        key: 'ws-1::pane-1',
        title: 'Antigravity',
        content: { kind: 'remote-window', hostId: 'studio', targetId: 'win-42', ownerName: 'Antigravity' },
      }),
    };
    writePersistedBusinessFloatingState(sample);
    expect(readPersistedBusinessFloatingState()).toEqual(sample);

    writePersistedBusinessFloatingState({ ...sample, mode: 'expanded', lastOpenMode: 'expanded' });
    expect(readPersistedBusinessFloatingState()).toEqual({ ...sample, mode: 'expanded', lastOpenMode: 'expanded' });

    window.localStorage.setItem('zterm:workspace-floating-window:v1', '{broken-json');
    expect(readPersistedBusinessFloatingState()).toEqual(CLOSED_BUSINESS_FLOATING_STATE);

    window.localStorage.setItem('zterm:workspace-floating-window:v1', JSON.stringify({ mode: 'orb', lastOpenMode: 'window', targetKey: null, targetIdentity: null }));
    expect(readPersistedBusinessFloatingState()).toEqual(CLOSED_BUSINESS_FLOATING_STATE);

    const candidates = [
      { key: 'ws-2::p-host', title: 'Other', content: { kind: 'remote-window', hostId: 'studio', targetId: 'win-99', ownerName: 'Chrome' } },
      { key: 'ws-2::p-target', title: 'Renamed', content: { kind: 'remote-window', hostId: 'studio', targetId: 'win-42', ownerName: 'Antigravity' } },
      { key: 'ws-2::p-owner', title: 'Other2', content: { kind: 'remote-window', hostId: 'air', targetId: 'win-1', ownerName: 'Doubao' } },
      { key: 'ws-2::p-tui', title: 'Shell', hostId: 'daemon:studio-1', session: { daemonHostId: 'studio-1', hostId: 'studio', sessionName: 'dev-main' } },
    ];
    expect(matchFloatingCandidate(candidates, 'ws-2::p-host', null)?.key).toBe('ws-2::p-host');
    expect(matchFloatingCandidate(candidates, 'ws-old::gone', { hostId: 'studio', targetId: 'win-42' })?.key).toBe('ws-2::p-target');
    expect(matchFloatingCandidate(candidates, 'ws-old::gone', { hostId: 'air', ownerName: 'Doubao' })?.key).toBe('ws-2::p-owner');
    expect(matchFloatingCandidate(candidates, 'ws-old::gone', { kind: 'tui', hostId: 'daemon:studio-1', sessionName: 'dev-main' })?.key).toBe('ws-2::p-tui');
    expect(matchFloatingCandidate(candidates, 'ws-old::gone', { kind: 'remote-window', hostId: 'studio', title: 'Renamed' })?.key).toBe('ws-2::p-target');
  });

  it('extracts identity from real WorkspaceContent (connectionRef/targetRef) and Session, refuses cross-machine misbinding and ambiguous recovery', () => {
    const streamIdentity = extractFloatingTargetIdentity({
      key: 'ws-1::pane-1',
      title: 'Doubao',
      hostId: 'daemon:studio-daemon',
      content: {
        kind: 'stream',
        connectionRef: 'conn-studio',
        targetRef: 'app-window:123',
        ownerName: 'Doubao',
        title: 'Doubao',
      },
    });
    expect(streamIdentity).toEqual({
      kind: 'stream',
      hostId: 'daemon:studio-daemon',
      targetId: 'app-window:123',
      ownerName: 'Doubao',
      title: 'Doubao',
    });

    const tuiIdentity = extractFloatingTargetIdentity({
      key: 'ws-1::pane-2',
      title: 'dev-main',
      content: { kind: 'tui', sessionId: 'sess-1', connectionRef: 'conn-studio' },
      session: { daemonHostId: 'studio-daemon', hostId: 'conn-studio', sessionName: 'dev-main' },
    });
    expect(tuiIdentity).toEqual({
      kind: 'tui',
      hostId: 'daemon:studio-daemon',
      title: 'dev-main',
      sessionName: 'dev-main',
    });

    // Cross-machine same-name / same-session / same-title / stale targetKey must NOT misbind
    const crossMachineCandidates = [
      {
        key: 'ws-1::pane-1',
        title: 'Doubao',
        hostId: 'daemon:air-daemon',
        content: { kind: 'stream', connectionRef: 'conn-air', targetRef: 'app-window:123', ownerName: 'Doubao', title: 'Doubao' },
      },
      {
        key: 'ws-1::pane-2',
        title: 'dev-main',
        hostId: 'daemon:air-daemon',
        content: { kind: 'tui', sessionId: 'sess-air', connectionRef: 'conn-air' },
        session: { daemonHostId: 'air-daemon', hostId: 'conn-air', sessionName: 'dev-main' },
      },
    ];
    expect(matchFloatingCandidate(crossMachineCandidates, 'ws-1::pane-1', streamIdentity)).toBeNull();
    expect(matchFloatingCandidate(crossMachineCandidates, 'ws-1::pane-2', tuiIdentity)).toBeNull();
    // Legacy hostless identity must not bind across machines either
    expect(matchFloatingCandidate(crossMachineCandidates, 'ws-old::gone', { title: 'Doubao' })).toBeNull();
    expect(matchFloatingCandidate(crossMachineCandidates, 'ws-old::gone', { sessionName: 'dev-main' })).toBeNull();

    // Ambiguous matches on the SAME machine must NOT recover (including no fallthrough from ambiguous tier)
    const ambiguousSameMachine = [
      {
        key: 'ws-1::pane-a',
        title: 'Doubao - 1',
        hostId: 'daemon:studio-daemon',
        content: { kind: 'stream', connectionRef: 'conn-studio', targetRef: 'app-window:100', ownerName: 'Doubao' },
      },
      {
        key: 'ws-1::pane-b',
        title: 'Doubao - 2',
        hostId: 'daemon:studio-daemon',
        content: { kind: 'stream', connectionRef: 'conn-studio', targetRef: 'app-window:100', ownerName: 'Doubao' },
      },
      {
        key: 'ws-1::pane-c',
        title: 'dev-main',
        hostId: 'daemon:studio-daemon',
        session: { daemonHostId: 'studio-daemon', sessionName: 'dev-main' },
      },
      {
        key: 'ws-1::pane-d',
        title: 'dev-main',
        hostId: 'daemon:studio-daemon',
        session: { daemonHostId: 'studio-daemon', sessionName: 'dev-main' },
      },
    ];
    expect(matchFloatingCandidate(ambiguousSameMachine, 'ws-old::gone', {
      kind: 'stream',
      hostId: 'daemon:studio-daemon',
      targetId: 'app-window:100',
      ownerName: 'Doubao',
      title: 'Doubao - 1',
    })).toBeNull();
    expect(matchFloatingCandidate(ambiguousSameMachine, 'ws-old::gone', {
      kind: 'stream',
      hostId: 'daemon:studio-daemon',
      ownerName: 'Doubao',
    })).toBeNull();
    expect(matchFloatingCandidate(ambiguousSameMachine, 'ws-old::gone', {
      kind: 'tui',
      hostId: 'daemon:studio-daemon',
      sessionName: 'dev-main',
      title: 'dev-main',
    })).toBeNull();
  });

  it('persists and restores floating box width, box position, and orb position across remount', () => {
    const first = render(
      <WorkspaceFloatingWindowOverlay
        entries={[{ key: 'ws-1::pane-1', workspaceId: 'ws-1', paneId: 'pane-1', title: 'Antigravity', sourceAspect: 1 }]}
        activeKey="ws-1::pane-1"
        mode="window"
        viewportWidth={900}
        viewportHeight={900}
        onSelectSource={vi.fn()}
        onDispatchEvent={vi.fn()}
        streamContent={<div>LIVE</div>}
      />,
    );

    const handle = screen.getByTestId('workspace-floating-resize-handle');
    fireEvent.pointerDown(handle, { pointerId: 1, clientX: 400, clientY: 400 });
    fireEvent.pointerMove(handle, { pointerId: 1, clientX: 280, clientY: 400 });
    fireEvent.pointerUp(handle, { pointerId: 1, clientX: 280, clientY: 400 });

    const header = screen.getByTestId('workspace-floating-header');
    fireEvent.pointerDown(header, { pointerId: 2, clientX: 300, clientY: 80 });
    fireEvent.pointerMove(header, { pointerId: 2, clientX: 120, clientY: 160 });
    fireEvent.pointerUp(header, { pointerId: 2, clientX: 120, clientY: 160 });

    first.rerender(
      <WorkspaceFloatingWindowOverlay
        entries={[{ key: 'ws-1::pane-1', workspaceId: 'ws-1', paneId: 'pane-1', title: 'Antigravity', sourceAspect: 1 }]}
        activeKey="ws-1::pane-1"
        mode="orb"
        viewportWidth={900}
        viewportHeight={900}
        onSelectSource={vi.fn()}
        onDispatchEvent={vi.fn()}
        streamContent={<div>LIVE</div>}
      />,
    );

    const orb = screen.getByTestId('workspace-floating-orb');
    fireEvent.pointerDown(orb, { pointerId: 3, clientX: 800, clientY: 100 });
    fireEvent.pointerMove(orb, { pointerId: 3, clientX: 400, clientY: 500 });
    fireEvent.pointerUp(orb, { pointerId: 3, clientX: 400, clientY: 500 });

    const saved = readPersistedBusinessFloatingGeometry();
    expect(saved).not.toBeNull();
    first.unmount();

    render(
      <WorkspaceFloatingWindowOverlay
        entries={[{ key: 'ws-1::pane-1', workspaceId: 'ws-1', paneId: 'pane-1', title: 'Antigravity', sourceAspect: 1 }]}
        activeKey="ws-1::pane-1"
        mode="orb"
        viewportWidth={900}
        viewportHeight={900}
        onSelectSource={vi.fn()}
        onDispatchEvent={vi.fn()}
        streamContent={<div>LIVE</div>}
      />,
    );
    const restoredOrb = screen.getByTestId('workspace-floating-orb');
    expect(parseFloat(restoredOrb.style.left)).toBe(saved!.orbPos.x);
    expect(parseFloat(restoredOrb.style.top)).toBe(saved!.orbPos.y);
  });

  it('lifts window mode above soft keyboard without mutating persisted boxPos, and restores top when keyboard closes', () => {
    const view = render(
      <WorkspaceFloatingWindowOverlay
        entries={[{ key: 'ws-1::pane-win', workspaceId: 'ws-1', paneId: 'pane-win', title: 'Windows', sourceAspect: 16 / 10 }]}
        activeKey="ws-1::pane-win"
        mode="window"
        viewportWidth={400}
        viewportHeight={840}
        stableViewportHeight={840}
        keyboardInsetPx={0}
        onSelectSource={vi.fn()}
        onDispatchEvent={vi.fn()}
        streamContent={<div>LIVE</div>}
      />,
    );

    const header = screen.getByTestId('workspace-floating-header');
    fireEvent.pointerDown(header, { pointerId: 21, clientX: 250, clientY: 80 });
    fireEvent.pointerMove(header, { pointerId: 21, clientX: 250, clientY: 560 });
    fireEvent.pointerUp(header, { pointerId: 21, clientX: 250, clientY: 560 });

    const win = screen.getByTestId('workspace-floating-window') as HTMLElement;
    const baseTop = parseFloat(win.style.top);
    const baseHeight = parseFloat(win.style.height);
    const savedBeforeIme = readPersistedBusinessFloatingGeometry();
    expect(baseTop).toBeGreaterThan(400);

    view.rerender(
      <WorkspaceFloatingWindowOverlay
        entries={[{ key: 'ws-1::pane-win', workspaceId: 'ws-1', paneId: 'pane-win', title: 'Windows', sourceAspect: 16 / 10 }]}
        activeKey="ws-1::pane-win"
        mode="window"
        viewportWidth={400}
        viewportHeight={840}
        stableViewportHeight={840}
        keyboardInsetPx={340}
        onSelectSource={vi.fn()}
        onDispatchEvent={vi.fn()}
        streamContent={<div>LIVE</div>}
      />,
    );

    const liftedTop = parseFloat(win.style.top);
    const liftedHeight = parseFloat(win.style.height);
    expect(liftedTop).toBeLessThan(baseTop);
    expect(liftedTop + liftedHeight).toBeLessThanOrEqual(840 - 340 - 8);
    expect(readPersistedBusinessFloatingGeometry()?.boxPos).toEqual(savedBeforeIme?.boxPos);

    view.rerender(
      <WorkspaceFloatingWindowOverlay
        entries={[{ key: 'ws-1::pane-win', workspaceId: 'ws-1', paneId: 'pane-win', title: 'Windows', sourceAspect: 16 / 10 }]}
        activeKey="ws-1::pane-win"
        mode="window"
        viewportWidth={400}
        viewportHeight={840}
        stableViewportHeight={840}
        keyboardInsetPx={0}
        onSelectSource={vi.fn()}
        onDispatchEvent={vi.fn()}
        streamContent={<div>LIVE</div>}
      />,
    );

    expect(parseFloat(win.style.top)).toBe(baseTop);
    expect(parseFloat(win.style.height)).toBe(baseHeight);
  });

  it('shrinks expanded floating window above soft keyboard using bottom inset', () => {
    const view = render(
      <WorkspaceFloatingWindowOverlay
        entries={[{ key: 'ws-1::pane-exp', workspaceId: 'ws-1', paneId: 'pane-exp', title: 'Windows', sourceAspect: 16 / 10 }]}
        activeKey="ws-1::pane-exp"
        mode="expanded"
        viewportWidth={400}
        viewportHeight={840}
        stableViewportHeight={840}
        keyboardInsetPx={0}
        onSelectSource={vi.fn()}
        onDispatchEvent={vi.fn()}
        streamContent={<div>LIVE</div>}
      />,
    );
    const win = screen.getByTestId('workspace-floating-window') as HTMLElement;
    expect(win.style.top).toBe('0px');
    expect(win.style.bottom).toBe('0px');
    expect(win.style.height).toBe('auto');

    view.rerender(
      <WorkspaceFloatingWindowOverlay
        entries={[{ key: 'ws-1::pane-exp', workspaceId: 'ws-1', paneId: 'pane-exp', title: 'Windows', sourceAspect: 16 / 10 }]}
        activeKey="ws-1::pane-exp"
        mode="expanded"
        viewportWidth={400}
        viewportHeight={840}
        stableViewportHeight={840}
        keyboardInsetPx={320}
        onSelectSource={vi.fn()}
        onDispatchEvent={vi.fn()}
        streamContent={<div>LIVE</div>}
      />,
    );
    expect(win.style.bottom).toBe('320px');
    expect(win.style.height).toBe('auto');
  });

  it('opens host/target picker directly on single-entry title tap and offers target picking & live resolution controls', () => {
    const onOpenTargetPicker = vi.fn();
    const onSelectResolutionScale = vi.fn();
    const onRefreshFloating = vi.fn();
    const onSelectSource = vi.fn();

    const view = render(
      <WorkspaceFloatingWindowOverlay
        entries={[{ key: 'ws-1::desktop', workspaceId: 'ws-1', paneId: 'desktop', title: '全屏桌面', sourceAspect: 16 / 9 }]}
        activeKey="ws-1::desktop"
        mode="window"
        viewportWidth={1280}
        viewportHeight={800}
        onSelectSource={onSelectSource}
        onOpenTargetPicker={onOpenTargetPicker}
        resolutionScale="native"
        onSelectResolutionScale={onSelectResolutionScale}
        onRefreshFloating={onRefreshFloating}
        onDispatchEvent={vi.fn()}
        streamContent={<div>LIVE</div>}
      />,
    );

    // Single-entry header renders a button so tapping 全屏桌面 opens machine/target picker directly.
    const titleBtn = screen.getByTestId('workspace-floating-source-switcher');
    expect(titleBtn.tagName).toBe('BUTTON');
    fireEvent.click(titleBtn);
    expect(onOpenTargetPicker).toHaveBeenCalledTimes(1);

    // Resolution button opens flat controls menu with resolution choices, picker, and refresh.
    fireEvent.click(screen.getByTestId('workspace-floating-resolution-btn'));
    expect(screen.getByTestId('workspace-floating-controls-menu')).toBeTruthy();
    fireEvent.click(screen.getByTestId('workspace-floating-resolution-720p'));
    expect(onSelectResolutionScale).toHaveBeenCalledWith('720p');
    expect(screen.queryByTestId('workspace-floating-controls-menu')).toBeNull();

    // Menu pick target & refresh actions invoke callbacks cleanly.
    fireEvent.click(screen.getByTestId('workspace-floating-resolution-btn'));
    fireEvent.click(screen.getByTestId('workspace-floating-menu-pick-target'));
    expect(onOpenTargetPicker).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByTestId('workspace-floating-resolution-btn'));
    fireEvent.click(screen.getByTestId('workspace-floating-menu-refresh'));
    expect(onRefreshFloating).toHaveBeenCalledTimes(1);

    // Multi-entry mode keeps source switcher select, adds __pick_target__ option and explicit 换源 button.
    view.rerender(
      <WorkspaceFloatingWindowOverlay
        entries={[
          { key: 'ws-1::desktop', workspaceId: 'ws-1', paneId: 'desktop', title: '全屏桌面', sourceAspect: 16 / 9 },
          { key: 'ws-1::chrome', workspaceId: 'ws-1', paneId: 'chrome', title: 'Google Chrome', sourceAspect: 16 / 10 },
        ]}
        activeKey="ws-1::desktop"
        mode="window"
        viewportWidth={1280}
        viewportHeight={800}
        onSelectSource={onSelectSource}
        onOpenTargetPicker={onOpenTargetPicker}
        resolutionScale="720p"
        onSelectResolutionScale={onSelectResolutionScale}
        onRefreshFloating={onRefreshFloating}
        onDispatchEvent={vi.fn()}
        streamContent={<div>LIVE</div>}
      />,
    );
    const select = screen.getByTestId('workspace-floating-source-switcher') as HTMLSelectElement;
    expect(select.tagName).toBe('SELECT');
    fireEvent.change(select, { target: { value: 'ws-1::chrome' } });
    expect(onSelectSource).toHaveBeenCalledWith('ws-1::chrome');
    fireEvent.change(select, { target: { value: '__pick_target__' } });
    expect(onOpenTargetPicker).toHaveBeenCalledTimes(3);
    fireEvent.click(screen.getByTestId('workspace-floating-target-picker'));
    expect(onOpenTargetPicker).toHaveBeenCalledTimes(4);
  });

  it('layers floating window/orb/menu above workspace pane actions and supports screenshot + manual virtual display resolution', () => {
    const onApplyVirtualDisplayResolution = vi.fn();
    const onResetVirtualDisplayAdaptive = vi.fn();
    const onScreenshotFloating = vi.fn();
    const onDispatchEvent = vi.fn();

    const view = render(
      <WorkspaceFloatingWindowOverlay
        entries={[{ key: 'ws-1::vdisp', workspaceId: 'ws-1', paneId: 'vdisp', title: '触控扩展屏', sourceAspect: 800 / 1280 }]}
        activeKey="ws-1::vdisp"
        mode="window"
        viewportWidth={1280}
        viewportHeight={800}
        activeVirtualDisplayDims={{ width: 800, height: 1280 }}
        virtualDisplaySizeMode="manual"
        onApplyVirtualDisplayResolution={onApplyVirtualDisplayResolution}
        onResetVirtualDisplayAdaptive={onResetVirtualDisplayAdaptive}
        onScreenshotFloating={onScreenshotFloating}
        floatingToast={{ tone: 'success', message: '已复制截屏' }}
        onSelectSource={vi.fn()}
        onOpenTargetPicker={vi.fn()}
        resolutionScale="native"
        onSelectResolutionScale={vi.fn()}
        onDispatchEvent={onDispatchEvent}
        streamContent={<div>LIVE</div>}
      />,
    );

    // Floating window sits above .workspace-pane-actions (121) and [data-workspace-controls] (140).
    expect(Number(screen.getByTestId('workspace-floating-window').style.zIndex)).toBeGreaterThanOrEqual(160);
    expect(screen.getByTestId('workspace-floating-toast').textContent).toBe('已复制截屏');

    // Screenshot button triggers floating screenshot handler.
    fireEvent.click(screen.getByTestId('workspace-floating-screenshot-btn'));
    expect(onScreenshotFloating).toHaveBeenCalledTimes(1);

    // Resolution button shows active virtual display dimensions and opens menu above floating window.
    const resBtn = screen.getByTestId('workspace-floating-resolution-btn');
    expect(resBtn.textContent).toBe('800×1280');
    fireEvent.click(resBtn);
    const controlsMenu = screen.getByTestId('workspace-floating-controls-menu');
    expect(Number(controlsMenu.style.zIndex)).toBeGreaterThanOrEqual(180);
    expect(controlsMenu.textContent).toContain('固定 800×1280');
    fireEvent.click(screen.getByTestId('workspace-floating-vdisp-adaptive-btn'));
    expect(onResetVirtualDisplayAdaptive).not.toHaveBeenCalled();
    expect(onApplyVirtualDisplayResolution).toHaveBeenLastCalledWith(600, 720);
    expect(screen.queryByTestId('workspace-floating-controls-menu')).toBeNull();

    // Reopen menu to test validation, custom dimensions, and presets.
    fireEvent.click(resBtn);

    // Invalid odd width shows inline alert without invoking callback.
    fireEvent.change(screen.getByTestId('workspace-floating-virtual-width'), { target: { value: '999' } });
    fireEvent.change(screen.getByTestId('workspace-floating-virtual-height'), { target: { value: '800' } });
    fireEvent.click(screen.getByTestId('workspace-floating-virtual-apply'));
    expect(screen.getByRole('alert').textContent).toBeTruthy();
    expect(onApplyVirtualDisplayResolution).toHaveBeenCalledTimes(1);

    // Valid custom dimensions invoke callback and close menu.
    fireEvent.change(screen.getByTestId('workspace-floating-virtual-width'), { target: { value: '1440' } });
    fireEvent.change(screen.getByTestId('workspace-floating-virtual-height'), { target: { value: '2560' } });
    fireEvent.click(screen.getByTestId('workspace-floating-virtual-apply'));
    expect(onApplyVirtualDisplayResolution).toHaveBeenCalledTimes(2);
    expect(onApplyVirtualDisplayResolution).toHaveBeenLastCalledWith(1440, 2560);
    expect(screen.queryByTestId('workspace-floating-controls-menu')).toBeNull();

    // Preset chip applies dimensions immediately.
    fireEvent.click(resBtn);
    fireEvent.click(screen.getByTestId('workspace-floating-virtual-preset-portrait-800x1000'));
    expect(onApplyVirtualDisplayResolution).toHaveBeenCalledTimes(3);
    expect(onApplyVirtualDisplayResolution).toHaveBeenLastCalledWith(800, 1000);

    // Floating orb sits above floating window.
    view.rerender(
      <WorkspaceFloatingWindowOverlay
        entries={[{ key: 'ws-1::vdisp', workspaceId: 'ws-1', paneId: 'vdisp', title: '触控扩展屏', sourceAspect: 800 / 1280 }]}
        activeKey="ws-1::vdisp"
        mode="orb"
        viewportWidth={1280}
        viewportHeight={800}
        onSelectSource={vi.fn()}
        onDispatchEvent={onDispatchEvent}
      />,
    );
    expect(Number(screen.getByTestId('workspace-floating-orb').style.zIndex)).toBeGreaterThanOrEqual(165);
  });

  it('opens screenshot + FileHub menu when hub actions are provided', () => {
    const onScreenshotFloating = vi.fn();
    const onScreenshotToFileHub = vi.fn();
    const onOpenFileHubFromFloating = vi.fn();
    render(
      <WorkspaceFloatingWindowOverlay
        entries={[{ key: 'ws-1::desktop', workspaceId: 'ws-1', paneId: 'desktop', title: '全屏桌面', sourceAspect: 16 / 9 }]}
        activeKey="ws-1::desktop"
        mode="window"
        viewportWidth={1280}
        viewportHeight={800}
        onSelectSource={vi.fn()}
        onScreenshotFloating={onScreenshotFloating}
        onScreenshotToFileHub={onScreenshotToFileHub}
        onOpenFileHubFromFloating={onOpenFileHubFromFloating}
        resolutionScale="native"
        onSelectResolutionScale={vi.fn()}
        onDispatchEvent={vi.fn()}
        streamContent={<div>LIVE</div>}
      />,
    );

    const btn = screen.getByTestId('workspace-floating-screenshot-btn');
    const resBtn = screen.getByTestId('workspace-floating-resolution-btn');
    fireEvent.click(btn);
    expect(screen.getByTestId('workspace-floating-screenshot-menu')).toBeTruthy();
    // Mutual exclusion: opening resolution menu closes screenshot menu and vice versa.
    fireEvent.click(resBtn);
    expect(screen.queryByTestId('workspace-floating-screenshot-menu')).toBeNull();
    expect(screen.getByTestId('workspace-floating-controls-menu')).toBeTruthy();
    fireEvent.click(btn);
    expect(screen.queryByTestId('workspace-floating-controls-menu')).toBeNull();
    expect(screen.getByTestId('workspace-floating-screenshot-menu')).toBeTruthy();
    fireEvent.click(screen.getByTestId('workspace-floating-screenshot-copy'));
    expect(onScreenshotFloating).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('workspace-floating-screenshot-menu')).toBeNull();

    fireEvent.click(btn);
    fireEvent.click(screen.getByTestId('workspace-floating-screenshot-hub'));
    expect(onScreenshotToFileHub).toHaveBeenCalledTimes(1);

    fireEvent.click(btn);
    fireEvent.click(screen.getByTestId('workspace-floating-screenshot-open-hub'));
    expect(onOpenFileHubFromFloating).toHaveBeenCalledTimes(1);
  });

  it('pins 缩球 and × actions outside the scrollable left controls container on narrow phones', () => {
    const onDispatchEvent = vi.fn();
    render(
      <WorkspaceFloatingWindowOverlay
        entries={[
          { key: 'ws-1::long', workspaceId: 'ws-1', paneId: 'long', title: '这是一个非常非常长的窗口标题测试' },
        ]}
        activeKey="ws-1::long"
        mode="window"
        viewportWidth={360}
        viewportHeight={740}
        activeVirtualDisplayDims={{ width: 1920, height: 1080 }}
        virtualDisplaySizeMode="manual"
        onApplyVirtualDisplayResolution={vi.fn()}
        onResetVirtualDisplayAdaptive={vi.fn()}
        onScreenshotFloating={vi.fn()}
        onSelectSource={vi.fn()}
        onDispatchEvent={onDispatchEvent}
      />,
    );

    const left = screen.getByTestId('workspace-floating-header-left');
    const actions = screen.getByTestId('workspace-floating-header-actions');
    const orbBtn = screen.getByTestId('workspace-floating-minimize-orb');
    const closeBtn = screen.getByTestId('workspace-floating-close');
    expect(left.style.overflowX).toBe('auto');
    expect(actions.style.flexShrink).toBe('0');
    expect(left.contains(orbBtn)).toBe(false);
    expect(left.contains(closeBtn)).toBe(false);
    expect(actions.contains(orbBtn)).toBe(true);
    expect(actions.contains(closeBtn)).toBe(true);
    fireEvent.click(orbBtn);
    expect(onDispatchEvent).toHaveBeenCalledWith('minimize-orb');
  });
});
