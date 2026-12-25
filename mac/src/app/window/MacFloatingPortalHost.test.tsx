import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MacFloatingPortalHost, resolveMacFloatingPortalSize } from './MacFloatingPortalHost';
import type { MacRuntimeRegistry } from '../runtime/MacRuntimeRegistry';

vi.mock('../remote-window/MacRemoteWindowStage', () => ({
  MacRemoteWindowStage: (props: { persistKey?: string; isFloatingWindow?: boolean }) => (
    <div
      data-testid="mock-portal-remote-stage"
      data-persist-key={props.persistKey || ''}
      data-floating={props.isFloatingWindow ? 'true' : 'false'}
    />
  ),
}));

afterEach(() => {
  cleanup();
});

describe('MacFloatingPortalHost', () => {
  it('sizes portrait / Android touch targets as compact phone windows without maximizing', () => {
    const portrait = resolveMacFloatingPortalSize({
      aspectRatio: 576 / 1280,
      isTouchTarget: true,
      contentWidth: 1080,
      contentHeight: 2400,
    });
    expect(portrait.width).toBeGreaterThanOrEqual(280);
    expect(portrait.width).toBeLessThanOrEqual(440);
    expect(portrait.height).toBeGreaterThan(portrait.width);
    expect(portrait.height).toBeLessThanOrEqual(880);
  });

  it('sizes landscape desktop targets within compact float bounds', () => {
    const landscape = resolveMacFloatingPortalSize({
      aspectRatio: 16 / 9,
      isTouchTarget: false,
      contentWidth: 1920,
      contentHeight: 1080,
    });
    expect(landscape.width).toBeLessThanOrEqual(820);
    expect(landscape.height).toBeLessThanOrEqual(540);
    expect(landscape.width).toBeGreaterThan(landscape.height);
  });

  it('portals remote stream using the exact same sourceScope and routes dock-back/close cleanly', () => {
    const portalRoot = document.createElement('div');
    document.body.appendChild(portalRoot);
    const fakeChildWin = {
      document,
      closed: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      close: vi.fn(),
    } as unknown as Window;
    const onDockBack = vi.fn();
    const onClosePortal = vi.fn();
    const dockingBackIdsRef = { current: new Set<string>() };
    const registry = {
      getRuntime: vi.fn(() => null),
      reconnectRuntime: vi.fn(),
    } as unknown as MacRuntimeRegistry;

    render(
      <MacFloatingPortalHost
        portals={[{
          id: 'fp-1',
          title: 'OnePlus-PLZ110',
          tab: {
            id: 'tab-1',
            kind: 'remote-stream',
            title: 'OnePlus-PLZ110',
            hostId: 'h1',
            remoteStreamTargetId: 'android-display:0:display:0',
          },
          sourceScope: 'rk-1::tab-1',
          runtimeKey: 'rk-1',
          hostEndpoint: null,
          childWindow: fakeChildWin,
          portalRoot,
        }]}
        hosts={[]}
        runtimeRegistry={registry}
        bridgeSettings={{} as never}
        onDockBack={onDockBack}
        onClosePortal={onClosePortal}
        dockingBackIdsRef={dockingBackIdsRef}
      />,
    );

    const stage = portalRoot.querySelector('[data-testid="mock-portal-remote-stage"]');
    expect(stage?.getAttribute('data-persist-key')).toBe('rk-1::tab-1');
    expect(stage?.getAttribute('data-floating')).toBe('true');

    fireEvent.click(portalRoot.querySelector('[data-testid="mac-floating-portal-dock-back"]')!);
    expect(onDockBack).toHaveBeenCalledWith('fp-1');

    fireEvent.click(portalRoot.querySelector('[data-testid="mac-floating-portal-close"]')!);
    expect(onClosePortal).toHaveBeenCalledWith('fp-1');

    portalRoot.remove();
  });
});
