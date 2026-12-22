// @policy-table
import { evalNetworkWasm } from '@zterm/shared';

interface WasmSessionChip<TTable, THotInput, TOutput> {
  run(table: TTable, input: THotInput): TOutput;
}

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

export interface ImagePasteLaneOutput {
  readonly action: ImagePasteLaneAction;
  readonly targetSessionId: string;
  readonly targetLane: boolean;
  readonly errorMessage: string | null;
}

export const SESSION_IMAGE_PASTE_LANE_CHIPS: WasmSessionChip<readonly ImagePasteMuxSessionRow[], ImagePasteLaneHotInput, ImagePasteLaneOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly ImagePasteMuxSessionRow[]; input: ImagePasteLaneHotInput }, ImagePasteLaneOutput>('android_session_session_image_paste_lane', { table, input });
  },
};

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

export interface TargetImagePasteReceiptHotInput {
  readonly pasteSent: boolean;
  readonly expectedRequestId: string;
  readonly frameType: string;
  readonly payloadRequestId?: string;
  readonly errorCode?: string;
  readonly errorMessage?: string;
}

export interface TargetImagePasteReceiptOutput {
  readonly action: TargetImagePasteReceiptAction;
  readonly handled: boolean;
  readonly resolvedErrorMessage: string;
}

export const SESSION_TARGET_PASTE_RECEIPT_CHIPS: WasmSessionChip<readonly TargetImagePasteReceiptRow[], TargetImagePasteReceiptHotInput, TargetImagePasteReceiptOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly TargetImagePasteReceiptRow[]; input: TargetImagePasteReceiptHotInput }, TargetImagePasteReceiptOutput>('android_session_session_target_paste_receipt', { table, input });
  },
};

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

export interface PasteTransportRecoveryOutput {
  readonly action: PasteTransportRecoveryAction;
  readonly reasonMessage: string | null;
}

export const SESSION_PASTE_TRANSPORT_RECOVERY_CHIPS: WasmSessionChip<readonly PasteTransportRecoveryRow[], PasteTransportRecoveryHotInput, PasteTransportRecoveryOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly PasteTransportRecoveryRow[]; input: PasteTransportRecoveryHotInput }, PasteTransportRecoveryOutput>('android_session_session_paste_transport_recovery', { table, input });
  },
};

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

export interface DirectHttpTransferEligibilityOutput {
  readonly mode: DirectHttpTransferEligibilityMode;
  readonly allowed: boolean;
  readonly initialChunked: boolean;
  readonly formattedHostPort: string;
}

export const SESSION_HTTP_TRANSFER_ELIGIBILITY_CHIPS: WasmSessionChip<readonly DirectHttpTransferEligibilityRow[], DirectHttpTransferEligibilityHotInput, DirectHttpTransferEligibilityOutput> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly DirectHttpTransferEligibilityRow[]; input: DirectHttpTransferEligibilityHotInput }, DirectHttpTransferEligibilityOutput>('android_session_session_http_transfer_eligibility', { table, input });
  },
};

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


export const SESSION_HTTP_TRANSFER_RESPONSE_CHIPS: WasmSessionChip<readonly DirectHttpTransferResponseRow[], DirectHttpTransferResponseHotInput, DirectHttpTransferResponseAction> = {
  run(table, input) {
    return evalNetworkWasm<{ table: readonly DirectHttpTransferResponseRow[]; input: DirectHttpTransferResponseHotInput }, DirectHttpTransferResponseAction>('android_session_session_http_transfer_response', { table, input });
  },
};
