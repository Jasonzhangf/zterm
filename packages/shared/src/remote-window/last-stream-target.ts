// @policy-table
import type { RemoteWindowStreamTargetManifest } from '../connection/remote-window-protocol';
import { createStorageSchemaTable, type StorageLike } from '../fsm/storage-schema-table';
import { isDesktopDisplayTarget } from './remote-window-semantics';
import { evalNetworkWasm } from './zterm-network-wasm';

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
return (!raw) ? (() => { return {}; })() : (() => {
const parsed = JSON.parse(raw) as unknown;
return (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) ? (() => {
        throw new TypeError('corrupt remembered stream target map');
      })() : (() => {
return parsed as Record<string, RememberedStreamTarget>;
})();
})();
},
    serialize: (store: Record<string, RememberedStreamTarget>) => JSON.stringify(store),
  },
});

export function readRememberedStreamTarget(
  hostKey: string | null | undefined,
  storageOverride?: StorageLike | null,
): RememberedStreamTarget | null {
const key = normalizeKey(hostKey);
return (!key) ? (() => { return null; })() : (() => {
const entry = LAST_STREAM_TARGET_STORAGE_TABLE.byHost.read(storageOverride)[key];
return entry && typeof entry.streamTargetId === 'string' && entry.streamTargetId ? entry : null;
})();
}

export function isEphemeralVirtualDisplayTarget(
  target: {
    readonly streamTargetId?: string | null;
    readonly appBundleId?: string | null;
    readonly videoTarget?: { readonly appBundleId?: string | null; readonly windowId?: string | null } | null;
  } | null | undefined,
): boolean {
  const bundleId = target?.videoTarget?.appBundleId ?? target?.appBundleId ?? '';
  const windowId = target?.videoTarget?.windowId ?? '';
  const streamTargetId = target?.streamTargetId ?? '';
  return bundleId === 'com.zterm.virtual-display'
    || windowId.startsWith('display:virtual:')
    || streamTargetId.includes('display:virtual:');
}

export function writeRememberedStreamTarget(
  hostKey: string | null | undefined,
  target: RemoteWindowStreamTargetManifest | null | undefined,
  storageOverride?: StorageLike | null,
): boolean {
const key = normalizeKey(hostKey);
return (!key || !target?.streamTargetId || isEphemeralVirtualDisplayTarget(target)) ? (() => { return false; })() : (() => {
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
})();
}

export interface CanonicalAppQuery {
  readonly targetRef?: string;
  readonly appBundleId?: string;
  readonly appName?: string;
  readonly ownerName?: string;
  readonly title?: string;
}

function evalAppName(
  rawNameOrOwner: string | null | undefined,
  bundleId: string | null | undefined,
  normalize: boolean,
): string {
  return evalNetworkWasm<
    { rawNameOrOwner?: string | null; bundleId?: string | null; normalize: boolean },
    { value: string }
  >('window_app_name', {
    rawNameOrOwner: rawNameOrOwner ?? null,
    bundleId: bundleId ?? null,
    normalize,
  }).value;
}

/** Extract stable display name for an app from ownerName/appName/formatted title. */
export function extractCanonicalAppName(
  rawNameOrOwner?: string | null,
  bundleId?: string | null,
): string {
  return evalAppName(rawNameOrOwner, bundleId, false);
}

/** Normalize app name/bundle into a cross-machine, restart-stable comparison key. */
export function normalizeCanonicalAppName(
  rawNameOrOwner?: string | null,
  bundleId?: string | null,
): string {
  return evalAppName(rawNameOrOwner, bundleId, true);
}

/**
 * Compare whether a saved app query and a live window query refer to the same application.
 * Returns `true` / `false` when explicit app identity exists, or `undefined` when ambiguous.
 */
export function canonicalAppIdentityMatches(
  saved: CanonicalAppQuery,
  current: CanonicalAppQuery,
): boolean | undefined {
  return evalNetworkWasm<
    { saved: CanonicalAppQuery; current: CanonicalAppQuery },
    { result?: boolean }
  >('window_app_identity_matches', { saved, current }).result;
}

