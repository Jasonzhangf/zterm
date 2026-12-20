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

export interface CanonicalAppQuery {
  readonly targetRef?: string;
  readonly appBundleId?: string;
  readonly appName?: string;
  readonly ownerName?: string;
  readonly title?: string;
}

interface CanonicalAppAliasRule {
  readonly canonicalKey: string;
  readonly canonicalName: string;
  readonly aliases: readonly string[];
  readonly bundleIds: readonly string[];
}

export const CANONICAL_APP_NAME_ALIAS_TABLE: readonly CanonicalAppAliasRule[] = [
  {
    canonicalKey: 'antigravity',
    canonicalName: 'Antigravity',
    aliases: ['antigravity', 'anti gravity', 'anti-gravity', 'anti_gravity'],
    bundleIds: ['com.google.antigravity', 'com.antigravity.app'],
  },
  {
    canonicalKey: 'gemini-desktop',
    canonicalName: 'Gemini Desktop',
    aliases: ['gemini', 'gemini desktop', 'gemini-desktop', 'google gemini'],
    bundleIds: ['com.google.gemini', 'com.gemini.desktop'],
  },
  {
    canonicalKey: 'google-chrome',
    canonicalName: 'Google Chrome',
    aliases: ['google chrome', 'chrome', 'google-chrome', 'chromium', 'google-chrome-stable'],
    bundleIds: ['com.google.chrome', 'org.chromium.chromium', 'google-chrome', 'chromium'],
  },
  {
    canonicalKey: 'iterm2',
    canonicalName: 'iTerm',
    aliases: ['iterm', 'iterm2', 'iterm 2'],
    bundleIds: ['com.googlecode.iterm2'],
  },
  {
    canonicalKey: 'wechat',
    canonicalName: 'WeChat',
    aliases: ['wechat', 'weixin', '微信'],
    bundleIds: ['com.tencent.xinwechat'],
  },
  {
    canonicalKey: 'visual-studio-code',
    canonicalName: 'Visual Studio Code',
    aliases: ['visual studio code', 'vscode', 'vs code', 'code'],
    bundleIds: ['com.microsoft.vscode', 'code'],
  },
  {
    canonicalKey: 'zterm',
    canonicalName: 'ZTerm',
    aliases: ['zterm', 'zterm mac', 'zterm-mac'],
    bundleIds: ['com.zterm.mac', 'com.jsonstudio.zterm'],
  },
  {
    canonicalKey: 'cursor',
    canonicalName: 'Cursor',
    aliases: ['cursor'],
    bundleIds: ['com.todesktop.230313mzl4w4u92', 'cursor'],
  },
  {
    canonicalKey: 'finder',
    canonicalName: 'Finder',
    aliases: ['finder', '访达'],
    bundleIds: ['com.apple.finder'],
  },
  {
    canonicalKey: 'deepseek-harness',
    canonicalName: 'DeepSeek Harness',
    aliases: ['deepseek harness', 'deepseek-harness'],
    bundleIds: [],
  },
];

function cleanAppNameCandidate(value?: string | null): string {
  let trimmed = value?.trim() ?? '';
  if (!trimmed) return '';
  if (trimmed.includes(' · ')) {
    trimmed = trimmed.split(' · ')[0]?.trim() ?? '';
  }
  trimmed = trimmed.replace(/\.(app|exe)$/i, '').trim();
  return trimmed;
}

function collapseAppToken(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
}

function lookupCanonicalAppRule(
  appNameOrOwner?: string | null,
  bundleId?: string | null,
): CanonicalAppAliasRule | undefined {
  const rawBundle = bundleId?.trim().toLowerCase() ?? '';
  const cleanedBundle = rawBundle === 'unknown-app' ? '' : rawBundle;
  if (cleanedBundle) {
    const byBundle = CANONICAL_APP_NAME_ALIAS_TABLE.find(rule =>
      rule.bundleIds.includes(cleanedBundle));
    if (byBundle) return byBundle;
  }
  const cleanedName = cleanAppNameCandidate(appNameOrOwner);
  if (!cleanedName) return undefined;
  const collapsed = collapseAppToken(cleanedName);
  const compact = collapsed.replace(/\s+/g, '');
  return CANONICAL_APP_NAME_ALIAS_TABLE.find(rule =>
    rule.aliases.some(alias => {
      const a = collapseAppToken(alias);
      return a === collapsed || a.replace(/\s+/g, '') === compact;
    }),
  );
}

