// @policy-table
import type { TerminalBufferPayload } from '../../connection/types';
import { evalTerminalWasm } from '../zterm-terminal-wasm';
import type {
  BufferFrameAssemblyError,
  BufferFrameAssemblyRepairRange,
  BufferFrameAssemblyState,
} from './session-buffer-frame-assembly-state';

export {
  BUFFER_FRAME_REPAIR_LEDGER_MAX_REVISIONS,
  clearPendingBufferSyncFrameAssembly,
  hasBufferFrameRepairDispatch,
  recordBufferFrameRepairDispatch,
  resetBufferSyncFrameAssemblyEpoch,
} from './session-buffer-frame-assembly-state';
export type {
  BufferFrameAssemblyError,
  BufferFrameAssemblyErrorTruth,
  BufferFrameAssemblyRepairRange,
  BufferFrameAssemblyRepairTruth,
  BufferFrameAssemblyResourceState,
  BufferFrameAssemblyState,
} from './session-buffer-frame-assembly-state';

declare const bufferSyncIn02FrameAssemblyBrand: unique symbol;

export type BufferSyncIn02FrameAssemblyOutput = TerminalBufferPayload & {
  readonly [bufferSyncIn02FrameAssemblyBrand]: 'BufferSyncIn02FrameAssembly';
};

export type BufferSyncIn03SparseApplyInput = BufferSyncIn02FrameAssemblyOutput;

function buildBufferSyncIn02FrameAssemblyOutput(
  payload: TerminalBufferPayload,
): BufferSyncIn03SparseApplyInput {
  return payload as BufferSyncIn03SparseApplyInput;
}

export type BufferFrameAssemblyResult =
  | { kind: 'passthrough'; payload: BufferSyncIn03SparseApplyInput; state: BufferFrameAssemblyState | null }
  | { kind: 'pending'; state: BufferFrameAssemblyState; supersededFrameKey?: string }
  | { kind: 'complete'; payload: BufferSyncIn03SparseApplyInput; state: null }
  | {
      kind: 'rejected';
      error: BufferFrameAssemblyError;
      state: BufferFrameAssemblyState | null;
      repairRange: BufferFrameAssemblyRepairRange | null;
      repairRevision: number | null;
    };

interface FrameStateSummaryWasm {
  frameKey: string;
  revision: number;
  frameStartIndex: number;
  frameEndIndex: number;
  frameChunkCount: number;
  generatedAt: number;
  firstReceivedAt: number;
  retainedBytes: number;
  chunks: readonly {
    chunkIndex: number;
    payload: Record<string, unknown>;
  }[];
}

interface FrameStateOutputWasm {
  frameKey: string;
  revision: number;
  frameStartIndex: number;
  frameEndIndex: number;
  frameChunkCount: number;
  generatedAt: number;
  firstReceivedAt: number;
  retainedBytes: number;
}

type FrameChunkSourceWasm = 'empty' | 'current';
type FrameStatePolicyWasm = 'keep' | 'clear';

interface FrameRejectedActionWasm {
  kind: 'rejected';
  error: BufferFrameAssemblyError;
  statePolicy: FrameStatePolicyWasm;
  repairRange: BufferFrameAssemblyRepairRange | null;
  repairRevision: number | null;
}

interface FramePendingKeepActionWasm {
  kind: 'pending-keep';
  state: FrameStateOutputWasm;
  supersededFrameKey: string | null;
}

interface FramePendingStoreActionWasm {
  kind: 'pending-store';
  state: FrameStateOutputWasm;
  chunkSource: FrameChunkSourceWasm;
  supersededFrameKey: string | null;
}

interface FrameCompleteActionWasm {
  kind: 'complete';
  frameStartIndex: number;
  frameEndIndex: number;
  chunkIndices: readonly number[];
}

interface FramePassthroughActionWasm {
  kind: 'passthrough';
}

type FrameAssembleActionWasm =
  | FramePassthroughActionWasm
  | FramePendingKeepActionWasm
  | FramePendingStoreActionWasm
  | FrameCompleteActionWasm
  | FrameRejectedActionWasm;

