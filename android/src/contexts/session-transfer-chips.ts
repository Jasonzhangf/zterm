import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';

// ---------------------------------------------------------------------------
// 1. Image Paste Mux Session Lane Policy (absorbs ImagePasteMuxSession)
//    Chip Spec §2.1 Cold Slot = readonly ImagePasteMuxSessionRow[]
// ---------------------------------------------------------------------------

export type ImagePasteLaneAction =
  | 'reject-no-session'
  | 'reject-empty-image'
  | 'reject-missing-target-accessor'
  | 'send-target-upload'
  | 'send-channel-upload';

export interface ImagePasteMuxSessionRow {
  readonly hasTargetSession: boolean;
  readonly hasNonEmptyFile: boolean | undefined;
  readonly isNonTerminalLane: boolean | undefined;
  readonly hasReadTargetSocket: boolean | undefined;
  readonly action: ImagePasteLaneAction;
  readonly targetLane: boolean;
  readonly errorMessage: string | null;
}

// @table:decisions module=session_transfer_chips object=ImagePasteMuxSession
export const IMAGE_PASTE_MUX_SESSION_TABLE: readonly ImagePasteMuxSessionRow[] =
  Object.freeze([
    {
      hasTargetSession: false,
      hasNonEmptyFile: undefined,
      isNonTerminalLane: undefined,
      hasReadTargetSocket: undefined,
      action: 'reject-no-session',
      targetLane: false,
      errorMessage: 'No target session for image paste',
    },
    {
      hasTargetSession: true,
      hasNonEmptyFile: false,
      isNonTerminalLane: undefined,
      hasReadTargetSocket: undefined,
      action: 'reject-empty-image',
      targetLane: false,
      errorMessage: 'Image must contain at least 1 byte',
    },
    {
      hasTargetSession: true,
      hasNonEmptyFile: true,
      isNonTerminalLane: true,
      hasReadTargetSocket: false,
      action: 'reject-missing-target-accessor',
      targetLane: true,
      errorMessage: 'Image paste target connection accessor is unavailable',
    },
    {
      hasTargetSession: true,
      hasNonEmptyFile: true,
      isNonTerminalLane: true,
      hasReadTargetSocket: true,
      action: 'send-target-upload',
      targetLane: true,
      errorMessage: null,
    },
    {
      hasTargetSession: true,
      hasNonEmptyFile: true,
      isNonTerminalLane: false,
      hasReadTargetSocket: undefined,
      action: 'send-channel-upload',
      targetLane: false,
      errorMessage: null,
    },
  ]);

export interface ImagePasteLaneHotInput {
  readonly rawSessionId: string;
  readonly fileByteSize: number;
  readonly sessionName?: string | null;
  readonly pasteTargetKind?: string | null;
  readonly clipboardOnly?: boolean;
  readonly hasReadTargetSocket: boolean;
}

interface ClassifiedImagePasteLaneFacts {
  readonly targetSessionId: string;
  readonly hasTargetSession: boolean;
  readonly hasNonEmptyFile: boolean;
  readonly isNonTerminalLane: boolean;
  readonly hasReadTargetSocket: boolean;
}

export interface ImagePasteLaneOutput {
  readonly action: ImagePasteLaneAction;
  readonly targetSessionId: string;
  readonly targetLane: boolean;
  readonly errorMessage: string | null;
}

export const SESSION_IMAGE_PASTE_LANE_CHIPS: CompositeChip<
  readonly ImagePasteMuxSessionRow[],
  ImagePasteLaneHotInput,
  ImagePasteLaneOutput
