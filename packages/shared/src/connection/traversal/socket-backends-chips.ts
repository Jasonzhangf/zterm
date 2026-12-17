import { bindTypedChips, chip, type CompositeChip } from '../../fsm/chips';
import { decideRow } from '../../fsm/table-engine';
import type {
  TraversalResolvedPath,
  TraversalResolvedRelayTransport,
} from './types';

// ---------------------------------------------------------------------------
// 1. Traversal WebRTC ReadyState Projection Policy
//    Chip Spec §2.1 Cold Slot = readonly TraversalWebRtcReadyStateRow[]
// ---------------------------------------------------------------------------

export interface TraversalWebRtcReadyStateRow {
  readonly isDisposed: boolean;
  readonly isPublishedAndChannelOpen: boolean | undefined;
  readonly isChannelClosing: boolean | undefined;
  readonly isChannelClosed: boolean | undefined;
  readonly isSignalClosing: boolean | undefined;
  readonly readyState: 0 | 1 | 2 | 3;
}

// @table:decisions module=socket_backends_chips object=TraversalWebRtcReadyStateProjection
export const RTC_BACKEND_READY_STATE_TABLE: readonly TraversalWebRtcReadyStateRow[] =
  Object.freeze([
    {
      isDisposed: true,
      isPublishedAndChannelOpen: undefined,
      isChannelClosing: undefined,
      isChannelClosed: undefined,
      isSignalClosing: undefined,
      readyState: 3,
    },
    {
      isDisposed: false,
      isPublishedAndChannelOpen: true,
      isChannelClosing: undefined,
      isChannelClosed: undefined,
      isSignalClosing: undefined,
      readyState: 1,
    },
    {
      isDisposed: false,
      isPublishedAndChannelOpen: false,
      isChannelClosing: true,
      isChannelClosed: undefined,
      isSignalClosing: undefined,
      readyState: 2,
    },
    {
      isDisposed: false,
      isPublishedAndChannelOpen: false,
      isChannelClosing: false,
      isChannelClosed: true,
      isSignalClosing: undefined,
      readyState: 3,
    },
    {
      isDisposed: false,
      isPublishedAndChannelOpen: false,
      isChannelClosing: false,
      isChannelClosed: false,
      isSignalClosing: true,
      readyState: 2,
    },
    {
      isDisposed: false,
      isPublishedAndChannelOpen: false,
      isChannelClosing: false,
      isChannelClosed: false,
      isSignalClosing: false,
      readyState: 0,
    },
  ]);

export interface TraversalWebRtcReadyStateHotInput {
  readonly disposed: boolean;
  readonly openPublished: boolean;
  readonly dataChannelReadyState?: string;
  readonly signalSocketReadyState?: number;
}

interface ClassifiedWebRtcReadyStateFacts {
  readonly isDisposed: boolean;
  readonly isPublishedAndChannelOpen: boolean;
  readonly isChannelClosing: boolean;
  readonly isChannelClosed: boolean;
  readonly isSignalClosing: boolean;
}

export const RTC_BACKEND_READY_STATE_CHIPS: CompositeChip<
  readonly TraversalWebRtcReadyStateRow[],
  TraversalWebRtcReadyStateHotInput,
  0 | 1 | 2 | 3
