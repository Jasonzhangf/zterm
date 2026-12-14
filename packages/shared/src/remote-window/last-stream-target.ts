import type { RemoteWindowStreamTargetManifest } from '../connection/remote-window-protocol';
import { createStorageSchemaTable, type StorageLike } from '../fsm/storage-schema-table';
import { isDesktopDisplayTarget } from './remote-window-semantics';
import { decideRow, lookupRow } from '../fsm/table-engine';

export const LAST_STREAM_TARGET_STORAGE_KEY = 'zterm:last-stream-target-by-host:v1';

export interface RememberedStreamTarget {
  streamTargetId: string;
  appBundleId?: string;
  ownerName?: string;
  title?: string;
  isDesktop?: boolean;
  updatedAtMs: number;
}

export interface SavedStreamSessionTargetQuery {
  readonly streamTargetId: string;
  readonly appBundleId?: string;
  readonly title?: string;
}

function normalizeKey(raw: string | null | undefined): string {
  return (raw || '').trim().toLowerCase();
}

export const LAST_STREAM_TARGET_STORAGE_TABLE = createStorageSchemaTable({
  byHost: {
    kind: 'custom',
    key: LAST_STREAM_TARGET_STORAGE_KEY,
    fallback: {} as Record<string, RememberedStreamTarget>,
    parse: (raw): Record<string, RememberedStreamTarget> => {
      if (!raw) return {};
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new TypeError('corrupt remembered stream target map');
      }
      return parsed as Record<string, RememberedStreamTarget>;
    },
    serialize: (store: Record<string, RememberedStreamTarget>) => JSON.stringify(store),
  },
});

export function readRememberedStreamTarget(
  hostKey: string | null | undefined,
  storageOverride?: StorageLike | null,
): RememberedStreamTarget | null {
  const key = normalizeKey(hostKey);
  if (!key) return null;
  const entry = LAST_STREAM_TARGET_STORAGE_TABLE.byHost.read(storageOverride)[key];
  return entry && typeof entry.streamTargetId === 'string' && entry.streamTargetId ? entry : null;
}

export function writeRememberedStreamTarget(
  hostKey: string | null | undefined,
  target: RemoteWindowStreamTargetManifest | null | undefined,
  storageOverride?: StorageLike | null,
): boolean {
  const key = normalizeKey(hostKey);
  if (!key || !target?.streamTargetId) return false;
  return LAST_STREAM_TARGET_STORAGE_TABLE.byHost.update(
    (current) => ({
      ...current,
      [key]: {
        streamTargetId: target.streamTargetId,
        appBundleId: target.videoTarget?.appBundleId?.trim() || undefined,
        ownerName: target.videoTarget?.ownerName?.trim() || undefined,
        title: target.videoTarget?.title?.trim() || undefined,
        isDesktop: isDesktopDisplayTarget(target),
        updatedAtMs: Date.now(),
      },
    }),
    storageOverride,
  );
}

// @table:decisions object=StreamTargetRecoveryPolicy module=last-stream-target
export const STREAM_TARGET_RECOVERY_DECISION_TABLE = [
  { state: 'recovering', fact: 'explicitlyStopped', op: 'suppress_auto_select' },
  { state: 'recovering', fact: 'hasExactListedActiveTarget', op: 'keep_active_target' },
  { state: 'recovering', fact: 'hasUniqueRememberedMatch', op: 'select_remembered_target' },
  { state: 'recovering', fact: 'hasAmbiguousRememberedCandidates', op: 'await_user_selection' },
  { state: 'recovering', fact: 'allowDefaultTarget', op: 'select_default_target' },
  { state: 'recovering', fact: 'noMatch', op: 'await_user_selection' },
] as const;

type MatchRule<TQuery> = {
  readonly id: string;
  readonly match: (target: RemoteWindowStreamTargetManifest, query: TQuery) => boolean;
};

const REMEMBERED_TARGET_MATCH_TABLE: readonly MatchRule<RememberedStreamTarget>[] = [
  {
    id: 'exact-id',
    match: (t, r) => t.streamTargetId === r.streamTargetId,
  },
  {
    id: 'desktop-display',
    match: (t, r) => Boolean(r.isDesktop) && isDesktopDisplayTarget(t),
  },
  {
    id: 'owner-and-title',
    match: (t, r) => {
      const ro = normalizeKey(r.ownerName);
      const rb = normalizeKey(r.appBundleId);
      const rt = normalizeKey(r.title);
      if (!rt) return false;
      const sameApp = (ro && normalizeKey(t.videoTarget?.ownerName) === ro)
        || (rb && normalizeKey(t.videoTarget?.appBundleId) === rb);
      return Boolean(sameApp) && normalizeKey(t.videoTarget?.title) === rt;
    },
  },
  {
    id: 'owner-only',
    match: (t, r) => {
      if (r.isDesktop) return false;
      const ro = normalizeKey(r.ownerName);
      const rb = normalizeKey(r.appBundleId);
      return Boolean(
        (ro && normalizeKey(t.videoTarget?.ownerName) === ro)
        || (rb && normalizeKey(t.videoTarget?.appBundleId) === rb),
      );
    },
  },
];

