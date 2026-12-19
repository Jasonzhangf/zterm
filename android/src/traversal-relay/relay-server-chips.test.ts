import { describe, expect, it } from 'vitest';
import {
  RELAY_CLIENT_PEER_ADMIT_CHIPS,
  RELAY_CLIENT_PEER_ADMIT_TABLE,
  RELAY_CLIENT_SIGNAL_FORWARD_CHIPS,
  RELAY_CLIENT_SIGNAL_FORWARD_TABLE,
  RELAY_DEVICE_STREAM_FRAME_POLICY_CHIPS,
  RELAY_DEVICE_STREAM_FRAME_POLICY_TABLE,
  RELAY_HOST_ENVELOPE_ROUTE_CHIPS,
  RELAY_HOST_ENVELOPE_ROUTE_TABLE,
  RELAY_HOST_REGISTRATION_ADMIT_CHIPS,
  RELAY_HOST_REGISTRATION_TABLE,
  RELAY_HTTP_AUTH_GATE_CHIPS,
  RELAY_HTTP_AUTH_GATE_TABLE,
  RELAY_UPDATE_STATIC_SERVE_CHIPS,
  RELAY_UPDATE_STATIC_SERVE_TABLE,
} from './relay-server-chips';

describe('traversal-relay server compile-time CompositeChip circuits', () => {
  it('compiles all 7 relay server CompositeChips with deterministic linear SESE topologies', () => {
    const circuits = [
      RELAY_HTTP_AUTH_GATE_CHIPS,
      RELAY_HOST_REGISTRATION_ADMIT_CHIPS,
      RELAY_CLIENT_PEER_ADMIT_CHIPS,
      RELAY_HOST_ENVELOPE_ROUTE_CHIPS,
      RELAY_UPDATE_STATIC_SERVE_CHIPS,
      RELAY_DEVICE_STREAM_FRAME_POLICY_CHIPS,
      RELAY_CLIENT_SIGNAL_FORWARD_CHIPS,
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

  it('decides update static asset responses across 404, 416, 206, 200, and HEAD', () => {
    expect(
      RELAY_UPDATE_STATIC_SERVE_CHIPS.run(RELAY_UPDATE_STATIC_SERVE_TABLE, {
        method: 'HEAD',
        fileExists: false,
        totalSize: 0,
        rangeHeader: '',
      }),
    ).toMatchObject({ action: 'respond-not-found-404', statusCode: 404, omitBody: true });

    expect(
      RELAY_UPDATE_STATIC_SERVE_CHIPS.run(RELAY_UPDATE_STATIC_SERVE_TABLE, {
        method: 'GET',
        fileExists: true,
        totalSize: 100,
        rangeHeader: 'bytes=200-250',
      }),
    ).toMatchObject({ action: 'respond-range-not-satisfiable-416', statusCode: 416, omitBody: false });

    expect(
      RELAY_UPDATE_STATIC_SERVE_CHIPS.run(RELAY_UPDATE_STATIC_SERVE_TABLE, {
        method: 'GET',
        fileExists: true,
        totalSize: 100,
        rangeHeader: 'bytes=10-49',
      }),
    ).toEqual({
      action: 'serve-partial-206',
      statusCode: 206,
      omitBody: false,
      rangeStart: 10,
      rangeEnd: 49,
    });

    expect(
      RELAY_UPDATE_STATIC_SERVE_CHIPS.run(RELAY_UPDATE_STATIC_SERVE_TABLE, {
        method: 'HEAD',
        fileExists: true,
        totalSize: 100,
        rangeHeader: '',
      }),
    ).toMatchObject({ action: 'serve-full-200', statusCode: 200, omitBody: true });

    // Invalid range syntax falls back to full 200 response
    expect(
      RELAY_UPDATE_STATIC_SERVE_CHIPS.run(RELAY_UPDATE_STATIC_SERVE_TABLE, {
        method: 'GET',
        fileExists: true,
        totalSize: 100,
        rangeHeader: 'items=0-5',
      }),
    ).toMatchObject({ action: 'serve-full-200', statusCode: 200 });
  });

  it('governs device stream frames across presence, metadata binding, heartbeat, and debug guards', () => {
    expect(
      RELAY_DEVICE_STREAM_FRAME_POLICY_CHIPS.run(RELAY_DEVICE_STREAM_FRAME_POLICY_TABLE, {
        frameType: 'devices-request',
        connectionDeviceId: 'dev-1',
        payloadDeviceId: '',
      }).action,
    ).toBe('update-presence-and-broadcast');

    expect(
      RELAY_DEVICE_STREAM_FRAME_POLICY_CHIPS.run(RELAY_DEVICE_STREAM_FRAME_POLICY_TABLE, {
        frameType: 'devices-request',
        connectionDeviceId: '',
        payloadDeviceId: '',
      }).action,
    ).toBe('send-snapshots-only');

    expect(
      RELAY_DEVICE_STREAM_FRAME_POLICY_CHIPS.run(RELAY_DEVICE_STREAM_FRAME_POLICY_TABLE, {
        frameType: 'device-meta',
        connectionDeviceId: '',
        payloadDeviceId: '',
      }),
    ).toMatchObject({ action: 'reject-missing-device-id', errorKind: 'missing-device-id' });

    expect(
      RELAY_DEVICE_STREAM_FRAME_POLICY_CHIPS.run(RELAY_DEVICE_STREAM_FRAME_POLICY_TABLE, {
        frameType: 'device-meta',
        connectionDeviceId: '',
        payloadDeviceId: 'dev-new',
      }),
    ).toEqual({
      action: 'accept-device-meta',
      errorKind: null,
      effectiveDeviceId: 'dev-new',
      shouldBindConnectionDeviceId: true,
    });

    expect(
      RELAY_DEVICE_STREAM_FRAME_POLICY_CHIPS.run(RELAY_DEVICE_STREAM_FRAME_POLICY_TABLE, {
        frameType: 'control-ping',
        connectionDeviceId: '',
        payloadDeviceId: '',
      }).action,
    ).toBe('reply-control-pong');

    expect(
      RELAY_DEVICE_STREAM_FRAME_POLICY_CHIPS.run(RELAY_DEVICE_STREAM_FRAME_POLICY_TABLE, {
        frameType: 'client-debug-log',
        connectionDeviceId: '',
        payloadDeviceId: 'dev-1',
      }),
    ).toMatchObject({ action: 'reject-missing-device-id', errorKind: 'missing-device-id' });

    expect(
      RELAY_DEVICE_STREAM_FRAME_POLICY_CHIPS.run(RELAY_DEVICE_STREAM_FRAME_POLICY_TABLE, {
        frameType: 'client-debug-log',
        connectionDeviceId: 'dev-1',
        payloadDeviceId: 'dev-other',
      }),
    ).toMatchObject({ action: 'reject-device-mismatch', errorKind: 'device-id-mismatch' });

    expect(
      RELAY_DEVICE_STREAM_FRAME_POLICY_CHIPS.run(RELAY_DEVICE_STREAM_FRAME_POLICY_TABLE, {
        frameType: 'client-debug-log',
        connectionDeviceId: 'dev-1',
        payloadDeviceId: 'dev-1',
      }).action,
    ).toBe('append-debug-logs');

    expect(
      RELAY_DEVICE_STREAM_FRAME_POLICY_CHIPS.run(RELAY_DEVICE_STREAM_FRAME_POLICY_TABLE, {
        frameType: 'client-debug-snapshot',
        connectionDeviceId: '',
        payloadDeviceId: '',
      }),
    ).toMatchObject({ action: 'reject-missing-device-id', errorKind: 'missing-device-id' });

    expect(
      RELAY_DEVICE_STREAM_FRAME_POLICY_CHIPS.run(RELAY_DEVICE_STREAM_FRAME_POLICY_TABLE, {
        frameType: 'client-debug-snapshot',
        connectionDeviceId: 'dev-1',
        payloadDeviceId: 'dev-2',
      }),
    ).toMatchObject({ action: 'reject-device-mismatch', errorKind: 'device-id-mismatch' });

    expect(
      RELAY_DEVICE_STREAM_FRAME_POLICY_CHIPS.run(RELAY_DEVICE_STREAM_FRAME_POLICY_TABLE, {
        frameType: 'client-debug-snapshot',
        connectionDeviceId: 'dev-1',
        payloadDeviceId: '',
      }).action,
    ).toBe('set-debug-snapshot');
  });

  it('routes client signaling forward and close plans across all 4 table combinations', () => {
    expect(
      RELAY_CLIENT_SIGNAL_FORWARD_CHIPS.run(RELAY_CLIENT_SIGNAL_FORWARD_TABLE, {
        messageType: 'rtc-close',
        isHostSocketOpen: true,
      }),
    ).toEqual({ action: 'forward-and-close-peer', forwardToHost: true, closePeerAfterForward: true });

    expect(
      RELAY_CLIENT_SIGNAL_FORWARD_CHIPS.run(RELAY_CLIENT_SIGNAL_FORWARD_TABLE, {
        messageType: 'rtc-close',
        isHostSocketOpen: false,
      }),
    ).toEqual({ action: 'close-peer-without-forward', forwardToHost: false, closePeerAfterForward: true });

    expect(
      RELAY_CLIENT_SIGNAL_FORWARD_CHIPS.run(RELAY_CLIENT_SIGNAL_FORWARD_TABLE, {
        messageType: 'rtc-offer',
        isHostSocketOpen: true,
      }),
    ).toEqual({ action: 'forward-only', forwardToHost: true, closePeerAfterForward: false });

    expect(
      RELAY_CLIENT_SIGNAL_FORWARD_CHIPS.run(RELAY_CLIENT_SIGNAL_FORWARD_TABLE, {
        messageType: 'rtc-offer',
        isHostSocketOpen: false,
      }),
    ).toEqual({ action: 'drop-host-not-open', forwardToHost: false, closePeerAfterForward: false });
  });

  it('proves cold-table row overrides propagate through l0TableDecide', () => {
    const overridden = RELAY_HTTP_AUTH_GATE_TABLE.map((row) =>
      row.isOptionsPreflight ? { ...row, action: 'respond-not-found-404' as const } : row,
    );
    expect(
      RELAY_HTTP_AUTH_GATE_CHIPS.run(overridden, {
        method: 'OPTIONS',
        matchedAuthMode: null,
        hasBodySchema: false,
      }),
    ).toBe('respond-not-found-404');
  });
});
