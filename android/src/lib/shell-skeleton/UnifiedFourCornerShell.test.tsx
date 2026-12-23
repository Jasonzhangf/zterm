// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import {
  OperatorRegistry,
  resolveShellViewportProfile,
  ShellOverlayOperator,
  TypedEventBus,
  UnifiedFourCornerShell,
  WorkspaceOperator,
  type ShellControlEventMap,
} from './index';
import { createMonitorShellModuleConfig } from '../../modules/monitor';

if (typeof globalThis.ResizeObserver === 'undefined') {
  globalThis.ResizeObserver = class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

function MonitorShellFixture({ widthPx, heightPx }: { widthPx: number; heightPx: number }) {
  const [, setEpoch] = React.useState(0);
  const eventBus = React.useMemo(() => new TypedEventBus<ShellControlEventMap>(), []);
  const monitorModule = React.useMemo(() => createMonitorShellModuleConfig(), []);
  const operatorRegistry = React.useMemo(() => new OperatorRegistry(), []);
  const workspaceOperator = React.useMemo(
    () => new WorkspaceOperator({ eventBus, initialModuleId: 'monitor', initialThemeMode: 'dark' }),
    [eventBus],
  );
  const overlayOperator = React.useMemo(() => new ShellOverlayOperator(eventBus), [eventBus]);

  if (!operatorRegistry.hasOperator(monitorModule.moduleId)) {
    operatorRegistry.register(
      monitorModule.moduleId,
      monitorModule.createOperator({
        eventBus,
        getViewportProfile: () => resolveShellViewportProfile({ widthPx, heightPx }),
      }),
    );
  }

  React.useEffect(() => {
    if (!operatorRegistry.hasOperator(monitorModule.moduleId)) {
      operatorRegistry.register(
        monitorModule.moduleId,
        monitorModule.createOperator({
          eventBus,
          getViewportProfile: () => resolveShellViewportProfile({ widthPx, heightPx }),
        }),
      );
      setEpoch((prev) => prev + 1);
    }
    void operatorRegistry.startAll();
    return () => {
      operatorRegistry.disposeAll('test-unmount');
    };
  }, [eventBus, heightPx, monitorModule, operatorRegistry, widthPx]);

  return (
    <UnifiedFourCornerShell
      modules={[monitorModule]}
      eventBus={eventBus}
      operatorRegistry={operatorRegistry}
      workspaceOperator={workspaceOperator}
      overlayOperator={overlayOperator}
      viewportOverride={{ widthPx, heightPx }}
    />
  );
}

afterEach(() => {
  cleanup();
});

describe('UnifiedFourCornerShell (Monitor overlay shell)', () => {
  it('survives React.StrictMode double mount/cleanup/remount and renders Monitor stage', () => {
    render(
      <React.StrictMode>
        <MonitorShellFixture widthPx={1180} heightPx={820} />
      </React.StrictMode>,
    );

    expect(screen.getByTestId('mock-monitor-stage')).toBeTruthy();
    expect(screen.getByTestId('corner-trigger-tl').textContent).toContain('监控');
  });

  it('dismisses corner overlays on blank backdrop click or Escape and triggers diagnostic ping', async () => {
    render(<MonitorShellFixture widthPx={390} heightPx={844} />);

    expect(screen.getByTestId('unified-four-corner-shell').getAttribute('data-viewport-mode')).toBe(
      'phone-portrait',
    );
    expect(screen.queryByTestId('shell-overlay-surface')).toBeNull();

    fireEvent.click(screen.getByTestId('corner-trigger-tr'));
    expect(screen.getByTestId('shell-overlay-surface').getAttribute('data-slot')).toBe('tr');
    fireEvent.click(screen.getByTestId('shell-overlay-backdrop'));
    expect(screen.queryByTestId('shell-overlay-surface')).toBeNull();

    fireEvent.click(screen.getByTestId('corner-trigger-bl'));
    expect(screen.getByTestId('shell-overlay-surface').getAttribute('data-slot')).toBe('bl');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('shell-overlay-surface')).toBeNull();

    fireEvent.click(screen.getByTestId('corner-trigger-bl'));
    fireEvent.click(screen.getByTestId('monitor-ping-rcc'));
    const diagBanner = await screen.findByTestId('monitor-diagnostic-banner');
    expect(diagBanner.textContent).toContain('rcc-main');
  });

  it('switches theme from TL corner menu cleanly', () => {
    render(<MonitorShellFixture widthPx={820} heightPx={1180} />);

    expect(screen.getByTestId('unified-four-corner-shell').getAttribute('data-theme')).toBe('dark');
    fireEvent.click(screen.getByTestId('corner-trigger-tl'));
    fireEvent.click(screen.getByTestId('theme-light-btn'));
    expect(screen.getByTestId('unified-four-corner-shell').getAttribute('data-theme')).toBe('light');
  });
});