/** Extract stable display name for an app from ownerName/appName/formatted title. */
export function extractCanonicalAppName(
  rawNameOrOwner?: string | null,
  bundleId?: string | null,
): string {
  const cleaned = cleanAppNameCandidate(rawNameOrOwner);
  if (!cleaned) {
    const byBundle = lookupCanonicalAppRule(undefined, bundleId);
    return byBundle?.canonicalName ?? '';
  }
  if (/^(?:app-window:\d+:|display:|composite:|browser:auto)/i.test(cleaned)) {
    const byBundle = lookupCanonicalAppRule(undefined, bundleId);
    return byBundle?.canonicalName ?? '';
  }
  return cleaned;
}

/** Normalize app name/bundle into a cross-machine, restart-stable comparison key. */
export function normalizeCanonicalAppName(
  rawNameOrOwner?: string | null,
  bundleId?: string | null,
): string {
  const rule = lookupCanonicalAppRule(rawNameOrOwner, bundleId);
  if (rule) return rule.canonicalKey;
  const cleaned = extractCanonicalAppName(rawNameOrOwner, bundleId);
  if (!cleaned) return '';
  return collapseAppToken(cleaned).replace(/\s+/g, '-');
}

function extractTailOwnerFromTitle(title?: string | null): string {
  const raw = title?.trim() ?? '';
  if (!raw) return '';
  const emIdx = raw.lastIndexOf(' — ');
  if (emIdx >= 0) return raw.slice(emIdx + 3).trim();
  const dashIdx = raw.lastIndexOf(' - ');
  if (dashIdx >= 0) return raw.slice(dashIdx + 3).trim();
  return '';
}

function isNonAppWindowRef(ref?: string | null): boolean {
  return Boolean(ref && /^(?:app-window:0:|display:|desktop:)/.test(ref));
}

/**
 * Compare whether a saved app query and a live window query refer to the same application.
 * Returns `true` / `false` when explicit app identity exists, or `undefined` when ambiguous.
 */
