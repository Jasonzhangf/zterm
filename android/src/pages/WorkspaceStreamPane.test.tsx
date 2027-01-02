// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { cloneElement, useEffect, type ComponentProps } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { buildMediaSourceKey, dispatchHarmonyDeviceProfile, encoderBudgetConflictSignalChannel, globalDecodedFrameSourceHub } from '@zterm/shared';
import { WORKSPACE_STREAM_SELECTION, WorkspaceStreamPane } from './WorkspaceStreamPane';
import { RemoteWindowOverlay } from '../components/terminal/RemoteWindowOverlay';
import { WorkspaceControls, WorkspaceControlsProvider } from '../components/terminal/WorkspaceControls';

afterEach(() => { cleanup(); vi.useRealTimers(); });

function atlasTestHost(fault?: string) {
  const host = { id: 'host', daemonHostId: 'studio' };
  const targets = [1, 2, 3, 4].map(id => ({
    streamTargetId: 'app-' + id, workspaceAtlas: fault !== 'legacy' || id !== 2,
    workspaceAtlasSlots: fault !== 'no-slots' || id !== 2,
    workspaceTransactions: fault !== 'old-host',
    videoTarget: { kind: 'app-window', pid: id === 2 && fault === 'same-app' ? 1 : id,
      windowId: fault === 'desktop' && id === 2 ? 'display:3' : String(fault === 'duplicate' && id === 2 ? 11 : id + 10) },
    inputTarget: { kind: 'app-window' }, streamMode: 'interactive',
    compositeWindows: id === 2 && fault === 'composite' ? [{ windowId: 'other' }] : undefined,
  }));
  const requestTargets = vi.fn(async () => ({ targets }));
  const start = vi.fn((_session, _target, _stream, options) => options.workspacePreparation?.({ commit: vi.fn(), cancel: vi.fn() }));
  const failure = vi.fn();
  const ready = vi.fn();
  const prepared = vi.fn();
  const singleWindow = vi.fn();
  const playing = vi.fn();
  const invalidate = vi.fn();
  const frames: Array<() => void> = [];
  const pane = (focus: string, members: string[], slots = members.map(id => Number(id.slice(-1))), candidate = true) => <WorkspaceStreamPane {...{
    slot: 'book/atlas', content: { kind: 'stream', connectionRef: 'host', targetRef: focus },
    atlasTargets: members, atlasSlots: slots, atlasFocus: focus, workspaceHosts: [host],
    workspaceCandidate: candidate, onSingleWindowMode: singleWindow, onWorkspaceFailure: failure, onWorkspaceReady: ready, onWorkspacePrepared: prepared,
    workspaceControls: [{ ...host, id: 'ctl', state: 'connected' }], overlay: { requestTargets, onStreamPlaying: playing },
    renderRemoteWindow: (props: Parameters<NonNullable<ComponentProps<typeof WorkspaceStreamPane>['renderRemoteWindow']>>[0]) => {
      const intent = props.pendingStreamLaunchIntent!;
      invalidate.mockImplementation(() => props.onWorkspaceFailure?.('目标已消失'));
      frames.push(() => props.onStreamPlaying?.('ctl', intent.target));
      return <button data-testid="launch" data-nonce={intent.nonce} data-focus={props.workspaceAtlasFocus}
        onDoubleClick={() => props.onStreamPlaying?.('ctl', intent.target)}
        onClick={() => {
          void props.startStream!('ctl', intent.target, 'wire', { videoProfile: {} as never, takeover: true, evictStreamId: 'old' }).catch(() => {});
        }}>
        {intent.target.streamTargetId}</button>;
    },
    onRequestRemoteWindowStreamStart: start, select: vi.fn(),
  } as unknown as ComponentProps<typeof WorkspaceStreamPane>} />;
  return { requestTargets, start, pane, targets, failure, ready, frames, prepared, invalidate, singleWindow, playing };
}

it('registers before start and reports a later failure even after the first frame', async () => {
  const { pane, start, failure, ready, prepared, invalidate } = atlasTestHost();
  const control = { commit: vi.fn(), cancel: vi.fn() };
  start.mockImplementation((_session, _target, _stream, options) => options.workspacePreparation(control));
  render(pane('app-1', ['app-1', 'app-2']));
  const button = await screen.findByTestId('launch');
  fireEvent.click(button);
  expect(prepared.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[0]);
  const owner = prepared.mock.calls[0][0];
  await expect(owner.commit()).rejects.toThrow();
  fireEvent.doubleClick(button);
  expect(ready).toHaveBeenCalledOnce();
  invalidate();
  invalidate();
  fireEvent.doubleClick(button);
  expect(failure).toHaveBeenCalledOnce();
  expect(failure).toHaveBeenCalledWith('目标已消失');
  expect(ready).toHaveBeenCalledOnce();
  await expect(owner.commit()).rejects.toThrow();
  expect(control.commit).not.toHaveBeenCalled();
  await owner.cancel();
  expect(control.cancel).toHaveBeenCalledOnce();
});

it('cancels before transport creation without letting a delayed dispatch claim the candidate', async () => {
  const { pane, start, ready, prepared } = atlasTestHost();
  start.mockImplementationOnce(() => undefined);
  render(pane('app-1', ['app-1']));
  const button = await screen.findByTestId('launch');
  fireEvent.click(button);
  await prepared.mock.calls[0][0].cancel();
  expect(() => start.mock.calls[0][3].workspacePreparation({ commit: vi.fn(), cancel: vi.fn() })).toThrow();
  fireEvent.doubleClick(button);
  expect(ready).not.toHaveBeenCalled();
});

it('keeps single-window startup local on hosts without transaction support', async () => {
  const { pane, start, ready, prepared } = atlasTestHost('old-host');
  render(pane('app-1', ['app-1']));
  const button = await screen.findByTestId('launch');
  fireEvent.click(button);
  expect(start.mock.calls[0][3]).not.toHaveProperty('workspacePreparation');
  fireEvent.doubleClick(button);
  expect(ready).toHaveBeenCalledOnce();
  await expect(prepared.mock.calls[0][0].commit()).resolves.toBeUndefined();
});

it('keeps one group launch across focus changes, rebuilds membership and uses only the host catalog', async () => {
  const { pane, targets, start, requestTargets } = atlasTestHost();
  const ids = targets.map(t => t.streamTargetId);
  const view = render(pane('app-1', ids));
  const launch = await screen.findByTestId('launch');
  fireEvent.click(launch);
  expect(start).toHaveBeenCalledWith('ctl', targets[0], 'wire', expect.objectContaining({
    selectedTargets: targets, workspaceSlotId: 'book/atlas/candidate/wire', workspaceAtlasSlots: [1, 2, 3, 4],
  }));
  expect(start.mock.calls[0][3].evictStreamId).toBeUndefined();
  expect(start.mock.calls[0][3].takeover).toBeUndefined();
  const nonce = launch.dataset.nonce;
  view.rerender(pane('app-3', [...ids].reverse()));
  expect(screen.getByTestId('launch')).toBe(launch);
  expect(launch.dataset.nonce).toBe(nonce);
  expect(launch.dataset.focus).toBe('app-3');
  expect(requestTargets).toHaveBeenCalledOnce();
  view.rerender(pane('app-3', ['app-3', 'app-4']));
  fireEvent.click(await screen.findByTestId('launch'));
  expect(start.mock.calls.at(-1)?.[3].selectedTargets).toEqual(targets.slice(2));
  expect(requestTargets).toHaveBeenCalledTimes(2);
});

it('keeps the live member when the primary window is gone and accepts its first frame', async () => {
  const { pane, start, failure, ready } = atlasTestHost();
  render(pane('closed', ['closed', 'app-2'], [2,4]));
  const button = await screen.findByTestId('launch');
  expect(button.textContent).toBe('app-2');
  fireEvent.click(button);
  expect(start.mock.calls[0][3]).not.toHaveProperty('selectedTargets');
  fireEvent.doubleClick(button);
  expect(ready).toHaveBeenCalledOnce();
  expect(failure).not.toHaveBeenCalled();
});

it('rebinds a reopened app, omits an unavailable member and retains the actual slot numbers', async () => {
  const { pane, targets, start, failure } = atlasTestHost();
  Object.assign(targets[0].videoTarget, { appBundleId: 'org.chat', ownerName: 'ChatGPT' });
  const el = pane('stale', ['stale','missing','app-3'], [1,2,4]);
  render(cloneElement(el, { atlasBindings: [{ appBundleId: 'org.chat' }, {}, {}] }));
  const button = await screen.findByTestId('launch');
  expect(button.dataset.focus).toBe('app-1');
  fireEvent.click(button);
  expect(start.mock.calls[0][3].workspaceAtlasSlots).toEqual([1,4]);
  expect(start.mock.calls[0][3].selectedTargets).toEqual([targets[0],targets[2]]);
  expect(failure).not.toHaveBeenCalled();
});

it('keeps focus on an available slot and reports a replacement without rewriting the missing slot', async () => {
  const { pane, targets, singleWindow } = atlasTestHost();
  Object.assign(targets[0].videoTarget, { ownerName: 'ChatGPT', appBundleId: 'org.chat' });
  const el = pane('gone', ['gone', 'old'], [1, 4], false);
  const select = vi.fn();
  render(cloneElement(el, {
    atlasBindings: [{ appBundleId: 'org.unavailable' }, { title: 'ChatGPT · Conversation' }],
    overlay: { ...el.props.overlay, workspaceFocused: true, workspaceAtlasSelect: select },
  }));
  expect((await screen.findByTestId('launch')).textContent).toBe('app-1');
  expect(select).toHaveBeenCalledWith('old');
  expect((await screen.findByRole('status')).textContent).toContain('第 4 格已切换到 ChatGPT');
  expect(singleWindow).not.toHaveBeenCalled();
});

it('projects chains of recycled window IDs onto distinct original preview canvases', async () => {
  const { pane, targets } = atlasTestHost();
  Object.assign(targets[1].videoTarget, { appBundleId: 'a' });
  Object.assign(targets[3].videoTarget, { appBundleId: 'b' });
  const first = document.createElement('canvas');
  const second = document.createElement('canvas');
  const previews = new Map([['old', first], ['app-2', second]]);
  const el = pane('app-3', ['old', 'app-2', 'app-3'], [1, 2, 3], false);
  let projected: Pick<typeof previews, 'get'> | undefined;
  render(cloneElement(el, {
    atlasBindings: [{ appBundleId: 'a' }, { appBundleId: 'b' }, {}],
    overlay: { ...el.props.overlay, workspaceAtlasPreviews: previews },
    renderRemoteWindow: (props: Parameters<NonNullable<ComponentProps<typeof WorkspaceStreamPane>['renderRemoteWindow']>>[0]) => {
      projected = props.workspaceAtlasPreviews;
      return <span>playing</span>;
    },
  }));
  await screen.findByText('playing');
  expect(projected?.get('app-2')).toBe(first);
  expect(projected?.get('app-4')).toBe(second);
  expect(previews.get('app-2')).toBe(second);
});

it('allows a reopened application to use the former ID of an unavailable sibling', async () => {
  const { pane, targets } = atlasTestHost();
  Object.assign(targets[1].videoTarget, { appBundleId: 'org.editor' });
  const el = pane('old', ['old', 'app-2'], [1, 2], false);
  render(cloneElement(el, { atlasBindings: [{ appBundleId: 'org.editor' }, { appBundleId: 'org.browser' }] }));
  expect((await screen.findByTestId('launch')).textContent).toBe('app-2');
});

