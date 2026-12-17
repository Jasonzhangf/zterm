import { describe, expect, it } from 'vitest';
import {
  RELAY_CLIENT_PEER_ADMIT_CHIPS,
  RELAY_CLIENT_PEER_ADMIT_TABLE,
  RELAY_HOST_ENVELOPE_ROUTE_CHIPS,
  RELAY_HOST_ENVELOPE_ROUTE_TABLE,
  RELAY_HOST_REGISTRATION_ADMIT_CHIPS,
  RELAY_HOST_REGISTRATION_TABLE,
  RELAY_HTTP_AUTH_GATE_CHIPS,
  RELAY_HTTP_AUTH_GATE_TABLE,
} from './relay-server-chips';

describe('Wave 8C traversal-relay server compile-time CompositeChip circuits', () => {
  it('compiles all 4 relay server CompositeChips with deterministic linear SESE topologies', () => {
    const circuits = [
      RELAY_HTTP_AUTH_GATE_CHIPS,
      RELAY_HOST_REGISTRATION_ADMIT_CHIPS,
      RELAY_CLIENT_PEER_ADMIT_CHIPS,
      RELAY_HOST_ENVELOPE_ROUTE_CHIPS,
    ];

    for (const circuit of circuits) {
      const inspected = circuit.inspect();
      expect(inspected.graph.nodes.length).toBeGreaterThanOrEqual(2);
      expect(inspected.execution.length).toBe(inspected.graph.nodes.length);
      expect(inspected.execution[0]?.input).toBe(inspected.graph.entry);
      expect(inspected.execution.at(-1)?.output).toBe(inspected.graph.exit);
    }
  });

  it('routes HTTP preflight, 404, public, token-or-query, and bearer-strict body schema gates', () => {
    expect(
      RELAY_HTTP_AUTH_GATE_CHIPS.run(RELAY_HTTP_AUTH_GATE_TABLE, {
        method: 'OPTIONS',
        matchedAuthMode: null,
        hasBodySchema: false,
      }),
    ).toBe('respond-options-204');

    expect(
      RELAY_HTTP_AUTH_GATE_CHIPS.run(RELAY_HTTP_AUTH_GATE_TABLE, {
        method: 'GET',
        matchedAuthMode: null,
        hasBodySchema: false,
      }),
    ).toBe('respond-not-found-404');

    expect(
      RELAY_HTTP_AUTH_GATE_CHIPS.run(RELAY_HTTP_AUTH_GATE_TABLE, {
        method: 'PUT',
        matchedAuthMode: 'bearer-strict',
        hasBodySchema: true,
      }),
    ).toBe('authenticate-bearer-and-validate-body');
  });

  it('governs host registration replacement and client peer lease admission', () => {
    expect(
      RELAY_HOST_REGISTRATION_ADMIT_CHIPS.run(RELAY_HOST_REGISTRATION_TABLE, {
        isAuthenticated: true,
        hostId: 'host-1',
        deviceId: 'dev-1',
        hasExistingHost: true,
      }),
    ).toBe('replace-existing-host-and-register');

    expect(
      RELAY_CLIENT_PEER_ADMIT_CHIPS.run(RELAY_CLIENT_PEER_ADMIT_TABLE, {
        isAuthenticated: true,
        hostId: 'host-offline',
        deviceId: 'client-1',
        isTargetHostOnline: false,
        hasActiveLeasePeer: false,
        hasResumableIdlePeer: false,
      }),
    ).toEqual({
      action: 'reject-host-offline',
      rejectCloseCode: 4404,
      rejectErrorMessage: 'host host-offline is offline',
      rejectCloseReason: 'host offline',
    });

    expect(
      RELAY_CLIENT_PEER_ADMIT_CHIPS.run(RELAY_CLIENT_PEER_ADMIT_TABLE, {
        isAuthenticated: true,
        hostId: 'host-1',
        deviceId: 'client-1',
        isTargetHostOnline: true,
        hasActiveLeasePeer: false,
        hasResumableIdlePeer: true,
      }).action,
    ).toBe('resume-idle-lease');
  });

  it('routes host WebSocket directory updates, peer closes, and open peer signaling frames', () => {
    expect(
      RELAY_HOST_ENVELOPE_ROUTE_CHIPS.run(RELAY_HOST_ENVELOPE_ROUTE_TABLE, {
        isCurrentHostSocket: false,
        envelopeType: 'relay-signal',
        hasPeerId: true,
        hasTargetPeerClient: true,
        isTargetPeerSocketOpen: true,
        hasSignalMessage: true,
      }),
    ).toBe('drop-stale-host');

    expect(
      RELAY_HOST_ENVELOPE_ROUTE_CHIPS.run(RELAY_HOST_ENVELOPE_ROUTE_TABLE, {
        isCurrentHostSocket: true,
        envelopeType: 'directory-update',
        hasPeerId: false,
        hasTargetPeerClient: false,
        isTargetPeerSocketOpen: false,
        hasSignalMessage: false,
      }),
    ).toBe('apply-directory-update');

    expect(
      RELAY_HOST_ENVELOPE_ROUTE_CHIPS.run(RELAY_HOST_ENVELOPE_ROUTE_TABLE, {
        isCurrentHostSocket: true,
        envelopeType: 'relay-signal',
        hasPeerId: true,
        hasTargetPeerClient: true,
        isTargetPeerSocketOpen: true,
        hasSignalMessage: true,
      }),
    ).toBe('forward-signal-to-open-peer');
  });
});
