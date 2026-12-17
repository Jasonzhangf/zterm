import { describe, expect, it } from 'vitest';
import {
  RTC_BACKEND_CONN_STATE_CHIPS,
  RTC_BACKEND_CONN_STATE_TABLE,
  RTC_BACKEND_READY_STATE_CHIPS,
  RTC_BACKEND_READY_STATE_TABLE,
  RTC_BACKEND_ROUTE_DETECT_CHIPS,
  RTC_BACKEND_ROUTE_DETECT_TABLE,
  RTC_BACKEND_SIGNAL_FRAME_CHIPS,
  RTC_BACKEND_SIGNAL_FRAME_TABLE,
  type TraversalWebRtcConnectionStateRow,
  type TraversalWebRtcReadyStateRow,
  type TraversalWebRtcResolvedRouteRow,
  type TraversalWebRtcSignalFrameRow,
} from './socket-backends-chips';

describe('Wave 16 Shared Traversal WebRTC Backend Chip Spec Circuits', () => {
  it('projects WebRtcBackend readyState and swaps unpublished open state via Cold-Table slot', () => {
    const hotInput = {
      disposed: false,
      openPublished: false,
      dataChannelReadyState: 'open',
      signalSocketReadyState: 1,
    };
    expect(
      RTC_BACKEND_READY_STATE_CHIPS.run(RTC_BACKEND_READY_STATE_TABLE, hotInput),
    ).toBe(0);

    const eagerOpenTable: readonly TraversalWebRtcReadyStateRow[] =
      Object.freeze(
        RTC_BACKEND_READY_STATE_TABLE.map(
          (row): TraversalWebRtcReadyStateRow =>
            !row.isDisposed
            && row.isPublishedAndChannelOpen === false
            && row.isChannelClosing === false
            && row.isChannelClosed === false
            && row.isSignalClosing === false
              ? { ...row, readyState: 1 }
              : row,
        ),
      );
    expect(RTC_BACKEND_READY_STATE_CHIPS.run(eagerOpenTable, hotInput)).toBe(1);
    expect(RTC_BACKEND_READY_STATE_CHIPS.inspect().graph.nodes).toHaveLength(2);
  });

  it('promotes rtc-direct candidate using TURN relay pair to rtc-relay and swaps policy via Cold-Table slot', () => {
    const hotInput = {
      hasPeerConnection: true,
      statsSucceeded: true,
      hasSelectedPair: true,
      localCandidateType: 'host',
      remoteCandidateType: 'relay',
      candidatePath: 'rtc-direct' as const,
      currentResolvedPath: 'rtc-direct' as const,
      currentResolvedRelayTransport: undefined,
    };
    expect(
      RTC_BACKEND_ROUTE_DETECT_CHIPS.run(
        RTC_BACKEND_ROUTE_DETECT_TABLE,
        hotInput,
      ),
    ).toEqual({
      nextPath: 'rtc-relay',
      nextRelayTransport: 'turn',
      emitSelectedPair: true,
    });

    const keepOriginalPathTable: readonly TraversalWebRtcResolvedRouteRow[] =
      Object.freeze(
        RTC_BACKEND_ROUTE_DETECT_TABLE.map(
          (row): TraversalWebRtcResolvedRouteRow =>
            row.usesTurnCandidate === true
              ? { ...row, promoteToRtcRelay: false }
              : row,
        ),
      );
    expect(
      RTC_BACKEND_ROUTE_DETECT_CHIPS.run(keepOriginalPathTable, hotInput),
    ).toEqual({
      nextPath: 'rtc-direct',
      nextRelayTransport: 'turn',
      emitSelectedPair: true,
    });
  });

  it('schedules disconnected grace timer on peer disconnected and swaps to immediate fail via Cold-Table slot', () => {
    const hotInput = { connectionState: 'disconnected' };
    expect(
      RTC_BACKEND_CONN_STATE_CHIPS.run(RTC_BACKEND_CONN_STATE_TABLE, hotInput),
    ).toEqual({
      action: 'schedule-disconnected-grace',
      closeCode: null,
    });

    const failFastTable: readonly TraversalWebRtcConnectionStateRow[] =
      Object.freeze(
        RTC_BACKEND_CONN_STATE_TABLE.map(
          (row): TraversalWebRtcConnectionStateRow =>
            row.stateBucket === 'disconnected'
              ? {
                  ...row,
                  action: 'dispose-and-fail-rtc-state',
                  closeCode: 1006,
                }
              : row,
        ),
      );
    expect(RTC_BACKEND_CONN_STATE_CHIPS.run(failFastTable, hotInput)).toEqual({
      action: 'dispose-and-fail-rtc-state',
      closeCode: 1006,
    });
  });

  it('throws on full pending ICE queue before answer and drops silently under Cold-Table swap', () => {
    const hotInput = {
      messageType: 'rtc-candidate',
      hasPeerConnection: true,
      hasCandidatePayload: true,
      candidateAcceptedByPolicy: true,
      hasRemoteDescription: false,
      pendingIceCount: 64,
      maxPendingIceCount: 64,
    };
    expect(
      RTC_BACKEND_SIGNAL_FRAME_CHIPS.run(
        RTC_BACKEND_SIGNAL_FRAME_TABLE,
        hotInput,
      ),
    ).toBe('throw-ice-queue-full');

    const dropOverflowTable: readonly TraversalWebRtcSignalFrameRow[] =
      Object.freeze(
        RTC_BACKEND_SIGNAL_FRAME_TABLE.map(
          (row): TraversalWebRtcSignalFrameRow =>
            row.action === 'throw-ice-queue-full'
              ? { ...row, action: 'ignore-frame' }
              : row,
        ),
      );
    expect(
      RTC_BACKEND_SIGNAL_FRAME_CHIPS.run(dropOverflowTable, hotInput),
    ).toBe('ignore-frame');
  });
});
