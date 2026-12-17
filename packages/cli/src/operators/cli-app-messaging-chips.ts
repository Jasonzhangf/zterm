import type { AppErrorCode } from '../../../shared/src/connection/app-protocol.js';
import {
  bindTypedChips,
  chip,
  type CompositeChip,
} from '../../../shared/src/fsm/chips.js';
import { decideRow } from '../../../shared/src/fsm/table-engine.js';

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
    {
      isKnownCliCode: true,
      normalizedCode: 'cancelled',
      appErrorCode: 'cancelled',
    },
    {
      isKnownCliCode: true,
      normalizedCode: 'invalid_request',
      appErrorCode: 'invalid_frame',
    },
    {
      isKnownCliCode: true,
      normalizedCode: 'file_not_found',
      appErrorCode: 'invalid_frame',
    },
    {
      isKnownCliCode: true,
      normalizedCode: 'file_not_regular',
      appErrorCode: 'invalid_frame',
    },
    {
      isKnownCliCode: true,
      normalizedCode: 'file_too_large',
      appErrorCode: 'invalid_frame',
    },
    {
      isKnownCliCode: true,
      normalizedCode: 'missing_identity',
      appErrorCode: 'missing_identity',
    },
    {
      isKnownCliCode: true,
      normalizedCode: 'auth_missing',
      appErrorCode: 'unauthorized',
    },
    {
      isKnownCliCode: true,
      normalizedCode: 'missing_auth_token',
      appErrorCode: 'unauthorized',
    },
    {
      isKnownCliCode: true,
      normalizedCode: 'unauthorized',
      appErrorCode: 'unauthorized',
    },
    {
      isKnownCliCode: true,
      normalizedCode: 'peer_ambiguous',
      appErrorCode: 'ambiguous_message_id',
    },
    {
      isKnownCliCode: true,
      normalizedCode: 'peer_not_found',
      appErrorCode: 'not_found',
    },
    {
      isKnownCliCode: true,
      normalizedCode: 'no_direct_endpoint',
      appErrorCode: 'unreachable',
    },
    {
      isKnownCliCode: true,
      normalizedCode: 'unreachable',
      appErrorCode: 'unreachable',
    },
    {
      isKnownCliCode: true,
      normalizedCode: 'source_changed',
      appErrorCode: 'source_changed',
    },
    {
      isKnownCliCode: true,
      normalizedCode: 'result_unknown',
      appErrorCode: 'result_unknown',
    },
    {
      isKnownCliCode: false,
      normalizedCode: 'other',
      appErrorCode: 'internal_error',
    },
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

interface ClassifiedAppCliErrorCodeFacts {
  readonly isKnownCliCode: boolean;
  readonly normalizedCode: NormalizedAppCliErrorKey;
}

export const CLI_APP_ERROR_CODE_CHIPS: CompositeChip<
  readonly CliAppCliErrorCodeRow[],
  CliAppCliErrorCodeHotInput,
  AppErrorCode
> = bindTypedChips(
  'cli_app_messaging.cli_error_code.chips',
  'app_cli_error_code_facts',
  'mapped_app_error_code',
  [
    chip<
      readonly CliAppCliErrorCodeRow[],
      CliAppCliErrorCodeHotInput,
      ClassifiedAppCliErrorCodeFacts
    >(
      'classify_app_cli_error_code_facts',
      'app_cli_error_code_facts',
      'classified_app_cli_error_code_facts',
      'Pure',
      (_table, input) => {
        const isKnown = KNOWN_APP_CLI_ERROR_CODES.has(
          input.rawCliCode as KnownAppCliErrorCode,
        );
        return {
          isKnownCliCode: isKnown,
          normalizedCode: isKnown
            ? (input.rawCliCode as KnownAppCliErrorCode)
            : 'other',
        };
      },
    ),
    chip<
      readonly CliAppCliErrorCodeRow[],
      ClassifiedAppCliErrorCodeFacts,
      AppErrorCode
    >(
      'decide_mapped_app_error_code',
      'classified_app_cli_error_code_facts',
      'mapped_app_error_code',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.isKnownCliCode === facts.isKnownCliCode
            && candidate.normalizedCode === facts.normalizedCode,
        ).appErrorCode,
    ),
  ],
);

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
    {
      frameCategory: 'app-error',
      isResultUnknownError: true,
      sendStatusBucket: 'none',
      exitCode: 3,
    },
    {
      frameCategory: 'app-error',
      isResultUnknownError: false,
      sendStatusBucket: 'none',
      exitCode: 1,
    },
    {
      frameCategory: 'app-send-result',
      isResultUnknownError: false,
      sendStatusBucket: 'unknown',
      exitCode: 3,
    },
    {
      frameCategory: 'app-send-result',
      isResultUnknownError: false,
      sendStatusBucket: 'accepted',
      exitCode: 0,
    },
    {
      frameCategory: 'app-send-result',
      isResultUnknownError: false,
      sendStatusBucket: 'rejected',
      exitCode: 1,
    },
    {
      frameCategory: 'other',
      isResultUnknownError: false,
      sendStatusBucket: 'none',
      exitCode: 0,
    },
  ]);