it('re-reads the directory on retry when all saved windows were closed', async () => {
  const { pane, requestTargets, targets } = atlasTestHost();
  requestTargets.mockResolvedValueOnce({ targets: [] }).mockResolvedValueOnce({ targets });
  render(pane('app-1', ['app-1'], [1], false));
  fireEvent.click(await screen.findByRole('button', { name: '重试' }));
  expect((await screen.findByTestId('launch')).textContent).toBe('app-1');
  expect(requestTargets).toHaveBeenCalledTimes(2);
});

it('keeps sparse slot IDs and only confirms a candidate once the overlay plays', async () => {
  const { pane, start, ready } = atlasTestHost();
  const ids = ['app-1', 'app-3'];
  const view = render(pane('app-1', ids, [4, 2]));
  const button = await screen.findByTestId('launch');
  fireEvent.click(button);
  expect(start.mock.calls[0][3].workspaceAtlasSlots).toEqual([4, 2]);
  expect(ready).not.toHaveBeenCalled();
  fireEvent.doubleClick(button);
  fireEvent.doubleClick(button);
  expect(ready).toHaveBeenCalledOnce();
  view.rerender(pane('app-1', ids, [2, 4]));
  expect(await screen.findByTestId('launch')).toBe(button);
  view.rerender(pane('app-1', ['app-1', 'app-2'], [2, 4]));
  expect(await screen.findByTestId('launch')).not.toBe(button);
});

it.each([[0, 1], [1, 1], [2, 10], [3, 1.5]])('rejects invalid slots %i and %i', async (a, b) => {
  const { pane, failure, start } = atlasTestHost();
  render(pane('app-1', ['app-1', 'app-2'], [a, b]));
  await screen.findByRole('alert');
  await waitFor(() => expect(failure).toHaveBeenCalledOnce());
  expect(start).not.toHaveBeenCalled();
});

it('preserves every placement of two to four targets across fixed slots', async () => {
  const { pane, start, targets } = atlasTestHost();
  async function place(positions: number[]) {
    if (positions.length >= 2) {
      const ids = targets.slice(0, positions.length).map(target => target.streamTargetId);
      const view = render(pane(ids[0], ids, positions));
      fireEvent.click(await screen.findByTestId('launch'));
      expect(start.mock.calls.at(-1)?.[3].workspaceAtlasSlots).toEqual(positions);
      view.unmount();
    }
    for (const slot of [1, 2, 3, 4]) {
      if (!positions.includes(slot)) await place([...positions, slot]);
    }
  }
  await place([]);
  expect(start).toHaveBeenCalledTimes(60);
});

it('ignores a cancelled catalog read and a late first frame from a replaced candidate', async () => {
  const { pane, ready, failure, targets, requestTargets, frames } = atlasTestHost();
  let release!: (value: { targets: typeof targets }) => void;
  requestTargets.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
  const view = render(pane('app-1', ['app-1', 'app-2']));
  view.rerender(pane('app-3', ['app-3', 'app-4']));
  const button = await screen.findByTestId('launch');
  await act(async () => release({ targets: [] }));
  expect(failure).not.toHaveBeenCalled();
  expect(screen.getByTestId('launch')).toBe(button);
  expect(button.textContent).toBe('app-3');
  view.unmount();
  frames[0]();
  expect(ready).not.toHaveBeenCalled();
});

it.each([2, 4])('keeps distinct windows of the same app in one %i-window stream', async count => {
  const { pane, targets, start, requestTargets } = atlasTestHost('same-app');
  const windows = targets.slice(0, count);
  const ids = windows.map(t => t.streamTargetId);
  const view = render(pane(ids[0], ids));
  const launch = await screen.findByTestId('launch');
  fireEvent.click(launch);
  expect(start.mock.calls[0][3].selectedTargets).toEqual(windows);
  for (const id of [...ids.slice(1), ids[0]]) {
    view.rerender(pane(id, ids));
    expect(screen.getByTestId('launch')).toBe(launch);
    expect(launch.dataset.focus).toBe(id);
  }
  expect(requestTargets).toHaveBeenCalledOnce();
  expect(start).toHaveBeenCalledOnce();
});

it.each(['legacy', 'no-slots', 'desktop', 'composite', 'duplicate'])('rejects %s groups without a single-target request', async fault => {
  const { pane, start, targets, failure } = atlasTestHost(fault);
  const ids = targets.map(t => t.streamTargetId);
  render(pane('app-1', ids));
  await screen.findByRole('alert');
  await waitFor(() => expect(failure).toHaveBeenCalledWith(expect.stringContaining('2')));
  expect(start).not.toHaveBeenCalled();
});

it.each(['absent', 'unsupported', 'mixed'])('confirms fixed positions locally when undo support is %s', async mode => {
  const { pane, start, targets, prepared, ready, failure } = atlasTestHost('old-host');
  if (mode === 'absent') for (const target of targets) Reflect.deleteProperty(target, 'workspaceTransactions');
  if (mode === 'mixed') targets[0].workspaceTransactions = true;
  render(pane('app-1', ['app-1', 'app-2'], [4, 2]));
  const button = await screen.findByTestId('launch');
  fireEvent.click(button);
  const options = start.mock.calls[0][3];
  expect(options).not.toHaveProperty('workspacePreparation');
  expect(options.selectedTargets).toEqual(targets.slice(0, 2));
  expect(options.workspaceAtlasSlots).toEqual([4, 2]);
  const owner = prepared.mock.calls[0][0];
  await expect(owner.commit()).rejects.toThrow();
  fireEvent.doubleClick(button);
  expect(ready).toHaveBeenCalledOnce();
  await expect(owner.commit()).resolves.toBeUndefined();
  expect(failure).not.toHaveBeenCalled();
});

it.each([3, 4])('reports a single live window on an older host for %i slots and waits for its first frame', async count => {
  const { pane, targets, start, prepared, singleWindow, ready, requestTargets } = atlasTestHost('old-host');
  for (const target of targets) {
    Reflect.deleteProperty(target, 'workspaceAtlas');
    Reflect.deleteProperty(target, 'workspaceAtlasSlots');
    Reflect.deleteProperty(target, 'workspaceTransactions');
  }
  const members = targets.slice(0, count).map(item => item.streamTargetId);
  const slots = [4, 1, 3, 2].slice(0, count);
  const view = render(pane('app-1', members, slots));
  const button = await screen.findByTestId('launch');
  await waitFor(() => expect(singleWindow).toHaveBeenCalledWith(true));
  fireEvent.click(button);
  expect(start).toHaveBeenCalledOnce();
  expect(start.mock.calls[0][1]).toBe(targets[0]);
  expect(start.mock.calls[0][3]).not.toHaveProperty('selectedTargets');
  expect(ready).not.toHaveBeenCalled();
  fireEvent.doubleClick(button);
  expect(ready).toHaveBeenCalledOnce();
  await expect(prepared.mock.calls[0][0].commit()).resolves.toBeUndefined();
  view.rerender(pane('app-1', members, slots, false));
  expect(screen.getByTestId('launch')).toBe(button);
  expect(requestTargets).toHaveBeenCalledOnce();
  view.unmount();
  expect(singleWindow).toHaveBeenLastCalledWith(false);
});

it('ignores late playback reports from a removed independent receiver even when its window returns', async () => {
  const { pane, targets, playing, frames } = atlasTestHost('old-host');
  for (const target of targets) {
    Reflect.deleteProperty(target, 'workspaceAtlas');
    Reflect.deleteProperty(target, 'workspaceAtlasSlots');
  }
  const view = render(pane('app-1', ['app-1', 'app-2'], [1, 2], false));
  await screen.findByTestId('launch');
  const first = frames[0];
  view.rerender(pane('app-2', ['app-1', 'app-2'], [1, 2], false));
  await screen.findByTestId('launch');
  first();
  expect(playing).not.toHaveBeenCalled();
  frames.at(-1)!();
  expect(playing).toHaveBeenCalledWith('ctl', targets[1]);
  view.rerender(pane('app-1', ['app-1', 'app-2'], [1, 2], false));
  await screen.findByTestId('launch');
  first();
  expect(playing).toHaveBeenCalledOnce();
  frames.at(-1)!();
  expect(playing).toHaveBeenCalledTimes(2);
});

it('rejects extra same-app windows added after an independent window was selected', async () => {
  const { pane, targets, start, playing } = atlasTestHost('same-app');
  const base = pane('app-1', ['app-1'], [1], false).props;
  const renderOverlay = vi.fn((_props: ComponentProps<typeof RemoteWindowOverlay>) => <div data-testid="receiver" />);
  render(<WorkspaceStreamPane {...base} renderRemoteWindow={renderOverlay} />);
  await screen.findByTestId('receiver');
  const [receiver] = renderOverlay.mock.lastCall!;
  const expanded = { ...receiver.pendingStreamLaunchIntent!.target, compositeWindows: [
    { windowId: targets[1].videoTarget.windowId, title: 'another window', windowBoundsTopLeftPx: { x: 0, y: 0, width: 400, height: 250 } },
  ] };
  await expect(receiver.startStream!('ctl', expanded, 'extra', { videoProfile: {} as never })).rejects.toThrow();
  receiver.onStreamPlaying?.('ctl', expanded);
  expect(start).not.toHaveBeenCalled();
  expect(playing).not.toHaveBeenCalled();
});

it('keeps one mounted receiver when a browser starts a mixed group and a regular app takes focus', async () => {
  const { pane, targets, start, requestTargets } = atlasTestHost();
  Object.assign(targets[1].videoTarget, { appBundleId: 'com.google.Chrome' });
  const show = (focus: string) => {
    const base = pane(focus, ['app-1', 'app-2'], [1, 4], false).props;
    return <WorkspaceStreamPane {...base} atlasKinds={['stream', 'host-browser']}
      content={{ ...base.content, kind: focus === 'app-2' ? 'host-browser' : 'stream' }} />;
  };
  const view = render(show('app-2'));
  const receiver = await screen.findByTestId('launch');
  fireEvent.click(receiver);
  expect(start.mock.calls[0][3].selectedTargets).toEqual(targets.slice(0, 2));
  expect(start.mock.calls[0][3].workspaceAtlasSlots).toEqual([1, 4]);
  view.rerender(show('app-1'));
  expect(screen.getByTestId('launch')).toBe(receiver);
  expect(receiver.dataset.focus).toBe('app-1');
  view.rerender(show('app-2'));
  expect(screen.getByTestId('launch')).toBe(receiver);
  expect(requestTargets).toHaveBeenCalledOnce();
});

it('rejects partial native geometry before starting a workspace receiver', async () => {
  const { pane, targets, start } = atlasTestHost();
  Object.assign(targets[1], { sourcePixelWidth: 1920 });
  render(pane('app-1', ['app-1', 'app-2'], [1, 4], false));
  expect((await screen.findByRole('alert')).textContent).toContain('第 4 格');
  expect(start).not.toHaveBeenCalled();
});

