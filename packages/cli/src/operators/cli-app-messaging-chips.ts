// @policy-table
import type { AppErrorCode } from '../../../shared/src/connection/app-protocol.js';
import { networkWasmChip } from '../../../shared/src/remote-window/zterm-network-wasm.js';


// ---------------------------------------------------------------------------
// 1. CLI App Error Code Mapping Policy
//    Chip Spec §2.1 Cold Slot = readonly CliAppCliErrorCodeRow[]
// ---------------------------------------------------------------------------

export type KnownAppCliErrorCode =
  | 'cancelled'
  | 'invalid_request'
  | 'file_not_found'
  | 'file_not_regular'
  | 'file_too_large'
  | 'missing_identity'
  | 'auth_missing'
  | 'missing_auth_token'
  | 'unauthorized'
  | 'peer_ambiguous'
  | 'peer_not_found'
  | 'no_direct_endpoint'
  | 'unreachable'
  | 'source_changed'
  | 'result_unknown';

export type NormalizedAppCliErrorKey = KnownAppCliErrorCode | 'other';

export interface CliAppCliErrorCodeRow {
  readonly isKnownCliCode: boolean;
  readonly normalizedCode: NormalizedAppCliErrorKey;
  readonly appErrorCode: AppErrorCode;
}

// @table:decisions module=cli_app_messaging_chips object=CliAppCliErrorCodePolicy
export const CLI_APP_ERROR_CODE_TABLE: readonly CliAppCliErrorCodeRow[] =
  Object.freeze([
    { isKnownCliCode: true, normalizedCode: 'cancelled', appErrorCode: 'cancelled' },
    { isKnownCliCode: true, normalizedCode: 'invalid_request', appErrorCode: 'invalid_frame' },
    { isKnownCliCode: true, normalizedCode: 'file_not_found', appErrorCode: 'invalid_frame' },
    { isKnownCliCode: true, normalizedCode: 'file_not_regular', appErrorCode: 'invalid_frame' },
    { isKnownCliCode: true, normalizedCode: 'file_too_large', appErrorCode: 'invalid_frame' },
    { isKnownCliCode: true, normalizedCode: 'missing_identity', appErrorCode: 'missing_identity' },
    { isKnownCliCode: true, normalizedCode: 'auth_missing', appErrorCode: 'unauthorized' },
    { isKnownCliCode: true, normalizedCode: 'missing_auth_token', appErrorCode: 'unauthorized' },
    { isKnownCliCode: true, normalizedCode: 'unauthorized', appErrorCode: 'unauthorized' },
    { isKnownCliCode: true, normalizedCode: 'peer_ambiguous', appErrorCode: 'ambiguous_message_id' },
    { isKnownCliCode: true, normalizedCode: 'peer_not_found', appErrorCode: 'not_found' },
    { isKnownCliCode: true, normalizedCode: 'no_direct_endpoint', appErrorCode: 'unreachable' },
    { isKnownCliCode: true, normalizedCode: 'unreachable', appErrorCode: 'unreachable' },
    { isKnownCliCode: true, normalizedCode: 'source_changed', appErrorCode: 'source_changed' },
    { isKnownCliCode: true, normalizedCode: 'result_unknown', appErrorCode: 'result_unknown' },
    { isKnownCliCode: false, normalizedCode: 'other', appErrorCode: 'internal_error' },
  ]);

const KNOWN_APP_CLI_ERROR_CODES = new Set<KnownAppCliErrorCode>([
  'cancelled',
  'invalid_request',
  'file_not_found',
  'file_not_regular',
  'file_too_large',
  'missing_identity',
  'auth_missing',
  'missing_auth_token',
  'unauthorized',
  'peer_ambiguous',
  'peer_not_found',
  'no_direct_endpoint',
  'unreachable',
  'source_changed',
  'result_unknown',
]);

export interface CliAppCliErrorCodeHotInput {
  readonly rawCliCode: string;
}

export const CLI_APP_ERROR_CODE_CHIPS = networkWasmChip<readonly CliAppCliErrorCodeRow[], CliAppCliErrorCodeHotInput, AppErrorCode>('cli_app_messaging_cli_error_code');;

// ---------------------------------------------------------------------------
// 2. CLI App Server Frame Exit Code Policy
//    Chip Spec §2.1 Cold Slot = readonly CliAppFrameExitCodeRow[]
// ---------------------------------------------------------------------------

export type CliAppFrameCategory = 'app-error' | 'app-send-result' | 'other';
export type CliAppSendStatusBucket = 'unknown' | 'accepted' | 'rejected' | 'none';

export interface CliAppFrameExitCodeRow {
  readonly frameCategory: CliAppFrameCategory;
  readonly isResultUnknownError: boolean;
  readonly sendStatusBucket: CliAppSendStatusBucket;
  readonly exitCode: number;
}