export interface CliAppFrameExitCodeHotInput {
  readonly frameType: string;
  readonly errorCode?: string;
  readonly sendStatus?: string;
}

interface ClassifiedAppFrameExitCodeFacts {
  readonly frameCategory: CliAppFrameCategory;
  readonly isResultUnknownError: boolean;
  readonly sendStatusBucket: CliAppSendStatusBucket;
}

export const CLI_APP_FRAME_EXIT_CODE_CHIPS: CompositeChip<
  readonly CliAppFrameExitCodeRow[],
  CliAppFrameExitCodeHotInput,
  number
> = bindTypedChips(
  'cli_app_messaging.frame_exit_code.chips',
  'app_frame_exit_code_facts',
  'app_frame_exit_code',
  [
    chip<
      readonly CliAppFrameExitCodeRow[],
      CliAppFrameExitCodeHotInput,
      ClassifiedAppFrameExitCodeFacts
    >(
      'classify_app_frame_exit_code_facts',
      'app_frame_exit_code_facts',
      'classified_app_frame_exit_code_facts',
      'Pure',
      (_table, input) => {
        if (input.frameType === 'app-error') {
          return {
            frameCategory: 'app-error',
            isResultUnknownError: input.errorCode === 'result_unknown',
            sendStatusBucket: 'none',
          };
        }
        if (input.frameType === 'app-send-result') {
          let sendStatusBucket: CliAppSendStatusBucket = 'rejected';
          if (input.sendStatus === 'resultUnknown') {
            sendStatusBucket = 'unknown';
          } else if (
            input.sendStatus === 'received'
            || input.sendStatus === 'delivered'
            || input.sendStatus === 'consumed'
            || input.sendStatus === 'receiving'
          ) {
            sendStatusBucket = 'accepted';
          }
          return {
            frameCategory: 'app-send-result',
            isResultUnknownError: false,
            sendStatusBucket,
          };
        }
        return {
          frameCategory: 'other',
          isResultUnknownError: false,
          sendStatusBucket: 'none',
        };
      },
    ),
    chip<
      readonly CliAppFrameExitCodeRow[],
      ClassifiedAppFrameExitCodeFacts,
      number
    >(
      'decide_app_frame_exit_code',
      'classified_app_frame_exit_code_facts',
      'app_frame_exit_code',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.frameCategory === facts.frameCategory
            && candidate.isResultUnknownError === facts.isResultUnknownError
            && candidate.sendStatusBucket === facts.sendStatusBucket,
        ).exitCode,
    ),
  ],
);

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
    {
      startFrameKind: 'app-error',
      isReceivingStatus: undefined,
      isOffsetWithinBounds: undefined,
      action: 'passthrough-start-frame',
      errorCode: null,
    },
    {
      startFrameKind: 'unexpected',
      isReceivingStatus: undefined,
      isOffsetWithinBounds: undefined,
      action: 'emit-unexpected-start-error',
      errorCode: 'invalid_frame',
    },
    {
      startFrameKind: 'app-send-result',
      isReceivingStatus: false,
      isOffsetWithinBounds: undefined,
      action: 'passthrough-start-frame',
      errorCode: null,
    },
    {
      startFrameKind: 'app-send-result',
      isReceivingStatus: true,
      isOffsetWithinBounds: false,
      action: 'emit-invalid-offset-error',
      errorCode: 'invalid_chunk',
    },
    {
      startFrameKind: 'app-send-result',
      isReceivingStatus: true,
      isOffsetWithinBounds: true,
      action: 'continue-chunk-upload',
      errorCode: null,
    },
  ]);

export interface CliAppFileStartContinuationHotInput {
  readonly startFrameType: string;
  readonly startStatus?: string;
  readonly persistedOffset?: number;
  readonly totalBytes: number;
}

interface ClassifiedAppFileStartContinuationFacts {
  readonly startFrameKind: CliAppFileStartFrameKind;
  readonly isReceivingStatus: boolean;
  readonly resolvedOffset: number;
  readonly isOffsetWithinBounds: boolean;
}

export interface CliAppFileStartContinuationOutput {
  readonly action: CliAppFileStartContinuationAction;
  readonly errorCode: AppErrorCode | null;
  readonly initialOffset: number;
}

export const CLI_APP_FILE_START_CONTINUATION_CHIPS: CompositeChip<
  readonly CliAppFileStartContinuationRow[],
  CliAppFileStartContinuationHotInput,
  CliAppFileStartContinuationOutput