it('omits a recycled browser ID and restores a background group without moving global focus', async () => {
  const { pane, start, targets } = atlasTestHost();
  const select = vi.fn();
  const base = pane('app-2', ['app-1', 'app-2'], [1, 4], false).props;
  render(<WorkspaceStreamPane {...base} atlasKinds={['stream', 'host-browser']}
    atlasBindings={[{}, { appBundleId: 'com.google.Chrome' }]}
    overlay={{ ...base.overlay, workspaceFocused: false, workspaceAtlasSelect: select }} />);
  const button = await screen.findByTestId('launch');
  fireEvent.click(button);
  expect(start.mock.calls[0][1]).toBe(targets[0]);
  expect(start.mock.calls[0][3]).not.toHaveProperty('selectedTargets');
  expect(select).not.toHaveBeenCalled();
});

it.each([false, true])('switches app to browser and back through the real overlay with atlas=%s', async atlas => {
  const { pane, targets, start, singleWindow } = atlasTestHost(atlas ? undefined : 'old-host');
  for (const item of targets) {
    if (!atlas) {
      Reflect.deleteProperty(item, 'workspaceAtlas');
      Reflect.deleteProperty(item, 'workspaceAtlasSlots');
    }
    Object.assign(item.videoTarget, { appBundleId: item === targets[3] ? 'com.apple.Safari' : 'test.' + item.streamTargetId, title: item.streamTargetId,
      windowBoundsTopLeftPx: { x: 0, y: 0, width: 800, height: 600 } });
    Object.assign(item, { inputRoute: 'os-event', focusPolicy: 'bring-to-focus',
      capture: { source: 'ScreenCaptureKit', coordinateSpace: 'macos-top-left-px', scale: 1 } });
  }
  const ids = targets.map(item => item.streamTargetId);
  const stopStream = vi.fn(async () => undefined);
  const select = vi.fn();
  start.mockImplementation(() => new Promise(() => {}));
  function Windows({ focus }: { focus: string }) {
    const base = pane(focus, ids, undefined, false).props;
    return <WorkspaceControlsProvider onLayout={vi.fn()} blocked={false}>
      <WorkspaceStreamPane {...base} content={{ ...base.content, kind: focus === ids[3] ? 'host-browser' : 'stream' }}
        atlasKinds={['stream', 'stream', 'stream', 'host-browser']}
        overlay={{ ...base.overlay, stopStream, workspaceFocused: true, workspaceAtlasSelect: select }}
        renderRemoteWindow={props => <RemoteWindowOverlay {...props} />} />
      <WorkspaceControls />
    </WorkspaceControlsProvider>;
  }
  const view = render(<Windows focus={ids[0]} />);
  await waitFor(() => expect(start).toHaveBeenCalledOnce());
  view.rerender(<Windows focus={ids[3]} />);
  await waitFor(() => expect(start).toHaveBeenCalledTimes(atlas ? 1 : 2));
  if (atlas) {
    fireEvent.click(await screen.findByTestId('remote-window-active-app-switch-button'));
    fireEvent.click(await screen.findByTestId('remote-window-active-app-switch-target-app-2'));
    expect(select).toHaveBeenCalledWith('app-2');
  }
  view.rerender(<Windows focus={ids[0]} />);
  await waitFor(() => expect(start).toHaveBeenCalledTimes(atlas ? 1 : 3));
  if (atlas) {
    expect(start.mock.calls[0][3].selectedTargets).toEqual(targets);
    expect(start.mock.calls[0][3].videoProfile.maxBitrateBps).toBe(Math.round(33_000_000 * 4 * 800 * 600 / (3840 * 2160)));
    expect(singleWindow).not.toHaveBeenCalledWith(true);
    return;
  }
  expect(singleWindow).toHaveBeenCalledWith(true);
  expect(start.mock.calls.map(call => call[1].streamTargetId)).toEqual([ids[0], ids[3], ids[0]]);
  for (const call of start.mock.calls) {
    expect(call[3].workspaceSlotId).toBe('book/atlas');
    expect(call[3]).not.toHaveProperty('selectedTargets');
    expect(call[3]).not.toHaveProperty('workspaceAtlasSlots');
    expect(call[3]).not.toHaveProperty('workspacePreparation');
  }
});

it.each(['desktop', 'composite', 'duplicate'])('refuses %s instead of requesting an unsafe single window', async fault => {
  const { pane, targets, start, singleWindow } = atlasTestHost(fault);
  for (const target of targets) {
    Reflect.deleteProperty(target, 'workspaceAtlas');
    Reflect.deleteProperty(target, 'workspaceAtlasSlots');
  }
  render(pane('app-1', ['app-1', 'app-2'], [3, 4]));
  expect((await screen.findByRole('alert')).textContent).toContain('第 4 格');
  expect(singleWindow).not.toHaveBeenCalledWith(true);
  expect(start).not.toHaveBeenCalled();
});

it.each(['workspaceAtlas', 'workspaceAtlasSlots'])('identifies a host without %s without blaming a single window', async capability => {
  const { pane, targets, start, prepared, ready } = atlasTestHost('old-host');
  for (const target of targets) Reflect.deleteProperty(target, capability);
  render(pane('app-1', ['app-1', 'app-2'], [4, 2]));
  const message = (await screen.findByRole('alert')).textContent!;
  expect(message).toContain('更新主机');
  expect(message).not.toMatch(/第 .*格|撤销|合流|事务|格号/);
  expect(start).not.toHaveBeenCalled();
  expect(prepared).not.toHaveBeenCalled();
  expect(ready).not.toHaveBeenCalled();
});

it('identifies a single unsupported window by its actual position when the host supports other windows', async () => {
  const { pane, start } = atlasTestHost('legacy');
  render(pane('app-1', ['app-1', 'app-2'], [1, 4]));
  const message = (await screen.findByRole('alert')).textContent!;
  expect(message).toMatch(/第 4 格.*窗口/);
  expect(message).not.toMatch(/更新主机|撤销|合流|事务|格号/);
  expect(start).not.toHaveBeenCalled();
});

it.each(['change', 'conflict'])('honors a table %s before dispatching any stream start', async mode => {
  const { pane, start, ready } = atlasTestHost();
  const rows = WORKSPACE_STREAM_SELECTION;
  const first = rows[0];
  const reject = { ...first, op: 'reject' as const };
  if (mode === 'change') rows[0] = reject;
  else rows.push(reject);
  try {
    render(pane('app-1', ['app-1', 'app-2']));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(mode === 'change' ? first.issue : 'TABLE_RULE_AMBIGUOUS');
    expect(start).not.toHaveBeenCalled();
    expect(ready).not.toHaveBeenCalled();
  } finally {
    if (mode === 'change') rows[0] = first;
    else rows.pop();
  }
});

it('keeps the pending control authoritative beyond 12 seconds and accepts late recovery', async () => {
  vi.useFakeTimers();
  const host = { id: 'host', daemonHostId: 'studio' };
  const onPrepareStreamHost = vi.fn(() => 'ctl');
  const requestTargets = vi.fn(async () => ({ targets: [] }));
  const pane = (state: string, lastError?: string) => <WorkspaceStreamPane {...{
    slot: 'book/pane', content: { kind: 'stream', connectionRef: 'host', targetRef: 'window' },
    workspaceHosts: [host], workspaceControls: state ? [{ ...host, id: 'ctl', state, lastError }] : [],
    overlay: { requestTargets }, onPrepareStreamHost,
    renderRemoteWindow: vi.fn(), onRequestRemoteWindowStreamStart: vi.fn(), select: vi.fn(),
  } as unknown as ComponentProps<typeof WorkspaceStreamPane>} />;
  const view = render(pane(''));
  expect(screen.queryByRole('alert')).toBeNull();
  act(() => vi.advanceTimersByTime(13000));
  expect(screen.getByRole('alert').textContent).toBe('连接主机超时');
  view.rerender(pane('connecting'));
  act(() => vi.advanceTimersByTime(20000));
  expect(screen.queryByRole('alert')).toBeNull();
  view.rerender(pane('disconnected', '网络不可用'));
  expect(screen.getByRole('alert').textContent).toBe('网络不可用');
  await act(async () => view.rerender(pane('connected')));
  expect(requestTargets).toHaveBeenCalledWith('ctl');
  expect(screen.getByRole('alert').textContent).toContain('请打开应用后重试');
  expect(onPrepareStreamHost).toHaveBeenNthCalledWith(1, host);
  expect(onPrepareStreamHost).toHaveBeenNthCalledWith(2, host, { forceReconnect: true });
  expect(onPrepareStreamHost).toHaveBeenCalledTimes(2);
});

it('retries a failed live pane when the saved target is reselected without clearing layout history', async () => {
  const { pane, targets, requestTargets } = atlasTestHost('old-host');
  const first = { kind: 'stream' as const, connectionRef: 'host', targetRef: 'app-1' };
  const base = pane('app-1', ['app-1'], [1], false).props as Parameters<typeof WorkspaceStreamPane>[0];
  let capturedFailure: ((reason: string) => void) | undefined;
  const renderOverlay: NonNullable<Parameters<typeof WorkspaceStreamPane>[0]['renderRemoteWindow']> = (props) => {
    capturedFailure = props.onWorkspaceFailure;
    return <button data-testid="retry-trigger" onClick={props.onWorkspaceRetry}>{props.pendingStreamLaunchIntent?.target.streamTargetId}</button>;
  };
  const view = render(<WorkspaceStreamPane {...base} content={first} renderRemoteWindow={renderOverlay} />);
  await screen.findByTestId('retry-trigger');
  act(() => capturedFailure?.('stream died'));
  view.rerender(<WorkspaceStreamPane {...base} content={first}
    overlay={{
      ...base.overlay,
      pendingStreamLaunchIntent: {
        nonce: 99,
        sessionId: 'ctl',
        target: targets[0]! as unknown as NonNullable<ComponentProps<typeof WorkspaceStreamPane>['overlay']['pendingStreamLaunchIntent']>['target'],
      },
    }}
    renderRemoteWindow={renderOverlay} />);
  await waitFor(() => expect(requestTargets).toHaveBeenCalledTimes(2));
  view.unmount();
});

it('resolves legacy Tailscale IP connectionRef against a relay-device host without showing missing-host error', async () => {
  const host = {
    id: 'relay-device:mac-studio:mac-studio',
    createdAt: 1,
    name: 'Mac Studio',
    bridgeHost: '192.168.0.3',
    bridgePort: 3333,
    daemonHostId: 'mac-studio',
    tailscaleHost: '100.66.1.82',
    sessionName: '',
    authType: 'password' as const,
    tags: [],
    pinned: false,
  };
  const requestTargets = vi.fn(async () => ({
    targets: [{
      streamTargetId: 'app-window:7:12',
      workspaceAtlas: true,
      workspaceAtlasSlots: true,
      workspaceTransactions: true,
      videoTarget: { kind: 'app-window', pid: 7, windowId: '12', title: 'Context Construction' },
      inputTarget: { kind: 'app-window' },
      streamMode: 'interactive',
    }],
  }));
  render(<WorkspaceStreamPane {...{
    slot: 'book/legacy-ip',
    content: { kind: 'stream', connectionRef: '100.66.1.82', targetRef: 'app-window:7:12' },
    workspaceHosts: [host],
    workspaceControls: [{ ...host, id: 'ctl-1', state: 'connected' }],
    overlay: { requestTargets },
    onPrepareStreamHost: vi.fn(() => 'ctl-1'),
    renderRemoteWindow: (props: Parameters<NonNullable<ComponentProps<typeof WorkspaceStreamPane>['renderRemoteWindow']>>[0]) => (
      <div data-testid="resolved-legacy-host-launch">{props.pendingStreamLaunchIntent?.target.streamTargetId}</div>
    ),
    onRequestRemoteWindowStreamStart: vi.fn(),
    select: vi.fn(),
  } as unknown as ComponentProps<typeof WorkspaceStreamPane>} />);

  expect(screen.queryByText(/找不到上次连接的主机/)).toBeNull();
  expect((await screen.findByTestId('resolved-legacy-host-launch')).textContent).toBe('app-window:7:12');
});

