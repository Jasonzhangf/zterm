// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QuickDropChoiceModal } from './QuickDropChoiceModal';
import type { FileHubTransportPort } from '../../pages/FileHubDrawer';
import type { Host } from '../../lib/types';
import { LAST_HUB_TARGET_STORAGE_KEY } from '../../lib/quick-hub-client';

function makeHost(id: string, name: string, bridgeHost: string): Host {
  return {
    id,
    name,
    bridgeHost,
    bridgePort: 3333,
    sessionName: 'main',
    authToken: 'tok',
    lastConnected: 0,
    createdAt: 0,
    authType: 'password',
    tags: [],
    pinned: false,
  };
}

function makeMockTransport() {
  const listeners = new Set<(msg: Record<string, unknown>) => void>();
  const sent: Array<Record<string, unknown>> = [];
  const transport: FileHubTransportPort = {
    prepareHostSession: vi.fn(async () => 'sess-1'),
    subscribeFileTransferMessages: (h) => {
      listeners.add(h);
      return () => listeners.delete(h);
    },
    sendMessage: vi.fn((_sid, msg) => {
      sent.push(msg);
      const type = String(msg.type);
      const payload = (msg.payload ?? {}) as Record<string, unknown>;
      const reqId = String(payload.requestId ?? '');
      if (type === 'file-upload-end') {
        const start = sent.find(
          (m) => m.type === 'file-upload-start' && (m.payload as Record<string, unknown>).requestId === reqId,
        );
        const fileName = String((start?.payload as Record<string, unknown>)?.fileName ?? 'file.bin');
        queueMicrotask(() => {
          for (const h of listeners) {
            h({ type: 'file-upload-complete', payload: { requestId: reqId, filePath: `/tmp/inbox/${fileName}`, fileName } });
          }
        });
      } else if (type === 'file-open-request') {
        queueMicrotask(() => {
          for (const h of listeners) {
            h({ type: 'file-open-response', payload: { requestId: reqId, ok: true, mode: 'opened', path: payload.path } });
          }
        });
      } else if (type === 'file-download-request') {
        queueMicrotask(() => {
          for (const h of listeners) {
            h({ type: 'file-download-error', payload: { requestId: reqId, error: 'missing' } });
          }
        });
      }
      return true;
    }),
  };
  return { transport, sent };
}

