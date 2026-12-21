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