> = bindTypedChips(
  'session_transfer.image_paste_lane.chips',
  'image_paste_lane_request_facts',
  'image_paste_lane_plan',
  [
    chip<
      readonly ImagePasteMuxSessionRow[],
      ImagePasteLaneHotInput,
      ClassifiedImagePasteLaneFacts
    >(
      'classify_image_paste_lane_facts',
      'image_paste_lane_request_facts',
      'classified_image_paste_lane_facts',
      'Pure',
      (_table, input) => {
        const targetSessionId = input.rawSessionId.trim();
        return {
          targetSessionId,
          hasTargetSession: targetSessionId.length > 0,
          hasNonEmptyFile: input.fileByteSize > 0,
          isNonTerminalLane:
            input.sessionName === '__zterm_stream_control__'
            || input.pasteTargetKind === 'remote-window'
            || input.clipboardOnly === true,
          hasReadTargetSocket: input.hasReadTargetSocket,
        };
      },
    ),
    chip<
      readonly ImagePasteMuxSessionRow[],
      ClassifiedImagePasteLaneFacts,
      ImagePasteLaneOutput
    >(
      'decide_image_paste_lane_plan',
      'classified_image_paste_lane_facts',
      'image_paste_lane_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.hasTargetSession === facts.hasTargetSession
            && (
              candidate.hasNonEmptyFile === undefined
              || candidate.hasNonEmptyFile === facts.hasNonEmptyFile
            )
            && (
              candidate.isNonTerminalLane === undefined
              || candidate.isNonTerminalLane === facts.isNonTerminalLane
            )
            && (
              candidate.hasReadTargetSocket === undefined
              || candidate.hasReadTargetSocket === facts.hasReadTargetSocket
            ),
        );
        return {
          action: row.action,
          targetSessionId: facts.targetSessionId,
          targetLane: row.targetLane,
          errorMessage: row.errorMessage,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Target Image Paste Receipt Disposition
//    Chip Spec §2.1 Cold Slot = readonly TargetImagePasteReceiptRow[]
// ---------------------------------------------------------------------------

export type TargetImagePasteReceiptAction =
  | 'ignore-unarmed-target'
  | 'settle-paste-succeeded'
  | 'settle-paste-failed'
  | 'ignore-unrelated-frame';

export interface TargetImagePasteReceiptRow {
  readonly pasteSent: boolean;
  readonly isMatchingImagePasted: boolean | undefined;
  readonly isMatchingPasteError: boolean | undefined;
  readonly action: TargetImagePasteReceiptAction;
  readonly handled: boolean;
}

// @table:decisions module=session_transfer_chips object=TargetImagePasteReceiptDisposition
export const TARGET_IMAGE_PASTE_RECEIPT_TABLE: readonly TargetImagePasteReceiptRow[] =
  Object.freeze([
    {
      pasteSent: false,
      isMatchingImagePasted: undefined,
      isMatchingPasteError: undefined,
      action: 'ignore-unarmed-target',
      handled: false,
    },
    {
      pasteSent: true,
      isMatchingImagePasted: true,
      isMatchingPasteError: undefined,
      action: 'settle-paste-succeeded',
      handled: true,
    },
    {
      pasteSent: true,
      isMatchingImagePasted: false,
      isMatchingPasteError: true,
      action: 'settle-paste-failed',
      handled: true,
    },
    {
      pasteSent: true,
      isMatchingImagePasted: false,
      isMatchingPasteError: false,
      action: 'ignore-unrelated-frame',
      handled: false,
    },
  ]);

const PASTE_TARGET_ERROR_CODES = new Set([
  'paste_image_failed',
  'paste_image_no_pending',
  'herdr_file_transfer_unsupported',
]);

export interface TargetImagePasteReceiptHotInput {
  readonly pasteSent: boolean;
  readonly expectedRequestId: string;
  readonly frameType: string;
  readonly payloadRequestId?: string;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

interface ClassifiedTargetPasteReceiptFacts {
  readonly pasteSent: boolean;
  readonly isMatchingImagePasted: boolean;
  readonly isMatchingPasteError: boolean;
  readonly resolvedErrorMessage: string;
}

export interface TargetImagePasteReceiptOutput {
  readonly action: TargetImagePasteReceiptAction;
  readonly handled: boolean;
  readonly resolvedErrorMessage: string;
}

export const SESSION_TARGET_PASTE_RECEIPT_CHIPS: CompositeChip<
  readonly TargetImagePasteReceiptRow[],
  TargetImagePasteReceiptHotInput,
  TargetImagePasteReceiptOutput
> = bindTypedChips(
  'session_transfer.target_paste_receipt.chips',
  'target_paste_receipt_frame_facts',
  'target_paste_receipt_disposition',
  [
    chip<
      readonly TargetImagePasteReceiptRow[],
      TargetImagePasteReceiptHotInput,
      ClassifiedTargetPasteReceiptFacts
    >(
      'classify_target_paste_receipt_frame',
      'target_paste_receipt_frame_facts',
      'classified_target_paste_receipt_facts',
      'Pure',
      (_table, input) => {
        const isMatchingImagePasted =
          input.pasteSent
          && input.frameType === 'image-pasted'
          && input.payloadRequestId === input.expectedRequestId;
        const isMatchingPasteError =
          input.pasteSent
          && input.frameType === 'error'
          && PASTE_TARGET_ERROR_CODES.has(input.errorCode || '')
          && (!input.payloadRequestId || input.payloadRequestId === input.expectedRequestId);
        return {
          pasteSent: input.pasteSent,
          isMatchingImagePasted,
          isMatchingPasteError,
          resolvedErrorMessage: input.errorMessage || input.errorCode || 'paste_image_failed',
        };
      },
    ),
    chip<
      readonly TargetImagePasteReceiptRow[],
      ClassifiedTargetPasteReceiptFacts,
      TargetImagePasteReceiptOutput
    >(
      'decide_target_paste_receipt_disposition',
      'classified_target_paste_receipt_facts',
      'target_paste_receipt_disposition',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.pasteSent === facts.pasteSent
            && (
              candidate.isMatchingImagePasted === undefined
              || candidate.isMatchingImagePasted === facts.isMatchingImagePasted
            )
            && (
              candidate.isMatchingPasteError === undefined
              || candidate.isMatchingPasteError === facts.isMatchingPasteError
            ),
        );
        return {
          action: row.action,
          handled: row.handled,
          resolvedErrorMessage: facts.resolvedErrorMessage,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Paste Transport Recovery Policy
//    Chip Spec §2.1 Cold Slot = readonly PasteTransportRecoveryRow[]
// ---------------------------------------------------------------------------

export type PasteTransportRecoveryAction =
  | 'reject-missing-active-session'
  | 'request-channel-reopen-and-poll'
  | 'request-transport-reconnect-and-poll'
  | 'poll-without-trigger';

export interface PasteTransportRecoveryRow {
  readonly sessionExists: boolean;
  readonly canReopenOverOpenPhysicalSocket: boolean | undefined;
  readonly hasRequestReconnect: boolean | undefined;
  readonly action: PasteTransportRecoveryAction;
  readonly reasonMessage: string | null;
}

// @table:decisions module=session_transfer_chips object=PasteTransportRecoveryPolicy
export const PASTE_TRANSPORT_RECOVERY_TABLE: readonly PasteTransportRecoveryRow[] =
  Object.freeze([
    {
      sessionExists: false,
      canReopenOverOpenPhysicalSocket: undefined,
      hasRequestReconnect: undefined,
      action: 'reject-missing-active-session',
      reasonMessage: 'Active session no longer exists',
    },
    {
      sessionExists: true,
      canReopenOverOpenPhysicalSocket: true,
      hasRequestReconnect: undefined,
      action: 'request-channel-reopen-and-poll',
      reasonMessage: 'transfer terminal channel unavailable',
    },
    {
      sessionExists: true,
      canReopenOverOpenPhysicalSocket: false,
      hasRequestReconnect: true,
      action: 'request-transport-reconnect-and-poll',
      reasonMessage: 'transfer transport unavailable',
    },
    {
      sessionExists: true,
      canReopenOverOpenPhysicalSocket: false,
      hasRequestReconnect: false,
      action: 'poll-without-trigger',
      reasonMessage: null,
    },
  ]);

export interface PasteTransportRecoveryHotInput {
  readonly sessionExists: boolean;
  readonly physicalSocketOpen: boolean;
  readonly hasRequestReopen: boolean;
  readonly hasRequestReconnect: boolean;
}

interface ClassifiedPasteTransportRecoveryFacts {
  readonly sessionExists: boolean;
  readonly canReopenOverOpenPhysicalSocket: boolean;
  readonly hasRequestReconnect: boolean;
}

export interface PasteTransportRecoveryOutput {
  readonly action: PasteTransportRecoveryAction;
  readonly reasonMessage: string | null;
}

export const SESSION_PASTE_TRANSPORT_RECOVERY_CHIPS: CompositeChip<
  readonly PasteTransportRecoveryRow[],
  PasteTransportRecoveryHotInput,
  PasteTransportRecoveryOutput
> = bindTypedChips(
  'session_transfer.paste_transport_recovery.chips',
  'paste_transport_recovery_facts',
  'paste_transport_recovery_plan',
  [
    chip<
      readonly PasteTransportRecoveryRow[],
      PasteTransportRecoveryHotInput,
      ClassifiedPasteTransportRecoveryFacts
    >(
      'classify_paste_transport_recovery_facts',
      'paste_transport_recovery_facts',
      'classified_paste_transport_recovery_facts',
      'Pure',
      (_table, input) => ({
        sessionExists: input.sessionExists,
        canReopenOverOpenPhysicalSocket:
          input.physicalSocketOpen && input.hasRequestReopen,
        hasRequestReconnect: input.hasRequestReconnect,
      }),
    ),
    chip<
      readonly PasteTransportRecoveryRow[],
      ClassifiedPasteTransportRecoveryFacts,
      PasteTransportRecoveryOutput
    >(
      'decide_paste_transport_recovery_plan',
      'classified_paste_transport_recovery_facts',
      'paste_transport_recovery_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.sessionExists === facts.sessionExists
            && (
              candidate.canReopenOverOpenPhysicalSocket === undefined
              || candidate.canReopenOverOpenPhysicalSocket
                === facts.canReopenOverOpenPhysicalSocket
            )
            && (
              candidate.hasRequestReconnect === undefined
              || candidate.hasRequestReconnect === facts.hasRequestReconnect
            ),
        );
        return {
          action: row.action,
          reasonMessage: row.reasonMessage,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Direct HTTP Transfer Eligibility Policy
//    Chip Spec §2.1 Cold Slot = readonly DirectHttpTransferEligibilityRow[]
// ---------------------------------------------------------------------------

export type DirectHttpTransferEligibilityMode =
  | 'fallback-ws-transport'
  | 'http-single-shot'
  | 'http-resumable-chunked';

export interface DirectHttpTransferEligibilityRow {
  readonly endpointReachableDirect: boolean;
  readonly exceedsSingleShotThreshold: boolean | undefined;
  readonly mode: DirectHttpTransferEligibilityMode;
  readonly allowed: boolean;
  readonly initialChunked: boolean;
}

// @table:decisions module=session_transfer_chips object=DirectHttpTransferEligibility
export const DIRECT_HTTP_TRANSFER_ELIGIBILITY_TABLE: readonly DirectHttpTransferEligibilityRow[] =
  Object.freeze([
    {
      endpointReachableDirect: false,
      exceedsSingleShotThreshold: undefined,
      mode: 'fallback-ws-transport',
      allowed: false,
      initialChunked: false,
    },
    {
      endpointReachableDirect: true,
      exceedsSingleShotThreshold: false,
      mode: 'http-single-shot',
      allowed: true,
      initialChunked: false,
    },
    {
      endpointReachableDirect: true,
      exceedsSingleShotThreshold: true,
      mode: 'http-resumable-chunked',
      allowed: true,
      initialChunked: true,
    },
  ]);

export interface DirectHttpTransferEligibilityHotInput {
  readonly hasSession: boolean;
  readonly bridgeHost?: string | null;
  readonly bridgePort?: number | null;
  readonly resolvedPath?: string | null;
  readonly hasFetchFn: boolean;
  readonly totalBytes: number;
  readonly chunkThresholdBytes: number;
}

interface ClassifiedDirectHttpEligibilityFacts {
  readonly endpointReachableDirect: boolean;
  readonly exceedsSingleShotThreshold: boolean;
  readonly formattedHostPort: string;
}

export interface DirectHttpTransferEligibilityOutput {
  readonly mode: DirectHttpTransferEligibilityMode;
  readonly allowed: boolean;
  readonly initialChunked: boolean;
  readonly formattedHostPort: string;
}

export const SESSION_HTTP_TRANSFER_ELIGIBILITY_CHIPS: CompositeChip<
  readonly DirectHttpTransferEligibilityRow[],
  DirectHttpTransferEligibilityHotInput,
  DirectHttpTransferEligibilityOutput
> = bindTypedChips(
  'session_transfer.http_eligibility.chips',
  'direct_http_transfer_endpoint_facts',
  'direct_http_transfer_eligibility_plan',
  [
    chip<
      readonly DirectHttpTransferEligibilityRow[],
      DirectHttpTransferEligibilityHotInput,
      ClassifiedDirectHttpEligibilityFacts
    >(
      'inspect_direct_http_transfer_endpoint',
      'direct_http_transfer_endpoint_facts',
      'classified_direct_http_eligibility_facts',
      'Pure',
      (_table, input) => {
        const rawHost = input.bridgeHost || '';
        const validPort =
          typeof input.bridgePort === 'number'
          && Number.isFinite(input.bridgePort)
          && input.bridgePort > 0;
        const endpointReachableDirect =
          input.hasSession
          && rawHost.length > 0
          && validPort
          && input.resolvedPath !== 'rtc-relay'
          && input.resolvedPath !== 'rtc-direct'
          && input.hasFetchFn;
        const bracketedHost =
          rawHost.includes(':') && !rawHost.startsWith('[')
            ? `[${rawHost}]`
            : rawHost;
        return {
          endpointReachableDirect,
          exceedsSingleShotThreshold: input.totalBytes > input.chunkThresholdBytes,
          formattedHostPort: endpointReachableDirect
            ? `${bracketedHost}:${input.bridgePort}`
            : '',
        };
      },
    ),
    chip<
      readonly DirectHttpTransferEligibilityRow[],
      ClassifiedDirectHttpEligibilityFacts,
      DirectHttpTransferEligibilityOutput
    >(
      'decide_direct_http_transfer_eligibility',
      'classified_direct_http_eligibility_facts',
      'direct_http_transfer_eligibility_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.endpointReachableDirect === facts.endpointReachableDirect
            && (
              candidate.exceedsSingleShotThreshold === undefined
              || candidate.exceedsSingleShotThreshold
                === facts.exceedsSingleShotThreshold
            ),
        );
        return {
          mode: row.mode,
          allowed: row.allowed,
          initialChunked: row.initialChunked,
          formattedHostPort: facts.formattedHostPort,
        };
      },
    ),
  ],
);

// ---------------------------------------------------------------------------
// 5. Direct HTTP Transfer Response Policy
//    Chip Spec §2.1 Cold Slot = readonly DirectHttpTransferResponseRow[]
// ---------------------------------------------------------------------------

export type DirectHttpTransferResponseAction =
  | 'verify-final-receipt'
  | 'advance-next-chunk'
  | 'fallback-ws-unsupported-daemon'
  | 'resync-offset-and-retry'
  | 'throw-http-transfer-error';

export interface DirectHttpTransferResponseRow {
  readonly responseOk: boolean;
  readonly isFinalChunk: boolean | undefined;
  readonly isUnsupportedEndpointStatus: boolean | undefined;
  readonly isRetryableOffsetConflict: boolean | undefined;
  readonly action: DirectHttpTransferResponseAction;
}

// @table:decisions module=session_transfer_chips object=DirectHttpTransferResponsePolicy
export const DIRECT_HTTP_TRANSFER_RESPONSE_TABLE: readonly DirectHttpTransferResponseRow[] =
  Object.freeze([
    {
      responseOk: true,
      isFinalChunk: true,
      isUnsupportedEndpointStatus: undefined,
      isRetryableOffsetConflict: undefined,
      action: 'verify-final-receipt',
    },
    {
      responseOk: true,
      isFinalChunk: false,
      isUnsupportedEndpointStatus: undefined,
      isRetryableOffsetConflict: undefined,
      action: 'advance-next-chunk',
    },
    {
      responseOk: false,
      isFinalChunk: undefined,
      isUnsupportedEndpointStatus: true,
      isRetryableOffsetConflict: undefined,
      action: 'fallback-ws-unsupported-daemon',
    },
    {
      responseOk: false,
      isFinalChunk: undefined,
      isUnsupportedEndpointStatus: false,
      isRetryableOffsetConflict: true,
      action: 'resync-offset-and-retry',
    },
    {
      responseOk: false,
      isFinalChunk: undefined,
      isUnsupportedEndpointStatus: false,
      isRetryableOffsetConflict: false,
      action: 'throw-http-transfer-error',
    },
  ]);

export interface DirectHttpTransferResponseHotInput {
  readonly responseOk: boolean;
  readonly statusCode: number;
  readonly isFinalChunk: boolean;
  readonly currentRetries: number;
  readonly maxRetries: number;
}

interface ClassifiedDirectHttpResponseFacts {
  readonly responseOk: boolean;
  readonly isFinalChunk: boolean;
  readonly isUnsupportedEndpointStatus: boolean;
  readonly isRetryableOffsetConflict: boolean;
}

export const SESSION_HTTP_TRANSFER_RESPONSE_CHIPS: CompositeChip<
  readonly DirectHttpTransferResponseRow[],
  DirectHttpTransferResponseHotInput,
  DirectHttpTransferResponseAction
> = bindTypedChips(
  'session_transfer.http_response.chips',
  'direct_http_response_status_facts',
  'direct_http_response_action',
  [
    chip<
      readonly DirectHttpTransferResponseRow[],
      DirectHttpTransferResponseHotInput,
      ClassifiedDirectHttpResponseFacts
    >(
      'classify_direct_http_response_status',
      'direct_http_response_status_facts',
      'classified_direct_http_response_facts',
      'Pure',
      (_table, input) => ({
        responseOk: input.responseOk,
        isFinalChunk: input.isFinalChunk,
        isUnsupportedEndpointStatus:
          input.statusCode === 404
          || input.statusCode === 405
          || input.statusCode === 501,
        isRetryableOffsetConflict:
          input.statusCode === 409 && input.currentRetries < input.maxRetries,
      }),
    ),
    chip<
      readonly DirectHttpTransferResponseRow[],
      ClassifiedDirectHttpResponseFacts,
      DirectHttpTransferResponseAction
    >(
      'decide_direct_http_response_action',
      'classified_direct_http_response_facts',
      'direct_http_response_action',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.responseOk === facts.responseOk
            && (
              candidate.isFinalChunk === undefined
              || candidate.isFinalChunk === facts.isFinalChunk
            )
            && (
              candidate.isUnsupportedEndpointStatus === undefined
              || candidate.isUnsupportedEndpointStatus
                === facts.isUnsupportedEndpointStatus
            )
            && (
              candidate.isRetryableOffsetConflict === undefined
              || candidate.isRetryableOffsetConflict
                === facts.isRetryableOffsetConflict
            ),
        ).action,
    ),
  ],
);