> = bindTypedChips(
  'cli_app_messaging.file_start_continuation.chips',
  'app_file_start_continuation_facts',
  'app_file_start_continuation_plan',
  [
    chip<
      readonly CliAppFileStartContinuationRow[],
      CliAppFileStartContinuationHotInput,
      ClassifiedAppFileStartContinuationFacts
    >(
      'classify_app_file_start_continuation_facts',
      'app_file_start_continuation_facts',
      'classified_app_file_start_continuation_facts',
      'Pure',
      (_table, input) => {
        const startFrameKind: CliAppFileStartFrameKind =
          input.startFrameType === 'app-error'
            ? 'app-error'
            : input.startFrameType === 'app-send-result'
              ? 'app-send-result'
              : 'unexpected';
        const resolvedOffset = input.persistedOffset ?? 0;
        const isOffsetWithinBounds =
          Number.isInteger(resolvedOffset)
          && resolvedOffset >= 0
          && resolvedOffset <= input.totalBytes;
        return {
          startFrameKind,
          isReceivingStatus: input.startStatus === 'receiving',
          resolvedOffset,
          isOffsetWithinBounds,
        };
      },
    ),
    chip<
      readonly CliAppFileStartContinuationRow[],
      ClassifiedAppFileStartContinuationFacts,
      CliAppFileStartContinuationOutput
    >(
      'decide_app_file_start_continuation',
      'classified_app_file_start_continuation_facts',
      'app_file_start_continuation_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.startFrameKind === facts.startFrameKind
            && (
              candidate.isReceivingStatus === undefined
              || candidate.isReceivingStatus === facts.isReceivingStatus
            )
            && (
              candidate.isOffsetWithinBounds === undefined
              || candidate.isOffsetWithinBounds === facts.isOffsetWithinBounds
            ),
        );
        return {
          action: row.action,
          errorCode: row.errorCode,
          initialOffset: facts.resolvedOffset,
        };
      },
    ),
  ],
);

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
    {
      phase: 'pre-send',
      isChunkBoundaryAligned: false,
      bytesReadMatchesExpected: undefined,
      responseFrameKind: undefined,
      isResultUnknownStatus: undefined,
      hasNumericPersistedOffset: undefined,
      persistedOffsetMatchesExpected: undefined,
      action: 'emit-unaligned-offset-error',
      errorCode: 'invalid_chunk',
    },
    {
      phase: 'pre-send',
      isChunkBoundaryAligned: true,
      bytesReadMatchesExpected: false,
      responseFrameKind: undefined,
      isResultUnknownStatus: undefined,
      hasNumericPersistedOffset: undefined,
      persistedOffsetMatchesExpected: undefined,
      action: 'emit-source-changed-read-error',
      errorCode: 'source_changed',
    },
    {
      phase: 'pre-send',
      isChunkBoundaryAligned: true,
      bytesReadMatchesExpected: true,
      responseFrameKind: undefined,
      isResultUnknownStatus: undefined,
      hasNumericPersistedOffset: undefined,
      persistedOffsetMatchesExpected: undefined,
      action: 'dispatch-chunk-request',
      errorCode: null,
    },
    {
      phase: 'post-send',
      isChunkBoundaryAligned: undefined,
      bytesReadMatchesExpected: undefined,
      responseFrameKind: 'app-error',
      isResultUnknownStatus: undefined,
      hasNumericPersistedOffset: undefined,
      persistedOffsetMatchesExpected: undefined,
      action: 'passthrough-chunk-frame',
      errorCode: null,
    },
    {
      phase: 'post-send',
      isChunkBoundaryAligned: undefined,
      bytesReadMatchesExpected: undefined,
      responseFrameKind: 'app-send-result',
      isResultUnknownStatus: true,
      hasNumericPersistedOffset: undefined,
      persistedOffsetMatchesExpected: undefined,
      action: 'passthrough-chunk-frame',
      errorCode: null,
    },
    {
      phase: 'post-send',
      isChunkBoundaryAligned: undefined,
      bytesReadMatchesExpected: undefined,
      responseFrameKind: 'other',
      isResultUnknownStatus: undefined,
      hasNumericPersistedOffset: undefined,
      persistedOffsetMatchesExpected: undefined,
      action: 'emit-missing-durable-offset-error',
      errorCode: 'result_unknown',
    },
    {
      phase: 'post-send',
      isChunkBoundaryAligned: undefined,
      bytesReadMatchesExpected: undefined,
      responseFrameKind: 'app-send-result',
      isResultUnknownStatus: false,
      hasNumericPersistedOffset: false,
      persistedOffsetMatchesExpected: undefined,
      action: 'emit-missing-durable-offset-error',
      errorCode: 'result_unknown',
    },
    {
      phase: 'post-send',
      isChunkBoundaryAligned: undefined,
      bytesReadMatchesExpected: undefined,
      responseFrameKind: 'app-send-result',
      isResultUnknownStatus: false,
      hasNumericPersistedOffset: true,
      persistedOffsetMatchesExpected: false,
      action: 'emit-unexpected-offset-advance-error',
      errorCode: 'invalid_chunk',
    },
    {
      phase: 'post-send',
      isChunkBoundaryAligned: undefined,
      bytesReadMatchesExpected: undefined,
      responseFrameKind: 'app-send-result',
      isResultUnknownStatus: false,
      hasNumericPersistedOffset: true,
      persistedOffsetMatchesExpected: true,
      action: 'advance-chunk-offset',
      errorCode: null,
    },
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

