import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';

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

// @table:decisions module=session_history_storage_chips object=SessionHistoryCollabMergePolicy
export const SESSION_HISTORY_COLLAB_MERGE_TABLE: readonly SessionHistoryCollabMergeRow[] =
  Object.freeze([
    {
      isExplicitlyCleared: true,
      hasCanonicalCollabMap: false,
      hasMergedEntries: undefined,
      action: 'clear-authoritative-empty',
    },
    {
      isExplicitlyCleared: true,
      hasCanonicalCollabMap: true,
      hasMergedEntries: true,
      action: 'emit-merged-collab',
    },
    {
      isExplicitlyCleared: true,
      hasCanonicalCollabMap: true,
      hasMergedEntries: false,
      action: 'omit-empty-collab',
    },
    {
      isExplicitlyCleared: false,
      hasCanonicalCollabMap: undefined,
      hasMergedEntries: true,
      action: 'emit-merged-collab',
    },
    {
      isExplicitlyCleared: false,
      hasCanonicalCollabMap: undefined,
      hasMergedEntries: false,
      action: 'omit-empty-collab',
    },
  ]);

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
> = bindTypedChips(
  'session_history_storage.collab_merge.chips',
  'session_history_collab_merge_facts',
  'session_history_collab_merge_action',
  [
    chip<
      readonly SessionHistoryCollabMergeRow[],
      SessionHistoryCollabMergeHotInput,
      ClassifiedSessionHistoryCollabMergeFacts
    >(
      'classify_session_history_collab_merge_facts',
      'session_history_collab_merge_facts',
      'classified_session_history_collab_merge_facts',
      'Pure',
      (_table, input) => ({
        isExplicitlyCleared: input.isExplicitlyCleared,
        hasCanonicalCollabMap: input.hasCanonicalCollabMap,
        hasMergedEntries: input.mergedEntryCount > 0,
      }),
    ),
    chip<
      readonly SessionHistoryCollabMergeRow[],
      ClassifiedSessionHistoryCollabMergeFacts,
      SessionHistoryCollabMergeAction
    >(
      'decide_session_history_collab_merge_action',
      'classified_session_history_collab_merge_facts',
      'session_history_collab_merge_action',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.isExplicitlyCleared === facts.isExplicitlyCleared
            && (
              candidate.hasCanonicalCollabMap === undefined
              || candidate.hasCanonicalCollabMap === facts.hasCanonicalCollabMap
            )
            && (
              candidate.hasMergedEntries === undefined
              || candidate.hasMergedEntries === facts.hasMergedEntries
            ),
        ).action,
    ),
  ],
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

