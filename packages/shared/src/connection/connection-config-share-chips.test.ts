import { describe, expect, it } from 'vitest';
import {
  buildConnectionConfigSharePayload,
  normalizeConnectionConfigShareHost,
} from './connection-config-share';

describe('connection share policy chips', () => {
  it('normalizes action arrays through wasm and drops malformed entries', () => {
    const payload = buildConnectionConfigSharePayload({
      host: {
        name: 'Mac Studio',
        bridgeHost: '100.127.23.27',
        bridgePort: 3333,
        daemonHostId: '',
        sessionName: '',
        authToken: '',
        relayHostId: '',
        relayDeviceId: '',
        tailscaleHost: '',
        ipv6Host: '',
        ipv4Host: '',
        signalUrl: '',
        transportMode: 'auto',
        authType: 'password',
        tags: [],
        pinned: false,
        autoCommand: '',
      },
      quickActions: [
        { id: 'qa-2', label: 'pwd', sequence: 'pwd\r', order: 1 },
        { id: '', label: 'drop', sequence: '', order: 0 },
        { id: 'qa-1', label: ' ls ', sequence: 'ls\r', order: 0 },
      ],
      shortcutActions: [
        { id: 'sc-2', label: 'Enter', sequence: '\r', order: 1, row: 'top-scroll' },
        { id: 'sc-1', label: 'Ctrl+C', sequence: '\x03', order: 0, row: 'bottom-scroll' },
        { id: 'sc-bad', label: 'Bad', sequence: '', order: 0, row: 'middle' as never },
      ],
      exportedAt: 1000,
    });

    expect(payload.quickActions).toEqual([
      { id: 'qa-1', label: 'ls', sequence: 'ls\r', order: 0 },
      { id: 'qa-2', label: 'pwd', sequence: 'pwd\r', order: 1 },
    ]);
    expect(payload.shortcutActions).toEqual([
      { id: 'sc-1', label: 'Ctrl+C', sequence: '\x03', order: 0, row: 'bottom-scroll' },
      { id: 'sc-2', label: 'Enter', sequence: '\r', order: 1, row: 'top-scroll' },
    ]);
  });

  it('rejects malformed hosts and trims normalized fields in wasm', () => {
    expect(normalizeConnectionConfigShareHost(null)).toBeNull();
    expect(normalizeConnectionConfigShareHost({ name: '', bridgeHost: '100.64.0.1' })).toBeNull();
    const host = normalizeConnectionConfigShareHost({
      name: ' Linux ',
      bridgeHost: '100.64.0.20',
      bridgePort: 3333,
      relayHostId: ' daemon-b ',
      sessionName: ' work ',
      transportMode: 'webrtc',
      tags: [' ops ', ''],
      autoCommand: ' tmux attach ',
    });
    expect(host).toMatchObject({
      name: 'Linux',
      bridgeHost: '100.64.0.20',
      bridgePort: 3333,
      daemonHostId: 'daemon-b',
      relayHostId: 'daemon-b',
      sessionName: 'work',
      transportMode: 'webrtc',
      authType: 'password',
      tags: ['ops'],
      autoCommand: 'tmux attach',
    });
  });
});