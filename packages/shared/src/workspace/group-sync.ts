import type {
  RemoteWindowActiveEncoderGroup,
  RemoteWindowActiveEncoderGroupKind,
  RemoteWindowActiveEncoderGroupMember,
} from '../connection/remote-window-protocol';
import { decideRow } from '../fsm/table-engine';

interface GroupConflictPriorityRow {
  readonly kind: RemoteWindowActiveEncoderGroupKind;
  readonly suggested: boolean;
  readonly rank: number;
}

// @table:decisions object=SyncedWindowGroupSync module=zterm_shared
export const SUPPORTED_GROUP_PRIORITY_RULES: readonly GroupConflictPriorityRow[] = [
  { kind: 'app-group', suggested: false, rank: 0 },
  { kind: 'app-group', suggested: true, rank: 1 },
  { kind: 'standalone-app', suggested: false, rank: 2 },
  { kind: 'display', suggested: false, rank: 3 },
  { kind: 'standalone-app', suggested: true, rank: 4 },
  { kind: 'display', suggested: true, rank: 5 },
];

export type SupportedGroupPromptItem = Pick<
  RemoteWindowActiveEncoderGroup,
  'groupId' | 'kind' | 'title' | 'subscriberCount' | 'members' | 'suggested'
>;

function groupPriorityRank(group: SupportedGroupPromptItem): number {
  const isSuggested = Boolean(group.suggested);
  const matched = decideRow(
    SUPPORTED_GROUP_PRIORITY_RULES,
    (row) => row.kind === group.kind && row.suggested === isSuggested,
  );
  return matched.rank;
}

export function orderSupportedGroupsForPrompt<T extends SupportedGroupPromptItem>(
  activeGroups: readonly T[],
): T[] {
  const seen = new Set<string>();
  const deduped: T[] = [];
  for (const group of activeGroups) {
    if (!group || !group.groupId || seen.has(group.groupId)) continue;
    seen.add(group.groupId);
    deduped.push(group);
  }
  return deduped.sort((a, b) => {
    const rankDiff = groupPriorityRank(a) - groupPriorityRank(b);
    if (rankDiff !== 0) return rankDiff;
    const subDiff = (b.subscriberCount ?? 0) - (a.subscriberCount ?? 0);
    if (subDiff !== 0) return subDiff;
    return a.groupId.localeCompare(b.groupId);
  });
}

export function pickPrimarySupportedGroup<T extends SupportedGroupPromptItem>(
  activeGroups: readonly T[],
): T | null {
  return orderSupportedGroupsForPrompt(activeGroups)[0] ?? null;
}

export function formatSupportedGroupMembers(
  group: Pick<RemoteWindowActiveEncoderGroup, 'kind' | 'title' | 'members'>,
): string {
  if (group.kind === 'display') return '全屏桌面';
  const joined = group.members
    .map((m) => m.title.trim())
    .filter(Boolean)
    .join(' · ');
  return joined || group.title;
}

export function haveGroupMembersChanged(
  currentTargetIds: readonly string[],
  nextMembers: readonly RemoteWindowActiveEncoderGroupMember[],
): boolean {
  const currentSet = new Set(
    currentTargetIds.map((id) => id.trim()).filter(Boolean),
  );
  const nextSet = new Set(
    nextMembers.map((m) => m.targetId.trim()).filter(Boolean),
  );
  if (currentSet.size !== nextSet.size) return true;
  for (const id of nextSet) {
    if (!currentSet.has(id)) return true;
  }
  return false;
}

export type SharedGroupSyncMode = 'accept-supported-group' | 'live-sync';

interface SharedGroupSyncPolicyRow {
  readonly mode: SharedGroupSyncMode;
  readonly replaceWithIncoming: boolean;
  readonly dropRemoved: boolean;
  readonly preserveExistingOnAdd: boolean;
}

// @table:decisions object=SyncedWindowGroupSync module=zterm_shared
export const SHARED_GROUP_MEMBER_SYNC_RULES: readonly SharedGroupSyncPolicyRow[] = [
  { mode: 'accept-supported-group', replaceWithIncoming: true, dropRemoved: true, preserveExistingOnAdd: false },
  { mode: 'live-sync', replaceWithIncoming: false, dropRemoved: true, preserveExistingOnAdd: true },
];

export function syncSharedGroupMemberSelection(input: {
  readonly currentIds: readonly string[];
  readonly activeId: string | null;
  readonly incomingMemberIds: readonly string[];
  readonly mode: SharedGroupSyncMode;
}): {
  readonly memberIds: string[];
  readonly nextActiveId: string | null;
  readonly removedIds: string[];
  readonly changed: boolean;
} {
  const rule = decideRow(SHARED_GROUP_MEMBER_SYNC_RULES, (row) => row.mode === input.mode);
  const cleanCurrent = input.currentIds.map((id) => id.trim()).filter(Boolean);
  const cleanIncoming = input.incomingMemberIds.map((id) => id.trim()).filter(Boolean);
  const incomingSet = new Set(cleanIncoming);

  if (rule.replaceWithIncoming) {
    const removedIds = cleanCurrent.filter((id) => !incomingSet.has(id));
    const nextActiveId = input.activeId && incomingSet.has(input.activeId)
      ? input.activeId
      : (cleanIncoming[0] ?? null);
    const changed = cleanCurrent.length !== cleanIncoming.length
      || cleanCurrent.some((id, idx) => id !== cleanIncoming[idx]);
    return { memberIds: cleanIncoming, nextActiveId, removedIds, changed };
  }

  // live-sync: drop removed members, advance focus to the NEXT surviving member if active was removed,
  // and preserve the preceding client's existing local selection untouched when members are added.
  const removedIds = rule.dropRemoved
    ? cleanCurrent.filter((id) => !incomingSet.has(id))
    : [];
  const memberIds = rule.dropRemoved
    ? cleanCurrent.filter((id) => incomingSet.has(id))
    : cleanCurrent.slice();

  let nextActiveId = input.activeId;
  if (input.activeId && removedIds.includes(input.activeId)) {
    const oldIdx = cleanCurrent.indexOf(input.activeId);
    let picked: string | null = null;
    for (let i = oldIdx + 1; i < cleanCurrent.length; i++) {
      if (incomingSet.has(cleanCurrent[i]!)) {
        picked = cleanCurrent[i]!;
        break;
      }
    }
    nextActiveId = picked ?? memberIds[0] ?? null;
  } else if (!nextActiveId || (rule.dropRemoved && !incomingSet.has(nextActiveId))) {
    nextActiveId = memberIds[0] ?? null;
  }
  return {
    memberIds,
    nextActiveId,
    removedIds,
    changed: removedIds.length > 0,
  };
}
