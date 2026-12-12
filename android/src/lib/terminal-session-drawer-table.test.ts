import { describe, expect, it } from 'vitest';
import {
  DRAWER_ARRAY_PROP_EQUALITY_TABLE,
  DRAWER_CWD_FOLDER_SORT_RULE_TABLE,
  DRAWER_EFFECTIVE_HOST_RESOLUTION_TABLE,
  DRAWER_SCALAR_PROP_EQUALITY_TABLE,
  SESSION_COLLAB_ROLE_RANK_TABLE,
  collectTerminalSessionDrawerPropMismatches,
  compareDrawerCwdFolders,
  getSessionCollabRoleRank,
  resolveDrawerEffectiveHostKey,
} from './terminal-session-drawer-table';
import type { TerminalSessionDrawerProps } from './plugin-session-drawer/session-drawer-contract';

describe('terminal-session-drawer-table', () => {
  it('ranks collab roles and sorts cwd folders deterministically', () => {
    expect(SESSION_COLLAB_ROLE_RANK_TABLE).toEqual({ ceo: 0, master: 1 });
    expect(getSessionCollabRoleRank('ceo')).toBe(0);
    expect(getSessionCollabRoleRank('master')).toBe(1);
    expect(getSessionCollabRoleRank('worker')).toBe(2);
    expect(DRAWER_CWD_FOLDER_SORT_RULE_TABLE.map((r) => r.id)).toEqual([
      'hasCeo', 'hasActive', 'isUnknownCwd', 'hasMaster',
    ]);
    const ceoFolder = { cwd: '/z', items: [{ id: '1', title: 'c', collab: { role: 'ceo' } } as never], unclassifiedItems: [], otherItems: [] };
    const actFolder = { cwd: '/a', items: [{ id: '2', title: 'a', active: true } as never], unclassifiedItems: [], otherItems: [] };
    expect(compareDrawerCwdFolders(ceoFolder, actFolder, (s) => s)).toBeLessThan(0);
  });

  it('resolves effective host key via DRAWER_EFFECTIVE_HOST_RESOLUTION_TABLE', () => {
    expect(DRAWER_EFFECTIVE_HOST_RESOLUTION_TABLE).toHaveLength(6);
    const hostGroups = [
      { groupKey: 'h1', hostLabel: 'H1', connected: false, sessions: [] },
      { groupKey: 'h2', hostLabel: 'H2', connected: true, sessions: [{ id: 's2', title: 'S2', active: true } as never] },
    ];
    expect(resolveDrawerEffectiveHostKey({ selectedHostKey: null, hostGroups, unfilteredSessions: [] })).toBe('h2');
    expect(resolveDrawerEffectiveHostKey({ selectedHostKey: 'h1', hostGroups, unfilteredSessions: [] })).toBe('h1');
  });

  it('evaluates scalar and array prop equality tables', () => {
    expect(DRAWER_SCALAR_PROP_EQUALITY_TABLE.length).toBe(23);
    expect(DRAWER_ARRAY_PROP_EQUALITY_TABLE.length).toBe(6);
    const noop = () => {};
    const base: TerminalSessionDrawerProps = {
      open: true,
      sessions: [{ id: 's1', stableKey: 's1', title: 'One', subtitle: '', active: true }],
      onClose: noop,
      onSelectSession: noop,
      onCloseSession: noop,
      onOpenQuickTabPicker: noop,
    };
    expect(collectTerminalSessionDrawerPropMismatches(base, { ...base, filterMode: 'all' })).toEqual([]);
    expect(
      collectTerminalSessionDrawerPropMismatches(base, { ...base, sessions: [{ id: 's1', stableKey: 's1', title: 'Two', subtitle: '', active: true }] }),
    ).toEqual(['sessions[0].title']);
  });
});