it('keeps atlas mounted and starts one shared stream when switching focus between Antigravity and iTerm2 across different connectionRef formats for the same host', async () => {
  const host = {
    id: 'tui-card-mac-studio',
    createdAt: 1,
    name: 'Mac Studio',
    bridgeHost: '192.168.0.3',
    bridgePort: 3333,
    daemonHostId: 'mac-studio',
    tailscaleHost: '100.66.1.82',
    sessionName: 'humanagent-pi-93',
    authType: 'password' as const,
    tags: [],
    pinned: false,
  };
  const targets = [
    {
      streamTargetId: 'app-window:99676:27887',
      workspaceAtlas: true,
      workspaceAtlasSlots: true,
      workspaceTransactions: true,
      videoTarget: { kind: 'app-window', pid: 99676, windowId: '27887', title: 'Antigravity', ownerName: 'Antigravity', appBundleId: 'com.google.antigravity' },
      inputTarget: { kind: 'app-window' },
      streamMode: 'interactive',
    },
    {
      streamTargetId: 'app-window:466:71',
      workspaceAtlas: true,
      workspaceAtlasSlots: true,
      workspaceTransactions: true,
      videoTarget: { kind: 'app-window', pid: 466, windowId: '71', title: 'Default (-zsh)', ownerName: 'iTerm', appBundleId: 'com.googlecode.iterm2' },
      inputTarget: { kind: 'app-window' },
      streamMode: 'interactive',
    },
  ];
  const requestTargets = vi.fn(async () => ({ targets }));
  const startStream = vi.fn(async () => ({ streamId: 'shared-atlas-1' }));
  let mounts = 0;
  let unmounts = 0;
  function DummyOverlay(props: Parameters<NonNullable<ComponentProps<typeof WorkspaceStreamPane>['renderRemoteWindow']>>[0]) {
    useEffect(() => {
      mounts += 1;
      void props.startStream?.(props.activeSessionId!, props.pendingStreamLaunchIntent!.target, 'shared-atlas-1', { videoProfile: { tier: 'high', maxBitrateBps: 1000000, targetFps: 60 } } as never);
      return () => { unmounts += 1; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return <div data-testid="atlas-focus">{props.workspaceAtlasFocus}</div>;
  }

  const makeProps = (connectionRef: string, targetRef: string): ComponentProps<typeof WorkspaceStreamPane> => ({
    slot: 'book/shared-host',
    content: { kind: 'stream', connectionRef, targetRef },
    atlasTargets: ['app-window:99676:27887', 'app-window:466:71'],
    atlasSlots: [1, 2],
    atlasFocus: targetRef,
    workspaceHosts: [host],
    workspaceControls: [{ ...host, id: 'ctl-mac', state: 'connected' }] as unknown as ComponentProps<typeof WorkspaceStreamPane>['workspaceControls'],
    overlay: { requestTargets } as unknown as ComponentProps<typeof WorkspaceStreamPane>['overlay'],
    onPrepareStreamHost: vi.fn(() => 'ctl-mac'),
    renderRemoteWindow: props => <DummyOverlay {...props} />,
    onRequestRemoteWindowStreamStart: startStream as unknown as ComponentProps<typeof WorkspaceStreamPane>['onRequestRemoteWindowStreamStart'],
    select: vi.fn(),
  });

  const view = render(<WorkspaceStreamPane {...makeProps('bridge-preset:100.66.1.82:3333::daemon:mac-studio', 'app-window:99676:27887')} />);
  await waitFor(() => expect(startStream).toHaveBeenCalledTimes(1));
  expect((await screen.findByTestId('atlas-focus')).textContent).toBe('app-window:99676:27887');

  view.rerender(<WorkspaceStreamPane {...makeProps('tui-card-mac-studio', 'app-window:466:71')} />);
  expect(screen.getByTestId('atlas-focus').textContent).toBe('app-window:466:71');

  view.rerender(<WorkspaceStreamPane {...makeProps('bridge-preset:100.66.1.82:3333::daemon:mac-studio', 'app-window:99676:27887')} />);
  expect(screen.getByTestId('atlas-focus').textContent).toBe('app-window:99676:27887');

  // Visual preview-rail reordering (swapped atlasTargets/atlasSlots order) must NOT remount or restart the stream.
  view.rerender(
    <WorkspaceStreamPane
      {...makeProps('bridge-preset:100.66.1.82:3333::daemon:mac-studio', 'app-window:99676:27887')}
      atlasTargets={['app-window:466:71', 'app-window:99676:27887']}
      atlasSlots={[2, 1]}
    />,
  );

  expect(mounts).toBe(1);
  expect(unmounts).toBe(0);
  expect(startStream).toHaveBeenCalledTimes(1);
});

it('allows launching a 5-window atlas group across slots 1 to 5', async () => {
  const { pane, targets, start, failure } = atlasTestHost();
  targets.push({
    ...targets[0],
    streamTargetId: 'app-5',
    videoTarget: { kind: 'app-window', pid: 5, windowId: '15' },
  });
  render(pane('app-1', ['app-1', 'app-2', 'app-3', 'app-4', 'app-5'], [1, 2, 3, 4, 5]));
  const launch = await screen.findByTestId('launch');
  fireEvent.click(launch);
  expect(start).toHaveBeenCalledOnce();
  expect(start.mock.calls[0][3].workspaceAtlasSlots).toEqual([1, 2, 3, 4, 5]);
  expect(start.mock.calls[0][3].selectedTargets).toHaveLength(5);
  expect(failure).not.toHaveBeenCalled();
});

it('forwards structured conflict activeGroups and connectionRef when a candidate stream start fails', async () => {
  const { pane, start, failure } = atlasTestHost();
  const activeGroup = {
    groupId: 'app-group:-11:100:0',
    kind: 'app-group' as const,
    title: 'App 组合 (2 个窗口)',
    subscriberCount: 1,
    streamIds: ['s1'],
    width: 1800,
    height: 1000,
    fps: 30,
    bitrateBps: 4_000_000,
    members: [
      { targetId: 'app-window:10:1', pid: 10, windowId: '1', title: 'Gemini' },
      { targetId: 'app-window:20:2', pid: 20, windowId: '2', title: 'Antigravity' },
    ],
  };
  const conflictMessage = '当前组合与主机已支持的组合冲突（最多支持 1+4 共 5 个窗口），是否选择已经支持的这个组合？';
  start.mockImplementation(async (_sessionId: string, _target: unknown, streamId: string) => {
    encoderBudgetConflictSignalChannel.publish({
      failedStreamId: streamId,
      maxEncoders: 2,
      activeStreams: [],
      activeGroups: [activeGroup],
      message: conflictMessage,
    });
    throw new Error(conflictMessage);
  });

  render(pane('app-1', ['app-1', 'app-2'], [1, 2], true));
  const launch = await screen.findByTestId('launch');
  await act(async () => {
    fireEvent.click(launch);
  });
  await waitFor(() => expect(failure).toHaveBeenCalledTimes(1));
  expect(failure.mock.calls[0]?.[0]).toBe(conflictMessage);
  expect(failure.mock.calls[0]?.[1]).toMatchObject({
    connectionRef: 'host',
    activeGroups: [activeGroup],
    message: conflictMessage,
  });
});

it('recovers a parked or errored bound control session automatically and rebinds the returned session id', async () => {
  vi.useFakeTimers();
  const host = { id: 'host', daemonHostId: 'studio' };
  const target = {
    streamTargetId: 'app-1',
    videoTarget: { kind: 'app-window', pid: 1, windowId: '101', title: 'App' },
    inputTarget: { kind: 'app-window' },
  };
  const requestTargets = vi.fn(async () => ({ targets: [target] }));
  const onPrepareStreamHost = vi.fn(() => 'ctl-new');
  const seenProps: Array<{ activeSessionId?: string | null; sessionTransportReady?: boolean }> = [];
  const makePane = (controls: Array<Record<string, unknown>>) => (
    <WorkspaceStreamPane
      {...({
        slot: 'book/live',
        content: { kind: 'stream', connectionRef: 'host', targetRef: 'app-1' },
        workspaceHosts: [host],
        workspaceControls: controls,
        workspaceCandidate: false,
        onPrepareStreamHost,
        overlay: { requestTargets },
        onRequestRemoteWindowStreamStart: vi.fn(),
        select: vi.fn(),
        renderRemoteWindow: (props: Parameters<NonNullable<ComponentProps<typeof WorkspaceStreamPane>['renderRemoteWindow']>>[0]) => {
          seenProps.push({
            activeSessionId: props.activeSessionId,
            sessionTransportReady: props.sessionTransportReady,
          });
          return <div data-testid="live-pane" data-session={props.activeSessionId} data-ready={String(props.sessionTransportReady)} />;
        },
      } as unknown as ComponentProps<typeof WorkspaceStreamPane>)}
    />
  );

  const view = render(makePane([{ ...host, id: 'ctl-old', state: 'connected' }]));
  await act(async () => { await Promise.resolve(); });
  expect(screen.getByTestId('live-pane').dataset.session).toBe('ctl-old');
  expect(screen.getByTestId('live-pane').dataset.ready).toBe('true');

  view.rerender(makePane([{ ...host, id: 'ctl-old', state: 'idle' }]));
  await act(async () => { vi.advanceTimersByTime(10); });
  expect(onPrepareStreamHost).toHaveBeenCalledWith(host, undefined);
  expect(screen.getByTestId('live-pane').dataset.session).toBe('ctl-new');

  view.rerender(makePane([{ ...host, id: 'ctl-new', state: 'connected' }]));
  expect(screen.getByTestId('live-pane').dataset.ready).toBe('true');
});

it('rebinds immediately when another connected control session replaces the bound one', async () => {
  const host = { id: 'host', daemonHostId: 'studio' };
  const target = {
    streamTargetId: 'app-1',
    videoTarget: { kind: 'app-window', pid: 1, windowId: '101', title: 'App' },
    inputTarget: { kind: 'app-window' },
  };
  const makePane = (controls: Array<Record<string, unknown>>) => (
    <WorkspaceStreamPane
      {...({
        slot: 'book/rebind',
        content: { kind: 'stream', connectionRef: 'host', targetRef: 'app-1' },
        workspaceHosts: [host],
        workspaceControls: controls,
        workspaceCandidate: false,
        onPrepareStreamHost: vi.fn(),
        overlay: { requestTargets: vi.fn(async () => ({ targets: [target] })) },
        onRequestRemoteWindowStreamStart: vi.fn(),
        select: vi.fn(),
        renderRemoteWindow: (props: Parameters<NonNullable<ComponentProps<typeof WorkspaceStreamPane>['renderRemoteWindow']>>[0]) => (
          <div data-testid="rebind-pane" data-session={props.activeSessionId} data-ready={String(props.sessionTransportReady)} />
        ),
      } as unknown as ComponentProps<typeof WorkspaceStreamPane>)}
    />
  );

  const view = render(makePane([{ ...host, id: 'ctl-1', state: 'connected' }]));
  await act(async () => { await Promise.resolve(); });
  expect(screen.getByTestId('rebind-pane').dataset.session).toBe('ctl-1');

  view.rerender(makePane([
    { ...host, id: 'ctl-1', state: 'closed' },
    { ...host, id: 'ctl-2', state: 'connected' },
  ]));
  expect(screen.getByTestId('rebind-pane').dataset.session).toBe('ctl-2');
  expect(screen.getByTestId('rebind-pane').dataset.ready).toBe('true');
});

it('escalates stale targets via requestTargets and falls back to forced control reconnect on failure', async () => {
  const host = { id: 'host', daemonHostId: 'studio' };
  const initialTarget = {
    streamTargetId: 'app-1',
    videoTarget: { kind: 'app-window', pid: 1, windowId: '101', title: 'App' },
    inputTarget: { kind: 'app-window' },
  };
  const refreshedTarget = {
    streamTargetId: 'app-1',
    videoTarget: { kind: 'app-window', pid: 1, windowId: '202', title: 'App' },
    inputTarget: { kind: 'app-window' },
  };
  const requestTargets = vi.fn()
    .mockResolvedValueOnce({ targets: [initialTarget] })
    .mockResolvedValueOnce({ targets: [refreshedTarget] })
    .mockRejectedValueOnce(new Error('zombie socket'));
  const onPrepareStreamHost = vi.fn(() => 'ctl-rebuilt');
  let latestEscalate: ((attempt: number) => boolean | void) | undefined;
  let latestWindowId = '';

  render(
    <WorkspaceStreamPane
      {...({
        slot: 'book/escalate',
        content: { kind: 'stream', connectionRef: 'host', targetRef: 'app-1' },
        workspaceHosts: [host],
        workspaceControls: [{ ...host, id: 'ctl-1', state: 'connected' }],
        workspaceCandidate: false,
        onPrepareStreamHost,
        overlay: { requestTargets },
        onRequestRemoteWindowStreamStart: vi.fn(),
        select: vi.fn(),
        renderRemoteWindow: (props: Parameters<NonNullable<ComponentProps<typeof WorkspaceStreamPane>['renderRemoteWindow']>>[0]) => {
          latestEscalate = props.onWorkspaceEscalateRecovery;
          latestWindowId = props.pendingStreamLaunchIntent?.target.videoTarget.windowId ?? '';
          return <div data-testid="escalate-pane" data-window={latestWindowId} />;
        },
      } as unknown as ComponentProps<typeof WorkspaceStreamPane>)}
    />,
  );

  await waitFor(() => expect(screen.getByTestId('escalate-pane').dataset.window).toBe('101'));

  await act(async () => {
    expect(latestEscalate?.(2)).toBe(true);
    await Promise.resolve();
  });
  await waitFor(() => expect(screen.getByTestId('escalate-pane').dataset.window).toBe('202'));
  expect(onPrepareStreamHost).not.toHaveBeenCalled();

  await act(async () => {
    expect(latestEscalate?.(2)).toBe(true);
    await Promise.resolve();
  });
  await waitFor(() => expect(onPrepareStreamHost).toHaveBeenCalledWith(host, { forceReconnect: true }));
});

it('allows control recovery when navigator.onLine is false if host has direct LAN/Tailscale IP', async () => {
  const originalOnLine = navigator.onLine;
  const directHost = { id: 'host-lan', daemonHostId: 'studio', bridgeHost: '192.168.1.50', bridgePort: 3333 };
  const dnsOnlyHost = { id: 'host-dns', daemonHostId: 'cloud', bridgeHost: 'relay.example.com', bridgePort: 3333 };
  const target = {
    streamTargetId: 'app-1',
    videoTarget: { kind: 'app-window', pid: 1, windowId: '101' },
    inputTarget: { kind: 'app-window' },
    streamMode: 'interactive',
  };
  const onPrepareDirect = vi.fn(() => 'ctl-lan-rebuilt');
  const onPrepareDns = vi.fn(() => 'ctl-dns-rebuilt');
  let triggerDirect: ((attempt: number) => boolean | void) | undefined;
  let triggerDns: ((attempt: number) => boolean | void) | undefined;

  try {
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });
    const directView = render(
      <WorkspaceStreamPane
        {...({
          slot: 'book/offline-lan',
          content: { kind: 'stream', connectionRef: 'host-lan', targetRef: 'app-1' },
          workspaceHosts: [directHost],
          workspaceControls: [{ ...directHost, id: 'ctl-1', state: 'connected' }],
          workspaceCandidate: false,
          onPrepareStreamHost: onPrepareDirect,
          overlay: {
            requestTargets: vi.fn()
              .mockResolvedValueOnce({ targets: [target] })
              .mockRejectedValueOnce(new Error('probe failed')),
          },
          onRequestRemoteWindowStreamStart: vi.fn(),
          select: vi.fn(),
          renderRemoteWindow: (props: Parameters<NonNullable<ComponentProps<typeof WorkspaceStreamPane>['renderRemoteWindow']>>[0]) => {
            triggerDirect = props.onWorkspaceEscalateRecovery;
            return <div data-testid="offline-lan-pane" />;
          },
        } as unknown as ComponentProps<typeof WorkspaceStreamPane>)}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('offline-lan-pane')).toBeTruthy());
    await act(async () => {
      triggerDirect?.(2);
      await Promise.resolve();
    });
    await waitFor(() => expect(onPrepareDirect).toHaveBeenCalledWith(directHost, { forceReconnect: true }));
    directView.unmount();

    render(
      <WorkspaceStreamPane
        {...({
          slot: 'book/offline-dns',
          content: { kind: 'stream', connectionRef: 'host-dns', targetRef: 'app-1' },
          workspaceHosts: [dnsOnlyHost],
          workspaceControls: [{ ...dnsOnlyHost, id: 'ctl-2', state: 'connected' }],
          workspaceCandidate: false,
          onPrepareStreamHost: onPrepareDns,
          overlay: {
            requestTargets: vi.fn()
              .mockResolvedValueOnce({ targets: [target] })
              .mockRejectedValueOnce(new Error('probe failed')),
          },
          onRequestRemoteWindowStreamStart: vi.fn(),
          select: vi.fn(),
          renderRemoteWindow: (props: Parameters<NonNullable<ComponentProps<typeof WorkspaceStreamPane>['renderRemoteWindow']>>[0]) => {
            triggerDns = props.onWorkspaceEscalateRecovery;
            return <div data-testid="offline-dns-pane" />;
          },
        } as unknown as ComponentProps<typeof WorkspaceStreamPane>)}
      />,
    );
    await waitFor(() => expect(screen.getByTestId('offline-dns-pane')).toBeTruthy());
    await act(async () => {
      triggerDns?.(2);
      await Promise.resolve();
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(onPrepareDns).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(navigator, 'onLine', { value: originalOnLine, configurable: true });
  }
});

function createVirtualDisplayHost(initialWidth = 518, initialHeight = 594) {
  const host = { id: 'win-host', daemonHostId: 'jason-hw-desktop' };
  const virtualTarget = {
    streamTargetId: 'app-window:0:display:virtual:1036x1188',
    streamMode: 'interactive',
    workspaceAtlas: false,
    workspaceAtlasSlots: false,
    workspaceTransactions: false,
    capture: { displayBoundsTopLeftPx: { x: 0, y: 0, width: 1036, height: 1188 } },
    videoTarget: {
      kind: 'app-window',
      pid: 0,
      windowId: 'display:virtual:1036x1188',
      appBundleId: 'com.zterm.virtual-display',
      title: '触控扩展屏',
      windowBoundsTopLeftPx: { x: 0, y: 0, width: 1036, height: 1188 },
      cropRectTopLeftPx: { x: 0, y: 0, width: 1036, height: 1188 },
    },
    inputTarget: { kind: 'app-window' },
  };
  const requestTargets = vi.fn(async () => ({ targets: [virtualTarget] }));
  const renderPane = (keyboardOcclusionPx = 0) => (
    <WorkspaceStreamPane
      {...({
        slot: 'book/virtual-ime',
        content: { kind: 'stream', connectionRef: 'win-host', targetRef: 'app-window:0:display:virtual:1036x1188' },
        workspaceHosts: [host],
        workspaceControls: [{ ...host, id: 'ctl-win', state: 'connected' }],
        workspaceCandidate: false,
        overlay: { requestTargets, keyboardOcclusionPx },
        onRequestRemoteWindowStreamStart: vi.fn(),
        select: vi.fn(),
        renderRemoteWindow: (props: Parameters<NonNullable<ComponentProps<typeof WorkspaceStreamPane>['renderRemoteWindow']>>[0]) => {
          const intent = props.pendingStreamLaunchIntent!;
          return <div data-testid="vdisp-target" data-nonce={intent.nonce}>{intent.target.streamTargetId}</div>;
        },
      } as unknown as ComponentProps<typeof WorkspaceStreamPane>)}
    />
  );
  Object.defineProperty(window, 'innerWidth', { value: initialWidth, configurable: true });
  Object.defineProperty(window, 'innerHeight', { value: initialHeight, configurable: true });
  Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
  return { renderPane, requestTargets };
}

it('does not resize or remount a virtual display during IME window-resize or within the 800ms settle window', async () => {
  const prevInset = (window as Window & { __ZTERM_HARMONY_KEYBOARD_INSET_PX?: number }).__ZTERM_HARMONY_KEYBOARD_INSET_PX;
  const prevProfile = window.__ZTERM_HARMONY_DEVICE_PROFILE;
  const origW = window.innerWidth;
  const origH = window.innerHeight;
  const origDpr = window.devicePixelRatio;
  try {
    (window as Window & { __ZTERM_HARMONY_KEYBOARD_INSET_PX?: number }).__ZTERM_HARMONY_KEYBOARD_INSET_PX = 0;
    const { renderPane } = createVirtualDisplayHost(518, 594);
    const view = render(renderPane(0));
    const el = await screen.findByTestId('vdisp-target');
    const initialTarget = el.textContent;
    expect(initialTarget).toBe('app-window:0:display:virtual:1036x796');
    const initialNonce = el.dataset.nonce;

    vi.useFakeTimers();
    // Simulate soft keyboard opening: viewport shrinks to 342px and resize fires
    (window as Window & { __ZTERM_HARMONY_KEYBOARD_INSET_PX?: number }).__ZTERM_HARMONY_KEYBOARD_INSET_PX = 252;
    view.rerender(renderPane(252));
    Object.defineProperty(window, 'innerHeight', { value: 342, configurable: true });
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
      vi.advanceTimersByTime(500);
    });
    expect(screen.getByTestId('vdisp-target').textContent).toBe(initialTarget);
    expect(screen.getByTestId('vdisp-target').dataset.nonce).toBe(initialNonce);

    // Simulate soft keyboard closing + bounce resize within 800ms settle window
    (window as Window & { __ZTERM_HARMONY_KEYBOARD_INSET_PX?: number }).__ZTERM_HARMONY_KEYBOARD_INSET_PX = 0;
    view.rerender(renderPane(0));
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
      vi.advanceTimersByTime(400);
    });
    expect(screen.getByTestId('vdisp-target').textContent).toBe(initialTarget);
    expect(screen.getByTestId('vdisp-target').dataset.nonce).toBe(initialNonce);
  } finally {
    (window as Window & { __ZTERM_HARMONY_KEYBOARD_INSET_PX?: number }).__ZTERM_HARMONY_KEYBOARD_INSET_PX = prevInset;
    window.__ZTERM_HARMONY_DEVICE_PROFILE = prevProfile;
    Object.defineProperty(window, 'innerWidth', { value: origW, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: origH, configurable: true });
    Object.defineProperty(window, 'devicePixelRatio', { value: origDpr, configurable: true });
  }
});

