// @policy-table
import { decideWorkspaceOrdered } from '../workspace/workspace-policy-wasm';

export type HttpOriginFormatAction = 'invalid' | 'strip-slash' | 'bracket-ipv6' | 'plain-host';

export interface HttpOriginFormatRule {
  readonly hasHost?: boolean;
  readonly validPort?: boolean;
  readonly isHttpScheme?: boolean;
  readonly needsBrackets?: boolean;
  readonly action: HttpOriginFormatAction;
}

export const HTTP_ORIGIN_FORMAT_RULES: readonly HttpOriginFormatRule[] = Object.freeze([
  { hasHost: false, action: 'invalid' },
  { validPort: false, action: 'invalid' },
  { isHttpScheme: true, action: 'strip-slash' },
  { needsBrackets: true, action: 'bracket-ipv6' },
  { action: 'plain-host' },
]);

export function decideHttpOriginFormat(
  facts: {
    readonly hasHost: boolean;
    readonly validPort: boolean;
    readonly isHttpScheme: boolean;
    readonly needsBrackets: boolean;
  },
  rules: readonly HttpOriginFormatRule[] = HTTP_ORIGIN_FORMAT_RULES,
): HttpOriginFormatAction {
  return decideWorkspaceOrdered(rules, {
    hasHost: facts.hasHost,
    validPort: facts.validPort,
    isHttpScheme: facts.isHttpScheme,
    needsBrackets: facts.needsBrackets,
  }).action;
}

export type HttpUploadResponseAction =
  | 'retry-from-persisted'
  | 'throw-http'
  | 'throw-id-mismatch'
  | 'throw-finalize'
  | 'finalize'
  | 'advance-chunk';

export interface HttpUploadResponseRule {
  readonly responseOk?: boolean;
  readonly status?: number;
  readonly canRetry?: boolean;
  readonly uploadIdMatches?: boolean;
  readonly isFinal?: boolean;
  readonly finalizeValid?: boolean;
  readonly action: HttpUploadResponseAction;
}

export const HTTP_UPLOAD_RESPONSE_RULES: readonly HttpUploadResponseRule[] = Object.freeze([
  { responseOk: false, status: 409, canRetry: true, action: 'retry-from-persisted' },
  { responseOk: false, action: 'throw-http' },
  { responseOk: true, uploadIdMatches: false, action: 'throw-id-mismatch' },
  { responseOk: true, uploadIdMatches: true, isFinal: true, finalizeValid: false, action: 'throw-finalize' },
  { responseOk: true, uploadIdMatches: true, isFinal: true, finalizeValid: true, action: 'finalize' },
  { action: 'advance-chunk' },
]);

export function decideHttpUploadResponse(
  facts: {
    readonly responseOk: boolean;
    readonly status: number;
    readonly canRetry: boolean;
    readonly uploadIdMatches: boolean;
    readonly isFinal: boolean;
    readonly finalizeValid: boolean;
  },
  rules: readonly HttpUploadResponseRule[] = HTTP_UPLOAD_RESPONSE_RULES,
): HttpUploadResponseAction {
  return decideWorkspaceOrdered(rules, facts).action;
}

export type HttpTransferRetryAction = 'rethrow' | 'retry';

export interface HttpUploadErrorRule {
  readonly aborted?: boolean;
  readonly canRetry?: boolean;
  readonly action: HttpTransferRetryAction;
}

export const HTTP_UPLOAD_ERROR_RULES: readonly HttpUploadErrorRule[] = Object.freeze([
  { aborted: true, action: 'rethrow' },
  { canRetry: false, action: 'rethrow' },
  { action: 'retry' },
]);

export function decideHttpUploadError(
  facts: { readonly aborted: boolean; readonly canRetry: boolean },
  rules: readonly HttpUploadErrorRule[] = HTTP_UPLOAD_ERROR_RULES,
): HttpTransferRetryAction {
  return decideWorkspaceOrdered(rules, {
    aborted: facts.aborted,
    canRetry: facts.canRetry,
  }).action;
}

export type HttpDownloadResponseAction =
  | 'throw-http'
  | 'throw-range-ignored'
  | 'proceed-total-content-range'
  | 'proceed-total-content-length'
  | 'proceed';