// @table:decisions module=cli_app_messaging_chips object=CliAppFrameExitCodePolicy
export const CLI_APP_FRAME_EXIT_CODE_TABLE: readonly CliAppFrameExitCodeRow[] =
  Object.freeze([
    { frameCategory: 'app-error', isResultUnknownError: true, sendStatusBucket: 'none', exitCode: 3 },
    { frameCategory: 'app-error', isResultUnknownError: false, sendStatusBucket: 'none', exitCode: 1 },
    { frameCategory: 'app-send-result', isResultUnknownError: false, sendStatusBucket: 'unknown', exitCode: 3 },
    { frameCategory: 'app-send-result', isResultUnknownError: false, sendStatusBucket: 'accepted', exitCode: 0 },
    { frameCategory: 'app-send-result', isResultUnknownError: false, sendStatusBucket: 'rejected', exitCode: 1 },
    { frameCategory: 'other', isResultUnknownError: false, sendStatusBucket: 'none', exitCode: 0 },
  ]);

export interface CliAppFrameExitCodeHotInput {
  readonly frameType: string;
  readonly errorCode?: string;
  readonly sendStatus?: string;
}

export const CLI_APP_FRAME_EXIT_CODE_CHIPS = networkWasmChip<readonly CliAppFrameExitCodeRow[], CliAppFrameExitCodeHotInput, number>('cli_app_messaging_frame_exit_code');;

// ---------------------------------------------------------------------------
// 3. CLI App File Transfer Start Continuation Policy
//    Chip Spec §2.1 Cold Slot = readonly CliAppFileStartContinuationRow[]
// ---------------------------------------------------------------------------

export type CliAppFileStartFrameKind =
  | 'app-error'
  | 'app-send-result'
  | 'unexpected';

export type CliAppFileStartContinuationAction =
  | 'passthrough-start-frame'
  | 'emit-unexpected-start-error'
  | 'emit-invalid-offset-error'
  | 'continue-chunk-upload';

export interface CliAppFileStartContinuationRow {
  readonly startFrameKind: CliAppFileStartFrameKind;
  readonly isReceivingStatus: boolean | undefined;
  readonly isOffsetWithinBounds: boolean | undefined;
  readonly action: CliAppFileStartContinuationAction;
  readonly errorCode: AppErrorCode | null;
}

// @table:decisions module=cli_app_messaging_chips object=CliAppFileStartContinuationPolicy
export const CLI_APP_FILE_START_CONTINUATION_TABLE: readonly CliAppFileStartContinuationRow[] =
  Object.freeze([
    { startFrameKind: 'app-error', isReceivingStatus: undefined, isOffsetWithinBounds: undefined, action: 'passthrough-start-frame', errorCode: null },
    { startFrameKind: 'unexpected', isReceivingStatus: undefined, isOffsetWithinBounds: undefined, action: 'emit-unexpected-start-error', errorCode: 'invalid_frame' },
    { startFrameKind: 'app-send-result', isReceivingStatus: false, isOffsetWithinBounds: undefined, action: 'passthrough-start-frame', errorCode: null },
    { startFrameKind: 'app-send-result', isReceivingStatus: true, isOffsetWithinBounds: false, action: 'emit-invalid-offset-error', errorCode: 'invalid_chunk' },
    { startFrameKind: 'app-send-result', isReceivingStatus: true, isOffsetWithinBounds: true, action: 'continue-chunk-upload', errorCode: null },
  ]);

export interface CliAppFileStartContinuationHotInput {
  readonly startFrameType: string;
  readonly startStatus?: string;
  readonly persistedOffset?: number;
  readonly totalBytes: number;
}

export interface CliAppFileStartContinuationOutput {
  readonly action: CliAppFileStartContinuationAction;
  readonly errorCode: AppErrorCode | null;
  readonly initialOffset: number;
}

export const CLI_APP_FILE_START_CONTINUATION_CHIPS = networkWasmChip<readonly CliAppFileStartContinuationRow[], CliAppFileStartContinuationHotInput, CliAppFileStartContinuationOutput>('cli_app_messaging_file_start_continuation');;

// ---------------------------------------------------------------------------
// 4. CLI App File Transfer Chunk Step Policy
//    Chip Spec §2.1 Cold Slot = readonly CliAppFileChunkStepRow[]
// ---------------------------------------------------------------------------

export type CliAppFileChunkStepPhase = 'pre-send' | 'post-send';
export type CliAppFileChunkResponseKind = 'app-error' | 'app-send-result' | 'other';

export type CliAppFileChunkStepAction =
  | 'emit-unaligned-offset-error'
  | 'emit-source-changed-read-error'
  | 'dispatch-chunk-request'
  | 'passthrough-chunk-frame'
  | 'emit-missing-durable-offset-error'
  | 'emit-unexpected-offset-advance-error'
  | 'advance-chunk-offset';

