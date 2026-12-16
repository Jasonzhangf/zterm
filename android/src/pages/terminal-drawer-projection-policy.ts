import {
  decideRow,
} from '@zterm/shared';

// ---------------------------------------------------------------------------
// 1. Session Drawer Relay Catalog Backend Inference Policy
//    Table-driven UI policy (direct decideRow)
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

// @table:decisions module=terminal_drawer_projection_policy object=SessionDrawerCatalogBackendInferencePolicy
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

export function decideDrawerCatalogBackendInfer(
  table: readonly DrawerCatalogBackendInferRow[],
  input: DrawerCatalogBackendInferHotInput,
): DrawerCatalogTerminalBackend {
  const stage0: ClassifiedDrawerCatalogBackendFacts = ((input: DrawerCatalogBackendInferHotInput): ClassifiedDrawerCatalogBackendFacts => ({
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
      }))(input);
  return ((table: readonly DrawerCatalogBackendInferRow[], facts: ClassifiedDrawerCatalogBackendFacts): DrawerCatalogTerminalBackend => decideRow(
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
        ).resolvedBackend)(table, stage0);
}

// ---------------------------------------------------------------------------
// 2. Session Drawer Manual History Group Deduplication & Shadow Prune Policy
//    Table-driven UI policy (direct decideRow)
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

// @table:decisions module=terminal_drawer_projection_policy object=SessionDrawerManualHistoryGroupPolicy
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

export function decideDrawerManualGroupRetention(
  table: readonly DrawerManualGroupRetentionRow[],
  input: DrawerManualGroupRetentionHotInput,
): DrawerManualGroupDisposition {
  const stage0: ClassifiedDrawerManualGroupFacts = ((input: DrawerManualGroupRetentionHotInput): ClassifiedDrawerManualGroupFacts => ({
        coveredByLiveRelayCatalog:
          input.coveredByExplicitBackendKey
          || input.coveredByResolvedBackendKey
          || input.coveredByRelaySessionNames
          || (input.isTmuxGroup && input.coveredByRelayHost),
        isTmuxGroup: input.isTmuxGroup,
        hasPostFilterSessions: input.postShadowFilterSessionCount > 0,
        hasRexShadowsToStrip: input.isTmuxGroup && input.rexShadowMatchCount > 0,
      }))(input);
  return ((table: readonly DrawerManualGroupRetentionRow[], facts: ClassifiedDrawerManualGroupFacts): DrawerManualGroupDisposition => decideRow(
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
        ).disposition)(table, stage0);
}

// ---------------------------------------------------------------------------
// 3. Session Drawer Active Process Fallback Row Gate
//    Table-driven UI policy (direct decideRow)
// ---------------------------------------------------------------------------

export interface DrawerActiveFallbackRow {
  readonly remoteCatalogIsEmpty: boolean;
  readonly hasUncoveredActiveSession: boolean | undefined;
  readonly isOpenNamedSession: boolean | undefined;
  readonly admitFallbackRow: boolean;
}

// @table:decisions module=terminal_drawer_projection_policy object=SessionDrawerActiveFallbackRowPolicy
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

export function decideDrawerActiveFallbackRow(
  table: readonly DrawerActiveFallbackRow[],
  input: DrawerActiveFallbackRowHotInput,
): boolean {
  const stage0: ClassifiedDrawerActiveFallbackFacts = ((input: DrawerActiveFallbackRowHotInput): ClassifiedDrawerActiveFallbackFacts => ({
        remoteCatalogIsEmpty: input.catalogItemCount === 0,
        hasUncoveredActiveSession:
          input.hasActiveSession && !input.activeAlreadyInCatalog,
        isOpenNamedSession:
          input.trimmedSessionNameLength > 0
          && input.activeSessionState !== 'closed',
      }))(input);
  return ((table: readonly DrawerActiveFallbackRow[], facts: ClassifiedDrawerActiveFallbackFacts): boolean => decideRow(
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
        ).admitFallbackRow)(table, stage0);
}

// ---------------------------------------------------------------------------
// 4. Session Drawer Host Filter Summary Accounting Bucket Policy
//    Table-driven UI policy (direct decideRow)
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

// @table:decisions module=terminal_drawer_projection_policy object=SessionDrawerHostFilterSummaryPolicy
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

export function decideDrawerHostSummaryBucket(
  table: readonly DrawerHostSummaryBucketRow[],
  input: DrawerHostSummaryBucketHotInput,
): DrawerHostSummaryBucket {
  const stage0: ClassifiedDrawerHostSummaryFacts = ((input: DrawerHostSummaryBucketHotInput): ClassifiedDrawerHostSummaryFacts => ({
        hiddenBySessionName:
          input.trimmedSessionNameLength > 0 && input.isExplicitlyHiddenName,
        matchesRoleVisibilityMode: input.matchesRoleVisibilityMode,
      }))(input);
  return ((table: readonly DrawerHostSummaryBucketRow[], facts: ClassifiedDrawerHostSummaryFacts): DrawerHostSummaryBucket => decideRow(
          table,
          (candidate) =>
            candidate.hiddenBySessionName === facts.hiddenBySessionName
            && (
              candidate.matchesRoleVisibilityMode === undefined
              || candidate.matchesRoleVisibilityMode
                === facts.matchesRoleVisibilityMode
            ),
        ).bucket)(table, stage0);
}