type FrameExpireOutcomeWasm =
  | { kind: 'none' }
  | FrameRejectedActionWasm;

interface FrameAssembleRequestWasm {
  current: FrameStateSummaryWasm | null;
  payload: TerminalBufferPayload;
  previousChunk: TerminalBufferPayload | null;
  payloadBytes: number;
  receivedAt: number;
}

interface FrameExpireRequestWasm {
  current: FrameStateSummaryWasm | null;
  receivedAt: number;
}

const payloadEncoder = new TextEncoder();

function requireReceivedAt(value: number) {
return (!Number.isSafeInteger(value) || value < 0) ? (() => {
    throw new TypeError('buffer frame assembly receivedAt must be a non-negative safe integer');
  })() : (() => {
return value;
})();
}

function measurePayloadBytes(payload: TerminalBufferPayload) {
  return payloadEncoder.encode(JSON.stringify(payload)).byteLength;
}

function projectChunkPayload(payload: TerminalBufferPayload): Record<string, unknown> {
  return {
    startIndex: payload.startIndex,
    endIndex: payload.endIndex,
    revision: payload.revision,
    frameStartIndex: payload.frameStartIndex,
    frameEndIndex: payload.frameEndIndex,
    frameChunkCount: payload.frameChunkCount,
    generatedAt: payload.generatedAt,
    requestSentAt: payload.requestSentAt,
    availableStartIndex: payload.availableStartIndex,
    availableEndIndex: payload.availableEndIndex,
    cols: payload.cols,
    rows: payload.rows,
    cursorKeysApp: payload.cursorKeysApp,
    cursor: payload.cursor,
  };
}

function summarizeState(state: BufferFrameAssemblyState): FrameStateSummaryWasm {
  return {
    frameKey: state.frameKey,
    revision: state.revision,
    frameStartIndex: state.frameStartIndex,
    frameEndIndex: state.frameEndIndex,
    frameChunkCount: state.frameChunkCount,
    generatedAt: state.generatedAt,
    firstReceivedAt: state.firstReceivedAt,
    retainedBytes: state.retainedBytes,
    chunks: Array.from(state.chunks.entries()).map(([chunkIndex, payload]) => ({
      chunkIndex,
      payload: projectChunkPayload(payload),
    })),
  };
}

function buildAssemblyState(
  output: FrameStateOutputWasm,
  chunks: Map<number, TerminalBufferPayload>,
): BufferFrameAssemblyState {
  return {
    frameKey: output.frameKey,
    revision: output.revision,
    frameStartIndex: output.frameStartIndex,
    frameEndIndex: output.frameEndIndex,
    frameChunkCount: output.frameChunkCount,
    generatedAt: output.generatedAt,
    firstReceivedAt: output.firstReceivedAt,
    retainedBytes: output.retainedBytes,
    chunks,
  };
}

const STATE_SELECTORS: {
  [K in FrameStatePolicyWasm]: (
    current: BufferFrameAssemblyState | null,
  ) => BufferFrameAssemblyState | null;
} = {
  keep: (current) => current,
  clear: () => null,
};

const CHUNK_SOURCE_BUILDERS: {
  [K in FrameChunkSourceWasm]: (
    current: BufferFrameAssemblyState | null,
  ) => Map<number, TerminalBufferPayload>;
} = {
  empty: () => new Map(),
  current: (current) => new Map(current?.chunks ?? []),
};

function buildRejectedResult(
  current: BufferFrameAssemblyState | null,
  action: FrameRejectedActionWasm,
): BufferFrameAssemblyResult {
  const state = STATE_SELECTORS[action.statePolicy](current);
  return {
    kind: 'rejected',
    error: action.error,
    state,
    repairRange: action.repairRange,
    repairRevision: action.repairRevision,
  };
}

type FrameActionHandler<K extends FrameAssembleActionWasm['kind']> = (
  current: BufferFrameAssemblyState | null,
  payload: TerminalBufferPayload | null,
  action: Extract<FrameAssembleActionWasm, { kind: K }>,
) => BufferFrameAssemblyResult;