it('defers real device-profile resize while IME is open and applies it after IME closes', async () => {
  const prevInset = (window as Window & { __ZTERM_HARMONY_KEYBOARD_INSET_PX?: number }).__ZTERM_HARMONY_KEYBOARD_INSET_PX;
  const prevProfile = window.__ZTERM_HARMONY_DEVICE_PROFILE;
  const origW = window.innerWidth;
  const origH = window.innerHeight;
  const origDpr = window.devicePixelRatio;
  try {
    (window as Window & { __ZTERM_HARMONY_KEYBOARD_INSET_PX?: number }).__ZTERM_HARMONY_KEYBOARD_INSET_PX = 0;
    const { renderPane } = createVirtualDisplayHost(518, 594);
    const view = render(renderPane(0));
    const el = await screen.findByTestId('vdisp-target');
    const initialTarget = el.textContent;
    expect(initialTarget).toBe('app-window:0:display:virtual:1036x796');

    vi.useFakeTimers();
    // Open IME, then fire real device-profile change (e.g. unfold to 640x480)
    (window as Window & { __ZTERM_HARMONY_KEYBOARD_INSET_PX?: number }).__ZTERM_HARMONY_KEYBOARD_INSET_PX = 200;
    view.rerender(renderPane(200));
    Object.defineProperty(window, 'innerWidth', { value: 640, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 480, configurable: true });
    const nextProfile = { deviceType: 'phone', formFactor: 'foldable-wide' as const, widthVp: 640, heightVp: 480, landscape: true };
    window.__ZTERM_HARMONY_DEVICE_PROFILE = nextProfile;
    await act(async () => {
      dispatchHarmonyDeviceProfile(nextProfile);
      vi.advanceTimersByTime(500);
    });
    // Still deferred while IME is open
    expect(screen.getByTestId('vdisp-target').textContent).toBe(initialTarget);

    // Close IME and wait past settle window -> deferred profile resize applies
    (window as Window & { __ZTERM_HARMONY_KEYBOARD_INSET_PX?: number }).__ZTERM_HARMONY_KEYBOARD_INSET_PX = 0;
    view.rerender(renderPane(0));
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId('vdisp-target').textContent).toBe('app-window:0:display:virtual:1280x960');
  } finally {
    (window as Window & { __ZTERM_HARMONY_KEYBOARD_INSET_PX?: number }).__ZTERM_HARMONY_KEYBOARD_INSET_PX = prevInset;
    window.__ZTERM_HARMONY_DEVICE_PROFILE = prevProfile;
    Object.defineProperty(window, 'innerWidth', { value: origW, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: origH, configurable: true });
    Object.defineProperty(window, 'devicePixelRatio', { value: origDpr, configurable: true });
  }
});

