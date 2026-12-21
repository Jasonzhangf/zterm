import { describe, expect, it } from 'vitest';
import type { RemoteWindowActiveEncoderGroup } from './protocol';
import { extractCanonicalHostSharedGroup } from './remote-window-shared-group-probe';

function makeGroup(overrides: Partial<RemoteWindowActiveEncoderGroup>): RemoteWindowActiveEncoderGroup {
  return {
    groupId: 'app-group:-10:1:0',
    kind: 'app-group',
    title: 'App 组合 (2 个窗口)',
    subscriberCount: 2,
    streamIds: ['s1', 's2'],
    width: 1920,
    height: 1080,
    fps: 60,
    bitrateBps: 8_000_000,
    members: [
      { targetId: 't1', pid: 10, windowId: '1', title: 'Safari' },
      { targetId: 't2', pid: 20, windowId: '2', title: 'iTerm2' },
    ],
    ...overrides,
  };
}

describe('extractCanonicalHostSharedGroup', () => {
  it('prefers live app-group over saved-app-group and ignores single-member or display groups', () => {
    const saved = makeGroup({
      groupId: 'saved-app-group:abc',
      suggested: true,
      subscriberCount: 0,
      members: [
        { targetId: 't3', pid: 30, windowId: '3', title: 'Finder' },
        { targetId: 't4', pid: 40, windowId: '4', title: 'Antigravity' },
      ],
    });
    const live = makeGroup({ groupId: 'app-group:-10:1:0', subscriberCount: 3 });

    const pickedLive = extractCanonicalHostSharedGroup([saved, live], 100);
    expect(pickedLive.status).toBe('live');
    expect(pickedLive.groupId).toBe('app-group:-10:1:0');
    expect(pickedLive.subscriberCount).toBe(3);
    expect(pickedLive.members.map((m) => m.title)).toEqual(['Safari', 'iTerm2']);
    expect(pickedLive.checkedAt).toBe(100);

    const pickedSaved = extractCanonicalHostSharedGroup([saved], 200);
    expect(pickedSaved.status).toBe('saved');
    expect(pickedSaved.groupId).toBe('saved-app-group:abc');
    expect(pickedSaved.subscriberCount).toBe(0);
    expect(pickedSaved.members.map((m) => m.title)).toEqual(['Finder', 'Antigravity']);
    expect(pickedSaved.checkedAt).toBe(200);

    const displayOnly = makeGroup({ kind: 'display', members: [{ targetId: 'd1', pid: 0, windowId: 'display:1', title: 'Display' }] });
    const suggestedNonSaved = makeGroup({ groupId: 'suggested-app-group:xyz', suggested: true });
    expect(extractCanonicalHostSharedGroup([displayOnly, suggestedNonSaved], 300).status).toBe('none');
    expect(extractCanonicalHostSharedGroup(undefined, 400).status).toBe('none');
  });
});