describe('QuickDropChoiceModal', () => {
  afterEach(() => {
    cleanup();
    window.localStorage.clear();
  });

  it('shows 3 actions when an active remote panel exists and handles open-remote / paste-path-remote', async () => {
    const { transport, sent } = makeMockTransport();
    const onShowToast = vi.fn();
    const onSendTerminalText = vi.fn();
    const onUpdateState = vi.fn();
    const file = new File(['hello'], 'doc.pdf', { type: 'application/pdf' });

    const { rerender } = render(
      <QuickDropChoiceModal
        state={{
          items: [{ id: '1', kind: 'file', label: 'doc.pdf', file, mimeType: file.type, size: file.size }],
          forceHubOnly: false,
          showHubPicker: false,
        }}
        activeRemoteSessionId="sess-1"
        hosts={[makeHost('h1', 'MacStudio', '100.77.11.2')]}
        targetOptions={[{ id: 'all', label: '全部设备' }, { id: 'MacStudio', label: 'MacStudio' }]}
        lastTargetId="all"
        busy={false}
        sourceDevice="Android"
        transport={transport}
        onUpdateState={onUpdateState}
        onUpdateLastTarget={vi.fn()}
        onSetBusy={vi.fn()}
        onShowToast={onShowToast}
        onSendTerminalText={onSendTerminalText}
      />,
    );

    expect(screen.getByTestId('superhub-drop-open-remote')).toBeTruthy();
    expect(screen.getByTestId('superhub-drop-paste-path-remote')).toBeTruthy();
    expect(screen.getByTestId('superhub-drop-to-file-hub')).toBeTruthy();

    fireEvent.click(screen.getByTestId('superhub-drop-open-remote'));
    await waitFor(() => {
      expect(sent.some((m) => m.type === 'file-open-request')).toBe(true);
    });

    const img = new File(['png'], 'shot.png', { type: 'image/png' });
    rerender(
      <QuickDropChoiceModal
        state={{
          items: [{ id: '2', kind: 'image', label: 'shot.png', file: img, mimeType: img.type, size: img.size }],
          forceHubOnly: false,
          showHubPicker: false,
        }}
        activeRemoteSessionId="sess-1"
        hosts={[makeHost('h1', 'MacStudio', '100.77.11.2')]}
        targetOptions={[{ id: 'all', label: '全部设备' }, { id: 'MacStudio', label: 'MacStudio' }]}
        lastTargetId="all"
        busy={false}
        sourceDevice="Android"
        transport={transport}
        onUpdateState={onUpdateState}
        onUpdateLastTarget={vi.fn()}
        onSetBusy={vi.fn()}
        onShowToast={onShowToast}
        onSendTerminalText={onSendTerminalText}
      />,
    );

    fireEvent.click(screen.getByTestId('superhub-drop-paste-path-remote'));
    await waitFor(() => {
      expect(onSendTerminalText).toHaveBeenCalledWith('sess-1', '/tmp/inbox/shot.png');
    });
  });

  it('skips remote actions and opens target capsule picker directly when no remote panel is active', async () => {
    const { transport } = makeMockTransport();
    const onUpdateLastTarget = vi.fn();
    const file = new File(['hello'], 'notes.txt', { type: 'text/plain' });

    render(
      <QuickDropChoiceModal
        state={{
          items: [{ id: '1', kind: 'file', label: 'notes.txt', file, mimeType: file.type, size: file.size }],
          forceHubOnly: false,
          showHubPicker: false,
        }}
        activeRemoteSessionId={null}
        hosts={[makeHost('t2s', 't2s', '100.77.11.8')]}
        targetOptions={[{ id: 'all', label: '全部设备' }, { id: 'MacStudio', label: 'MacStudio' }]}
        lastTargetId="all"
        busy={false}
        sourceDevice="HarmonyOS"
        transport={transport}
        onUpdateState={vi.fn()}
        onUpdateLastTarget={onUpdateLastTarget}
        onSetBusy={vi.fn()}
        onShowToast={vi.fn()}
        onSendTerminalText={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('superhub-drop-open-remote')).toBeNull();
    expect(screen.queryByTestId('superhub-drop-paste-path-remote')).toBeNull();
    expect(screen.getByTestId('superhub-drop-hub-capsule-bar')).toBeTruthy();

    fireEvent.click(screen.getByTestId('hub-target-capsule-MacStudio'));
    await waitFor(() => {
      expect(onUpdateLastTarget).toHaveBeenCalledWith('MacStudio');
      expect(window.localStorage.getItem(LAST_HUB_TARGET_STORAGE_KEY)).toBe('MacStudio');
    });
  });

  it('dispatches direct-peer-host upload for online host and renders auto-hub toggle on os-share origin', async () => {
    const { transport, sent } = makeMockTransport();
    const onShowToast = vi.fn();
    const file = new File(['abc'], 'photo.png', { type: 'image/png' });

    render(
      <QuickDropChoiceModal
        state={{
          items: [{ id: '1', kind: 'image', label: 'photo.png', file, mimeType: file.type, size: file.size }],
          forceHubOnly: true,
          showHubPicker: true,
          origin: 'os-share',
        }}
        activeRemoteSessionId={null}
        hosts={[makeHost('h-mac', 'MacStudio', '100.77.11.2')]}
        targetOptions={[
          { id: 'all', label: '中转站', online: true, isHub: true },
          { id: 'MacStudio', label: 'MacStudio', online: true, isHub: false, hostId: 'h-mac' },
        ]}
        lastTargetId="all"
        busy={false}
        sourceDevice="Android"
        transport={transport}
        onUpdateState={vi.fn()}
        onUpdateLastTarget={vi.fn()}
        onSetBusy={vi.fn()}
        onShowToast={onShowToast}
        onSendTerminalText={vi.fn()}
      />,
    );

    expect(screen.getByTestId('os-share-auto-hub-toggle')).toBeTruthy();
    fireEvent.click(screen.getByTestId('hub-target-capsule-MacStudio'));

    await waitFor(() => {
      expect(sent.some((m) => m.type === 'file-upload-start' && (m.payload as Record<string, unknown>).targetDir === '~/Downloads/zterm-inbox')).toBe(true);
      expect(onShowToast).toHaveBeenCalledWith(expect.stringContaining('已直传 1 项至 MacStudio'), 'success');
    });
  });
});