export interface HttpDownloadResponseRule {
  readonly responseOk?: boolean;
  readonly offsetPositive?: boolean;
  readonly status?: number;
  readonly hasTotalBytes?: boolean;
  readonly hasContentLength?: boolean;
  readonly action: HttpDownloadResponseAction;
}

export const HTTP_DOWNLOAD_RESPONSE_RULES: readonly HttpDownloadResponseRule[] = Object.freeze([
  { responseOk: false, action: 'throw-http' },
  { responseOk: true, offsetPositive: true, status: 200, action: 'throw-range-ignored' },
  { responseOk: true, hasTotalBytes: false, status: 206, hasContentLength: true, action: 'proceed-total-content-range' },
  { responseOk: true, hasTotalBytes: false, hasContentLength: true, action: 'proceed-total-content-length' },
  { action: 'proceed' },
]);

export function decideHttpDownloadResponse(
  facts: {
    readonly responseOk: boolean;
    readonly offsetPositive: boolean;
    readonly status: number;
    readonly hasTotalBytes: boolean;
    readonly hasContentLength: boolean;
  },
  rules: readonly HttpDownloadResponseRule[] = HTTP_DOWNLOAD_RESPONSE_RULES,
): HttpDownloadResponseAction {
  return decideWorkspaceOrdered(rules, facts).action;
}

export interface HttpDownloadStreamErrorRule {
  readonly aborted?: boolean;
  readonly supportsRangeResume?: boolean;
  readonly canRetry?: boolean;
  readonly action: HttpTransferRetryAction;
}

export const HTTP_DOWNLOAD_STREAM_ERROR_RULES: readonly HttpDownloadStreamErrorRule[] = Object.freeze([
  { aborted: true, action: 'rethrow' },
  { supportsRangeResume: false, action: 'rethrow' },
  { canRetry: false, action: 'rethrow' },
  { action: 'retry' },
]);

export function decideHttpDownloadStreamError(
  facts: { readonly aborted: boolean; readonly supportsRangeResume: boolean; readonly canRetry: boolean },
  rules: readonly HttpDownloadStreamErrorRule[] = HTTP_DOWNLOAD_STREAM_ERROR_RULES,
): HttpTransferRetryAction {
  return decideWorkspaceOrdered(rules, {
    aborted: facts.aborted,
    supportsRangeResume: facts.supportsRangeResume,
    canRetry: facts.canRetry,
  }).action;
}

export type HttpDownloadCompletionAction = 'retry' | 'throw-mismatch' | 'complete';

export interface HttpDownloadCompletionRule {
  readonly streamFailed?: boolean;
  readonly hasTotalBytes?: boolean;
  readonly offsetLessThanTotal?: boolean;
  readonly offsetEqualsTotal?: boolean;
  readonly supportsRangeResume?: boolean;
  readonly canRetry?: boolean;
  readonly action: HttpDownloadCompletionAction;
}

export const HTTP_DOWNLOAD_COMPLETION_RULES: readonly HttpDownloadCompletionRule[] = Object.freeze([
  { streamFailed: true, action: 'retry' },
  { hasTotalBytes: true, offsetLessThanTotal: true, supportsRangeResume: true, canRetry: true, action: 'retry' },
  { hasTotalBytes: true, offsetEqualsTotal: false, action: 'throw-mismatch' },
  { action: 'complete' },
]);

export function decideHttpDownloadCompletion(
  facts: {
    readonly streamFailed: boolean;
    readonly hasTotalBytes: boolean;
    readonly offsetLessThanTotal: boolean;
    readonly offsetEqualsTotal: boolean;
    readonly supportsRangeResume: boolean;
    readonly canRetry: boolean;
  },
  rules: readonly HttpDownloadCompletionRule[] = HTTP_DOWNLOAD_COMPLETION_RULES,
): HttpDownloadCompletionAction {
  return decideWorkspaceOrdered(rules, facts).action;
}

export function computeHttpTransferRetryDelayMs(attempt: number): number {
  return Math.min(250 * attempt, 1500);
}
