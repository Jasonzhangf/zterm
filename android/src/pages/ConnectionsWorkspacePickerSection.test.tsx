// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ConnectionsWorkspacePickerSection } from './ConnectionsWorkspacePickerSection';
import type { Host, RemoteWindowStreamTargetManifest } from '../lib/types';

afterEach(() => {
  cleanup();
});

const host: Host = {
  id: 'host-mac-1',
  name: 'Mac Studio',
  bridgeHost: '100.66.1.82',
  bridgePort: 8787,
  sessionName: 'main',
  authType: 'key',
  tags: [],
  pinned: false,
  createdAt: 1,
  lastConnected: 1,
};

const makeWindowTarget = (
  streamTargetId: string,
  ownerName: string,
  appBundleId: string,
  title: string,
): RemoteWindowStreamTargetManifest => ({
  streamTargetId,
  streamMode: 'interactive',
  inputRoute: 'os-event',
  focusPolicy: 'no-focus-steal',
  capture: {
    source: 'ScreenCaptureKit',
    coordinateSpace: 'macos-top-left-px',
    displayBoundsTopLeftPx: { x: 0, y: 0, width: 1440, height: 900 },
    scale: 2,
    createdAt: '2026-12-19T00:00:00.000Z',
  },
  videoTarget: {
    kind: 'app-window',
    appBundleId,
    pid: 1234,
    windowId: '5678',
    ownerName,
    title,
    windowBoundsTopLeftPx: { x: 0, y: 0, width: 1200, height: 800 },
  },
  inputTarget: {
    kind: 'app-window',
  },
});

const baseProps = {
  source: host,
  savedConnections: [host],
  orderedSavedConnections: [host],
  serverAliases: {},
  relayDevices: [],
  allStreamLookupSessions: [],
  hostHealthByKey: {},
  sourceSessions: [],
  remoteNames: null as string[] | null,
  workspacePickerError: null,
  workspacePickerLoading: false,
  pickerError: null,
  workspacePickerTargets: undefined as RemoteWindowStreamTargetManifest[] | undefined,
  selectedStreamHost: host,
  pendingStreamSessionState: undefined,
  workspaceVirtualCandidate: null,
  workspaceVirtualWidth: '1280',
  workspaceVirtualHeight: '800',
  workspaceVirtualAdaptedAppId: '',
  workspaceVirtualError: null,
  onSetSourceId: vi.fn(),
  onBackWorkspacePicker: vi.fn(),
  onCancelWorkspacePicker: vi.fn(),
  onClearWorkspaceContent: vi.fn(),
  onChooseWorkspacePickerKind: vi.fn(),
  onConnectWorkspacePickerTarget: vi.fn(),
  onConfirmWorkspaceVirtualDisplay: vi.fn(),
  onSetWorkspaceVirtualPreset: vi.fn(),
  onSetWorkspaceVirtualAdaptedAppId: vi.fn(),
  onSetWorkspaceVirtualWidth: vi.fn(),
  onSetWorkspaceVirtualHeight: vi.fn(),
  onOpenSettings: vi.fn(),
};

