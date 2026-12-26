import { SESSION_HISTORY_COLLAB_MERGE_TABLE, SESSION_HISTORY_GROUP_ADMISSION_TABLE, SESSION_HISTORY_LAST_OPENED_TABLE, SESSION_HISTORY_REMOTE_PRUNE_TABLE } from './session-history-storage-chips.tables.generated';
// @policy-table
import {
  type CompositeChip,
} from '@zterm/shared';
import { bindWasmDecisionChips } from '@zterm/shared/workspace/workspace-policy-wasm';

// ---------------------------------------------------------------------------
// 1. Session History Collab Projection Merge Policy
//    Chip Spec §2.1 Cold Slot = readonly SessionHistoryCollabMergeRow[]
// ---------------------------------------------------------------------------

export type SessionHistoryCollabMergeAction =
  | 'clear-authoritative-empty'
  | 'emit-merged-collab'
  | 'omit-empty-collab';

export interface SessionHistoryCollabMergeRow {
  readonly isExplicitlyCleared: boolean;
  readonly hasCanonicalCollabMap: boolean | undefined;
  readonly hasMergedEntries: boolean | undefined;
  readonly action: SessionHistoryCollabMergeAction;
}


export interface SessionHistoryCollabMergeHotInput {
  readonly isExplicitlyCleared: boolean;
  readonly hasCanonicalCollabMap: boolean;
  readonly mergedEntryCount: number;
}

interface ClassifiedSessionHistoryCollabMergeFacts {
  readonly isExplicitlyCleared: boolean;
  readonly hasCanonicalCollabMap: boolean;
  readonly hasMergedEntries: boolean;
}

export const SESSION_HISTORY_COLLAB_MERGE_CHIPS: CompositeChip<
  readonly SessionHistoryCollabMergeRow[],
  SessionHistoryCollabMergeHotInput,
  SessionHistoryCollabMergeAction
> = bindWasmDecisionChips<
  readonly SessionHistoryCollabMergeRow[],
  SessionHistoryCollabMergeHotInput,
  ClassifiedSessionHistoryCollabMergeFacts,
  SessionHistoryCollabMergeRow,
  SessionHistoryCollabMergeAction
>(
  'session_history_storage.collab_merge.chips',
  'session_history_collab_merge_facts',
  'session_history_collab_merge_action',
  (_table, input) => ({
    isExplicitlyCleared: input.isExplicitlyCleared,
    hasCanonicalCollabMap: input.hasCanonicalCollabMap,
    hasMergedEntries: input.mergedEntryCount > 0,
  }),
  (row) => row.action,
);

// ---------------------------------------------------------------------------
// 2. Session History Group Admission & Canonical Key Policy
//    Chip Spec §2.1 Cold Slot = readonly SessionHistoryGroupAdmissionRow[]
// ---------------------------------------------------------------------------

export type SessionHistoryGroupIdSource =
  | 'none'
  | 'computed-server-key'
  | 'preserve-candidate-id';

export interface SessionHistoryGroupAdmissionRow {
  readonly hasOwnerEndpointOrDaemon: boolean;
  readonly hasSessions: boolean | undefined;
  readonly hasCandidateId: boolean | undefined;
  readonly daemonHostCanonicalized: boolean | undefined;
  readonly admit: boolean;
  readonly idSource: SessionHistoryGroupIdSource;
}


export interface SessionHistoryGroupAdmissionHotInput {
  readonly bridgeHost: string;
  readonly rawDaemonHostId?: string;
  readonly canonicalDaemonHostId?: string;
  readonly candidateId?: string;
  readonly computedServerGroupKey: string;
  readonly sessionCount: number;
}

interface ClassifiedSessionHistoryGroupAdmissionFacts {
  readonly candidateId: string;
  readonly computedServerGroupKey: string;
  readonly hasOwnerEndpointOrDaemon: boolean;
  readonly hasSessions: boolean;
  readonly hasCandidateId: boolean;
  readonly daemonHostCanonicalized: boolean;
}

