// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { WorkspaceTabStrip } from './WorkspaceTabStrip';
import { PaneStage } from '@zterm/shared';
import { afterEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { WorkspaceControls, WorkspaceControlsProvider } from '../components/terminal/WorkspaceControls';
import { RemoteWindowDeck } from '../components/terminal/RemoteWindowDeck';
import type { RemoteWindowStreamTargetManifest } from '../lib/types';

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('shares the tab row with an interactive network readout without a second title after layout editing', () => {
  const target: RemoteWindowStreamTargetManifest = {
    streamTargetId: 'a',
    videoTarget: { kind: 'app-window', title: 'Editor', appBundleId: 'com.example.editor',
      pid: 7, windowId: '3', windowBoundsTopLeftPx: { x: 0, y: 0, width: 900, height: 1000 } },
    inputTarget: { kind: 'app-window' }, streamMode: 'interactive', focusPolicy: 'bring-to-focus', inputRoute: 'os-event',
    capture: { source: 'ScreenCaptureKit', coordinateSpace: 'macos-top-left-px', scale: 1, createdAt: '2026-12-14T00:00:00Z' },
  };
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this.matches('.workspace-header')) return new DOMRect(0, 10, 410, 54);
    if (this.matches('.workspace-strip')) return new DOMRect(48, 24, 314, 36);
    if (this.matches('[data-pane-active]')) return new DOMRect(0, 152, 410, 510);
    return new DOMRect(0, 10, 410, 700);
  });
  const onLayout = vi.fn();
  const toggleNetwork = vi.fn();
  const stage = (blocked: boolean, quad?: 'bottom', atlas = false) => <WorkspaceControlsProvider blocked={blocked} onLayout={onLayout}>
    <WorkspaceControls /><div className="workspace-header"><WorkspaceTabStrip onAdd={vi.fn()} onSelect={vi.fn()}
      tabs={[{ id: 'a', active: true, title: 'Editor' }]} /></div>
    <main data-pane-tree="true">{quad && <section data-pane-active="false" />}<section data-pane-active="true" /></main>
    {!blocked && <RemoteWindowDeck active={target} atlas={atlas} siblings={atlas ? [target] : undefined}
      pending={atlas ? null : undefined} rtt={43} received={1200000} networkOpen={false}
      toggleNetwork={toggleNetwork} select={vi.fn()} thumbnails={{ current: new Map() }} bottom={0} concealed={false} />}
  </WorkspaceControlsProvider>;
  const view = render(stage(true));
  const edge = () => view.container.querySelector<HTMLElement>('[data-workspace-controls]')!.style.getPropertyValue('--workspace-strip-top');
  view.rerender(stage(false, 'bottom'));
  expect(edge()).toBe('14px');
  const network = () => within(screen.getByRole('navigation')).getByTestId('remote-window-deck-network');
  expect(network().textContent).toContain('RTT 43 ms');
  expect(network().textContent).toContain('1.20 Mbps');
  expect(view.container.querySelector('.rw-deck-name')).toBeNull();
  fireEvent.click(network());
  expect(toggleNetwork).toHaveBeenCalledOnce();
  view.rerender(stage(true));
  expect(screen.queryByTestId('remote-window-deck-network')).toBeNull();
  view.rerender(stage(false));
  expect(network()).toBeTruthy();
  expect(edge()).toBe('14px');
  view.rerender(stage(false, 'bottom', true));
  expect(network()).toBeTruthy();
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.queryByTestId('remote-window-deck-count')).toBeNull();
  expect(view.container.querySelector('.rw-deck')).toBeNull();
});

it('keeps the workspace canvas origin flush with its measured stage when returning to one pane', () => {
  const appCss = readFileSync('src/index.css', 'utf8');
  const workspaceCss = readFileSync('src/pages/workspace.css', 'utf8');
  const slots = ['a', 'b', 'c', 'd'].map(id => ({
    id, title: id, size: 1, isActive: id === 'a', tabIds: [id], activeTabId: id, render: () => id,
  }));
  const stage = (quadLayout?: 'bottom' | 'left') => <div className="zterm-terminal-shell" data-workspace-id="book">
    <style>{appCss}</style><style>{workspaceCss}</style>
    <PaneStage platform="phone" splitVisible={!!quadLayout} quadLayout={quadLayout}
      slots={quadLayout ? slots : slots.slice(0, 1)}
      splitTree={quadLayout ? undefined : { type: 'leaf', id: 'a', pane: { id: 'a', activeTabId: 'a', tabs: [{ id: 'a' }] } }} />
  </div>;
  const view = render(stage());
  for (const mode of ['bottom', 'left', undefined] as const) {
    view.rerender(stage(mode));
    const style = getComputedStyle(screen.getByTestId('pane-stage-split'));
    expect([style.paddingLeft, style.paddingTop, style.paddingRight, style.paddingBottom].map(parseFloat)).toEqual([0, 0, 0, 0]);
  }
});
