// @vitest-environment jsdom

import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { BridgeSettings } from '../lib/bridge-settings';
import type { Session } from '../lib/types';
import { useSessionTransportSwitchActions } from './useSessionTransportSwitchActions';

describe('useSessionTransportSwitchActions', () => {
  it('switches route modes for stream-control sessions without an open terminal tab', () => {
    const closeSession = vi.fn();
    const createSession = vi.fn(() => 'ws-ctrl-1');
    const switchSession = vi.fn();
    const ensureTerminalPageVisible = vi.fn();
    const onError = vi.fn();
    const bridgeSettingsRef = {
      current: {
        defaultServerId: 'srv-1',
        servers: [
          {
            id: 'srv-1',
            name: 'Mac Studio',
            targetHost: '192.168.0.10',
            targetPort: 3333,
            relayHostId: 'mac-studio-host',
            authToken: 'tok-1',
          },
        ],
        traversalRelay: {
          accessToken: 'relay-access',
        },
      } as unknown as BridgeSettings,
    };
    const openTabStateRef = { current: { tabs: [] } };
    const sessionsRef = {
      current: [
        {
          id: 'ws-ctrl-1',
          hostId: 'srv-1',
          bridgeHost: '192.168.0.10',
          bridgePort: 3333,
          daemonHostId: 'mac-studio-host',
          sessionName: '__zterm_stream_control__',
          title: 'Mac Studio',
          state: 'connected',
          createdAt: 1000,
        } as unknown as Session,
      ],
    };

    const { result } = renderHook(() => useSessionTransportSwitchActions({
      bridgeSettingsRef,
      openTabStateRef,
      sessionsRef,
      closeSession,
      createSession,
      switchSession,
      ensureTerminalPageVisible,
      onError,
    }));

    result.current.handleForceRelaySession('ws-ctrl-1');
    expect(onError).not.toHaveBeenCalled();
    expect(closeSession).toHaveBeenCalledWith('ws-ctrl-1');
    expect(createSession).toHaveBeenLastCalledWith(
      expect.objectContaining({
        transportMode: 'webrtc',
        daemonHostId: 'mac-studio-host',
        sessionName: '__zterm_stream_control__',
      }),
      expect.objectContaining({ sessionId: 'ws-ctrl-1', activate: false }),
    );
    expect(switchSession).not.toHaveBeenCalled();
    expect(ensureTerminalPageVisible).not.toHaveBeenCalled();

    result.current.handleUseWebSocketSession('ws-ctrl-1');
    expect(createSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ transportMode: 'websocket' }),
      expect.objectContaining({ sessionId: 'ws-ctrl-1', activate: false }),
    );

    result.current.handleUseAutoSession('ws-ctrl-1');
    expect(createSession).toHaveBeenLastCalledWith(
      expect.objectContaining({ transportMode: 'auto' }),
      expect.objectContaining({ sessionId: 'ws-ctrl-1', activate: false }),
    );
  });
});
