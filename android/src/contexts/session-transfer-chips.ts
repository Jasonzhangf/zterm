import { IMAGE_PASTE_MUX_SESSION_TABLE, TARGET_IMAGE_PASTE_RECEIPT_TABLE, PASTE_TRANSPORT_RECOVERY_TABLE, DIRECT_HTTP_TRANSFER_ELIGIBILITY_TABLE, DIRECT_HTTP_TRANSFER_RESPONSE_TABLE } from './session-transfer-chips.tables.generated';
// @policy-table
import { networkWasmChip } from '@zterm/shared';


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

export const SESSION_IMAGE_PASTE_LANE_CHIPS = networkWasmChip<readonly ImagePasteMuxSessionRow[], ImagePasteLaneHotInput, ImagePasteLaneOutput>('android_session_session_image_paste_lane');;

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

export const SESSION_TARGET_PASTE_RECEIPT_CHIPS = networkWasmChip<readonly TargetImagePasteReceiptRow[], TargetImagePasteReceiptHotInput, TargetImagePasteReceiptOutput>('android_session_session_target_paste_receipt');;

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

export const SESSION_PASTE_TRANSPORT_RECOVERY_CHIPS = networkWasmChip<readonly PasteTransportRecoveryRow[], PasteTransportRecoveryHotInput, PasteTransportRecoveryOutput>('android_session_session_paste_transport_recovery');;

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

export const SESSION_HTTP_TRANSFER_ELIGIBILITY_CHIPS = networkWasmChip<readonly DirectHttpTransferEligibilityRow[], DirectHttpTransferEligibilityHotInput, DirectHttpTransferEligibilityOutput>('android_session_session_http_transfer_eligibility');;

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


export interface DirectHttpTransferResponseHotInput {
  readonly responseOk: boolean;
  readonly statusCode: number;
  readonly isFinalChunk: boolean;
  readonly currentRetries: number;
  readonly maxRetries: number;
}


export const SESSION_HTTP_TRANSFER_RESPONSE_CHIPS = networkWasmChip<readonly DirectHttpTransferResponseRow[], DirectHttpTransferResponseHotInput, DirectHttpTransferResponseAction>('android_session_session_http_transfer_response');;

export { IMAGE_PASTE_MUX_SESSION_TABLE, TARGET_IMAGE_PASTE_RECEIPT_TABLE, PASTE_TRANSPORT_RECOVERY_TABLE, DIRECT_HTTP_TRANSFER_ELIGIBILITY_TABLE, DIRECT_HTTP_TRANSFER_RESPONSE_TABLE };
