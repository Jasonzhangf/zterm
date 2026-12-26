// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Host } from '@zterm/shared';
import { QuickDropActionPopover } from './QuickDropActionPopover';
import { LAST_FILE_HUB_TARGET_STORAGE_KEY } from '../app/file-hub/target-device-storage';

const demoHosts: Host[] = [
  {
    id: 'mac-studio',
    name: 'Mac Studio',
    relayDeviceId: 'macstudio',
    bridgeHost: '100.64.0.1',
    bridgePort: 3333,
    sessionName: 'main',
    authType: 'password',
    tags: [],
    pinned: false,
    createdAt: 1,
  },
  {
    id: 'coder2',
    name: 'coder2',
    relayDeviceId: 'coder2',
    bridgeHost: '100.64.0.2',
    bridgePort: 3333,
    sessionName: 'main',
    authType: 'password',
    tags: [],
    pinned: false,
    createdAt: 2,
  },
];

describe('QuickDropActionPopover', () => {
  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it('shows 3 actions on active remote panel drop and switches to target capsule bar on send-hub', () => {
    localStorage.setItem(LAST_FILE_HUB_TARGET_STORAGE_KEY, 'coder2');
    const onChooseAction = vi.fn();
    const onSendToHub = vi.fn();
    const onCancel = vi.fn();
    const file = new File(['hello'], 'notes.txt', { type: 'text/plain' });

    render(
      <QuickDropActionPopover
        open
        mode="panel"
        targetTitle="WeChat"
        files={[file]}
        hosts={demoHosts}
        onChooseAction={onChooseAction}
        onSendToHub={onSendToHub}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByTestId('quick-drop-file-summary').textContent).toBe('notes.txt');
    fireEvent.click(screen.getByTestId('quick-drop-action-open-remote'));
    expect(onChooseAction).toHaveBeenCalledWith('open-remote');

    fireEvent.click(screen.getByTestId('quick-drop-action-paste-path-remote'));
    expect(onChooseAction).toHaveBeenCalledWith('paste-path-remote');

    fireEvent.click(screen.getByTestId('quick-drop-action-send-hub'));
    const lastUsed = screen.getByTestId('quick-drop-hub-target-option-coder2');
    expect(lastUsed.getAttribute('data-last-used')).toBe('true');

    fireEvent.click(screen.getByTestId('quick-drop-hub-target-option-macstudio'));
    expect(onSendToHub).toHaveBeenCalledWith('macstudio');
    expect(localStorage.getItem(LAST_FILE_HUB_TARGET_STORAGE_KEY)).toBe('macstudio');
  });

  it('opens target capsule bar directly in hub-only mode when no remote panel is active', () => {
    const onSendToHub = vi.fn();
    const onCancel = vi.fn();
    const file = new File(['png'], 'shot.png', { type: 'image/png' });

    render(
      <QuickDropActionPopover
        open
        mode="hub-only"
        files={[file]}
        hosts={demoHosts}
        onChooseAction={vi.fn()}
        onSendToHub={onSendToHub}
        onCancel={onCancel}
      />,
    );

    expect(screen.queryByTestId('quick-drop-action-open-remote')).toBeNull();
    expect(screen.queryByTestId('quick-drop-action-paste-path-remote')).toBeNull();
    fireEvent.click(screen.getByTestId('quick-drop-hub-target-option-all'));
    expect(onSendToHub).toHaveBeenCalledWith('all');

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledOnce();
  });
});