export function canonicalAppIdentityMatches(
  saved: CanonicalAppQuery,
  current: CanonicalAppQuery,
): boolean | undefined {
  if (isNonAppWindowRef(saved.targetRef) || isNonAppWindowRef(current.targetRef)) {
    return undefined;
  }
  const rawSavedBundle = saved.appBundleId?.trim().toLowerCase() ?? '';
  const rawCurrentBundle = current.appBundleId?.trim().toLowerCase() ?? '';
  const savedBundle = rawSavedBundle === 'unknown-app' ? '' : rawSavedBundle;
  const currentBundle = rawCurrentBundle === 'unknown-app' ? '' : rawCurrentBundle;
  const savedExplicitRaw = saved.appName?.trim()
    || saved.ownerName?.trim()
    || (saved.title?.includes(' · ') ? saved.title.split(' · ')[0]?.trim() : '');
  const currentExplicitRaw = current.appName?.trim()
    || current.ownerName?.trim()
    || (current.title?.includes(' · ') ? current.title.split(' · ')[0]?.trim() : '');

  const savedKey = normalizeCanonicalAppName(savedExplicitRaw, savedBundle);
  const currentKey = normalizeCanonicalAppName(currentExplicitRaw, currentBundle);

  if (savedKey && currentKey) {
    return savedKey === currentKey;
  }
  if (savedBundle && currentBundle) {
    return savedBundle === currentBundle;
  }

  // Legacy formatted window titles such as "Doc — DeepSeek Harness".
  const tailOwner = extractTailOwnerFromTitle(saved.title);
  if (tailOwner && currentKey) {
    if (normalizeCanonicalAppName(tailOwner) === currentKey) {
      return true;
    }
  }
  // Exact canonical match when saved only carried an app name in `title` (e.g. "Gemini Desktop").
  const titleText = saved.title?.trim() ?? '';
  if (!savedExplicitRaw && titleText && currentKey) {
    if (normalizeCanonicalAppName(titleText) === currentKey) {
      return true;
    }
  }
  return undefined;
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
  const { saved, targets, reserved } = options;
  const eligible = targets.filter(target =>
    target.videoTarget?.kind === 'app-window'
    && (target.videoTarget?.pid ?? 0) > 0
    && !target.compositeWindows?.length
    && !reserved?.has(target.streamTargetId),
  );
  if (eligible.length === 0) return null;

  const candidates = eligible.filter(t =>
    canonicalAppIdentityMatches(saved, {
      targetRef: t.streamTargetId,
      appBundleId: t.videoTarget?.appBundleId,
      ownerName: t.videoTarget?.ownerName,
      title: t.videoTarget?.title,
    }) === true,
  );
  const hasOnScreenCandidate = candidates.some(t => t.videoTarget?.isOnScreen === true);

  const targetRef = saved.targetRef?.trim() ?? '';
  if (targetRef) {
    const exact = eligible.find(t =>
      t.streamTargetId === targetRef
      && canonicalAppIdentityMatches(saved, {
        targetRef: t.streamTargetId,
        appBundleId: t.videoTarget?.appBundleId,
        ownerName: t.videoTarget?.ownerName,
        title: t.videoTarget?.title,
      }) !== false,
    );
    if (exact && !(exact.videoTarget?.isOnScreen === false && hasOnScreenCandidate)) {
      return exact;
    }
  }

  if (candidates.length === 0) return null;

  const titleHint = normalizeKey(saved.title);
  const rank = (target: RemoteWindowStreamTargetManifest): number => {
    let score = 0;
    if (target.videoTarget?.isOnScreen === true) score += 4;
    else if (target.videoTarget?.isOnScreen === undefined) score += 2;
    if (titleHint && normalizeKey(target.videoTarget?.title) === titleHint) score += 2;
    else if (
      titleHint
      && normalizeKey(target.videoTarget?.title)
      && (normalizeKey(target.videoTarget?.title).includes(titleHint)
        || titleHint.includes(normalizeKey(target.videoTarget?.title)))
    ) {
      score += 1;
    }
    return score;
  };

  let best = candidates[0]!;
  let bestScore = rank(best);
  for (let i = 1; i < candidates.length; i += 1) {
    const candidate = candidates[i]!;
    const score = rank(candidate);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

type MatchRule<TQuery> = {
  readonly id: string;
  readonly match: (target: RemoteWindowStreamTargetManifest, query: TQuery) => boolean;
};

const REMEMBERED_TARGET_MATCH_TABLE: readonly MatchRule<RememberedStreamTarget>[] = [
  {
    id: 'exact-on-screen-id',
    match: (t, r) => t.streamTargetId === r.streamTargetId && t.videoTarget?.isOnScreen !== false,
  },
  {
    id: 'desktop-display',
    match: (t, r) => Boolean(r.isDesktop) && isDesktopDisplayTarget(t),
  },
  {
    id: 'owner-and-title-on-screen',
    match: (t, r) => {
      if (t.videoTarget?.isOnScreen === false) return false;
      const rt = normalizeKey(r.title);
      if (!rt) return false;
      const sameApp = canonicalAppIdentityMatches(
        { appBundleId: r.appBundleId, ownerName: r.ownerName },
        {
          targetRef: t.streamTargetId,
          appBundleId: t.videoTarget?.appBundleId,
          ownerName: t.videoTarget?.ownerName,
          title: t.videoTarget?.title,
        },
      ) === true;
      return sameApp && normalizeKey(t.videoTarget?.title) === rt;
    },
  },
  {
    id: 'owner-only-on-screen',
    match: (t, r) => {
      if (r.isDesktop || t.videoTarget?.isOnScreen === false) return false;
      return canonicalAppIdentityMatches(
        { appBundleId: r.appBundleId, ownerName: r.ownerName, title: r.title },
        {
          targetRef: t.streamTargetId,
          appBundleId: t.videoTarget?.appBundleId,
          ownerName: t.videoTarget?.ownerName,
          title: t.videoTarget?.title,
        },
      ) === true;
    },
  },
  {
    id: 'exact-off-screen-id',
    match: (t, r) => t.streamTargetId === r.streamTargetId,
  },
  {
    id: 'owner-and-title',
    match: (t, r) => {
      const rt = normalizeKey(r.title);
      if (!rt) return false;
      const sameApp = canonicalAppIdentityMatches(
        { appBundleId: r.appBundleId, ownerName: r.ownerName },
        {
          targetRef: t.streamTargetId,
          appBundleId: t.videoTarget?.appBundleId,
          ownerName: t.videoTarget?.ownerName,
          title: t.videoTarget?.title,
        },
      ) === true;
      return sameApp && normalizeKey(t.videoTarget?.title) === rt;
    },
  },
  {
    id: 'owner-only',
    match: (t, r) => {
      if (r.isDesktop) return false;
      return canonicalAppIdentityMatches(
        { appBundleId: r.appBundleId, ownerName: r.ownerName, title: r.title },
        {
          targetRef: t.streamTargetId,
          appBundleId: t.videoTarget?.appBundleId,
          ownerName: t.videoTarget?.ownerName,
          title: t.videoTarget?.title,
        },
      ) === true;
    },
  },
];

const SAVED_SESSION_TARGET_MATCH_TABLE: readonly MatchRule<SavedStreamSessionTargetQuery>[] = [
  {
    id: 'exact-on-screen-id',
    match: (t, q) => t.streamTargetId === q.streamTargetId && t.videoTarget?.isOnScreen !== false,
  },
  {
    id: 'bundle-and-title-on-screen',
    match: (t, q) => {
      if (t.videoTarget?.isOnScreen === false) return false;
      const qt = normalizeKey(q.title);
      if (!qt) return false;
      const sameApp = canonicalAppIdentityMatches(
        { appBundleId: q.appBundleId, title: q.title },
        {
          targetRef: t.streamTargetId,
          appBundleId: t.videoTarget?.appBundleId,
          ownerName: t.videoTarget?.ownerName,
          title: t.videoTarget?.title,
        },
      ) === true;
      return sameApp && normalizeKey(t.videoTarget?.title) === qt;
    },
  },
  {
    id: 'bundle-only-on-screen',
    match: (t, q) => t.videoTarget?.isOnScreen !== false && canonicalAppIdentityMatches(
      { appBundleId: q.appBundleId },
      {
        targetRef: t.streamTargetId,
        appBundleId: t.videoTarget?.appBundleId,
        ownerName: t.videoTarget?.ownerName,
        title: t.videoTarget?.title,
      },
    ) === true,
  },
  {
    id: 'exact-off-screen-id',
    match: (t, q) => t.streamTargetId === q.streamTargetId,
  },
  {
    id: 'bundle-and-title',
    match: (t, q) => {
      const qt = normalizeKey(q.title);
      if (!qt) return false;
      const sameApp = canonicalAppIdentityMatches(
        { appBundleId: q.appBundleId, title: q.title },
        {
          targetRef: t.streamTargetId,
          appBundleId: t.videoTarget?.appBundleId,
          ownerName: t.videoTarget?.ownerName,
          title: t.videoTarget?.title,
        },
      ) === true;
      return sameApp && normalizeKey(t.videoTarget?.title) === qt;
    },
  },
  {
    id: 'bundle-only',
    match: (t, q) => canonicalAppIdentityMatches(
      { appBundleId: q.appBundleId },
      {
        targetRef: t.streamTargetId,
        appBundleId: t.videoTarget?.appBundleId,
        ownerName: t.videoTarget?.ownerName,
        title: t.videoTarget?.title,
      },
    ) === true,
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
  const rawListedActive = activeTargetId
    ? targets.find((t) => t.streamTargetId === activeTargetId) ?? null
    : null;
  const listedActive = rawListedActive
    && rawListedActive.videoTarget?.isOnScreen === false
    && targets.some((candidate) =>
      candidate.streamTargetId !== rawListedActive.streamTargetId
      && candidate.videoTarget?.isOnScreen === true
      && canonicalAppIdentityMatches(
        {
          targetRef: rawListedActive.streamTargetId,
          appBundleId: rawListedActive.videoTarget?.appBundleId,
          ownerName: rawListedActive.videoTarget?.ownerName,
          title: rawListedActive.videoTarget?.title,
        },
        {
          targetRef: candidate.streamTargetId,
          appBundleId: candidate.videoTarget?.appBundleId,
          ownerName: candidate.videoTarget?.ownerName,
          title: candidate.videoTarget?.title,
        },
      ) === true,
    )
    ? null
    : rawListedActive;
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
