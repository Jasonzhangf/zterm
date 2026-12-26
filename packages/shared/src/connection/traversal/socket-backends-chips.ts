import { RTC_BACKEND_READY_STATE_TABLE, RTC_BACKEND_ROUTE_DETECT_TABLE, RTC_BACKEND_CONN_STATE_TABLE, RTC_BACKEND_SIGNAL_FRAME_TABLE } from './socket-backends-chips.tables.generated';
// @policy-table
import { evalNetworkWasm } from '../../remote-window/zterm-network-wasm';
import type {
  TraversalResolvedPath,
  TraversalResolvedRelayTransport,
} from './types';

interface WasmSocketBackendChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

function runWasmSocketBackendPolicy<TTable, THotInput, TOutput>(
  op: string,
  table: TTable,
  input: THotInput,
): TOutput {
  return evalNetworkWasm<{ table: TTable; input: THotInput }, TOutput>(op, { table, input });
}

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


export interface TraversalWebRtcReadyStateHotInput {
  readonly disposed: boolean;
  readonly openPublished: boolean;
  readonly dataChannelReadyState?: string;
  readonly signalSocketReadyState?: number;
}

export const RTC_BACKEND_READY_STATE_CHIPS: WasmSocketBackendChip<
  readonly TraversalWebRtcReadyStateRow[],
  TraversalWebRtcReadyStateHotInput,
  0 | 1 | 2 | 3
> = {
  run(table, input) {
    return runWasmSocketBackendPolicy<
      readonly TraversalWebRtcReadyStateRow[],
      TraversalWebRtcReadyStateHotInput,
      { readyState: 0 | 1 | 2 | 3 }
    >('socket_backends_webrtc_ready_state', table, input).readyState;
  },
};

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

export interface TraversalWebRtcResolvedRouteOutput {
  readonly nextPath: TraversalResolvedPath;
  readonly nextRelayTransport: TraversalResolvedRelayTransport | undefined;
  readonly emitSelectedPair: boolean;
}

export const RTC_BACKEND_ROUTE_DETECT_CHIPS: WasmSocketBackendChip<
  readonly TraversalWebRtcResolvedRouteRow[],
  TraversalWebRtcResolvedRouteHotInput,
  TraversalWebRtcResolvedRouteOutput
> = {
  run(table, input) {
    const outcome = runWasmSocketBackendPolicy<
      readonly TraversalWebRtcResolvedRouteRow[],
      TraversalWebRtcResolvedRouteHotInput,
      {
        nextPath: TraversalResolvedPath;
        nextRelayTransport: TraversalResolvedRelayTransport | null;
        emitSelectedPair: boolean;
      }
    >('socket_backends_webrtc_route_detect', table, input);
    return {
      nextPath: outcome.nextPath,
      nextRelayTransport: outcome.nextRelayTransport ?? undefined,
      emitSelectedPair: outcome.emitSelectedPair,
    };
  },
};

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


export interface TraversalWebRtcConnectionStateHotInput {
  readonly connectionState?: string;
}

export interface TraversalWebRtcConnectionStateOutput {
  readonly action: TraversalWebRtcConnectionStateAction;
  readonly closeCode: number | null;
}

export const RTC_BACKEND_CONN_STATE_CHIPS: WasmSocketBackendChip<
  readonly TraversalWebRtcConnectionStateRow[],
  TraversalWebRtcConnectionStateHotInput,
  TraversalWebRtcConnectionStateOutput
> = {
  run(table, input) {
    return runWasmSocketBackendPolicy<
      readonly TraversalWebRtcConnectionStateRow[],
      TraversalWebRtcConnectionStateHotInput,
      TraversalWebRtcConnectionStateOutput
    >('socket_backends_webrtc_connection_state', table, input);
  },
};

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


export interface TraversalWebRtcSignalFrameHotInput {
  readonly messageType?: string;
  readonly hasPeerConnection: boolean;
  readonly hasCandidatePayload: boolean;
  readonly candidateAcceptedByPolicy: boolean;
  readonly hasRemoteDescription: boolean;
  readonly pendingIceCount: number;
  readonly maxPendingIceCount: number;
}

export const RTC_BACKEND_SIGNAL_FRAME_CHIPS: WasmSocketBackendChip<
  readonly TraversalWebRtcSignalFrameRow[],
  TraversalWebRtcSignalFrameHotInput,
  TraversalWebRtcSignalFrameAction
> = {
  run(table, input) {
    return runWasmSocketBackendPolicy<
      readonly TraversalWebRtcSignalFrameRow[],
      TraversalWebRtcSignalFrameHotInput,
      { action: TraversalWebRtcSignalFrameAction }
    >('socket_backends_webrtc_signal_frame', table, input).action;
  },
};
export { RTC_BACKEND_READY_STATE_TABLE, RTC_BACKEND_ROUTE_DETECT_TABLE, RTC_BACKEND_CONN_STATE_TABLE, RTC_BACKEND_SIGNAL_FRAME_TABLE };