> = bindTypedChips(
  'socket_backends.webrtc_ready_state.chips',
  'webrtc_ready_state_facts',
  'webrtc_ready_state_code',
  [
    chip<
      readonly TraversalWebRtcReadyStateRow[],
      TraversalWebRtcReadyStateHotInput,
      ClassifiedWebRtcReadyStateFacts
    >(
      'classify_webrtc_ready_state_facts',
      'webrtc_ready_state_facts',
      'classified_webrtc_ready_state_facts',
      'Pure',
      (_table, input) => ({
        isDisposed: input.disposed,
        isPublishedAndChannelOpen:
          input.openPublished && input.dataChannelReadyState === 'open',
        isChannelClosing: input.dataChannelReadyState === 'closing',
        isChannelClosed: input.dataChannelReadyState === 'closed',
        isSignalClosing: input.signalSocketReadyState === 2,
      }),
    ),
    chip<
      readonly TraversalWebRtcReadyStateRow[],
      ClassifiedWebRtcReadyStateFacts,
      0 | 1 | 2 | 3
    >(
      'decide_webrtc_ready_state_code',
      'classified_webrtc_ready_state_facts',
      'webrtc_ready_state_code',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.isDisposed === facts.isDisposed
            && (
              candidate.isPublishedAndChannelOpen === undefined
              || candidate.isPublishedAndChannelOpen
                === facts.isPublishedAndChannelOpen
            )
            && (
              candidate.isChannelClosing === undefined
              || candidate.isChannelClosing === facts.isChannelClosing
            )
            && (
              candidate.isChannelClosed === undefined
              || candidate.isChannelClosed === facts.isChannelClosed
            )
            && (
              candidate.isSignalClosing === undefined
              || candidate.isSignalClosing === facts.isSignalClosing
            ),
        ).readyState,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Traversal WebRTC Resolved Route & TURN Promotion Policy
//    Chip Spec §2.1 Cold Slot = readonly TraversalWebRtcResolvedRouteRow[]
// ---------------------------------------------------------------------------

export type TraversalWebRtcRelayTransportUpdate =
  | 'preserve'
  | 'turn'
  | 'direct';

export interface TraversalWebRtcResolvedRouteRow {
  readonly hasPeerConnection: boolean;
  readonly hasNominatedPair: boolean | undefined;
  readonly usesTurnCandidate: boolean | undefined;
  readonly candidatePathIsRelay: boolean | undefined;
  readonly promoteToRtcRelay: boolean;
  readonly relayTransportUpdate: TraversalWebRtcRelayTransportUpdate;
  readonly emitSelectedPair: boolean;
}

// @table:decisions module=socket_backends_chips object=TraversalWebRtcResolvedRoutePolicy
export const RTC_BACKEND_ROUTE_DETECT_TABLE: readonly TraversalWebRtcResolvedRouteRow[] =
  Object.freeze([
    {
      hasPeerConnection: false,
      hasNominatedPair: undefined,
      usesTurnCandidate: undefined,
      candidatePathIsRelay: undefined,
      promoteToRtcRelay: false,
      relayTransportUpdate: 'preserve',
      emitSelectedPair: false,
    },
    {
      hasPeerConnection: true,
      hasNominatedPair: false,
      usesTurnCandidate: undefined,
      candidatePathIsRelay: true,
      promoteToRtcRelay: true,
      relayTransportUpdate: 'preserve',
      emitSelectedPair: false,
    },
    {
      hasPeerConnection: true,
      hasNominatedPair: false,
      usesTurnCandidate: undefined,
      candidatePathIsRelay: false,
      promoteToRtcRelay: false,
      relayTransportUpdate: 'preserve',
      emitSelectedPair: false,
    },
    {
      hasPeerConnection: true,
      hasNominatedPair: true,
      usesTurnCandidate: true,
      candidatePathIsRelay: undefined,
      promoteToRtcRelay: true,
      relayTransportUpdate: 'turn',
      emitSelectedPair: true,
    },
    {
      hasPeerConnection: true,
      hasNominatedPair: true,
      usesTurnCandidate: false,
      candidatePathIsRelay: true,
      promoteToRtcRelay: true,
      relayTransportUpdate: 'direct',
      emitSelectedPair: true,
    },
    {
      hasPeerConnection: true,
      hasNominatedPair: true,
      usesTurnCandidate: false,
      candidatePathIsRelay: false,
      promoteToRtcRelay: false,
      relayTransportUpdate: 'direct',
      emitSelectedPair: true,
    },
  ]);

export interface TraversalWebRtcResolvedRouteHotInput {
  readonly hasPeerConnection: boolean;
  readonly statsSucceeded: boolean;
  readonly hasSelectedPair: boolean;
  readonly localCandidateType?: string;
  readonly remoteCandidateType?: string;
  readonly candidatePath: TraversalResolvedPath;
  readonly currentResolvedPath: TraversalResolvedPath;
  readonly currentResolvedRelayTransport?: TraversalResolvedRelayTransport;
}

interface ClassifiedWebRtcResolvedRouteFacts {
  readonly hasPeerConnection: boolean;
  readonly hasNominatedPair: boolean;
  readonly usesTurnCandidate: boolean;
  readonly candidatePathIsRelay: boolean;
  readonly currentResolvedPath: TraversalResolvedPath;
  readonly currentResolvedRelayTransport?: TraversalResolvedRelayTransport;
}

export interface TraversalWebRtcResolvedRouteOutput {
  readonly nextPath: TraversalResolvedPath;
  readonly nextRelayTransport: TraversalResolvedRelayTransport | undefined;
  readonly emitSelectedPair: boolean;
}

export const RTC_BACKEND_ROUTE_DETECT_CHIPS: CompositeChip<
  readonly TraversalWebRtcResolvedRouteRow[],
  TraversalWebRtcResolvedRouteHotInput,
  TraversalWebRtcResolvedRouteOutput
> = bindTypedChips(
  'socket_backends.webrtc_route_detect.chips',
  'webrtc_route_detect_facts',
  'webrtc_route_detect_plan',
  [
    chip<
      readonly TraversalWebRtcResolvedRouteRow[],
      TraversalWebRtcResolvedRouteHotInput,
      ClassifiedWebRtcResolvedRouteFacts
    >(
      'classify_webrtc_route_detect_facts',
      'webrtc_route_detect_facts',
      'classified_webrtc_route_detect_facts',
      'Pure',
      (_table, input) => ({
        hasPeerConnection: input.hasPeerConnection,
        hasNominatedPair:
          input.hasPeerConnection
          && input.statsSucceeded
          && input.hasSelectedPair,
        usesTurnCandidate:
          input.localCandidateType === 'relay'
          || input.remoteCandidateType === 'relay',
        candidatePathIsRelay: input.candidatePath === 'rtc-relay',
        currentResolvedPath: input.currentResolvedPath,
        currentResolvedRelayTransport: input.currentResolvedRelayTransport,
      }),
    ),
    chip<
      readonly TraversalWebRtcResolvedRouteRow[],
      ClassifiedWebRtcResolvedRouteFacts,
      TraversalWebRtcResolvedRouteOutput
    >(
      'decide_webrtc_resolved_route',
      'classified_webrtc_route_detect_facts',
      'webrtc_route_detect_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.hasPeerConnection === facts.hasPeerConnection
            && (
              candidate.hasNominatedPair === undefined
              || candidate.hasNominatedPair === facts.hasNominatedPair
            )
            && (
              candidate.usesTurnCandidate === undefined
              || candidate.usesTurnCandidate === facts.usesTurnCandidate
            )
            && (
              candidate.candidatePathIsRelay === undefined
              || candidate.candidatePathIsRelay === facts.candidatePathIsRelay
            ),
        );
        return {
          nextPath: row.promoteToRtcRelay
            ? 'rtc-relay'
            : facts.currentResolvedPath,
          nextRelayTransport:
            row.relayTransportUpdate === 'preserve'
              ? facts.currentResolvedRelayTransport
              : row.relayTransportUpdate,
          emitSelectedPair: row.emitSelectedPair,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Traversal WebRTC PeerConnection State Transition Policy
//    Chip Spec §2.1 Cold Slot = readonly TraversalWebRtcConnectionStateRow[]
// ---------------------------------------------------------------------------

export type TraversalWebRtcStateBucket =
  | 'failed'
  | 'closed'
  | 'disconnected'
  | 'connected'
  | 'other';

export type TraversalWebRtcConnectionStateAction =
  | 'dispose-and-fail-rtc-state'
  | 'dispose-and-fail-closed'
  | 'schedule-disconnected-grace'
  | 'clear-grace-and-refresh-route'
  | 'noop';

export interface TraversalWebRtcConnectionStateRow {
  readonly stateBucket: TraversalWebRtcStateBucket;
  readonly action: TraversalWebRtcConnectionStateAction;
  readonly closeCode: number | null;
}

// @table:decisions module=socket_backends_chips object=TraversalWebRtcConnectionStatePolicy
export const RTC_BACKEND_CONN_STATE_TABLE: readonly TraversalWebRtcConnectionStateRow[] =
  Object.freeze([
    {
      stateBucket: 'failed',
      action: 'dispose-and-fail-rtc-state',
      closeCode: 1006,
    },
    {
      stateBucket: 'closed',
      action: 'dispose-and-fail-closed',
      closeCode: 1000,
    },
    {
      stateBucket: 'disconnected',
      action: 'schedule-disconnected-grace',
      closeCode: null,
    },
    {
      stateBucket: 'connected',
      action: 'clear-grace-and-refresh-route',
      closeCode: null,
    },
    {
      stateBucket: 'other',
      action: 'noop',
      closeCode: null,
    },
  ]);

export interface TraversalWebRtcConnectionStateHotInput {
  readonly connectionState?: string;
}

interface ClassifiedWebRtcConnectionStateFacts {
  readonly stateBucket: TraversalWebRtcStateBucket;
}

export interface TraversalWebRtcConnectionStateOutput {
  readonly action: TraversalWebRtcConnectionStateAction;
  readonly closeCode: number | null;
}

export const RTC_BACKEND_CONN_STATE_CHIPS: CompositeChip<
  readonly TraversalWebRtcConnectionStateRow[],
  TraversalWebRtcConnectionStateHotInput,
  TraversalWebRtcConnectionStateOutput
> = bindTypedChips(
  'socket_backends.webrtc_connection_state.chips',
  'webrtc_connection_state_facts',
  'webrtc_connection_state_plan',
  [
    chip<
      readonly TraversalWebRtcConnectionStateRow[],
      TraversalWebRtcConnectionStateHotInput,
      ClassifiedWebRtcConnectionStateFacts
    >(
      'classify_webrtc_connection_state_facts',
      'webrtc_connection_state_facts',
      'classified_webrtc_connection_state_facts',
      'Pure',
      (_table, input) => {
        const stateBucket: TraversalWebRtcStateBucket =
          input.connectionState === 'failed'
          || input.connectionState === 'closed'
          || input.connectionState === 'disconnected'
          || input.connectionState === 'connected'
            ? input.connectionState
            : 'other';
        return { stateBucket };
      },
    ),
    chip<
      readonly TraversalWebRtcConnectionStateRow[],
      ClassifiedWebRtcConnectionStateFacts,
      TraversalWebRtcConnectionStateOutput
    >(
      'decide_webrtc_connection_state_action',
      'classified_webrtc_connection_state_facts',
      'webrtc_connection_state_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) => candidate.stateBucket === facts.stateBucket,
        );
        return {
          action: row.action,
          closeCode: row.closeCode,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Traversal WebRTC Signaling Frame & Pending ICE Queue Policy
//    Chip Spec §2.1 Cold Slot = readonly TraversalWebRtcSignalFrameRow[]
// ---------------------------------------------------------------------------

export type TraversalWebRtcSignalFrameKind =
  | 'rtc-error'
  | 'rtc-answer'
  | 'rtc-candidate'
  | 'other';

export type TraversalWebRtcSignalFrameAction =
  | 'reject-rtc-error'
  | 'reject-answer-before-init'
  | 'apply-remote-answer'
  | 'ignore-frame'
  | 'throw-ice-queue-full'
  | 'enqueue-pending-ice'
  | 'apply-live-ice';

export interface TraversalWebRtcSignalFrameRow {
  readonly frameKind: TraversalWebRtcSignalFrameKind;
  readonly hasPeerConnection: boolean | undefined;
  readonly isEligibleIceCandidate: boolean | undefined;
  readonly hasRemoteDescription: boolean | undefined;
  readonly pendingQueueIsFull: boolean | undefined;
  readonly action: TraversalWebRtcSignalFrameAction;
}

// @table:decisions module=socket_backends_chips object=TraversalWebRtcSignalFramePolicy
export const RTC_BACKEND_SIGNAL_FRAME_TABLE: readonly TraversalWebRtcSignalFrameRow[] =
  Object.freeze([
    {
      frameKind: 'rtc-error',
      hasPeerConnection: undefined,
      isEligibleIceCandidate: undefined,
      hasRemoteDescription: undefined,
      pendingQueueIsFull: undefined,
      action: 'reject-rtc-error',
    },
    {
      frameKind: 'rtc-answer',
      hasPeerConnection: false,
      isEligibleIceCandidate: undefined,
      hasRemoteDescription: undefined,
      pendingQueueIsFull: undefined,
      action: 'reject-answer-before-init',
    },
    {
      frameKind: 'rtc-answer',
      hasPeerConnection: true,
      isEligibleIceCandidate: undefined,
      hasRemoteDescription: undefined,
      pendingQueueIsFull: undefined,
      action: 'apply-remote-answer',
    },
    {
      frameKind: 'rtc-candidate',
      hasPeerConnection: undefined,
      isEligibleIceCandidate: false,
      hasRemoteDescription: undefined,
      pendingQueueIsFull: undefined,
      action: 'ignore-frame',
    },
    {
      frameKind: 'rtc-candidate',
      hasPeerConnection: undefined,
      isEligibleIceCandidate: true,
      hasRemoteDescription: false,
      pendingQueueIsFull: true,
      action: 'throw-ice-queue-full',
    },
    {
      frameKind: 'rtc-candidate',
      hasPeerConnection: undefined,
      isEligibleIceCandidate: true,
      hasRemoteDescription: false,
      pendingQueueIsFull: false,
      action: 'enqueue-pending-ice',
    },
    {
      frameKind: 'rtc-candidate',
      hasPeerConnection: undefined,
      isEligibleIceCandidate: true,
      hasRemoteDescription: true,
      pendingQueueIsFull: undefined,
      action: 'apply-live-ice',
    },
    {
      frameKind: 'other',
      hasPeerConnection: undefined,
      isEligibleIceCandidate: undefined,
      hasRemoteDescription: undefined,
      pendingQueueIsFull: undefined,
      action: 'ignore-frame',
    },
  ]);

export interface TraversalWebRtcSignalFrameHotInput {
  readonly messageType?: string;
  readonly hasPeerConnection: boolean;
  readonly hasCandidatePayload: boolean;
  readonly candidateAcceptedByPolicy: boolean;
  readonly hasRemoteDescription: boolean;
  readonly pendingIceCount: number;
  readonly maxPendingIceCount: number;
}

interface ClassifiedWebRtcSignalFrameFacts {
  readonly frameKind: TraversalWebRtcSignalFrameKind;
  readonly hasPeerConnection: boolean;
  readonly isEligibleIceCandidate: boolean;
  readonly hasRemoteDescription: boolean;
  readonly pendingQueueIsFull: boolean;
}

export const RTC_BACKEND_SIGNAL_FRAME_CHIPS: CompositeChip<
  readonly TraversalWebRtcSignalFrameRow[],
  TraversalWebRtcSignalFrameHotInput,
  TraversalWebRtcSignalFrameAction
> = bindTypedChips(
  'socket_backends.webrtc_signal_frame.chips',
  'webrtc_signal_frame_facts',
  'webrtc_signal_frame_action',
  [
    chip<
      readonly TraversalWebRtcSignalFrameRow[],
      TraversalWebRtcSignalFrameHotInput,
      ClassifiedWebRtcSignalFrameFacts
    >(
      'classify_webrtc_signal_frame_facts',
      'webrtc_signal_frame_facts',
      'classified_webrtc_signal_frame_facts',
      'Pure',
      (_table, input) => {
        const frameKind: TraversalWebRtcSignalFrameKind =
          input.messageType === 'rtc-error'
          || input.messageType === 'rtc-answer'
          || input.messageType === 'rtc-candidate'
            ? input.messageType
            : 'other';
        return {
          frameKind,
          hasPeerConnection: input.hasPeerConnection,
          isEligibleIceCandidate:
            input.hasPeerConnection
            && input.hasCandidatePayload
            && input.candidateAcceptedByPolicy,
          hasRemoteDescription: input.hasRemoteDescription,
          pendingQueueIsFull: input.pendingIceCount >= input.maxPendingIceCount,
        };
      },
    ),
    chip<
      readonly TraversalWebRtcSignalFrameRow[],
      ClassifiedWebRtcSignalFrameFacts,
      TraversalWebRtcSignalFrameAction
    >(
      'decide_webrtc_signal_frame_action',
      'classified_webrtc_signal_frame_facts',
      'webrtc_signal_frame_action',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.frameKind === facts.frameKind
            && (
              candidate.hasPeerConnection === undefined
              || candidate.hasPeerConnection === facts.hasPeerConnection
            )
            && (
              candidate.isEligibleIceCandidate === undefined
              || candidate.isEligibleIceCandidate
                === facts.isEligibleIceCandidate
            )
            && (
              candidate.hasRemoteDescription === undefined
              || candidate.hasRemoteDescription === facts.hasRemoteDescription
            )
            && (
              candidate.pendingQueueIsFull === undefined
              || candidate.pendingQueueIsFull === facts.pendingQueueIsFull
            ),
        ).action,
    ),
  ],
);