const ASSEMBLE_ACTION_HANDLERS: {
  [K in FrameAssembleActionWasm['kind']]: FrameActionHandler<K>;
} = {
  passthrough: (_current, payload) => ({
    kind: 'passthrough',
    payload: buildBufferSyncIn02FrameAssemblyOutput(payload!),
    state: null,
  }),
  'pending-keep': (current, _payload, action) => ({
    kind: 'pending',
    state: current!,
    supersededFrameKey: action.supersededFrameKey ?? undefined,
  }),
  'pending-store': (current, payload, action) => {
    const chunks = CHUNK_SOURCE_BUILDERS[action.chunkSource](current);
    chunks.set(payload!.frameChunkIndex as number, payload!);
    return {
      kind: 'pending',
      state: buildAssemblyState(action.state, chunks),
      supersededFrameKey: action.supersededFrameKey ?? undefined,
    };
  },
  complete: (current, payload, action) => {
    const chunks = new Map(current?.chunks ?? []);
    chunks.set(payload!.frameChunkIndex as number, payload!);
    const orderedChunks = action.chunkIndices.map((chunkIndex) => chunks.get(chunkIndex)!);
    const firstPayload = orderedChunks[0]!;
    return {
      kind: 'complete',
      state: null,
      payload: buildBufferSyncIn02FrameAssemblyOutput({
        ...firstPayload,
        startIndex: action.frameStartIndex,
        endIndex: action.frameEndIndex,
        frameChunkIndex: 0,
        frameChunkCount: 1,
        lines: orderedChunks.flatMap((chunk) => chunk.lines),
      }),
    };
  },
  rejected: (current, _payload, action) => buildRejectedResult(current, action),
};

function applyAssembleAction(
  current: BufferFrameAssemblyState | null,
  payload: TerminalBufferPayload,
  action: FrameAssembleActionWasm,
): BufferFrameAssemblyResult {
  const handler = ASSEMBLE_ACTION_HANDLERS[action.kind] as (
    current: BufferFrameAssemblyState | null,
    payload: TerminalBufferPayload | null,
    action: FrameAssembleActionWasm,
  ) => BufferFrameAssemblyResult;
  return handler(current, payload, action);
}

export function expireBufferSyncFrameAssembly(
  current: BufferFrameAssemblyState | null,
  receivedAt: number,
): BufferFrameAssemblyResult | null {
  const now = requireReceivedAt(receivedAt);
  const outcome = evalTerminalWasm<FrameExpireRequestWasm, FrameExpireOutcomeWasm>(
    'terminal_frame_expire',
    {
      current: current ? summarizeState(current) : null,
      receivedAt: now,
    },
  );
  const expireHandlers: {
    [K in FrameExpireOutcomeWasm['kind']]: (action: Extract<FrameExpireOutcomeWasm, { kind: K }>) => BufferFrameAssemblyResult | null;
  } = {
    none: () => null,
    rejected: (action) => buildRejectedResult(current, action),
  };
  const handler = expireHandlers[outcome.kind] as (action: FrameExpireOutcomeWasm) => BufferFrameAssemblyResult | null;
  return handler(outcome);
}

export function assembleBufferSyncFrameChunk(
  current: BufferFrameAssemblyState | null,
  payload: TerminalBufferPayload,
  receivedAt: number,
): BufferFrameAssemblyResult {
  const now = requireReceivedAt(receivedAt);
  const request: FrameAssembleRequestWasm = {
    current: current ? summarizeState(current) : null,
    payload,
    previousChunk: current?.chunks.get(payload.frameChunkIndex as number) ?? null,
    payloadBytes: measurePayloadBytes(payload),
    receivedAt: now,
  };
  const action = evalTerminalWasm<FrameAssembleRequestWasm, FrameAssembleActionWasm>(
    'terminal_frame_assemble',
    request,
  );
  return applyAssembleAction(current, payload, action);
}