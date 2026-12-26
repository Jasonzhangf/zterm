// @vitest-environment jsdom

import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { globalRenderPortRegistry } from '@zterm/shared';
import { WorkspaceStreamPane } from './WorkspaceStreamPane';

describe('WorkspaceStreamPane render port decoupling', () => {
  beforeEach(() => {
    globalRenderPortRegistry.reset();
  });

  afterEach(() => {
    cleanup();
    globalRenderPortRegistry.reset();
  });

  it('keeps stream scope retained and does not remount decode selection when atlasSlots change or port moves', () => {
    const host = {
      id: 'host-plz110',
      name: 'OnePlus PLZ110',
      bridgeHost: '192.168.0.56',
      bridgePort: 3333,
      sessionName: '',
      authType: 'password' as const,
      tags: [],
      pinned: false,
      createdAt: 1,
    };
    const content = {
      kind: 'stream' as const,
      connectionRef: host.id,
      targetRef: 'android-display:0:display:0',
      title: 'OnePlus PLZ110',
    };
    const baseProps = {
      workspaceControls: [] as never,
      workspaceHosts: [host],
      onPrepareStreamHost: vi.fn(() => undefined),
      renderRemoteWindow: () => <div data-testid="stream-port-view" />,
      onRequestRemoteWindowStreamStart: vi.fn(),
      onStreamLaunchIntentConsumed: vi.fn(),
      content,
      overlay: { open: true } as never,
      select: vi.fn(),
    };

    const view = render(
      <WorkspaceStreamPane
        {...baseProps}
        slot="pane-1"
        atlasTargets={['app-1', 'app-2']}
        atlasKinds={['stream', 'stream']}
        atlasSlots={[1, 2]}
      />,
    );

    const firstPort = globalRenderPortRegistry.getPort('android-slot:pane-1');
    expect(firstPort).not.toBeNull();
    expect(firstPort?.containerKind).toBe('split-panel');
    const scope = firstPort!.streamScope;
    expect(globalRenderPortRegistry.isScopeRetained(scope)).toBe(true);

    const callsAfterMount = baseProps.onPrepareStreamHost.mock.calls.length;

    // Reorder atlasSlots without changing stream source membership -> same scope, no teardown/remount
    view.rerender(
      <WorkspaceStreamPane
        {...baseProps}
        slot="pane-1"
        atlasTargets={['app-1', 'app-2']}
        atlasKinds={['stream', 'stream']}
        atlasSlots={[2, 1]}
      />,
    );

    expect(globalRenderPortRegistry.getPort('android-slot:pane-1')?.streamScope).toBe(scope);
    expect(globalRenderPortRegistry.isScopeRetained(scope)).toBe(true);
    expect(baseProps.onPrepareStreamHost.mock.calls.length).toBe(callsAfterMount);

    // Move container slot while retaining scope -> stays retained across unmount/remount
    globalRenderPortRegistry.retainScope(scope, 'move-guard');
    view.rerender(
      <WorkspaceStreamPane
        {...baseProps}
        slot="pane-2"
        atlasTargets={['app-1', 'app-2']}
        atlasKinds={['stream', 'stream']}
        atlasSlots={[2, 1]}
      />,
    );
    expect(globalRenderPortRegistry.getPort('android-slot:pane-1')).toBeNull();
    expect(globalRenderPortRegistry.getPort('android-slot:pane-2')?.streamScope).toBe(scope);
    expect(globalRenderPortRegistry.isScopeRetained(scope)).toBe(true);
    globalRenderPortRegistry.unretainScope(scope, 'move-guard');

    // Explicit unmount releases the final port and scope
    view.unmount();
    expect(globalRenderPortRegistry.isScopeRetained(scope)).toBe(false);
  });
});