export interface SessionHistoryGroupAdmissionOutput {
  readonly admit: boolean;
  readonly idSource: SessionHistoryGroupIdSource;
  readonly resolvedGroupId: string;
}

export const SESSION_HISTORY_GROUP_ADMISSION_CHIPS: CompositeChip<
  readonly SessionHistoryGroupAdmissionRow[],
  SessionHistoryGroupAdmissionHotInput,
  SessionHistoryGroupAdmissionOutput
> = bindWasmDecisionChips<
  readonly SessionHistoryGroupAdmissionRow[],
  SessionHistoryGroupAdmissionHotInput,
  ClassifiedSessionHistoryGroupAdmissionFacts,
  SessionHistoryGroupAdmissionRow,
  SessionHistoryGroupAdmissionOutput
>(
  'session_history_storage.group_admission_key.chips',
  'session_history_group_admission_facts',
  'session_history_group_admission_plan',
  (_table, input) => {
    const rawCandidateId =
      typeof input.candidateId === 'string' ? input.candidateId : '';
    const hasCandidateId = rawCandidateId.trim().length > 0;
    return {
      candidateId: rawCandidateId,
      computedServerGroupKey: input.computedServerGroupKey,
      hasOwnerEndpointOrDaemon:
        input.bridgeHost.trim().length > 0
        || Boolean(input.rawDaemonHostId && input.rawDaemonHostId.trim()),
      hasSessions: input.sessionCount > 0,
      hasCandidateId,
      daemonHostCanonicalized:
        input.canonicalDaemonHostId !== input.rawDaemonHostId,
    };
  },
  (row, _table, facts) => ({
    admit: row.admit,
    idSource: row.idSource,
    resolvedGroupId:
      row.idSource === 'preserve-candidate-id'
        ? facts.candidateId
        : row.idSource === 'computed-server-key'
          ? facts.computedServerGroupKey
          : '',
  }),
);

// ---------------------------------------------------------------------------
// 3. Session History Last-Opened Session Resolution Policy
//    Chip Spec §2.1 Cold Slot = readonly SessionHistoryLastOpenedRow[]
// ---------------------------------------------------------------------------

export type SessionHistoryLastOpenedPick = 'primary' | 'fallback' | 'none';

export interface SessionHistoryLastOpenedRow {
  readonly isPrimaryEligible: boolean;
  readonly isFallbackEligible: boolean | undefined;
  readonly pick: SessionHistoryLastOpenedPick;
}


export interface SessionHistoryLastOpenedHotInput {
  readonly primaryName?: string;
  readonly primaryInSessionList: boolean;
  readonly primaryIsMissing: boolean;
  readonly fallbackName?: string;
  readonly fallbackInSessionList: boolean;
  readonly fallbackIsMissing: boolean;
}

interface ClassifiedSessionHistoryLastOpenedFacts {
  readonly primaryName: string;
  readonly fallbackName: string;
  readonly isPrimaryEligible: boolean;
  readonly isFallbackEligible: boolean;
}

export interface SessionHistoryLastOpenedOutput {
  readonly pick: SessionHistoryLastOpenedPick;
  readonly lastOpenedSessionName: string | undefined;
}

export const SESSION_HISTORY_LAST_OPENED_CHIPS: CompositeChip<
  readonly SessionHistoryLastOpenedRow[],
  SessionHistoryLastOpenedHotInput,
  SessionHistoryLastOpenedOutput
> = bindWasmDecisionChips<
  readonly SessionHistoryLastOpenedRow[],
  SessionHistoryLastOpenedHotInput,
  ClassifiedSessionHistoryLastOpenedFacts,
  SessionHistoryLastOpenedRow,
  SessionHistoryLastOpenedOutput
