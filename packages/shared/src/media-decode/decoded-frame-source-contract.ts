// @policy-table
import { decideWorkspaceExact } from '../workspace/workspace-policy-wasm';
import type {
  DecodedSourceLeaseDisposition,
  DecodedSourceLeaseFacts,
  DecodedSourceLeasePolicyRow,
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

export function buildMediaSourceKey(hostKey: string, targetId: string): string {
  return `media::${hostKey.trim()}::${targetId.trim()}`;
}
