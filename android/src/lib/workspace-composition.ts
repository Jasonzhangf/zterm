import { decideRow } from '@zterm/shared';
import type { AndroidWorkspaceState } from './types';

interface Group {
  id: string;
  primary: string;
  members: Array<{ paneId: string; targetRef: string; slot: number; kind: 'stream' | 'host-browser' }>;
}

// @table:decisions object=WorkspaceComposition module=workspace_composition
const GROUP_ROWS = [
  { kind: 'tui', duplicate: null, quad: null, action: 'omit' },
  { kind: 'stream', duplicate: true, quad: null, action: 'reject' },
  { kind: 'host-browser', duplicate: true, quad: null, action: 'reject' },
  { kind: 'host-browser', duplicate: false, quad: false, action: 'separate' },
  { kind: 'host-browser', duplicate: false, quad: true, action: 'by-host' },
  { kind: 'stream', duplicate: false, quad: false, action: 'separate' },
  { kind: 'stream', duplicate: false, quad: true, action: 'by-host' },
] as const;

export function workspaceComposition(layout: AndroidWorkspaceState): {
  groups: Group[]; error?: string; signature: string;
} {
  const groups = new Map<string, Group>();
  const seen = new Map<string, number>();
  const identity: Array<[string, string, number, string, string, string, string | null | undefined]> = [];
  let error: string | undefined;
  for (const [index, pane] of layout.panes.entries()) {
    const content = pane.tabs.find(tab => tab.id === pane.activeTabId)?.content;
    const kind = content?.kind ?? 'tui';
    const targetRef = content && 'targetRef' in content ? content.targetRef : '';
    const connectionRef = content?.connectionRef ?? '';
    const key = JSON.stringify([connectionRef, targetRef]);
    const previous = seen.get(key);
    const { action, kind: memberKind } = decideRow(GROUP_ROWS, row => row.kind === kind
      && (row.duplicate === null || row.duplicate === (previous !== undefined))
      && (row.quad === null || row.quad === (layout.quadLayout !== undefined)));
    if (action === 'omit') continue;
    const slot = index + 1;
    const groupKey = action === 'by-host' ? 'host:' + connectionRef : 'pane:' + pane.id;
    const group = groups.get(groupKey) ?? { id: pane.id, primary: pane.id, members: [] };
    identity.push([group.id, pane.id, slot, connectionRef, kind, targetRef, pane.activeTabId]);
    if (action === 'reject') {
      error ??= `第 ${previous} 格和第 ${slot} 格重复选择了同一目标，请更换其中一项。`;
      continue;
    }
    seen.set(key, slot);
    group.members.push({ paneId: pane.id, targetRef, slot, kind: memberKind });
    if (layout.activePaneId === pane.id) group.primary = pane.id;
    groups.set(groupKey, group);
  }
  const signature = JSON.stringify(identity);
  return error ? { groups: [], error, signature } : { groups: [...groups.values()], signature };
}