// @table:decisions module=session_history_storage_chips object=SessionHistoryGroupAdmissionAndKeyPolicy
export const SESSION_HISTORY_GROUP_ADMISSION_TABLE: readonly SessionHistoryGroupAdmissionRow[] =
  Object.freeze([
    {
      hasOwnerEndpointOrDaemon: false,
      hasSessions: undefined,
      hasCandidateId: undefined,
      daemonHostCanonicalized: undefined,
      admit: false,
      idSource: 'none',
    },
    {
      hasOwnerEndpointOrDaemon: true,
      hasSessions: false,
      hasCandidateId: undefined,
      daemonHostCanonicalized: undefined,
      admit: false,
      idSource: 'none',
    },
    {
      hasOwnerEndpointOrDaemon: true,
      hasSessions: true,
      hasCandidateId: false,
      daemonHostCanonicalized: undefined,
      admit: true,
      idSource: 'computed-server-key',
    },
    {
      hasOwnerEndpointOrDaemon: true,
      hasSessions: true,
      hasCandidateId: true,
      daemonHostCanonicalized: true,
      admit: true,
      idSource: 'computed-server-key',
    },
    {
      hasOwnerEndpointOrDaemon: true,
      hasSessions: true,
      hasCandidateId: true,
      daemonHostCanonicalized: false,
      admit: true,
      idSource: 'preserve-candidate-id',
    },
  ]);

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
> = bindTypedChips(
  'session_history_storage.group_admission_key.chips',
  'session_history_group_admission_facts',
  'session_history_group_admission_plan',
  [
    chip<
      readonly SessionHistoryGroupAdmissionRow[],
      SessionHistoryGroupAdmissionHotInput,
      ClassifiedSessionHistoryGroupAdmissionFacts
    >(
      'classify_session_history_group_admission_facts',
      'session_history_group_admission_facts',
      'classified_session_history_group_admission_facts',
      'Pure',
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
    ),
    chip<
      readonly SessionHistoryGroupAdmissionRow[],
      ClassifiedSessionHistoryGroupAdmissionFacts,
      SessionHistoryGroupAdmissionOutput
    >(
      'decide_session_history_group_admission',
      'classified_session_history_group_admission_facts',
      'session_history_group_admission_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.hasOwnerEndpointOrDaemon === facts.hasOwnerEndpointOrDaemon
            && (
              candidate.hasSessions === undefined
              || candidate.hasSessions === facts.hasSessions
            )
            && (
              candidate.hasCandidateId === undefined
              || candidate.hasCandidateId === facts.hasCandidateId
            )
            && (
              candidate.daemonHostCanonicalized === undefined
              || candidate.daemonHostCanonicalized
                === facts.daemonHostCanonicalized
            ),
        );
        return {
          admit: row.admit,
          idSource: row.idSource,
          resolvedGroupId:
            row.idSource === 'preserve-candidate-id'
              ? facts.candidateId
              : row.idSource === 'computed-server-key'
                ? facts.computedServerGroupKey
                : '',
        };
      },
    ),
  ],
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

// @table:decisions module=session_history_storage_chips object=SessionHistoryLastOpenedResolutionPolicy
export const SESSION_HISTORY_LAST_OPENED_TABLE: readonly SessionHistoryLastOpenedRow[] =
  Object.freeze([
    {
      isPrimaryEligible: true,
      isFallbackEligible: undefined,
      pick: 'primary',
    },
    {
      isPrimaryEligible: false,
      isFallbackEligible: true,
      pick: 'fallback',
    },
    {
      isPrimaryEligible: false,
      isFallbackEligible: false,
      pick: 'none',
    },
  ]);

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
> = bindTypedChips(
  'session_history_storage.last_opened_resolution.chips',
  'session_history_last_opened_facts',
  'session_history_last_opened_plan',
  [
    chip<
      readonly SessionHistoryLastOpenedRow[],
      SessionHistoryLastOpenedHotInput,
      ClassifiedSessionHistoryLastOpenedFacts
    >(
      'classify_session_history_last_opened_facts',
      'session_history_last_opened_facts',
      'classified_session_history_last_opened_facts',
      'Pure',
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
    ),
    chip<
      readonly SessionHistoryLastOpenedRow[],
      ClassifiedSessionHistoryLastOpenedFacts,
      SessionHistoryLastOpenedOutput
    >(
      'decide_session_history_last_opened',
      'classified_session_history_last_opened_facts',
      'session_history_last_opened_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.isPrimaryEligible === facts.isPrimaryEligible
            && (
              candidate.isFallbackEligible === undefined
              || candidate.isFallbackEligible === facts.isFallbackEligible
            ),
        );
        return {
          pick: row.pick,
          lastOpenedSessionName:
            row.pick === 'primary'
              ? facts.primaryName || undefined
              : row.pick === 'fallback'
                ? facts.fallbackName || undefined
                : undefined,
        };
      },
    ),
  ],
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