it('keeps exact manual virtual display resolution (500x600) on wide viewport and ignores resize/device-profile events', async () => {
  const prevProfile = window.__ZTERM_HARMONY_DEVICE_PROFILE;
  const origW = window.innerWidth;
  const origH = window.innerHeight;
  const origDpr = window.devicePixelRatio;
  try {
    Object.defineProperty(window, 'innerWidth', { value: 1480, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 924, configurable: true });
    Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
    window.__ZTERM_HARMONY_DEVICE_PROFILE = { deviceType: 'tablet', formFactor: 'tablet', widthVp: 1480, heightVp: 924, landscape: true };
    const host = { id: 'win-host', daemonHostId: 'jason-hw-desktop' };
    const virtualTemplate = {
      streamTargetId: 'app-window:0:display:virtual:1280x800',
      streamMode: 'interactive',
      workspaceAtlas: false,
      workspaceAtlasSlots: false,
      workspaceTransactions: false,
      capture: { displayBoundsTopLeftPx: { x: 0, y: 0, width: 1280, height: 800 } },
      videoTarget: {
        kind: 'app-window',
        pid: 0,
        windowId: 'display:virtual:1280x800',
        appBundleId: 'com.zterm.virtual-display',
        title: '触控扩展屏',
        windowBoundsTopLeftPx: { x: 0, y: 0, width: 1280, height: 800 },
        cropRectTopLeftPx: { x: 0, y: 0, width: 1280, height: 800 },
      },
      inputTarget: { kind: 'app-window' },
    };
    const requestTargets = vi.fn(async () => ({ targets: [virtualTemplate] }));
    render(
      <WorkspaceStreamPane
        {...({
          slot: 'book/virtual-manual',
          content: {
            kind: 'stream',
            connectionRef: 'win-host',
            targetRef: 'app-window:0:display:virtual:500x600',
            virtualDisplaySizeMode: 'manual',
          },
          workspaceHosts: [host],
          workspaceControls: [{ ...host, id: 'ctl-win', state: 'connected' }],
          workspaceCandidate: false,
          overlay: { requestTargets },
          onRequestRemoteWindowStreamStart: vi.fn(),
          select: vi.fn(),
          renderRemoteWindow: (props: Parameters<NonNullable<ComponentProps<typeof WorkspaceStreamPane>['renderRemoteWindow']>>[0]) => {
            const intent = props.pendingStreamLaunchIntent!;
            return <div data-testid="vdisp-manual-target" data-nonce={intent.nonce}>{intent.target.streamTargetId}</div>;
          },
        } as unknown as ComponentProps<typeof WorkspaceStreamPane>)}
      />,
    );
    const el = await screen.findByTestId('vdisp-manual-target');
    expect(el.textContent).toBe('app-window:0:display:virtual:500x600');
    const initialNonce = el.dataset.nonce;

    vi.useFakeTimers();
    Object.defineProperty(window, 'innerWidth', { value: 900, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 1200, configurable: true });
    const nextProfile = { deviceType: 'tablet', formFactor: 'tablet' as const, widthVp: 900, heightVp: 1200, landscape: false };
    window.__ZTERM_HARMONY_DEVICE_PROFILE = nextProfile;
    await act(async () => {
      window.dispatchEvent(new Event('resize'));
      dispatchHarmonyDeviceProfile(nextProfile);
      vi.advanceTimersByTime(1000);
    });
    expect(screen.getByTestId('vdisp-manual-target').textContent).toBe('app-window:0:display:virtual:500x600');
    expect(screen.getByTestId('vdisp-manual-target').dataset.nonce).toBe(initialNonce);
  } finally {
    window.__ZTERM_HARMONY_DEVICE_PROFILE = prevProfile;
    Object.defineProperty(window, 'innerWidth', { value: origW, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: origH, configurable: true });
    Object.defineProperty(window, 'devicePixelRatio', { value: origDpr, configurable: true });
  }
});

