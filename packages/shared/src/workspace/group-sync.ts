// @policy-table
import type {
  RemoteWindowActiveEncoderGroup,
  RemoteWindowActiveEncoderGroupMember,
} from '../connection/remote-window-protocol';
import { evalNetworkWasm } from '../remote-window/zterm-network-wasm';

export type SupportedGroupPromptItem = Pick<
  RemoteWindowActiveEncoderGroup,
  'groupId' | 'kind' | 'title' | 'subscriberCount' | 'members' | 'suggested'
>;

export function orderSupportedGroupsForPrompt<T extends SupportedGroupPromptItem>(
  activeGroups: readonly T[],
): T[] {
  const groups = activeGroups.filter((group) => Boolean(group && group.groupId));
  const outcome = evalNetworkWasm<{ groups: SupportedGroupPromptItem[] }, { indices: number[] }>(
    'window_group_prompt_order',
    { groups },
  );
  return outcome.indices.map((index) => groups[index]!);
}

export function pickPrimarySupportedGroup<T extends SupportedGroupPromptItem>(
  activeGroups: readonly T[],
): T | null {
  return orderSupportedGroupsForPrompt(activeGroups)[0] ?? null;
}

export function formatSupportedGroupMembers(
  group: Pick<RemoteWindowActiveEncoderGroup, 'kind' | 'title' | 'members'>,
): string {
return (group.kind === 'display') ? (() => { return '全屏桌面'; })() : (() => {
const joined = group.members
    .map((m) => m.title.trim())
    .filter(Boolean)
    .join(' · ');
return joined || group.title;
})();
}

export function haveGroupMembersChanged(
  currentTargetIds: readonly string[],
  nextMembers: readonly RemoteWindowActiveEncoderGroupMember[],
): boolean {
  const outcome = evalNetworkWasm<{ currentTargetIds: string[]; nextTargetIds: string[] }, { changed: boolean }>(
    'window_group_members_changed',
    {
      currentTargetIds: [...currentTargetIds],
      nextTargetIds: nextMembers.map((member) => member.targetId),
    },
  );
  return outcome.changed;
}

export type SharedGroupSyncMode = 'accept-supported-group' | 'live-sync';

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
  return evalNetworkWasm<{
    currentIds: string[];
    activeId: string | null;
    incomingMemberIds: string[];
    mode: SharedGroupSyncMode;
  }, {
    memberIds: string[];
    nextActiveId: string | null;
    removedIds: string[];
    changed: boolean;
  }>('window_group_member_sync', {
    currentIds: [...input.currentIds],
    activeId: input.activeId,
    incomingMemberIds: [...input.incomingMemberIds],
    mode: input.mode,
  });
}
