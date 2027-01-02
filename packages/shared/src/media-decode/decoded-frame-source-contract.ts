// @policy-table
import { decideWorkspaceExact } from '../workspace/workspace-policy-wasm';
import type {
  DecodedSourceLeaseDisposition,
  DecodedSourceLeaseFacts,
  DecodedSourceLeasePolicyRow,
  DecoderBackendFacts,
  DecoderBackendKind,
  DecoderBackendPolicyRow,
} from './decoded-frame-source-types';

// @table:objects module=media_decode_contract
export const DECODED_SOURCE_CONTRACT_OBJECTS = Object.freeze([
  {
    object: 'DecodedSourceLeasePolicy',
    idField: 'disposition',
    authorityStore: 'decoded-frame-source-hub',
    derivedViews: 'DecodedCanvasConsumer',
    owner: 'media_decode_contract',
    stateful: false,
  },
  {
    object: 'DecoderBackendPolicy',
    idField: 'backend',
    authorityStore: 'media-decoder-pool',
    derivedViews: 'DecodedFrameSourceHub',
    owner: 'media_decode_contract',
    stateful: false,
  },
]);

// @table:decisions module=media_decode_contract object=DecodedSourceLeasePolicy
export const DECODED_SOURCE_LEASE_POLICY_TABLE: readonly DecodedSourceLeasePolicyRow[] = Object.freeze([
  { hasPanelLease: true, hasPreviewLease: true, hasFloatingLease: true, tabMounted: true, disposition: 'active' },
  { hasPanelLease: true, hasPreviewLease: true, hasFloatingLease: false, tabMounted: true, disposition: 'active' },
  { hasPanelLease: true, hasPreviewLease: false, hasFloatingLease: true, tabMounted: true, disposition: 'active' },
  { hasPanelLease: true, hasPreviewLease: false, hasFloatingLease: false, tabMounted: true, disposition: 'active' },
  { hasPanelLease: false, hasPreviewLease: true, hasFloatingLease: true, tabMounted: true, disposition: 'active' },
  { hasPanelLease: false, hasPreviewLease: true, hasFloatingLease: false, tabMounted: true, disposition: 'active' },
  { hasPanelLease: false, hasPreviewLease: false, hasFloatingLease: true, tabMounted: true, disposition: 'retain-floating' },
  { hasPanelLease: false, hasPreviewLease: false, hasFloatingLease: false, tabMounted: true, disposition: 'releasable' },
  { hasPanelLease: true, hasPreviewLease: true, hasFloatingLease: true, tabMounted: false, disposition: 'retain-floating' },
  { hasPanelLease: true, hasPreviewLease: true, hasFloatingLease: false, tabMounted: false, disposition: 'releasable' },
  { hasPanelLease: true, hasPreviewLease: false, hasFloatingLease: true, tabMounted: false, disposition: 'retain-floating' },
  { hasPanelLease: true, hasPreviewLease: false, hasFloatingLease: false, tabMounted: false, disposition: 'releasable' },
  { hasPanelLease: false, hasPreviewLease: true, hasFloatingLease: true, tabMounted: false, disposition: 'retain-floating' },
  { hasPanelLease: false, hasPreviewLease: true, hasFloatingLease: false, tabMounted: false, disposition: 'releasable' },
  { hasPanelLease: false, hasPreviewLease: false, hasFloatingLease: true, tabMounted: false, disposition: 'retain-floating' },
  { hasPanelLease: false, hasPreviewLease: false, hasFloatingLease: false, tabMounted: false, disposition: 'releasable' },
]);

export function decideDecodedSourceLeaseDisposition(
  facts: DecodedSourceLeaseFacts,
  table: readonly DecodedSourceLeasePolicyRow[] = DECODED_SOURCE_LEASE_POLICY_TABLE,
): DecodedSourceLeaseDisposition {
  return decideWorkspaceExact(table, facts).disposition;
}

// @table:decisions module=media_decode_contract object=DecoderBackendPolicy
export const DECODER_BACKEND_POLICY_TABLE: readonly DecoderBackendPolicyRow[] = Object.freeze([
  { hasMediaStream: true, hasEncodedChunkSource: true, webCodecsSupported: true, backend: 'webcodecs-video-decoder' },
  { hasMediaStream: true, hasEncodedChunkSource: true, webCodecsSupported: false, backend: 'html-video-webrtc' },
  { hasMediaStream: true, hasEncodedChunkSource: false, webCodecsSupported: true, backend: 'html-video-webrtc' },
  { hasMediaStream: true, hasEncodedChunkSource: false, webCodecsSupported: false, backend: 'html-video-webrtc' },
  { hasMediaStream: false, hasEncodedChunkSource: true, webCodecsSupported: true, backend: 'webcodecs-video-decoder' },
  { hasMediaStream: false, hasEncodedChunkSource: true, webCodecsSupported: false, backend: 'none' },
  { hasMediaStream: false, hasEncodedChunkSource: false, webCodecsSupported: true, backend: 'none' },
  { hasMediaStream: false, hasEncodedChunkSource: false, webCodecsSupported: false, backend: 'none' },
]);

export function decideDecoderBackend(
  facts: DecoderBackendFacts,
  table: readonly DecoderBackendPolicyRow[] = DECODER_BACKEND_POLICY_TABLE,
): DecoderBackendKind {
  return decideWorkspaceExact(table, facts).backend;
}

export function buildMediaSourceKey(hostKey: string, targetId: string): string {
  return `media::${hostKey.trim()}::${targetId.trim()}`;
}