it('recovers when initial requestTargets hangs past 6s and retries cleanly to launch', async () => {
  vi.useFakeTimers();
  try {
    const host = { id: 'host', daemonHostId: 'studio', bridgeHost: '100.66.1.82', bridgePort: 3333 };
    const target = {
      streamTargetId: 'app-1',
      videoTarget: { kind: 'app-window', pid: 1, windowId: '303', title: 'App' },
      inputTarget: { kind: 'app-window' },
    };
    const requestTargets = vi.fn()
      .mockImplementationOnce(() => new Promise(() => undefined))
      .mockResolvedValueOnce({ targets: [target] });
    const onPrepareStreamHost = vi.fn(() => 'ctl-1');

    render(
      <WorkspaceStreamPane
        {...({
          slot: 'book/initial-timeout',
          content: { kind: 'stream', connectionRef: 'host', targetRef: 'app-1' },
          workspaceHosts: [host],
          workspaceControls: [{ ...host, id: 'ctl-1', state: 'connected' }],
          workspaceCandidate: false,
          onPrepareStreamHost,
          overlay: { requestTargets },
          onRequestRemoteWindowStreamStart: vi.fn(),
          select: vi.fn(),
          renderRemoteWindow: (props: Parameters<NonNullable<ComponentProps<typeof WorkspaceStreamPane>['renderRemoteWindow']>>[0]) => (
            <div data-testid="recovered-pane" data-window={props.pendingStreamLaunchIntent?.target.videoTarget.windowId ?? ''} />
          ),
        } as unknown as ComponentProps<typeof WorkspaceStreamPane>)}
      />,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(6_100);
    });
    expect(onPrepareStreamHost).toHaveBeenCalledWith(host, { forceReconnect: true });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(screen.getByTestId('recovered-pane').dataset.window).toBe('303');
    expect(requestTargets).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it('force-recovers a stuck connecting control session even when launch is null', async () => {
  vi.useFakeTimers();
  try {
    const host = { id: 'host', daemonHostId: 'studio', bridgeHost: '100.66.1.82', bridgePort: 3333 };
    const onPrepareStreamHost = vi.fn((_h?: unknown, _opts?: { forceReconnect?: boolean }) => 'ctl-stuck');

    render(
      <WorkspaceStreamPane
        {...({
          slot: 'book/stuck-connecting',
          content: { kind: 'stream', connectionRef: 'host', targetRef: 'app-1' },
          workspaceHosts: [host],
          workspaceControls: [{ ...host, id: 'ctl-stuck', state: 'connecting' }],
          workspaceCandidate: false,
          onPrepareStreamHost,
          overlay: { requestTargets: vi.fn() },
          onRequestRemoteWindowStreamStart: vi.fn(),
          select: vi.fn(),
          renderRemoteWindow: () => <div data-testid="never-launched" />,
        } as unknown as ComponentProps<typeof WorkspaceStreamPane>)}
      />,
    );

    expect(onPrepareStreamHost).not.toHaveBeenCalledWith(host, { forceReconnect: true });
    // Foreground resume / online events must not abort an in-flight connecting handshake.
    await act(async () => {
      window.dispatchEvent(new Event('online'));
      window.ZTermNativeLifecycle?.notifyForegroundResume();
      await vi.advanceTimersByTimeAsync(5_900);
    });
    expect(onPrepareStreamHost).not.toHaveBeenCalledWith(host, { forceReconnect: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(onPrepareStreamHost).toHaveBeenCalledWith(host, { forceReconnect: true });
  } finally {
    vi.useRealTimers();
  }
});

it('wakes a disconnected control session immediately on foreground resume without force-reconnecting', async () => {
  vi.useFakeTimers();
  try {
    const host = { id: 'host', daemonHostId: 'studio', bridgeHost: '100.66.1.82', bridgePort: 3333 };
    const onPrepareStreamHost = vi.fn(() => 'ctl-disc');

    render(
      <WorkspaceStreamPane
        {...({
          slot: 'book/disc-wake',
          content: { kind: 'stream', connectionRef: 'host', targetRef: 'app-1' },
          workspaceHosts: [host],
          workspaceControls: [{ ...host, id: 'ctl-disc', state: 'disconnected' }],
          workspaceCandidate: false,
          onPrepareStreamHost,
          overlay: { requestTargets: vi.fn() },
          onRequestRemoteWindowStreamStart: vi.fn(),
          select: vi.fn(),
          renderRemoteWindow: () => <div data-testid="never-launched" />,
        } as unknown as ComponentProps<typeof WorkspaceStreamPane>)}
      />,
    );

    const callsBeforeWake = onPrepareStreamHost.mock.calls.length;
    await act(async () => {
      window.ZTermNativeLifecycle?.notifyForegroundResume();
    });
    expect(onPrepareStreamHost.mock.calls.length).toBeGreaterThan(callsBeforeWake);
    expect(onPrepareStreamHost).not.toHaveBeenCalledWith(host, { forceReconnect: true });
  } finally {
    vi.useRealTimers();
  }
});

it('does not force-reconnect shared host transport when daemon returns media catalog unavailable', async () => {
  const host = { id: 'host', daemonHostId: 'studio', bridgeHost: '100.66.1.82', bridgePort: 3333 };
  const requestTargets = vi.fn().mockRejectedValue(new Error('无法读取主机的串流窗口列表'));
  const onPrepareStreamHost = vi.fn(() => 'ctl-1');

  render(
    <WorkspaceStreamPane
      {...({
        slot: 'book/catalog-unavailable',
        content: { kind: 'stream', connectionRef: 'host', targetRef: 'app-1' },
        workspaceHosts: [host],
        workspaceControls: [{ ...host, id: 'ctl-1', state: 'connected' }],
        workspaceCandidate: false,
        onPrepareStreamHost,
        overlay: { requestTargets },
        onRequestRemoteWindowStreamStart: vi.fn(),
        select: vi.fn(),
        renderRemoteWindow: () => <div data-testid="should-not-launch" />,
      } as unknown as ComponentProps<typeof WorkspaceStreamPane>)}
    />,
  );

  const alert = await screen.findByRole('alert');
  expect(alert.textContent).toContain('无法读取主机的串流窗口列表');
  expect(onPrepareStreamHost).not.toHaveBeenCalledWith(host, { forceReconnect: true });
  expect(requestTargets).toHaveBeenCalledTimes(1);
});

it('caps initial target timeout force-reconnects even when connectedId flaps across reconnects', async () => {
  vi.useFakeTimers();
  try {
    const host = { id: 'host', daemonHostId: 'studio', bridgeHost: '100.66.1.82', bridgePort: 3333 };
    const requestTargets = vi.fn(() => new Promise(() => undefined));
    const onPrepareStreamHost = vi.fn((_h?: unknown, _opts?: { forceReconnect?: boolean }) => 'ctl-1');
    const makePane = (state: string) => (
      <WorkspaceStreamPane
        {...({
          slot: 'book/timeout-cap',
          content: { kind: 'stream', connectionRef: 'host', targetRef: 'app-1' },
          workspaceHosts: [host],
          workspaceControls: [{ ...host, id: 'ctl-1', state }],
          workspaceCandidate: false,
          onPrepareStreamHost,
          overlay: { requestTargets },
          onRequestRemoteWindowStreamStart: vi.fn(),
          select: vi.fn(),
          renderRemoteWindow: () => <div data-testid="never-launched" />,
        } as unknown as ComponentProps<typeof WorkspaceStreamPane>)}
      />
    );

    const view = render(makePane('connected'));
    for (let i = 0; i < 4; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(6_100);
      });
      view.rerender(makePane('reconnecting'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      view.rerender(makePane('connected'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_900);
      });
    }

    const forceCalls = onPrepareStreamHost.mock.calls.filter(
      (call) => (call[1] as { forceReconnect?: boolean } | undefined)?.forceReconnect === true,
    );
    expect(forceCalls.length).toBeLessThanOrEqual(3);
    expect(screen.getByRole('alert').textContent).toContain('读取主机窗口超时');
  } finally {
    vi.useRealTimers();
  }
});

it('caps stuck-connecting force-reconnect retries instead of spinning forever', async () => {
  vi.useFakeTimers();
  try {
    const host = { id: 'host', daemonHostId: 'studio', bridgeHost: '100.66.1.82', bridgePort: 3333 };
    const onPrepareStreamHost = vi.fn((_h?: unknown, _opts?: { forceReconnect?: boolean }) => 'ctl-stuck');

    render(
      <WorkspaceStreamPane
        {...({
          slot: 'book/stuck-connecting-cap',
          content: { kind: 'stream', connectionRef: 'host', targetRef: 'app-1' },
          workspaceHosts: [host],
          workspaceControls: [{ ...host, id: 'ctl-stuck', state: 'connecting' }],
          workspaceCandidate: false,
          onPrepareStreamHost,
          overlay: { requestTargets: vi.fn() },
          onRequestRemoteWindowStreamStart: vi.fn(),
          select: vi.fn(),
          renderRemoteWindow: () => <div data-testid="never-launched" />,
        } as unknown as ComponentProps<typeof WorkspaceStreamPane>)}
      />,
    );

    for (let i = 0; i < 6; i += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(8_100);
      });
    }

    const forceCalls = onPrepareStreamHost.mock.calls.filter(
      (call) => (call[1] as { forceReconnect?: boolean } | undefined)?.forceReconnect === true,
    );
    expect(forceCalls.length).toBeLessThanOrEqual(4);
  } finally {
    vi.useRealTimers();
  }
});

it('preserves explicitVirtualSize and detached floating virtual display sizes and sets manualConnect only on explicit launch', async () => {
  const host = { id: 'win-host', daemonHostId: 'jason-hw-desktop' };
  const virtualTarget = {
    streamTargetId: 'app-window:0:display:virtual:1036x1188',
    streamMode: 'interactive',
    workspaceAtlas: false,
    workspaceAtlasSlots: false,
    workspaceTransactions: false,
    capture: { displayBoundsTopLeftPx: { x: 0, y: 0, width: 1036, height: 1188 } },
    videoTarget: {
      kind: 'app-window',
      pid: 0,
      windowId: 'display:virtual:1036x1188',
      appBundleId: 'com.zterm.virtual-display',
      title: '触控扩展屏',
      windowBoundsTopLeftPx: { x: 0, y: 0, width: 1036, height: 1188 },
      cropRectTopLeftPx: { x: 0, y: 0, width: 1036, height: 1188 },
    },
    inputTarget: { kind: 'app-window' },
  };
  const onRequestRemoteWindowStreamStart = vi.fn(
    async (_sessionId: string, _target: unknown, _streamId: string, _options?: Record<string, unknown>) => ({ streamId: 's-1', mediaStream: null }),
  );
  const requestTargets = vi.fn(async () => ({ targets: [virtualTarget] }));
  let startFn: ((sessionId: string, target: any, streamId: string, options: any) => Promise<any>) | undefined;
  let escalateFn: ((attempt: number) => boolean | void) | undefined;

  const { unmount } = render(
    <WorkspaceStreamPane
      {...({
        slot: 'book/explicit-vd',
        content: {
          kind: 'stream',
          connectionRef: 'win-host',
          targetRef: 'app-window:0:display:virtual:800x1000',
          explicitVirtualSize: true,
        },
        workspaceHosts: [host],
        workspaceControls: [{ ...host, id: 'ctl-win', state: 'connected' }],
        workspaceCandidate: false,
        onPrepareStreamHost: vi.fn(),
        overlay: { requestTargets },
        onRequestRemoteWindowStreamStart,
        select: vi.fn(),
        renderRemoteWindow: (props: Parameters<NonNullable<ComponentProps<typeof WorkspaceStreamPane>['renderRemoteWindow']>>[0]) => {
          startFn = props.startStream;
          escalateFn = props.onWorkspaceEscalateRecovery;
          return <div data-testid="explicit-vd-target">{props.pendingStreamLaunchIntent?.target.streamTargetId}</div>;
        },
      } as unknown as ComponentProps<typeof WorkspaceStreamPane>)}
    />,
  );

  await waitFor(() => expect(screen.getByTestId('explicit-vd-target').textContent).toBe('app-window:0:display:virtual:800x1000'));
  await act(async () => {
    await startFn?.(
      'ctl-win',
      {
        ...virtualTarget,
        streamTargetId: 'app-window:0:display:virtual:800x1000',
        videoTarget: { ...virtualTarget.videoTarget, windowId: 'display:virtual:800x1000' },
      },
      'stream-explicit',
      { videoProfile: { preference: 'quality' } },
    );
  });
  expect(onRequestRemoteWindowStreamStart).toHaveBeenLastCalledWith(
    'ctl-win',
    expect.objectContaining({ streamTargetId: 'app-window:0:display:virtual:800x1000' }),
    'stream-explicit',
    expect.objectContaining({ manualConnect: true }),
  );

  // Passive recovery keeps the explicit size and omits manualConnect.
  await act(async () => {
    escalateFn?.(1);
    await Promise.resolve();
  });
  await waitFor(() => expect(requestTargets).toHaveBeenCalledTimes(2));
  expect(screen.getByTestId('explicit-vd-target').textContent).toBe('app-window:0:display:virtual:800x1000');
  await act(async () => {
    await startFn?.(
      'ctl-win',
      {
        ...virtualTarget,
        streamTargetId: 'app-window:0:display:virtual:800x1000',
        videoTarget: { ...virtualTarget.videoTarget, windowId: 'display:virtual:800x1000' },
      },
      'stream-recovery',
      { videoProfile: { preference: 'quality' } },
    );
  });
  const recoveryCallOpts = onRequestRemoteWindowStreamStart.mock.calls.at(-1)?.[3] as Record<string, unknown> | undefined;
  expect(recoveryCallOpts?.manualConnect).toBeUndefined();
  unmount();

  // Detached floating host also preserves its target resolution without adapting to container size.
  render(
    <WorkspaceStreamPane
      {...({
        slot: 'book/detached-vd',
        isDetachedFloatingHost: true,
        content: {
          kind: 'stream',
          connectionRef: 'win-host',
          targetRef: 'app-window:0:display:virtual:720x960',
        },
        workspaceHosts: [host],
        workspaceControls: [{ ...host, id: 'ctl-win', state: 'connected' }],
        workspaceCandidate: false,
        onPrepareStreamHost: vi.fn(),
        overlay: { requestTargets: vi.fn(async () => ({ targets: [virtualTarget] })) },
        onRequestRemoteWindowStreamStart,
        select: vi.fn(),
        renderRemoteWindow: (props: Parameters<NonNullable<ComponentProps<typeof WorkspaceStreamPane>['renderRemoteWindow']>>[0]) => (
          <div data-testid="detached-vd-target">{props.pendingStreamLaunchIntent?.target.streamTargetId}</div>
        ),
      } as unknown as ComponentProps<typeof WorkspaceStreamPane>)}
    />,
  );
  await waitFor(() => expect(screen.getByTestId('detached-vd-target').textContent).toBe('app-window:0:display:virtual:720x960'));
});

it('keeps Atlas stream mounted without reconnect when switching between panes with differing virtualDisplaySizeMode', async () => {
  const host = { id: 'mac-host', daemonHostId: 'mac-studio', name: 'Mac Studio' };
  const targets = [
    {
      streamTargetId: 'app-window:10:1',
      workspaceAtlas: true,
      workspaceAtlasSlots: true,
      workspaceTransactions: true,
      videoTarget: { kind: 'app-window', pid: 10, windowId: '1', title: 'Editor', ownerName: 'Code' },
      inputTarget: { kind: 'app-window' },
      streamMode: 'interactive',
    },
    {
      streamTargetId: 'app-window:20:2',
      workspaceAtlas: true,
      workspaceAtlasSlots: true,
      workspaceTransactions: true,
      videoTarget: { kind: 'app-window', pid: 20, windowId: '2', title: 'Terminal', ownerName: 'iTerm2' },
      inputTarget: { kind: 'app-window' },
      streamMode: 'interactive',
    },
  ];
  const requestTargets = vi.fn(async () => ({ targets }));
  const startStream = vi.fn(async () => ({ streamId: 'atlas-stable-1' }));
  let mounts = 0;
  let unmounts = 0;
  function DummyOverlay(props: Parameters<NonNullable<ComponentProps<typeof WorkspaceStreamPane>['renderRemoteWindow']>>[0]) {
    useEffect(() => {
      mounts += 1;
      void props.startStream?.(props.activeSessionId!, props.pendingStreamLaunchIntent!.target, 'atlas-stable-1', { videoProfile: { tier: 'high', maxBitrateBps: 1000000, targetFps: 60 } } as never);
      return () => { unmounts += 1; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return <div data-testid="atlas-vd-focus">{props.workspaceAtlasFocus}</div>;
  }

  const makeProps = (targetRef: string, virtualDisplaySizeMode?: 'manual' | 'adaptive'): ComponentProps<typeof WorkspaceStreamPane> => ({
    slot: 'book/atlas-vd',
    content: { kind: 'stream', connectionRef: 'mac-host', targetRef, ...(virtualDisplaySizeMode ? { virtualDisplaySizeMode } : {}) },
    atlasTargets: ['app-window:10:1', 'app-window:20:2'],
    atlasSlots: [1, 2],
    atlasFocus: targetRef,
    workspaceHosts: [host] as unknown as ComponentProps<typeof WorkspaceStreamPane>['workspaceHosts'],
    workspaceControls: [{ ...host, id: 'ctl-mac', state: 'connected' }] as unknown as ComponentProps<typeof WorkspaceStreamPane>['workspaceControls'],
    overlay: { requestTargets } as unknown as ComponentProps<typeof WorkspaceStreamPane>['overlay'],
    onPrepareStreamHost: vi.fn(() => 'ctl-mac'),
    renderRemoteWindow: (props) => <DummyOverlay {...props} />,
    onRequestRemoteWindowStreamStart: startStream as unknown as ComponentProps<typeof WorkspaceStreamPane>['onRequestRemoteWindowStreamStart'],
    select: vi.fn(),
  });

  const view = render(<WorkspaceStreamPane {...makeProps('app-window:10:1', 'manual')} />);
  await waitFor(() => expect(startStream).toHaveBeenCalledTimes(1));
  expect((await screen.findByTestId('atlas-vd-focus')).textContent).toBe('app-window:10:1');

  view.rerender(<WorkspaceStreamPane {...makeProps('app-window:20:2', undefined)} />);
  expect(screen.getByTestId('atlas-vd-focus').textContent).toBe('app-window:20:2');

  expect(mounts).toBe(1);
  expect(unmounts).toBe(0);
  expect(startStream).toHaveBeenCalledTimes(1);
});

it('publishes decoded-frame hub alias when an Atlas member window is recycled to a new streamTargetId', async () => {
  globalDecodedFrameSourceHub.reset();
  const host = { id: 'mac-host', daemonHostId: 'mac-studio', name: 'Mac Studio' };
  const targets = [
    {
      streamTargetId: 'app-window:10:999',
      workspaceAtlas: true,
      workspaceAtlasSlots: true,
      workspaceTransactions: true,
      videoTarget: { kind: 'app-window', pid: 10, windowId: '999', title: 'Editor', ownerName: 'Code', appBundleId: 'com.microsoft.VSCode' },
      inputTarget: { kind: 'app-window' },
      streamMode: 'interactive',
    },
    {
      streamTargetId: 'app-window:20:2',
      workspaceAtlas: true,
      workspaceAtlasSlots: true,
      workspaceTransactions: true,
      videoTarget: { kind: 'app-window', pid: 20, windowId: '2', title: 'Terminal', ownerName: 'iTerm2', appBundleId: 'com.googlecode.iterm2' },
      inputTarget: { kind: 'app-window' },
      streamMode: 'interactive',
    },
  ];
  const requestTargets = vi.fn(async () => ({ targets }));
  const view = render(
    <WorkspaceStreamPane
      {...({
        slot: 'book/atlas-alias',
        content: { kind: 'stream', connectionRef: 'mac-host', targetRef: 'app-window:10:111' },
        atlasTargets: ['app-window:10:111', 'app-window:20:2'],
        atlasBindings: [
          { kind: 'stream', connectionRef: 'mac-host', targetRef: 'app-window:10:111', appBundleId: 'com.microsoft.VSCode', ownerName: 'Code' },
          { kind: 'stream', connectionRef: 'mac-host', targetRef: 'app-window:20:2', appBundleId: 'com.googlecode.iterm2', ownerName: 'iTerm2' },
        ],
        atlasSlots: [1, 2],
        atlasFocus: 'app-window:10:111',
        workspaceHosts: [host],
        workspaceControls: [{ ...host, id: 'ctl-mac', state: 'connected' }],
        overlay: { requestTargets },
        onPrepareStreamHost: vi.fn(() => 'ctl-mac'),
        renderRemoteWindow: (props: Parameters<NonNullable<ComponentProps<typeof WorkspaceStreamPane>['renderRemoteWindow']>>[0]) => (
          <div data-testid="alias-ready">{props.workspaceAtlasFocus}</div>
        ),
        onRequestRemoteWindowStreamStart: vi.fn(async () => ({ streamId: 's-alias' })),
        select: vi.fn(),
      } as unknown as ComponentProps<typeof WorkspaceStreamPane>)}
    />,
  );
  await waitFor(() => expect(screen.getByTestId('alias-ready').textContent).toBe('app-window:10:999'));
  expect(
    globalDecodedFrameSourceHub.resolveCanonicalKey(buildMediaSourceKey('mac-studio', 'app-window:10:111')),
  ).toBe(buildMediaSourceKey('mac-studio', 'app-window:10:999'));
  view.unmount();
  expect(
    globalDecodedFrameSourceHub.resolveCanonicalKey(buildMediaSourceKey('mac-studio', 'app-window:10:111')),
  ).toBe(buildMediaSourceKey('mac-studio', 'app-window:10:111'));
});

it('keeps a 6-window merged Atlas stream mounted with one startStream call across focus switches to iTerm and window 6', async () => {
  const host = { id: 'mac-host', daemonHostId: 'mac-studio', name: 'Mac Studio' };
  const specs = [
    { pid: 10, win: '101', title: 'Gemini', owner: 'Gemini', bundle: 'com.google.gemini' },
    { pid: 20, win: '202', title: 'Chrome', owner: 'Google Chrome', bundle: 'com.google.Chrome' },
    { pid: 30, win: '303', title: 'Antigravity', owner: 'Antigravity', bundle: 'com.google.antigravity' },
    { pid: 40, win: '404', title: 'zsh', owner: 'iTerm2', bundle: 'com.googlecode.iterm2' },
    { pid: 50, win: '505', title: 'DeepSeek', owner: 'DeepSeek Harness', bundle: 'com.deepseek.harness' },
    { pid: 60, win: '606', title: '豆包', owner: '豆包工作', bundle: 'com.bytedance.doubao' },
  ];
  const targets = specs.map((s) => ({
    streamTargetId: `app-window:${s.pid}:${s.win}`,
    workspaceAtlas: true,
    workspaceAtlasSlots: true,
    workspaceTransactions: true,
    videoTarget: {
      kind: 'app-window',
      pid: s.pid,
      windowId: s.win,
      title: s.title,
      ownerName: s.owner,
      appBundleId: s.bundle,
      windowBoundsTopLeftPx: { x: 0, y: 0, width: 1280, height: 800 },
    },
    inputTarget: { kind: 'app-window' },
    streamMode: 'interactive',
  }));
  const atlasTargets = targets.map((t) => t.streamTargetId);
  const atlasBindings = specs.map((s, idx) => ({
    kind: 'stream' as const,
    connectionRef: 'mac-host',
    targetRef: atlasTargets[idx]!,
    appBundleId: s.bundle,
    ownerName: s.owner,
    title: s.title,
  }));
  const requestTargets = vi.fn(async () => ({ targets }));
  const startStream = vi.fn(async () => ({ streamId: 's-atlas-6' }));
  let mounts = 0;
  let unmounts = 0;
  function DummySixOverlay(props: Parameters<NonNullable<ComponentProps<typeof WorkspaceStreamPane>['renderRemoteWindow']>>[0]) {
    useEffect(() => {
      mounts += 1;
      void props.startStream?.(
        'ctl-mac',
        props.pendingStreamLaunchIntent!.target,
        's-atlas-6',
        { videoProfile: { width: 1280, height: 800, frameRate: 30, bitrateBps: 4_000_000 } } as never,
      );
      return () => { unmounts += 1; };
    }, []);
    return <div data-testid="atlas-6-focus">{props.workspaceAtlasFocus}</div>;
  }
  const makeProps = (focusRef: string): ComponentProps<typeof WorkspaceStreamPane> => ({
    slot: 'book/atlas-6',
    content: { kind: 'stream', connectionRef: 'mac-host', targetRef: focusRef },
    atlasTargets,
    atlasBindings,
    atlasKinds: atlasTargets.map(() => 'stream'),
    atlasSlots: [1, 2, 3, 4, 5, 6],
    atlasFocus: focusRef,
    workspaceHosts: [host] as unknown as ComponentProps<typeof WorkspaceStreamPane>['workspaceHosts'],
    workspaceControls: [{ ...host, id: 'ctl-mac', state: 'connected' }] as unknown as ComponentProps<typeof WorkspaceStreamPane>['workspaceControls'],
    overlay: { requestTargets } as unknown as ComponentProps<typeof WorkspaceStreamPane>['overlay'],
    onPrepareStreamHost: vi.fn(() => 'ctl-mac'),
    renderRemoteWindow: (props) => <DummySixOverlay {...props} />,
    onRequestRemoteWindowStreamStart: startStream as unknown as ComponentProps<typeof WorkspaceStreamPane>['onRequestRemoteWindowStreamStart'],
    select: vi.fn(),
  });

  const view = render(<WorkspaceStreamPane {...makeProps('app-window:30:303')} />);
  await waitFor(() => expect(startStream).toHaveBeenCalledTimes(1));
  expect((await screen.findByTestId('atlas-6-focus')).textContent).toBe('app-window:30:303');

  view.rerender(<WorkspaceStreamPane {...makeProps('app-window:40:404')} />);
  expect(screen.getByTestId('atlas-6-focus').textContent).toBe('app-window:40:404');

  view.rerender(<WorkspaceStreamPane {...makeProps('app-window:60:606')} />);
  expect(screen.getByTestId('atlas-6-focus').textContent).toBe('app-window:60:606');

  expect(mounts).toBe(1);
  expect(unmounts).toBe(0);
  expect(startStream).toHaveBeenCalledTimes(1);
});