interface ClassifiedAppFileChunkStepFacts {
  readonly phase: CliAppFileChunkStepPhase;
  readonly isChunkBoundaryAligned: boolean;
  readonly bytesReadMatchesExpected: boolean;
  readonly responseFrameKind: CliAppFileChunkResponseKind;
  readonly isResultUnknownStatus: boolean;
  readonly hasNumericPersistedOffset: boolean;
  readonly persistedOffsetMatchesExpected: boolean;
  readonly nextOffset: number;
}

export interface CliAppFileChunkStepOutput {
  readonly action: CliAppFileChunkStepAction;
  readonly errorCode: AppErrorCode | null;
  readonly nextOffset: number;
}

export const CLI_APP_FILE_CHUNK_STEP_CHIPS: CompositeChip<
  readonly CliAppFileChunkStepRow[],
  CliAppFileChunkStepHotInput,
  CliAppFileChunkStepOutput
> = bindTypedChips(
  'cli_app_messaging.file_chunk_step.chips',
  'app_file_chunk_step_facts',
  'app_file_chunk_step_plan',
  [
    chip<
      readonly CliAppFileChunkStepRow[],
      CliAppFileChunkStepHotInput,
      ClassifiedAppFileChunkStepFacts
    >(
      'classify_app_file_chunk_step_facts',
      'app_file_chunk_step_facts',
      'classified_app_file_chunk_step_facts',
      'Pure',
      (_table, input) => {
        const isChunkBoundaryAligned =
          input.offset % input.chunkBytes === 0
          || input.offset === input.totalBytes;
        const bytesReadMatchesExpected =
          input.bytesRead === undefined
          || input.bytesRead === input.expectedLength;
        const responseFrameKind: CliAppFileChunkResponseKind =
          input.responseFrameType === 'app-error'
            ? 'app-error'
            : input.responseFrameType === 'app-send-result'
              ? 'app-send-result'
              : 'other';
        const hasNumericPersistedOffset =
          typeof input.responsePersistedOffset === 'number';
        const expectedNextOffset = input.offset + input.expectedLength;
        return {
          phase: input.phase,
          isChunkBoundaryAligned,
          bytesReadMatchesExpected,
          responseFrameKind,
          isResultUnknownStatus: input.responseStatus === 'resultUnknown',
          hasNumericPersistedOffset,
          persistedOffsetMatchesExpected:
            hasNumericPersistedOffset
            && input.responsePersistedOffset === expectedNextOffset,
          nextOffset: hasNumericPersistedOffset
            ? input.responsePersistedOffset!
            : expectedNextOffset,
        };
      },
    ),
    chip<
      readonly CliAppFileChunkStepRow[],
      ClassifiedAppFileChunkStepFacts,
      CliAppFileChunkStepOutput
    >(
      'decide_app_file_chunk_step_action',
      'classified_app_file_chunk_step_facts',
      'app_file_chunk_step_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.phase === facts.phase
            && (
              candidate.isChunkBoundaryAligned === undefined
              || candidate.isChunkBoundaryAligned === facts.isChunkBoundaryAligned
            )
            && (
              candidate.bytesReadMatchesExpected === undefined
              || candidate.bytesReadMatchesExpected
                === facts.bytesReadMatchesExpected
            )
            && (
              candidate.responseFrameKind === undefined
              || candidate.responseFrameKind === facts.responseFrameKind
            )
            && (
              candidate.isResultUnknownStatus === undefined
              || candidate.isResultUnknownStatus === facts.isResultUnknownStatus
            )
            && (
              candidate.hasNumericPersistedOffset === undefined
              || candidate.hasNumericPersistedOffset
                === facts.hasNumericPersistedOffset
            )
            && (
              candidate.persistedOffsetMatchesExpected === undefined
              || candidate.persistedOffsetMatchesExpected
                === facts.persistedOffsetMatchesExpected
            ),
        );
        return {
          action: row.action,
          errorCode: row.errorCode,
          nextOffset: facts.nextOffset,
        };
      },
    ),
  ],
);