>(
  'session_history_storage.last_opened_resolution.chips',
  'session_history_last_opened_facts',
  'session_history_last_opened_plan',
  (_table, input) => {
    const primaryName = input.primaryName?.trim() || '';
    const fallbackName = input.fallbackName?.trim() || '';
    return {
      primaryName,
      fallbackName,
      isPrimaryEligible:
        primaryName.length > 0
        && input.primaryInSessionList
        && !input.primaryIsMissing,
      isFallbackEligible:
        fallbackName.length > 0
        && input.fallbackInSessionList
        && !input.fallbackIsMissing,
    };
  },
  (row, _table, facts) => ({
    pick: row.pick,
    lastOpenedSessionName:
      row.pick === 'primary'
        ? facts.primaryName || undefined
        : row.pick === 'fallback'
          ? facts.fallbackName || undefined
          : undefined,
  }),
);

// ---------------------------------------------------------------------------
// 4. Session History Remote-Truth Prune & Catalog Seed Policy
//    Chip Spec §2.1 Cold Slot = readonly SessionHistoryRemotePruneRow[]
// ---------------------------------------------------------------------------

export type SessionHistoryRemotePruneMode = 'item' | 'unmatched-tail';

export type SessionHistoryRemotePruneAction =
  | 'keep-unmatched-group'
  | 'drop-empty-remote-group'
  | 'keep-synced-group'
  | 'rewrite-pruned-group'
  | 'skip-tail-create'
  | 'create-catalog-group';

export interface SessionHistoryRemotePruneRow {
  readonly mode: SessionHistoryRemotePruneMode;
  readonly ownerMatches: boolean | undefined;
  readonly hasRemoteSessions: boolean | undefined;
  readonly projectionUnchanged: boolean | undefined;
  readonly matchedAnyGroup: boolean | undefined;
  readonly hasAuthoritativeCatalog: boolean | undefined;
  readonly action: SessionHistoryRemotePruneAction;
  readonly marksChanged: boolean;
}


export interface SessionHistoryRemotePruneHotInput {
  readonly mode: SessionHistoryRemotePruneMode;
  readonly ownerMatches: boolean;
  readonly remoteSessionCount: number;
  readonly projectionUnchanged: boolean;
  readonly matchedAnyGroup: boolean;
  readonly hasAuthoritativeCatalog: boolean;
}

interface ClassifiedSessionHistoryRemotePruneFacts {
  readonly mode: SessionHistoryRemotePruneMode;
  readonly ownerMatches: boolean;
  readonly hasRemoteSessions: boolean;
  readonly projectionUnchanged: boolean;
  readonly matchedAnyGroup: boolean;
  readonly hasAuthoritativeCatalog: boolean;
}

export interface SessionHistoryRemotePruneOutput {
  readonly action: SessionHistoryRemotePruneAction;
  readonly marksChanged: boolean;
}

export const SESSION_HISTORY_REMOTE_PRUNE_CHIPS: CompositeChip<
  readonly SessionHistoryRemotePruneRow[],
  SessionHistoryRemotePruneHotInput,
  SessionHistoryRemotePruneOutput
> = bindWasmDecisionChips<
  readonly SessionHistoryRemotePruneRow[],
  SessionHistoryRemotePruneHotInput,
  ClassifiedSessionHistoryRemotePruneFacts,
  SessionHistoryRemotePruneRow,
  SessionHistoryRemotePruneOutput
>(
  'session_history_storage.remote_truth_prune.chips',
  'session_history_remote_prune_facts',
  'session_history_remote_prune_plan',
  (_table, input) => ({
    mode: input.mode,
    ownerMatches: input.ownerMatches,
    hasRemoteSessions: input.remoteSessionCount > 0,
    projectionUnchanged: input.projectionUnchanged,
    matchedAnyGroup: input.matchedAnyGroup,
    hasAuthoritativeCatalog: input.hasAuthoritativeCatalog,
  }),
  (row) => ({
    action: row.action,
    marksChanged: row.marksChanged,
  }),
);

export { SESSION_HISTORY_COLLAB_MERGE_TABLE, SESSION_HISTORY_GROUP_ADMISSION_TABLE, SESSION_HISTORY_LAST_OPENED_TABLE, SESSION_HISTORY_REMOTE_PRUNE_TABLE };