export interface CliAppFileChunkStepRow {
  readonly phase: CliAppFileChunkStepPhase;
  readonly isChunkBoundaryAligned: boolean | undefined;
  readonly bytesReadMatchesExpected: boolean | undefined;
  readonly responseFrameKind: CliAppFileChunkResponseKind | undefined;
  readonly isResultUnknownStatus: boolean | undefined;
  readonly hasNumericPersistedOffset: boolean | undefined;
  readonly persistedOffsetMatchesExpected: boolean | undefined;
  readonly action: CliAppFileChunkStepAction;
  readonly errorCode: AppErrorCode | null;
}

// @table:decisions module=cli_app_messaging_chips object=CliAppFileChunkStepPolicy
export const CLI_APP_FILE_CHUNK_STEP_TABLE: readonly CliAppFileChunkStepRow[] =
  Object.freeze([
    { phase: 'pre-send', isChunkBoundaryAligned: false, bytesReadMatchesExpected: undefined, responseFrameKind: undefined, isResultUnknownStatus: undefined, hasNumericPersistedOffset: undefined, persistedOffsetMatchesExpected: undefined, action: 'emit-unaligned-offset-error', errorCode: 'invalid_chunk' },
    { phase: 'pre-send', isChunkBoundaryAligned: true, bytesReadMatchesExpected: false, responseFrameKind: undefined, isResultUnknownStatus: undefined, hasNumericPersistedOffset: undefined, persistedOffsetMatchesExpected: undefined, action: 'emit-source-changed-read-error', errorCode: 'source_changed' },
    { phase: 'pre-send', isChunkBoundaryAligned: true, bytesReadMatchesExpected: true, responseFrameKind: undefined, isResultUnknownStatus: undefined, hasNumericPersistedOffset: undefined, persistedOffsetMatchesExpected: undefined, action: 'dispatch-chunk-request', errorCode: null },
    { phase: 'post-send', isChunkBoundaryAligned: undefined, bytesReadMatchesExpected: undefined, responseFrameKind: 'app-error', isResultUnknownStatus: undefined, hasNumericPersistedOffset: undefined, persistedOffsetMatchesExpected: undefined, action: 'passthrough-chunk-frame', errorCode: null },
    { phase: 'post-send', isChunkBoundaryAligned: undefined, bytesReadMatchesExpected: undefined, responseFrameKind: 'app-send-result', isResultUnknownStatus: true, hasNumericPersistedOffset: undefined, persistedOffsetMatchesExpected: undefined, action: 'passthrough-chunk-frame', errorCode: null },
    { phase: 'post-send', isChunkBoundaryAligned: undefined, bytesReadMatchesExpected: undefined, responseFrameKind: 'other', isResultUnknownStatus: undefined, hasNumericPersistedOffset: undefined, persistedOffsetMatchesExpected: undefined, action: 'emit-missing-durable-offset-error', errorCode: 'result_unknown' },
    { phase: 'post-send', isChunkBoundaryAligned: undefined, bytesReadMatchesExpected: undefined, responseFrameKind: 'app-send-result', isResultUnknownStatus: false, hasNumericPersistedOffset: false, persistedOffsetMatchesExpected: undefined, action: 'emit-missing-durable-offset-error', errorCode: 'result_unknown' },
    { phase: 'post-send', isChunkBoundaryAligned: undefined, bytesReadMatchesExpected: undefined, responseFrameKind: 'app-send-result', isResultUnknownStatus: false, hasNumericPersistedOffset: true, persistedOffsetMatchesExpected: false, action: 'emit-unexpected-offset-advance-error', errorCode: 'invalid_chunk' },
    { phase: 'post-send', isChunkBoundaryAligned: undefined, bytesReadMatchesExpected: undefined, responseFrameKind: 'app-send-result', isResultUnknownStatus: false, hasNumericPersistedOffset: true, persistedOffsetMatchesExpected: true, action: 'advance-chunk-offset', errorCode: null },
  ]);

export interface CliAppFileChunkStepHotInput {
  readonly phase: CliAppFileChunkStepPhase;
  readonly offset: number;
  readonly chunkBytes: number;
  readonly totalBytes: number;
  readonly expectedLength: number;
  readonly bytesRead?: number;
  readonly responseFrameType?: string;
  readonly responseStatus?: string;
  readonly responsePersistedOffset?: number;
}

export interface CliAppFileChunkStepOutput {
  readonly action: CliAppFileChunkStepAction;
  readonly errorCode: AppErrorCode | null;
  readonly nextOffset: number;
}

export const CLI_APP_FILE_CHUNK_STEP_CHIPS = networkWasmChip<readonly CliAppFileChunkStepRow[], CliAppFileChunkStepHotInput, CliAppFileChunkStepOutput>('cli_app_messaging_file_chunk_step');;
