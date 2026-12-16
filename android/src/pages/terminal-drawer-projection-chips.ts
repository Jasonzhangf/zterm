import {
  bindTypedChips,
  chip,
  decideRow,
  type CompositeChip,
} from '@zterm/shared';

// ---------------------------------------------------------------------------
// 1. Session Drawer Relay Catalog Backend Inference Policy
//    Chip Spec §2.1 Cold Slot = readonly DrawerCatalogBackendInferRow[]
// ---------------------------------------------------------------------------

export type DrawerCatalogTerminalBackend = 'tmux' | 'herdr' | 'rex';
export type DrawerExplicitBackendKind = 'herdr' | 'rex' | 'tmux' | 'unspecified';
export type DrawerKnownBackendKind = 'herdr' | 'rex' | 'tmux' | 'none';

export interface DrawerCatalogBackendInferRow {
  readonly explicitBackendKind: DrawerExplicitBackendKind;
  readonly knownBackendKind: DrawerKnownBackendKind | undefined;
  readonly hasRexPrefix: boolean | undefined;
  readonly resolvedBackend: DrawerCatalogTerminalBackend;
}

// @table:decisions module=terminal_drawer_projection_chips object=SessionDrawerCatalogBackendInferencePolicy
export const DRAWER_CATALOG_BACKEND_INFER_TABLE: readonly DrawerCatalogBackendInferRow[] =
  Object.freeze([
    {
      explicitBackendKind: 'herdr',
      knownBackendKind: undefined,
      hasRexPrefix: undefined,
      resolvedBackend: 'herdr',
    },
    {
      explicitBackendKind: 'rex',
      knownBackendKind: undefined,
      hasRexPrefix: undefined,
      resolvedBackend: 'rex',
    },
    {
      explicitBackendKind: 'tmux',
      knownBackendKind: undefined,
      hasRexPrefix: undefined,
      resolvedBackend: 'tmux',
    },
    {
      explicitBackendKind: 'unspecified',
      knownBackendKind: 'herdr',
      hasRexPrefix: undefined,
      resolvedBackend: 'herdr',
    },
    {
      explicitBackendKind: 'unspecified',
      knownBackendKind: 'rex',
      hasRexPrefix: undefined,
      resolvedBackend: 'rex',
    },
    {
      explicitBackendKind: 'unspecified',
      knownBackendKind: 'tmux',
      hasRexPrefix: undefined,
      resolvedBackend: 'tmux',
    },
    {
      explicitBackendKind: 'unspecified',
      knownBackendKind: 'none',
      hasRexPrefix: true,
      resolvedBackend: 'rex',
    },
    {
      explicitBackendKind: 'unspecified',
      knownBackendKind: 'none',
      hasRexPrefix: false,
      resolvedBackend: 'tmux',
    },
  ]);

export interface DrawerCatalogBackendInferHotInput {
  readonly explicitBackend?: string | null;
  readonly knownHistoricalBackend?: DrawerCatalogTerminalBackend | null;
  readonly sessionNameStartsWithRexPrefix: boolean;
}

interface ClassifiedDrawerCatalogBackendFacts {
  readonly explicitBackendKind: DrawerExplicitBackendKind;
  readonly knownBackendKind: DrawerKnownBackendKind;
  readonly hasRexPrefix: boolean;
}

export const DRAWER_CATALOG_BACKEND_INFER_CHIPS: CompositeChip<
  readonly DrawerCatalogBackendInferRow[],
  DrawerCatalogBackendInferHotInput,
  DrawerCatalogTerminalBackend
