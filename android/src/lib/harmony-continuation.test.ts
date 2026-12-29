// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  adaptHarmonyContinuationSnapshotForTarget,
  buildHarmonyContinuationSnapshot,
  consumeHarmonyContinuationSnapshot,
  parseHarmonyContinuationSnapshot,
  publishHarmonyContinuationSnapshot,
} from './harmony-continuation';
import {
  VIRTUAL_DISPLAY_TARGET_SIZE_RULES,
  decideVirtualDisplayTargetSizeAction,
} from './harmony-continuation-policy';
import type { AndroidWorkspaceState } from './types';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('harmony-continuation', () => {
  it('builds a secret-free continuation snapshot and publishes/consumes via ZTermHarmonyContinuation', () => {
    const dirtyWorkspace = {
      activePaneId: 'pane-1',
      quadLayout: 'bottom' as const,
      panes: [
        {
          id: 'pane-1',
          size: 1,
          activeTabId: 'tab-1',
          extraSecret: 'must-strip',
          tabs: [
            {
              id: 'tab-1',
              sessionId: 'stream-1',
              content: {
                kind: 'stream' as const,
                connectionRef: 'host-1',
                targetRef: 'window-10',
                title: 'Editor',
                appBundleId: 'com.example.editor',
                authToken: 'secret-token',
              } as never,
            },
          ],
        },
      ],
    } as unknown as AndroidWorkspaceState;

    const snapshot = buildHarmonyContinuationSnapshot({
      route: 'terminal',
      workspaceId: 'workspace-1',
      workspace: dirtyWorkspace,
    });
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain('secret-token');
    expect(serialized).not.toContain('must-strip');

    let stored = '';
    vi.stubGlobal('ZTermHarmonyContinuation', {
      publishSnapshot(json: string) {
        stored = json;
      },
      consumePending() {
        const next = stored;
        stored = '';
        return next;
      },
    });

    publishHarmonyContinuationSnapshot(snapshot);
    expect(stored).toBe(serialized);

    const restored = consumeHarmonyContinuationSnapshot();
    expect(restored).toEqual(snapshot);
    expect(consumeHarmonyContinuationSnapshot()).toBeNull();
  });

  it('rejects malformed or incomplete continuation payloads', () => {
    expect(parseHarmonyContinuationSnapshot('')).toBeNull();
    expect(parseHarmonyContinuationSnapshot('{bad-json')).toBeNull();
    expect(parseHarmonyContinuationSnapshot(JSON.stringify({ version: 2 }))).toBeNull();
    expect(parseHarmonyContinuationSnapshot(JSON.stringify({
      version: 1,
      route: 'terminal',
      workspaceId: 'workspace-1',
      workspace: { activePaneId: '', panes: [] },
    }))).toBeNull();
  });

  it('preserves adaptedApp metadata and sourceDevice while adapting layout for target device form factor', () => {
    const phoneSnapshot = buildHarmonyContinuationSnapshot({
      route: 'stream',
      workspaceId: 'ws-phone',
      sourceDevice: {
        deviceType: 'phone',
        formFactor: 'phone',
        widthVp: 390,
        heightVp: 844,
        landscape: false,
      },
      workspace: {
        activePaneId: 'pane-1',
        panes: [
          {
            id: 'pane-1',
            size: 1,
            activeTabId: 'tab-1',
            tabs: [
              {
                id: 'tab-1',
                sessionId: 'stream-1',
                content: {
                  kind: 'host-browser',
                  connectionRef: 'host-1',
                  targetRef: 'app-window:0:display:virtual:600x800',
                  title: 'Browser',
                  adaptedAppRef: 'app-window:0:browser:auto',
                  adaptedAppBundleId: 'com.google.Chrome',
                  adaptedAppOwnerName: 'Google Chrome',
                  adaptedAppTitle: 'Browser',
                  streamIsolation: 'solo',
                  authToken: 'must-not-leak',
                } as never,
              },
              {
                id: 'tab-2',
                sessionId: 'tui-2',
                content: {
                  kind: 'tui',
                  sessionId: 'tui-2',
                  connectionRef: 'host-1',
                },
              },
            ],
          },
        ],
      },
    });
    const roundTripped = parseHarmonyContinuationSnapshot(JSON.stringify(phoneSnapshot));
    expect(roundTripped).not.toBeNull();
    expect(JSON.stringify(roundTripped)).not.toContain('must-not-leak');
    expect(roundTripped?.sourceDevice?.formFactor).toBe('phone');
    const firstContent = roundTripped!.workspace.panes[0]!.tabs[0]!.content;
    expect(firstContent).toMatchObject({
      kind: 'host-browser',
      adaptedAppRef: 'app-window:0:browser:auto',
      adaptedAppBundleId: 'com.google.Chrome',
      streamIsolation: 'solo',
    });

    // Phone (single pane, 2 tabs) -> HarmonyOS 2-in-1 desktop splits into 2 panes & resizes virtual display.
    const onDesktop = adaptHarmonyContinuationSnapshotForTarget(roundTripped!, {
      deviceType: '2in1',
      formFactor: 'desktop',
      widthVp: 1440,
      heightVp: 900,
      landscape: true,
    });
    expect(onDesktop.workspace.panes).toHaveLength(2);
    expect(onDesktop.workspace.splitTree).toBeTruthy();
    const desktopTargetRef = (onDesktop.workspace.panes[0]!.tabs[0]!.content as { targetRef: string }).targetRef;
    expect(desktopTargetRef).toMatch(/^app-window:0:display:virtual:\d+x\d+$/);
    expect(desktopTargetRef).not.toBe('app-window:0:display:virtual:600x800');
    const [dw, dh] = desktopTargetRef.split(':').at(-1)!.split('x').map(Number);
    expect(dw!).toBeGreaterThan(dh!);

    // Tablet/2-in-1 multi-pane horizontal -> Phone compacts to quadLayout=auto.
    const onPhone = adaptHarmonyContinuationSnapshotForTarget({
      ...onDesktop,
      sourceDevice: {
        deviceType: '2in1',
        formFactor: 'desktop',
        widthVp: 1440,
        heightVp: 900,
        landscape: true,
      },
      workspace: { ...onDesktop.workspace, quadLayout: 'left' },
    }, {
      deviceType: 'phone',
      formFactor: 'phone',
      widthVp: 390,
      heightVp: 844,
      landscape: false,
    });
    expect(onPhone.workspace.quadLayout).toBe('auto');
  });

  it('decides virtual display target sizing from declarative table and respects table swaps', () => {
    expect(decideVirtualDisplayTargetSizeAction({
      isVirtualDisplay: true,
      grouped: false,
      hasExplicitSize: true,
      isDetachedFloatingHost: false,
      imeActive: false,
      withinImeSettleWindow: false,
      source: 'initial',
    })).toBe('keep-target');

    expect(decideVirtualDisplayTargetSizeAction({
      isVirtualDisplay: true,
      grouped: false,
      hasExplicitSize: false,
      isDetachedFloatingHost: true,
      imeActive: false,
      withinImeSettleWindow: false,
      source: 'initial',
    })).toBe('keep-target');

    expect(decideVirtualDisplayTargetSizeAction({
      isVirtualDisplay: true,
      grouped: false,
      hasExplicitSize: false,
      isDetachedFloatingHost: false,
      imeActive: true,
      withinImeSettleWindow: false,
      source: 'device-profile',
    })).toBe('defer-until-ime-close');

    expect(decideVirtualDisplayTargetSizeAction({
      isVirtualDisplay: true,
      grouped: false,
      hasExplicitSize: false,
      isDetachedFloatingHost: false,
      imeActive: true,
      withinImeSettleWindow: false,
      source: 'window-resize',
    })).toBe('keep-target');

    expect(decideVirtualDisplayTargetSizeAction({
      isVirtualDisplay: true,
      grouped: false,
      hasExplicitSize: false,
      isDetachedFloatingHost: false,
      imeActive: false,
      withinImeSettleWindow: false,
      source: 'initial',
    })).toBe('adapt-to-container');

    const swapped = VIRTUAL_DISPLAY_TARGET_SIZE_RULES.map((row) =>
      row.hasExplicitSize === true ? { ...row, action: 'adapt-to-container' as const } : row,
    );
    expect(decideVirtualDisplayTargetSizeAction({
      isVirtualDisplay: true,
      grouped: false,
      hasExplicitSize: true,
      isDetachedFloatingHost: false,
      imeActive: false,
      withinImeSettleWindow: false,
      source: 'initial',
    }, swapped)).toBe('adapt-to-container');
  });
});