describe('ConnectionsWorkspacePickerSection unified open & close actions', () => {
  it('supports remote close on TUI tmux sessions and TUI terminal app windows', () => {
    const onCloseWorkspaceTuiSession = vi.fn();
    const onCloseWorkspacePickerTarget = vi.fn();
    const itermTarget = makeWindowTarget('app-window:1234:5678', 'iTerm2', 'com.googlecode.iterm2', 'Default');

    render(
      <ConnectionsWorkspacePickerSection
        {...baseProps}
        tuiHost={host}
        workspacePickerKind="tui"
        sourceSessions={[
          {
            id: 'sess-1',
            title: 'main',
            connectionName: 'Mac Studio',
            sessionName: 'main',
            bridgeHost: '100.66.1.82',
            bridgePort: 8787,
            state: 'connected',
          },
        ]}
        remoteNames={['main', 'work']}
        workspacePickerTuiWindowTargets={[itermTarget]}
        onCloseWorkspaceTuiSession={onCloseWorkspaceTuiSession}
        onCloseWorkspacePickerTarget={onCloseWorkspacePickerTarget}
      />,
    );

    fireEvent.click(screen.getByTestId('workspace-picker-close-tui-main'));
    expect(onCloseWorkspaceTuiSession).toHaveBeenCalledWith(host, 'main');

    fireEvent.click(screen.getByTestId('workspace-picker-close-tui-work'));
    expect(onCloseWorkspaceTuiSession).toHaveBeenCalledWith(host, 'work');

    fireEvent.click(screen.getByTestId('workspace-picker-close-app-window:1234:5678'));
    expect(onCloseWorkspacePickerTarget).toHaveBeenCalledWith(itermTarget);
  });

  it('supports remote open and close on Browser tab', () => {
    const onLaunchWorkspacePickerTarget = vi.fn();
    const onCloseWorkspacePickerTarget = vi.fn();
    const browserTarget = makeWindowTarget('app-window:2222:3333', 'Google Chrome', 'com.google.Chrome', 'Docs');

    render(
      <ConnectionsWorkspacePickerSection
        {...baseProps}
        tuiHost={undefined}
        workspacePickerKind="host-browser"
        workspacePickerTargets={[browserTarget]}
        onLaunchWorkspacePickerTarget={onLaunchWorkspacePickerTarget}
        onCloseWorkspacePickerTarget={onCloseWorkspacePickerTarget}
      />,
    );

    fireEvent.click(screen.getByTestId('workspace-picker-launch-browser'));
    expect(onLaunchWorkspacePickerTarget).toHaveBeenCalledWith({ kind: 'browser', newWindow: true });

    fireEvent.click(screen.getByTestId('workspace-picker-close-app-window:2222:3333'));
    expect(onCloseWorkspacePickerTarget).toHaveBeenCalledWith(browserTarget);
  });

  it('supports remote open and close on APP tab', () => {
    const onLaunchWorkspacePickerTarget = vi.fn();
    const onCloseWorkspacePickerTarget = vi.fn();
    const appTarget = makeWindowTarget('app-window:4444:5555', 'Antigravity', 'com.antigravity.app', 'Workspace');

    render(
      <ConnectionsWorkspacePickerSection
        {...baseProps}
        tuiHost={undefined}
        workspacePickerKind="stream"
        workspacePickerTargets={[appTarget]}
        onLaunchWorkspacePickerTarget={onLaunchWorkspacePickerTarget}
        onCloseWorkspacePickerTarget={onCloseWorkspacePickerTarget}
      />,
    );

    fireEvent.change(screen.getByTestId('workspace-picker-launch-app-input'), {
      target: { value: 'Safari' },
    });
    fireEvent.click(screen.getByTestId('workspace-picker-launch-app'));
    expect(onLaunchWorkspacePickerTarget).toHaveBeenCalledWith({ kind: 'app', appName: 'Safari' });

    fireEvent.click(screen.getByTestId('workspace-picker-close-app-window:4444:5555'));
    expect(onCloseWorkspacePickerTarget).toHaveBeenCalledWith(appTarget);
  });

  it('forwards launchAsFloating option when floating toggle is selected', () => {
    const onConnectWorkspacePickerTarget = vi.fn();
    const appTarget = makeWindowTarget('app-window:7777:8888', 'Finder', 'com.apple.finder', 'Downloads');

    render(
      <ConnectionsWorkspacePickerSection
        {...baseProps}
        tuiHost={undefined}
        workspacePickerKind="stream"
        workspacePickerTargets={[appTarget]}
        onConnectWorkspacePickerTarget={onConnectWorkspacePickerTarget}
      />,
    );

    const dockedBtn = screen.getByTestId('workspace-picker-launch-mode-docked');
    const floatingBtn = screen.getByTestId('workspace-picker-launch-mode-floating');
    expect(dockedBtn.getAttribute('aria-pressed')).toBe('true');
    expect(floatingBtn.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(floatingBtn);
    expect(floatingBtn.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByTestId('workspace-picker-target'));
    expect(onConnectWorkspacePickerTarget).toHaveBeenCalledWith(appTarget, undefined, { launchAsFloating: true });
  });
});