> = bindTypedChips(
  'terminal_drawer_projection.catalog_backend_infer.chips',
  'drawer_catalog_backend_facts',
  'drawer_catalog_resolved_backend',
  [
    chip<
      readonly DrawerCatalogBackendInferRow[],
      DrawerCatalogBackendInferHotInput,
      ClassifiedDrawerCatalogBackendFacts
    >(
      'classify_drawer_catalog_backend_facts',
      'drawer_catalog_backend_facts',
      'classified_drawer_catalog_backend_facts',
      'Pure',
      (_table, input) => ({
        explicitBackendKind:
          input.explicitBackend === 'herdr'
          || input.explicitBackend === 'rex'
          || input.explicitBackend === 'tmux'
            ? input.explicitBackend
            : 'unspecified',
        knownBackendKind:
          input.knownHistoricalBackend === 'herdr'
          || input.knownHistoricalBackend === 'rex'
          || input.knownHistoricalBackend === 'tmux'
            ? input.knownHistoricalBackend
            : 'none',
        hasRexPrefix: input.sessionNameStartsWithRexPrefix,
      }),
    ),
    chip<
      readonly DrawerCatalogBackendInferRow[],
      ClassifiedDrawerCatalogBackendFacts,
      DrawerCatalogTerminalBackend
    >(
      'decide_drawer_catalog_backend',
      'classified_drawer_catalog_backend_facts',
      'drawer_catalog_resolved_backend',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.explicitBackendKind === facts.explicitBackendKind
            && (
              candidate.knownBackendKind === undefined
              || candidate.knownBackendKind === facts.knownBackendKind
            )
            && (
              candidate.hasRexPrefix === undefined
              || candidate.hasRexPrefix === facts.hasRexPrefix
            ),
        ).resolvedBackend,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 2. Session Drawer Manual History Group Deduplication & Shadow Prune Policy
//    Chip Spec §2.1 Cold Slot = readonly DrawerManualGroupRetentionRow[]
// ---------------------------------------------------------------------------

export type DrawerManualGroupDisposition =
  | 'drop-covered-by-relay'
  | 'drop-empty-tmux-group'
  | 'retain-stripped-rex-shadows'
  | 'retain-as-is';

export interface DrawerManualGroupRetentionRow {
  readonly coveredByLiveRelayCatalog: boolean;
  readonly isTmuxGroup: boolean | undefined;
  readonly hasPostFilterSessions: boolean | undefined;
  readonly hasRexShadowsToStrip: boolean | undefined;
  readonly disposition: DrawerManualGroupDisposition;
}

// @table:decisions module=terminal_drawer_projection_chips object=SessionDrawerManualHistoryGroupPolicy
export const DRAWER_MANUAL_GROUP_RETENTION_TABLE: readonly DrawerManualGroupRetentionRow[] =
  Object.freeze([
    {
      coveredByLiveRelayCatalog: true,
      isTmuxGroup: undefined,
      hasPostFilterSessions: undefined,
      hasRexShadowsToStrip: undefined,
      disposition: 'drop-covered-by-relay',
    },
    {
      coveredByLiveRelayCatalog: false,
      isTmuxGroup: false,
      hasPostFilterSessions: undefined,
      hasRexShadowsToStrip: undefined,
      disposition: 'retain-as-is',
    },
    {
      coveredByLiveRelayCatalog: false,
      isTmuxGroup: true,
      hasPostFilterSessions: false,
      hasRexShadowsToStrip: undefined,
      disposition: 'drop-empty-tmux-group',
    },
    {
      coveredByLiveRelayCatalog: false,
      isTmuxGroup: true,
      hasPostFilterSessions: true,
      hasRexShadowsToStrip: true,
      disposition: 'retain-stripped-rex-shadows',
    },
    {
      coveredByLiveRelayCatalog: false,
      isTmuxGroup: true,
      hasPostFilterSessions: true,
      hasRexShadowsToStrip: false,
      disposition: 'retain-as-is',
    },
  ]);

export interface DrawerManualGroupRetentionHotInput {
  readonly isTmuxGroup: boolean;
  readonly coveredByExplicitBackendKey: boolean;
  readonly coveredByResolvedBackendKey: boolean;
  readonly coveredByRelaySessionNames: boolean;
  readonly coveredByRelayHost: boolean;
  readonly rexShadowMatchCount: number;
  readonly postShadowFilterSessionCount: number;
}

interface ClassifiedDrawerManualGroupFacts {
  readonly coveredByLiveRelayCatalog: boolean;
  readonly isTmuxGroup: boolean;
  readonly hasPostFilterSessions: boolean;
  readonly hasRexShadowsToStrip: boolean;
}

export const DRAWER_MANUAL_GROUP_RETENTION_CHIPS: CompositeChip<
  readonly DrawerManualGroupRetentionRow[],
  DrawerManualGroupRetentionHotInput,
  DrawerManualGroupDisposition
> = bindTypedChips(
  'terminal_drawer_projection.manual_group_retention.chips',
  'drawer_manual_group_facts',
  'drawer_manual_group_disposition',
  [
    chip<
      readonly DrawerManualGroupRetentionRow[],
      DrawerManualGroupRetentionHotInput,
      ClassifiedDrawerManualGroupFacts
    >(
      'classify_drawer_manual_group_facts',
      'drawer_manual_group_facts',
      'classified_drawer_manual_group_facts',
      'Pure',
      (_table, input) => ({
        coveredByLiveRelayCatalog:
          input.coveredByExplicitBackendKey
          || input.coveredByResolvedBackendKey
          || input.coveredByRelaySessionNames
          || (input.isTmuxGroup && input.coveredByRelayHost),
        isTmuxGroup: input.isTmuxGroup,
        hasPostFilterSessions: input.postShadowFilterSessionCount > 0,
        hasRexShadowsToStrip: input.isTmuxGroup && input.rexShadowMatchCount > 0,
      }),
    ),
    chip<
      readonly DrawerManualGroupRetentionRow[],
      ClassifiedDrawerManualGroupFacts,
      DrawerManualGroupDisposition
    >(
      'decide_drawer_manual_group_disposition',
      'classified_drawer_manual_group_facts',
      'drawer_manual_group_disposition',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.coveredByLiveRelayCatalog
              === facts.coveredByLiveRelayCatalog
            && (
              candidate.isTmuxGroup === undefined
              || candidate.isTmuxGroup === facts.isTmuxGroup
            )
            && (
              candidate.hasPostFilterSessions === undefined
              || candidate.hasPostFilterSessions === facts.hasPostFilterSessions
            )
            && (
              candidate.hasRexShadowsToStrip === undefined
              || candidate.hasRexShadowsToStrip === facts.hasRexShadowsToStrip
            ),
        ).disposition,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 3. Session Drawer Active Process Fallback Row Gate
//    Chip Spec §2.1 Cold Slot = readonly DrawerActiveFallbackRow[]
// ---------------------------------------------------------------------------

export interface DrawerActiveFallbackRow {
  readonly remoteCatalogIsEmpty: boolean;
  readonly hasUncoveredActiveSession: boolean | undefined;
  readonly isOpenNamedSession: boolean | undefined;
  readonly admitFallbackRow: boolean;
}

// @table:decisions module=terminal_drawer_projection_chips object=SessionDrawerActiveFallbackRowPolicy
export const DRAWER_ACTIVE_FALLBACK_ROW_TABLE: readonly DrawerActiveFallbackRow[] =
  Object.freeze([
    {
      remoteCatalogIsEmpty: false,
      hasUncoveredActiveSession: undefined,
      isOpenNamedSession: undefined,
      admitFallbackRow: false,
    },
    {
      remoteCatalogIsEmpty: true,
      hasUncoveredActiveSession: false,
      isOpenNamedSession: undefined,
      admitFallbackRow: false,
    },
    {
      remoteCatalogIsEmpty: true,
      hasUncoveredActiveSession: true,
      isOpenNamedSession: false,
      admitFallbackRow: false,
    },
    {
      remoteCatalogIsEmpty: true,
      hasUncoveredActiveSession: true,
      isOpenNamedSession: true,
      admitFallbackRow: true,
    },
  ]);

export interface DrawerActiveFallbackRowHotInput {
  readonly catalogItemCount: number;
  readonly hasActiveSession: boolean;
  readonly activeAlreadyInCatalog: boolean;
  readonly trimmedSessionNameLength: number;
  readonly activeSessionState?: string | null;
}

interface ClassifiedDrawerActiveFallbackFacts {
  readonly remoteCatalogIsEmpty: boolean;
  readonly hasUncoveredActiveSession: boolean;
  readonly isOpenNamedSession: boolean;
}

export const DRAWER_ACTIVE_FALLBACK_ROW_CHIPS: CompositeChip<
  readonly DrawerActiveFallbackRow[],
  DrawerActiveFallbackRowHotInput,
  boolean
> = bindTypedChips(
  'terminal_drawer_projection.active_fallback_row.chips',
  'drawer_active_fallback_facts',
  'drawer_active_fallback_admitted',
  [
    chip<
      readonly DrawerActiveFallbackRow[],
      DrawerActiveFallbackRowHotInput,
      ClassifiedDrawerActiveFallbackFacts
    >(
      'classify_drawer_active_fallback_facts',
      'drawer_active_fallback_facts',
      'classified_drawer_active_fallback_facts',
      'Pure',
      (_table, input) => ({
        remoteCatalogIsEmpty: input.catalogItemCount === 0,
        hasUncoveredActiveSession:
          input.hasActiveSession && !input.activeAlreadyInCatalog,
        isOpenNamedSession:
          input.trimmedSessionNameLength > 0
          && input.activeSessionState !== 'closed',
      }),
    ),
    chip<
      readonly DrawerActiveFallbackRow[],
      ClassifiedDrawerActiveFallbackFacts,
      boolean
    >(
      'decide_drawer_active_fallback_row',
      'classified_drawer_active_fallback_facts',
      'drawer_active_fallback_admitted',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.remoteCatalogIsEmpty === facts.remoteCatalogIsEmpty
            && (
              candidate.hasUncoveredActiveSession === undefined
              || candidate.hasUncoveredActiveSession
                === facts.hasUncoveredActiveSession
            )
            && (
              candidate.isOpenNamedSession === undefined
              || candidate.isOpenNamedSession === facts.isOpenNamedSession
            ),
        ).admitFallbackRow,
    ),
  ],
);

// ---------------------------------------------------------------------------
// 4. Session Drawer Host Filter Summary Accounting Bucket Policy
//    Chip Spec §2.1 Cold Slot = readonly DrawerHostSummaryBucketRow[]
// ---------------------------------------------------------------------------

export type DrawerHostSummaryBucket =
  | 'count-hidden'
  | 'count-role-filtered'
  | 'count-visible';

export interface DrawerHostSummaryBucketRow {
  readonly hiddenBySessionName: boolean;
  readonly matchesRoleVisibilityMode: boolean | undefined;
  readonly bucket: DrawerHostSummaryBucket;
}

// @table:decisions module=terminal_drawer_projection_chips object=SessionDrawerHostFilterSummaryPolicy
export const DRAWER_HOST_SUMMARY_BUCKET_TABLE: readonly DrawerHostSummaryBucketRow[] =
  Object.freeze([
    {
      hiddenBySessionName: true,
      matchesRoleVisibilityMode: undefined,
      bucket: 'count-hidden',
    },
    {
      hiddenBySessionName: false,
      matchesRoleVisibilityMode: false,
      bucket: 'count-role-filtered',
    },
    {
      hiddenBySessionName: false,
      matchesRoleVisibilityMode: true,
      bucket: 'count-visible',
    },
  ]);

export interface DrawerHostSummaryBucketHotInput {
  readonly trimmedSessionNameLength: number;
  readonly isExplicitlyHiddenName: boolean;
  readonly matchesRoleVisibilityMode: boolean;
}

interface ClassifiedDrawerHostSummaryFacts {
  readonly hiddenBySessionName: boolean;
  readonly matchesRoleVisibilityMode: boolean;
}

export const DRAWER_HOST_SUMMARY_BUCKET_CHIPS: CompositeChip<
  readonly DrawerHostSummaryBucketRow[],
  DrawerHostSummaryBucketHotInput,
  DrawerHostSummaryBucket
> = bindTypedChips(
  'terminal_drawer_projection.host_summary_bucket.chips',
  'drawer_host_summary_facts',
  'drawer_host_summary_bucket',
  [
    chip<
      readonly DrawerHostSummaryBucketRow[],
      DrawerHostSummaryBucketHotInput,
      ClassifiedDrawerHostSummaryFacts
    >(
      'classify_drawer_host_summary_facts',
      'drawer_host_summary_facts',
      'classified_drawer_host_summary_facts',
      'Pure',
      (_table, input) => ({
        hiddenBySessionName:
          input.trimmedSessionNameLength > 0 && input.isExplicitlyHiddenName,
        matchesRoleVisibilityMode: input.matchesRoleVisibilityMode,
      }),
    ),
    chip<
      readonly DrawerHostSummaryBucketRow[],
      ClassifiedDrawerHostSummaryFacts,
      DrawerHostSummaryBucket
    >(
      'decide_drawer_host_summary_bucket',
      'classified_drawer_host_summary_facts',
      'drawer_host_summary_bucket',
      'Pure',
      (table, facts) =>
        decideRow(
          table,
          (candidate) =>
            candidate.hiddenBySessionName === facts.hiddenBySessionName
            && (
              candidate.matchesRoleVisibilityMode === undefined
              || candidate.matchesRoleVisibilityMode
                === facts.matchesRoleVisibilityMode
            ),
        ).bucket,
    ),
  ],
);
