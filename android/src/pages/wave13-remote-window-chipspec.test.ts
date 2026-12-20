import { describe, expect, it } from 'vitest';
import {
  REMOTE_WINDOW_MEDIA_ICE_ROUTE_CHIPS,
  REMOTE_WINDOW_MEDIA_ICE_ROUTE_TABLE,
  REMOTE_WINDOW_PAYLOAD_ENVELOPE_CHIPS,
  REMOTE_WINDOW_PAYLOAD_ENVELOPE_TABLE,
  REMOTE_WINDOW_STREAM_START_PREFLIGHT_CHIPS,
  REMOTE_WINDOW_STREAM_START_PREFLIGHT_TABLE,
  REMOTE_WINDOW_TRANSPORT_POLL_CHIPS,
  REMOTE_WINDOW_TRANSPORT_POLL_TABLE,
  type RemoteWindowMediaIceRouteRow,
  type RemoteWindowPayloadEnvelopeRow,
  type RemoteWindowStreamStartPreflightRow,
  type RemoteWindowTransportPollRow,
} from '../contexts/session-remote-window-chips';

describe('Wave 13 Android Session Remote Window Chip Spec Conformance', () => {
  it('enforces frozen Cold Tables and 2-stage Pure SESE graphs across all 4 circuits', () => {
    const tables = [
      REMOTE_WINDOW_TRANSPORT_POLL_TABLE,
      REMOTE_WINDOW_MEDIA_ICE_ROUTE_TABLE,
      REMOTE_WINDOW_STREAM_START_PREFLIGHT_TABLE,
      REMOTE_WINDOW_PAYLOAD_ENVELOPE_TABLE,
    ];
    for (const table of tables) {
      expect(Object.isFrozen(table)).toBe(true);
      expect(table.length).toBeGreaterThanOrEqual(4);
    }

    const circuits = [
      REMOTE_WINDOW_TRANSPORT_POLL_CHIPS,
      REMOTE_WINDOW_MEDIA_ICE_ROUTE_CHIPS,
      REMOTE_WINDOW_STREAM_START_PREFLIGHT_CHIPS,
      REMOTE_WINDOW_PAYLOAD_ENVELOPE_CHIPS,
    ];
    for (const circuit of circuits) {
      const inspected = circuit.inspect();
      expect(inspected.graph.nodes).toHaveLength(2);
      expect(inspected.execution).toHaveLength(2);
      expect(inspected.execution.every((step) => step.effect === 'Pure')).toBe(true);
    }
  });

  it('evaluates REMOTE_WINDOW_TRANSPORT_POLL_CHIPS and proves Cold-Table swap control', () => {
    const connectingInput = {
      hasOpenSocket: false,
      hasResource: true,
      hasTerminalSocket: true,
      terminalSocketReadyState: 0,
      hasTargetSocket: false,
      targetSocketReadyState: null,
      currentMs: 1000,
      deadlineMs: 1250,
      pollIntervalMs: 80,
    };
    expect(
      REMOTE_WINDOW_TRANSPORT_POLL_CHIPS.run(
        REMOTE_WINDOW_TRANSPORT_POLL_TABLE,
        connectingInput,
      ),
    ).toEqual({
      action: 'sleep-and-retry',
      sleepMs: 80,
    });

    const customTable: readonly RemoteWindowTransportPollRow[] = Object.freeze(
      REMOTE_WINDOW_TRANSPORT_POLL_TABLE.map((row): RemoteWindowTransportPollRow =>
        row.action === 'sleep-and-retry'
          ? { ...row, action: 'rethrow-not-awaitable' }
          : row,
      ),
    );
    expect(
      REMOTE_WINDOW_TRANSPORT_POLL_CHIPS.run(customTable, connectingInput),
    ).toEqual({
      action: 'rethrow-not-awaitable',
      sleepMs: 0,
    });
  });

  it('waits in REMOTE_WINDOW_TRANSPORT_POLL_CHIPS while a foreground probe is pending on an open socket', () => {
    expect(
      REMOTE_WINDOW_TRANSPORT_POLL_CHIPS.run(REMOTE_WINDOW_TRANSPORT_POLL_TABLE, {
        hasOpenSocket: true,
        probePending: true,
        hasResource: true,
        hasTerminalSocket: true,
        terminalSocketReadyState: 1,
        hasTargetSocket: true,
        targetSocketReadyState: 1,
        currentMs: 1_000,
        deadlineMs: 2_000,
        pollIntervalMs: 50,
      }),
    ).toEqual({
      action: 'sleep-and-retry',
      sleepMs: 50,
    });

    expect(
      REMOTE_WINDOW_TRANSPORT_POLL_CHIPS.run(REMOTE_WINDOW_TRANSPORT_POLL_TABLE, {
        hasOpenSocket: true,
        probePending: true,
        hasResource: true,
        hasTerminalSocket: true,
        terminalSocketReadyState: 1,
        hasTargetSocket: true,
        targetSocketReadyState: 1,
        currentMs: 2_000,
        deadlineMs: 2_000,
        pollIntervalMs: 50,
      }),
    ).toEqual({
      action: 'rethrow-deadline-expired',
      sleepMs: 0,
    });
  });

  it('evaluates REMOTE_WINDOW_MEDIA_ICE_ROUTE_CHIPS and proves Cold-Table swap control', () => {
    const directInput = {
      requestedIcePolicy: null,
      wsDiagnosticPath: 'rtc-direct',
      sessionResolvedPath: 'rtc-relay',
    };
    expect(
      REMOTE_WINDOW_MEDIA_ICE_ROUTE_CHIPS.run(
        REMOTE_WINDOW_MEDIA_ICE_ROUTE_TABLE,
        directInput,
      ),
    ).toBe('direct');

    const customTable: readonly RemoteWindowMediaIceRouteRow[] = Object.freeze(
      REMOTE_WINDOW_MEDIA_ICE_ROUTE_TABLE.map((row): RemoteWindowMediaIceRouteRow =>
        row.isRtcDirectPath === true ? { ...row, routeKey: 'all' } : row,
      ),
    );
    expect(
      REMOTE_WINDOW_MEDIA_ICE_ROUTE_CHIPS.run(customTable, directInput),
    ).toBe('all');
  });

  it('evaluates REMOTE_WINDOW_STREAM_START_PREFLIGHT_CHIPS and proves Cold-Table swap control', () => {
    const relayWithoutTurn = {
      rawSessionId: ' sess-1 ',
      rawStreamId: ' stream-9 ',
      effectiveIcePolicy: 'relay' as const,
      hasTurnServerUrl: false,
      compositeWindowCount: 2,
    };
    expect(
      REMOTE_WINDOW_STREAM_START_PREFLIGHT_CHIPS.run(
        REMOTE_WINDOW_STREAM_START_PREFLIGHT_TABLE,
        relayWithoutTurn,
      ),
    ).toEqual({
      action: 'reject-missing-turn-server',
      targetSessionId: 'sess-1',
      streamId: 'stream-9',
      mediaPlan: 'single-focus',
      errorMessage: '仅中继串流需要配置 TURN 服务器',
    });

    const customTable: readonly RemoteWindowStreamStartPreflightRow[] = Object.freeze(
      REMOTE_WINDOW_STREAM_START_PREFLIGHT_TABLE.map((row): RemoteWindowStreamStartPreflightRow =>
        row.missingRequiredTurnServer === true
          ? {
              ...row,
              action: 'admit-stream-start',
              mediaPlan: 'overview-plus-focus',
              errorMessage: null,
            }
          : row,
      ),
    );
    expect(
      REMOTE_WINDOW_STREAM_START_PREFLIGHT_CHIPS.run(customTable, relayWithoutTurn),
    ).toEqual({
      action: 'admit-stream-start',
      targetSessionId: 'sess-1',
      streamId: 'stream-9',
      mediaPlan: 'overview-plus-focus',
      errorMessage: null,
    });
  });

  it('evaluates REMOTE_WINDOW_PAYLOAD_ENVELOPE_CHIPS and proves Cold-Table swap control', () => {
    const nonMuxJsonInput = {
      isStringPayload: true,
      parsedJsonType: 'remote-window-start',
    };
    expect(
      REMOTE_WINDOW_PAYLOAD_ENVELOPE_CHIPS.run(
        REMOTE_WINDOW_PAYLOAD_ENVELOPE_TABLE,
        nonMuxJsonInput,
      ),
    ).toBe('wrap-mux-target-message');
    expect(
      REMOTE_WINDOW_PAYLOAD_ENVELOPE_CHIPS.run(
        REMOTE_WINDOW_PAYLOAD_ENVELOPE_TABLE,
        { isStringPayload: true, parsedJsonType: 'mux-ping' },
      ),
    ).toBe('passthrough-raw-payload');

    const customTable: readonly RemoteWindowPayloadEnvelopeRow[] = Object.freeze(
      REMOTE_WINDOW_PAYLOAD_ENVELOPE_TABLE.map((row): RemoteWindowPayloadEnvelopeRow =>
        row.action === 'wrap-mux-target-message'
          ? { ...row, action: 'passthrough-raw-payload' }
          : row,
      ),
    );
    expect(
      REMOTE_WINDOW_PAYLOAD_ENVELOPE_CHIPS.run(customTable, nonMuxJsonInput),
    ).toBe('passthrough-raw-payload');
  });
});
