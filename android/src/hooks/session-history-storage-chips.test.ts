import { describe, expect, it } from 'vitest';
import {
  SESSION_HISTORY_COLLAB_MERGE_CHIPS,
  SESSION_HISTORY_COLLAB_MERGE_TABLE,
  SESSION_HISTORY_GROUP_ADMISSION_CHIPS,
  SESSION_HISTORY_GROUP_ADMISSION_TABLE,
  SESSION_HISTORY_LAST_OPENED_CHIPS,
  SESSION_HISTORY_LAST_OPENED_TABLE,
  SESSION_HISTORY_REMOTE_PRUNE_CHIPS,
  SESSION_HISTORY_REMOTE_PRUNE_TABLE,
  type SessionHistoryCollabMergeRow,
  type SessionHistoryGroupAdmissionRow,
  type SessionHistoryLastOpenedRow,
  type SessionHistoryRemotePruneRow,
} from './session-history-storage-chips';

describe('Wave 15 Android Session History Storage Chip Spec Circuits', () => {
  it('clears authoritative empty collab projections and flips retention via Cold-Table swap', () => {
    const hotInput = {
      isExplicitlyCleared: true,
      hasCanonicalCollabMap: false,
      mergedEntryCount: 2,
    };
    expect(
      SESSION_HISTORY_COLLAB_MERGE_CHIPS.run(
        SESSION_HISTORY_COLLAB_MERGE_TABLE,
        hotInput,
      ),
    ).toBe('clear-authoritative-empty');

    const preserveExistingCollabTable: readonly SessionHistoryCollabMergeRow[] =
      Object.freeze(
        SESSION_HISTORY_COLLAB_MERGE_TABLE.map(
          (row): SessionHistoryCollabMergeRow =>
            row.action === 'clear-authoritative-empty'
              ? { ...row, action: 'emit-merged-collab' }
              : row,
        ),
      );
    expect(
      SESSION_HISTORY_COLLAB_MERGE_CHIPS.run(
        preserveExistingCollabTable,
        hotInput,
      ),
    ).toBe('emit-merged-collab');
    expect(
      SESSION_HISTORY_COLLAB_MERGE_CHIPS.inspect().graph.nodes,
    ).toHaveLength(2);
  });

  it('recomputes canonical group id when daemonHostId canonicalizes and preserves candidate id under Cold-Table swap', () => {
    const hotInput = {
      bridgeHost: '100.64.0.9',
      rawDaemonHostId: 'legacy-host',
      canonicalDaemonHostId: 'canonical-host',
      candidateId: 'custom-legacy-group-id',
      computedServerGroupKey: 'daemon:canonical-host::tmux',
      sessionCount: 3,
    };
    expect(
      SESSION_HISTORY_GROUP_ADMISSION_CHIPS.run(
        SESSION_HISTORY_GROUP_ADMISSION_TABLE,
        hotInput,
      ),
    ).toEqual({
      admit: true,
      idSource: 'computed-server-key',
      resolvedGroupId: 'daemon:canonical-host::tmux',
    });

    const preserveCandidateIdTable: readonly SessionHistoryGroupAdmissionRow[] =
      Object.freeze(
        SESSION_HISTORY_GROUP_ADMISSION_TABLE.map(
          (row): SessionHistoryGroupAdmissionRow =>
            row.hasCandidateId === true && row.daemonHostCanonicalized === true
              ? { ...row, idSource: 'preserve-candidate-id' }
              : row,
        ),
      );
    expect(
      SESSION_HISTORY_GROUP_ADMISSION_CHIPS.run(
        preserveCandidateIdTable,
        hotInput,
      ),
    ).toEqual({
      admit: true,
      idSource: 'preserve-candidate-id',
      resolvedGroupId: 'custom-legacy-group-id',
    });
  });

  it('falls back when primary lastOpenedSessionName is marked missing and swaps priority via Cold-Table slot', () => {
    const hotInput = {
      primaryName: 'main',
      primaryInSessionList: true,
      primaryIsMissing: true,
      fallbackName: 'worker-1',
      fallbackInSessionList: true,
      fallbackIsMissing: false,
    };
    expect(
      SESSION_HISTORY_LAST_OPENED_CHIPS.run(
        SESSION_HISTORY_LAST_OPENED_TABLE,
        hotInput,
      ),
    ).toEqual({
      pick: 'fallback',
      lastOpenedSessionName: 'worker-1',
    });

    const clearOnMissingPrimaryTable: readonly SessionHistoryLastOpenedRow[] =
      Object.freeze(
        SESSION_HISTORY_LAST_OPENED_TABLE.map(
          (row): SessionHistoryLastOpenedRow =>
            row.pick === 'fallback' ? { ...row, pick: 'none' } : row,
        ),
      );
    expect(
      SESSION_HISTORY_LAST_OPENED_CHIPS.run(
        clearOnMissingPrimaryTable,
        hotInput,
      ),
    ).toEqual({
      pick: 'none',
      lastOpenedSessionName: undefined,
    });
  });

  it('drops empty remote truth groups and seeds unmatched catalog groups with Cold-Table swap proof', () => {
    const emptyItemInput = {
      mode: 'item' as const,
      ownerMatches: true,
      remoteSessionCount: 0,
      projectionUnchanged: false,
      matchedAnyGroup: true,
      hasAuthoritativeCatalog: true,
    };
    expect(
      SESSION_HISTORY_REMOTE_PRUNE_CHIPS.run(
        SESSION_HISTORY_REMOTE_PRUNE_TABLE,
        emptyItemInput,
      ),
    ).toEqual({
      action: 'drop-empty-remote-group',
      marksChanged: true,
    });

    const retainEmptyRemoteTable: readonly SessionHistoryRemotePruneRow[] =
      Object.freeze(
        SESSION_HISTORY_REMOTE_PRUNE_TABLE.map(
          (row): SessionHistoryRemotePruneRow =>
            row.action === 'drop-empty-remote-group'
              ? {
                  ...row,
                  action: 'keep-synced-group',
                  marksChanged: false,
                }
              : row,
        ),
      );
    expect(
      SESSION_HISTORY_REMOTE_PRUNE_CHIPS.run(
        retainEmptyRemoteTable,
        emptyItemInput,
      ),
    ).toEqual({
      action: 'keep-synced-group',
      marksChanged: false,
    });

    const unmatchedTailInput = {
      mode: 'unmatched-tail' as const,
      ownerMatches: false,
      remoteSessionCount: 2,
      projectionUnchanged: false,
      matchedAnyGroup: false,
      hasAuthoritativeCatalog: true,
    };
    expect(
      SESSION_HISTORY_REMOTE_PRUNE_CHIPS.run(
        SESSION_HISTORY_REMOTE_PRUNE_TABLE,
        unmatchedTailInput,
      ),
    ).toEqual({
      action: 'create-catalog-group',
      marksChanged: true,
    });
  });
});
