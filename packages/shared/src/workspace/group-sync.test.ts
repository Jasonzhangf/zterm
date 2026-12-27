import { describe, expect, it } from 'vitest';
import type { RemoteWindowActiveEncoderGroup } from '../connection/remote-window-protocol';
import {
  classifyRemoteWindowConflictError,
  formatSupportedGroupMembers,
  haveGroupMembersChanged,
  orderSupportedGroupsForPrompt,
  pickPrimarySupportedGroup,
  syncSharedGroupMemberSelection,
} from './group-sync';

function makeGroup(
  overrides: Partial<RemoteWindowActiveEncoderGroup> & Pick<RemoteWindowActiveEncoderGroup, 'groupId' | 'kind'>,
): RemoteWindowActiveEncoderGroup {
  return {
    title: overrides.groupId,
    subscriberCount: 1,
    streamIds: ['s1'],
    width: 1920,
    height: 1080,
    fps: 30,
    bitrateBps: 4_000_000,
    members: [
      { targetId: 'app-window:10:1', pid: 10, windowId: '1', title: 'Chrome' },
      { targetId: 'app-window:20:2', pid: 20, windowId: '2', title: 'iTerm2' },
    ],
    ...overrides,
  };
}

describe('group-sync operators', () => {
  it('orders active app-group before suggested app-group, standalone-app, and display', () => {
    const display = makeGroup({ groupId: 'display:0:0:1', kind: 'display', subscriberCount: 3 });
    const standalone = makeGroup({ groupId: 'standalone-app:10:1:0', kind: 'standalone-app', subscriberCount: 2 });
    const suggested = makeGroup({ groupId: 'suggested-app-group:abc', kind: 'app-group', suggested: true, subscriberCount: 0 });
    const active = makeGroup({ groupId: 'app-group:-11:100:0', kind: 'app-group', subscriberCount: 1 });
    const ordered = orderSupportedGroupsForPrompt([display, suggested, standalone, active, active]);
    expect(ordered.map((g) => g.groupId)).toEqual([
      'app-group:-11:100:0',
      'suggested-app-group:abc',
      'standalone-app:10:1:0',
      'display:0:0:1',
    ]);
    expect(pickPrimarySupportedGroup([display, suggested])?.groupId).toBe('suggested-app-group:abc');
  });

  it('formats supported group members and ignores empty titles', () => {
    expect(formatSupportedGroupMembers(makeGroup({ groupId: 'd', kind: 'display' }))).toBe('全屏桌面');
    expect(
      formatSupportedGroupMembers(
        makeGroup({
          groupId: 'g',
          kind: 'app-group',
          members: [
            { targetId: 'a', pid: 1, windowId: '1', title: 'Chrome' },
            { targetId: 'b', pid: 2, windowId: '2', title: '   ' },
            { targetId: 'c', pid: 3, windowId: '3', title: 'Finder' },
          ],
        }),
      ),
    ).toBe('Chrome · Finder');
  });

  it('compares member target IDs as an unordered set', () => {
    const members = [
      { targetId: 'app-window:10:1', pid: 10, windowId: '1', title: 'A' },
      { targetId: 'app-window:20:2', pid: 20, windowId: '2', title: 'B' },
    ];
    expect(haveGroupMembersChanged(['app-window:20:2', 'app-window:10:1'], members)).toBe(false);
    expect(haveGroupMembersChanged(['app-window:10:1', 'app-window:30:3'], members)).toBe(true);
    expect(haveGroupMembersChanged(['app-window:10:1'], members)).toBe(true);
  });

  it('syncSharedGroupMemberSelection drops removed members, advances focus to next, and preserves existing on add', () => {
    const removed = syncSharedGroupMemberSelection({
      currentIds: ['app-window:10:1', 'app-window:20:2', 'app-window:30:3'],
      activeId: 'app-window:20:2',
      incomingMemberIds: ['app-window:10:1', 'app-window:30:3'],
      mode: 'live-sync',
    });
    expect(removed).toEqual({
      memberIds: ['app-window:10:1', 'app-window:30:3'],
      nextActiveId: 'app-window:30:3',
      removedIds: ['app-window:20:2'],
      changed: true,
    });

    const added = syncSharedGroupMemberSelection({
      currentIds: ['app-window:10:1', 'app-window:20:2'],
      activeId: 'app-window:10:1',
      incomingMemberIds: ['app-window:10:1', 'app-window:20:2', 'app-window:40:4'],
      mode: 'live-sync',
    });
    expect(added).toEqual({
      memberIds: ['app-window:10:1', 'app-window:20:2'],
      nextActiveId: 'app-window:10:1',
      removedIds: [],
      changed: false,
    });

    const accepted = syncSharedGroupMemberSelection({
      currentIds: ['app-window:10:1'],
      activeId: 'app-window:10:1',
      incomingMemberIds: ['app-window:20:2', 'app-window:30:3'],
      mode: 'accept-supported-group',
    });
    expect(accepted).toEqual({
      memberIds: ['app-window:20:2', 'app-window:30:3'],
      nextActiveId: 'app-window:20:2',
      removedIds: ['app-window:10:1'],
      changed: true,
    });
  });

  it('classifyRemoteWindowConflictError enforces single-entry conflict classification', () => {
    const sampleGroups = [{ groupId: 'app-group:-11:100:0' }];
    expect(classifyRemoteWindowConflictError({
      code: 'remote_window_encoder_budget_exceeded',
      activeGroups: [],
    })).toEqual({ isConflict: true, conflictKind: 'encoder-budget', nonRetryable: true });
    expect(classifyRemoteWindowConflictError({
      code: 'remote_window_group_conflict',
      activeGroups: sampleGroups,
    })).toEqual({ isConflict: true, conflictKind: 'group-conflict', nonRetryable: true });
    expect(classifyRemoteWindowConflictError({
      code: 'remote_window_group_conflict',
      activeGroups: [],
    })).toEqual({ isConflict: false, conflictKind: 'none', nonRetryable: false });
    expect(classifyRemoteWindowConflictError({
      code: 'remote_window_screen_recording_denied',
      activeGroups: sampleGroups,
    })).toEqual({ isConflict: false, conflictKind: 'none', nonRetryable: true });
    expect(classifyRemoteWindowConflictError({
      code: 'remote_window_source_unavailable',
      activeGroups: sampleGroups,
    })).toEqual({ isConflict: false, conflictKind: 'none', nonRetryable: false });
    expect(classifyRemoteWindowConflictError({
      code: 'remote_window_start_failed',
      activeGroups: sampleGroups,
    })).toEqual({ isConflict: false, conflictKind: 'none', nonRetryable: false });
  });
});
