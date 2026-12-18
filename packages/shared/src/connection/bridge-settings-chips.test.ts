import { describe, expect, it } from 'vitest';
import {
  SHARED_ONTOLOGY_OBJECTS,
  SHARED_ONTOLOGY_RELATIONS,
} from '../config/ontology';
import {
  BRIDGE_DEFAULT_SERVER_RESOLVE_CHIPS,
  BRIDGE_DEFAULT_SERVER_RESOLVE_TABLE,
  BRIDGE_DRAWER_FILTER_MODE_CHIPS,
  BRIDGE_DRAWER_FILTER_MODE_TABLE,
  BRIDGE_SERVER_CANONICAL_SCORE_CHIPS,
  BRIDGE_SERVER_CANONICAL_SCORE_TABLE,
  BRIDGE_SERVER_NAME_NORMALIZE_CHIPS,
  BRIDGE_SERVER_NAME_NORMALIZE_TABLE,
  type BridgeDefaultServerResolveRow,
  type BridgeDrawerFilterModeRow,
  type BridgeServerCanonicalScoreRow,
  type BridgeServerNameNormalizeRow,
} from './bridge-settings-chips';

describe('Wave 15 Shared Bridge Settings Chip Spec Circuits', () => {
  it('registers all 4 BridgeSettings policy objects in @zterm/shared Ontology', () => {
    expect(SHARED_ONTOLOGY_OBJECTS.length).toBeGreaterThanOrEqual(47);
    expect(SHARED_ONTOLOGY_RELATIONS.length).toBeGreaterThanOrEqual(46);
  });

  it('normalizes endpoint-like server names to stable daemon name and flips via Cold-Table swap', () => {
    const hotInput = {
      name: '100.64.0.12:8765',
      targetHost: '100.64.0.12',
      daemonName: 'MacStudio-Main',
    };
    expect(
      BRIDGE_SERVER_NAME_NORMALIZE_CHIPS.run(
        BRIDGE_SERVER_NAME_NORMALIZE_TABLE,
        hotInput,
      ),
    ).toEqual({
      source: 'stable-daemon-name',
      normalizedName: 'MacStudio-Main',
    });

    const keepExplicitEndpointTable: readonly BridgeServerNameNormalizeRow[] =
      Object.freeze(
        BRIDGE_SERVER_NAME_NORMALIZE_TABLE.map(
          (row): BridgeServerNameNormalizeRow =>
            row.hasStableDaemonName
            && row.hasExplicitName
            && row.isExplicitEndpointLike === true
              ? { ...row, source: 'explicit-name' }
              : row,
        ),
      );
    expect(
      BRIDGE_SERVER_NAME_NORMALIZE_CHIPS.run(
        keepExplicitEndpointTable,
        hotInput,
      ),
    ).toEqual({
      source: 'explicit-name',
      normalizedName: '100.64.0.12:8765',
    });
    expect(
      BRIDGE_SERVER_NAME_NORMALIZE_CHIPS.inspect().graph.nodes,
    ).toHaveLength(2);
  });

  it('scores canonical server presets and flips entity replacement priority via Cold-Table swap', () => {
    const hotInput = {
      serverName: 'Studio-Box',
      relayHostId: 'host-legacy',
      relayDeviceId: 'dev-1',
      relayDeviceName: 'Studio-Box',
      existingScore: 3,
    };
    expect(
      BRIDGE_SERVER_CANONICAL_SCORE_CHIPS.run(
        BRIDGE_SERVER_CANONICAL_SCORE_TABLE,
        hotInput,
      ),
    ).toEqual({
      score: 2,
      shouldStoreCandidate: false,
    });

    const favorNamedDeviceTable: readonly BridgeServerCanonicalScoreRow[] =
      Object.freeze(
        BRIDGE_SERVER_CANONICAL_SCORE_TABLE.map(
          (row): BridgeServerCanonicalScoreRow =>
            row.hasRelayDeviceId
            && !row.hostIdMatchesDeviceId
            && row.nameMatchesDeviceName
              ? { ...row, score: 5 }
              : row,
        ),
      );
    expect(
      BRIDGE_SERVER_CANONICAL_SCORE_CHIPS.run(favorNamedDeviceTable, hotInput),
    ).toEqual({
      score: 5,
      shouldStoreCandidate: true,
    });
  });

  it('migrates legacy hide-subagent drawer filter mode and swaps target mode via Cold-Table slot', () => {
    const hotInput = {
      isObjectValue: true,
      rawMode: 'hide-subagent',
    };
    expect(
      BRIDGE_DRAWER_FILTER_MODE_CHIPS.run(
        BRIDGE_DRAWER_FILTER_MODE_TABLE,
        hotInput,
      ),
    ).toEqual({
      includeFilter: true,
      resolvedMode: 'hide-worker',
    });

    const strictMasterTable: readonly BridgeDrawerFilterModeRow[] =
      Object.freeze(
        BRIDGE_DRAWER_FILTER_MODE_TABLE.map(
          (row): BridgeDrawerFilterModeRow =>
            row.modeToken === 'hide-subagent'
              ? { ...row, resolvedMode: 'only-master' }
              : row,
        ),
      );
    expect(
      BRIDGE_DRAWER_FILTER_MODE_CHIPS.run(strictMasterTable, hotInput),
    ).toEqual({
      includeFilter: true,
      resolvedMode: 'only-master',
    });
  });

  it('resolves defaultServerId across alias/direct/legacy/active fallback and swaps precedence via Cold-Table slot', () => {
    const hotInput = {
      rawDefaultServerId: '10.0.0.8:8765',
      aliasServerId: undefined,
      aliasPresentInMerged: false,
      directPresentInMerged: false,
      legacyEndpointMatchCount: 1,
      firstLegacyMatchedServerId: '10.0.0.8:8765::daemon:host-8',
      activeEndpointServerId: '100.64.0.1:8765::daemon:host-ts',
    };
    expect(
      BRIDGE_DEFAULT_SERVER_RESOLVE_CHIPS.run(
        BRIDGE_DEFAULT_SERVER_RESOLVE_TABLE,
        hotInput,
      ),
    ).toEqual({
      source: 'unique-legacy-endpoint',
      defaultServerId: '10.0.0.8:8765::daemon:host-8',
    });

    const preferActiveEndpointOverLegacyTable: readonly BridgeDefaultServerResolveRow[] =
      Object.freeze(
        BRIDGE_DEFAULT_SERVER_RESOLVE_TABLE.map(
          (row): BridgeDefaultServerResolveRow =>
            row.source === 'unique-legacy-endpoint'
              ? { ...row, source: 'active-target-endpoint' }
              : row,
        ),
      );
    expect(
      BRIDGE_DEFAULT_SERVER_RESOLVE_CHIPS.run(
        preferActiveEndpointOverLegacyTable,
        hotInput,
      ),
    ).toEqual({
      source: 'active-target-endpoint',
      defaultServerId: '100.64.0.1:8765::daemon:host-ts',
    });
  });
});