export interface ResolveCanonicalAppTargetOptions {
  readonly saved: CanonicalAppQuery & { readonly targetRef?: string };
  readonly targets: readonly RemoteWindowStreamTargetManifest[];
  readonly reserved?: ReadonlySet<string>;
}

/**
 * Resolve a saved app/window descriptor against live daemon targets without relying
 * on runtime `pid:wid`. Ranks non-minimized windows and window-title hints first.
 */
export function resolveCanonicalAppTarget(
  options: ResolveCanonicalAppTargetOptions,
): RemoteWindowStreamTargetManifest | null {
  const outcome = evalNetworkWasm<
    {
      saved: CanonicalAppQuery;
      targets: readonly RemoteWindowStreamTargetManifest[];
      reserved: string[];
    },
    { targetIndex?: number }
  >('window_app_target_resolve', {
    saved: options.saved,
    targets: options.targets,
    reserved: [...(options.reserved ?? [])],
  });
  return typeof outcome.targetIndex === 'number'
    ? options.targets[outcome.targetIndex] ?? null
    : null;
}

export type UniqueTargetMatchOutcome =
  | { readonly status: 'matched'; readonly target: RemoteWindowStreamTargetManifest; readonly ruleId: string }
  | { readonly status: 'ambiguous'; readonly candidates: readonly RemoteWindowStreamTargetManifest[]; readonly ruleId: string }
  | { readonly status: 'none' };

type RawTargetMatchOutcome = {
  status: 'matched' | 'ambiguous' | 'none';
  targetIndex?: number;
  candidateIndices?: number[];
  ruleId?: string;
};

function evaluateUniqueTargetMatch(
  kind: 'remembered' | 'saved',
  targets: readonly RemoteWindowStreamTargetManifest[],
  query: RememberedStreamTarget | SavedStreamSessionTargetQuery | null | undefined,
): UniqueTargetMatchOutcome {
const outcome = evalNetworkWasm<
    {
      kind: 'remembered' | 'saved';
      targets: readonly RemoteWindowStreamTargetManifest[];
      query: RememberedStreamTarget | SavedStreamSessionTargetQuery | null;
    },
    RawTargetMatchOutcome
  >('window_target_match', { kind, targets, query: query ?? null });
return (outcome.status === 'matched' && typeof outcome.targetIndex === 'number') ? (() => {
const target = targets[outcome.targetIndex];
return (target) ? (() => {
      return { status: 'matched', target, ruleId: outcome.ruleId ?? '' };
    })() : (() => {
return { status: 'none' };
})();
})() : (outcome.status === 'ambiguous' && outcome.ruleId) ? (() => {
    return {
      status: 'ambiguous',
      candidates: (outcome.candidateIndices ?? [])
        .map((index) => targets[index])
        .filter((target): target is RemoteWindowStreamTargetManifest => Boolean(target)),
      ruleId: outcome.ruleId,
    };
  })() : (() => {
return { status: 'none' };
})();
}

export function resolveRememberedStreamTargetOutcome(
  targets: readonly RemoteWindowStreamTargetManifest[],
  remembered: RememberedStreamTarget | null | undefined,
): UniqueTargetMatchOutcome {
  return evaluateUniqueTargetMatch('remembered', targets, remembered);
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
  return evaluateUniqueTargetMatch('saved', targets, query);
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
const outcome = evalNetworkWasm<
    {
      targets: readonly RemoteWindowStreamTargetManifest[];
      activeTargetId?: string | null;
      remembered?: RememberedStreamTarget | null;
      explicitlyStopped?: boolean;
      allowDefaultFallback?: boolean;
      hasDefaultPicker: boolean;
    },
    { op: string; targetIndex?: number }
  >('window_selection_decision', {
    targets,
    activeTargetId: activeTargetId ?? null,
    remembered: remembered ?? null,
    explicitlyStopped: Boolean(explicitlyStopped),
    allowDefaultFallback: Boolean(allowDefaultFallback),
    hasDefaultPicker: Boolean(pickDefaultTarget),
  });
return (outcome.op === 'select_default_target' && pickDefaultTarget) ? (() => {
    return pickDefaultTarget(targets);
  })() : (() => {
return typeof outcome.targetIndex === 'number'
    ? targets[outcome.targetIndex] ?? null
    : null;
})();
}