// @table:decisions module=session_history_storage_chips object=SessionHistoryRemoteTruthPrunePolicy
export const SESSION_HISTORY_REMOTE_PRUNE_TABLE: readonly SessionHistoryRemotePruneRow[] =
  Object.freeze([
    {
      mode: 'item',
      ownerMatches: false,
      hasRemoteSessions: undefined,
      projectionUnchanged: undefined,
      matchedAnyGroup: undefined,
      hasAuthoritativeCatalog: undefined,
      action: 'keep-unmatched-group',
      marksChanged: false,
    },
    {
      mode: 'item',
      ownerMatches: true,
      hasRemoteSessions: false,
      projectionUnchanged: undefined,
      matchedAnyGroup: undefined,
      hasAuthoritativeCatalog: undefined,
      action: 'drop-empty-remote-group',
      marksChanged: true,
    },
    {
      mode: 'item',
      ownerMatches: true,
      hasRemoteSessions: true,
      projectionUnchanged: true,
      matchedAnyGroup: undefined,
      hasAuthoritativeCatalog: undefined,
      action: 'keep-synced-group',
      marksChanged: false,
    },
    {
      mode: 'item',
      ownerMatches: true,
      hasRemoteSessions: true,
      projectionUnchanged: false,
      matchedAnyGroup: undefined,
      hasAuthoritativeCatalog: undefined,
      action: 'rewrite-pruned-group',
      marksChanged: true,
    },
    {
      mode: 'unmatched-tail',
      ownerMatches: undefined,
      hasRemoteSessions: undefined,
      projectionUnchanged: undefined,
      matchedAnyGroup: true,
      hasAuthoritativeCatalog: undefined,
      action: 'skip-tail-create',
      marksChanged: false,
    },
    {
      mode: 'unmatched-tail',
      ownerMatches: undefined,
      hasRemoteSessions: undefined,
      projectionUnchanged: undefined,
      matchedAnyGroup: false,
      hasAuthoritativeCatalog: false,
      action: 'skip-tail-create',
      marksChanged: false,
    },
    {
      mode: 'unmatched-tail',
      ownerMatches: undefined,
      hasRemoteSessions: false,
      projectionUnchanged: undefined,
      matchedAnyGroup: false,
      hasAuthoritativeCatalog: true,
      action: 'skip-tail-create',
      marksChanged: false,
    },
    {
      mode: 'unmatched-tail',
      ownerMatches: undefined,
      hasRemoteSessions: true,
      projectionUnchanged: undefined,
      matchedAnyGroup: false,
      hasAuthoritativeCatalog: true,
      action: 'create-catalog-group',
      marksChanged: true,
    },
  ]);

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
> = bindTypedChips(
  'session_history_storage.remote_truth_prune.chips',
  'session_history_remote_prune_facts',
  'session_history_remote_prune_plan',
  [
    chip<
      readonly SessionHistoryRemotePruneRow[],
      SessionHistoryRemotePruneHotInput,
      ClassifiedSessionHistoryRemotePruneFacts
    >(
      'classify_session_history_remote_prune_facts',
      'session_history_remote_prune_facts',
      'classified_session_history_remote_prune_facts',
      'Pure',
      (_table, input) => ({
        mode: input.mode,
        ownerMatches: input.ownerMatches,
        hasRemoteSessions: input.remoteSessionCount > 0,
        projectionUnchanged: input.projectionUnchanged,
        matchedAnyGroup: input.matchedAnyGroup,
        hasAuthoritativeCatalog: input.hasAuthoritativeCatalog,
      }),
    ),
    chip<
      readonly SessionHistoryRemotePruneRow[],
      ClassifiedSessionHistoryRemotePruneFacts,
      SessionHistoryRemotePruneOutput
    >(
      'decide_session_history_remote_prune_action',
      'classified_session_history_remote_prune_facts',
      'session_history_remote_prune_plan',
      'Pure',
      (table, facts) => {
        const row = decideRow(
          table,
          (candidate) =>
            candidate.mode === facts.mode
            && (
              candidate.ownerMatches === undefined
              || candidate.ownerMatches === facts.ownerMatches
            )
            && (
              candidate.hasRemoteSessions === undefined
              || candidate.hasRemoteSessions === facts.hasRemoteSessions
            )
            && (
              candidate.projectionUnchanged === undefined
              || candidate.projectionUnchanged === facts.projectionUnchanged
            )
            && (
              candidate.matchedAnyGroup === undefined
              || candidate.matchedAnyGroup === facts.matchedAnyGroup
            )
            && (
              candidate.hasAuthoritativeCatalog === undefined
              || candidate.hasAuthoritativeCatalog
                === facts.hasAuthoritativeCatalog
            ),
        );
        return {
          action: row.action,
          marksChanged: row.marksChanged,
        };
      },
    ),
  ],
);