const SAVED_SESSION_TARGET_MATCH_TABLE: readonly MatchRule<SavedStreamSessionTargetQuery>[] = [
  {
    id: 'exact-id',
    match: (t, q) => t.streamTargetId === q.streamTargetId,
  },
  {
    id: 'bundle-and-title',
    match: (t, q) => {
      const qb = normalizeKey(q.appBundleId);
      const qt = normalizeKey(q.title);
      return Boolean(qb && qt)
        && normalizeKey(t.videoTarget?.appBundleId) === qb
        && normalizeKey(t.videoTarget?.title) === qt;
    },
  },
  {
    id: 'bundle-only',
    match: (t, q) => {
      const qb = normalizeKey(q.appBundleId);
      return Boolean(qb) && normalizeKey(t.videoTarget?.appBundleId) === qb;
    },
  },
];

export type UniqueTargetMatchOutcome =
  | { readonly status: 'matched'; readonly target: RemoteWindowStreamTargetManifest; readonly ruleId: string }
  | { readonly status: 'ambiguous'; readonly candidates: readonly RemoteWindowStreamTargetManifest[]; readonly ruleId: string }
  | { readonly status: 'none' };

function evaluateUniqueTargetMatch<TQuery>(
  targets: readonly RemoteWindowStreamTargetManifest[],
  query: TQuery | null | undefined,
  rules: readonly MatchRule<TQuery>[],
): UniqueTargetMatchOutcome {
  if (!query || targets.length === 0) return { status: 'none' };
  const tiers = rules.map(rule => ({
    ruleId: rule.id, matches: targets.filter(target => rule.match(target, query)),
  }));
  const tier = lookupRow(tiers, row => row.matches.length > 0, 'ordered');
  if (!tier) return { status: 'none' };
  return tier.matches.length === 1
    ? { status: 'matched', target: tier.matches[0]!, ruleId: tier.ruleId }
    : { status: 'ambiguous', candidates: tier.matches, ruleId: tier.ruleId };
}

export function resolveRememberedStreamTargetOutcome(
  targets: readonly RemoteWindowStreamTargetManifest[],
  remembered: RememberedStreamTarget | null | undefined,
): UniqueTargetMatchOutcome {
  return evaluateUniqueTargetMatch(targets, remembered, REMEMBERED_TARGET_MATCH_TABLE);
}

/**
 * Matches a remembered target only when the winning priority tier yields a
 * unique candidate. Multiple same-app windows return `null` deterministically
 * (independent of input list order) so the UI awaits explicit user selection.
 */
export function matchRememberedStreamTarget(
  targets: readonly RemoteWindowStreamTargetManifest[],
  remembered: RememberedStreamTarget | null | undefined,
): RemoteWindowStreamTargetManifest | null {
  const outcome = resolveRememberedStreamTargetOutcome(targets, remembered);
  return outcome.status === 'matched' ? outcome.target : null;
}

export function resolveSavedStreamSessionTargetOutcome(
  targets: readonly RemoteWindowStreamTargetManifest[],
  query: SavedStreamSessionTargetQuery | null | undefined,
): UniqueTargetMatchOutcome {
  return evaluateUniqueTargetMatch(targets, query, SAVED_SESSION_TARGET_MATCH_TABLE);
}

export function matchSavedStreamSessionTarget(
  targets: readonly RemoteWindowStreamTargetManifest[],
  query: SavedStreamSessionTargetQuery | null | undefined,
): RemoteWindowStreamTargetManifest | null {
  const outcome = resolveSavedStreamSessionTargetOutcome(targets, query);
  return outcome.status === 'matched' ? outcome.target : null;
}

export function resolveStreamTargetSelectionDecision(options: {
  readonly targets: readonly RemoteWindowStreamTargetManifest[];
  readonly activeTargetId?: string | null;
  readonly remembered?: RememberedStreamTarget | null;
  readonly explicitlyStopped?: boolean;
  readonly allowDefaultFallback?: boolean;
  readonly pickDefaultTarget?: (targets: readonly RemoteWindowStreamTargetManifest[]) => RemoteWindowStreamTargetManifest | null;
}): RemoteWindowStreamTargetManifest | null {
  const { targets, activeTargetId, remembered, explicitlyStopped, allowDefaultFallback, pickDefaultTarget } = options;
  const listedActive = activeTargetId
    ? targets.find((t) => t.streamTargetId === activeTargetId) ?? null
    : null;
  const rememberedOutcome = resolveRememberedStreamTargetOutcome(targets, remembered);
  const facts = {
    explicitlyStopped: Boolean(explicitlyStopped),
    hasExactListedActiveTarget: listedActive !== null,
    hasUniqueRememberedMatch: rememberedOutcome.status === 'matched',
    hasAmbiguousRememberedCandidates: rememberedOutcome.status === 'ambiguous',
    allowDefaultTarget: Boolean(allowDefaultFallback && pickDefaultTarget),
    noMatch: true,
  };
  const op = decideRow(STREAM_TARGET_RECOVERY_DECISION_TABLE, row => facts[row.fact], 'ordered').op;
  if (op === 'keep_active_target') return listedActive;
  if (op === 'select_remembered_target' && rememberedOutcome.status === 'matched') return rememberedOutcome.target;
  if (op === 'select_default_target' && pickDefaultTarget) return pickDefaultTarget(targets);
  return null;
}
