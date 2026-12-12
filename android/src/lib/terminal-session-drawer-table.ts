import { UNSCOPED_HOST_GROUP_KEY } from '../components/terminal/terminal-session-drawer-helpers';
import type {
  TerminalSessionDrawerHost,
  TerminalSessionDrawerItem,
  TerminalSessionDrawerProps,
} from './plugin-session-drawer/session-drawer-contract';

export interface DrawerHostGroupLike {
  readonly groupKey: string;
  readonly hostKey?: string;
  readonly hostLabel: string;
  readonly connected?: boolean;
  readonly sessions: readonly TerminalSessionDrawerItem[];
}

export interface DrawerFolderLike {
  readonly cwd: string;
  readonly items: TerminalSessionDrawerItem[];
  readonly unclassifiedItems: TerminalSessionDrawerItem[];
  readonly otherItems: TerminalSessionDrawerItem[];
}

export const SESSION_COLLAB_ROLE_RANK_TABLE: Readonly<Record<string, number>> = Object.freeze({ ceo: 0, master: 1 });

export function getSessionCollabRoleRank(role?: string): number {
  return role && Object.prototype.hasOwnProperty.call(SESSION_COLLAB_ROLE_RANK_TABLE, role)
    ? SESSION_COLLAB_ROLE_RANK_TABLE[role]!
    : 2;
}

export interface DrawerEffectiveHostContext {
  readonly selectedHostKey: string | null;
  readonly hostGroups: readonly DrawerHostGroupLike[];
  readonly unfilteredSessions: readonly TerminalSessionDrawerItem[];
}

export const DRAWER_EFFECTIVE_HOST_RESOLUTION_TABLE = Object.freeze([
  { id: 'pinnedSelectedHost', resolve: ({ selectedHostKey, hostGroups }: DrawerEffectiveHostContext) => selectedHostKey && hostGroups.some((g) => g.groupKey === selectedHostKey) ? selectedHostKey : null },
  { id: 'activeVisibleConnectedHost', resolve: ({ hostGroups }: DrawerEffectiveHostContext) => hostGroups.find((g) => g.connected !== false && g.sessions.some((s) => s.active))?.groupKey ?? null },
  { id: 'activeUnfilteredConnectedHost', resolve: ({ hostGroups, unfilteredSessions }: DrawerEffectiveHostContext) => hostGroups.find((g) => g.connected !== false && unfilteredSessions.some((s) => s.active && (s.hostKey || UNSCOPED_HOST_GROUP_KEY) === g.groupKey))?.groupKey ?? null },
  { id: 'anyConnectedHost', resolve: ({ hostGroups }: DrawerEffectiveHostContext) => hostGroups.find((g) => g.connected === true)?.groupKey ?? null },
  { id: 'activeVisibleAnyHost', resolve: ({ hostGroups }: DrawerEffectiveHostContext) => hostGroups.find((g) => g.sessions.some((s) => s.active))?.groupKey ?? null },
  { id: 'activeUnfilteredAnyHost', resolve: ({ hostGroups, unfilteredSessions }: DrawerEffectiveHostContext) => hostGroups.find((g) => unfilteredSessions.some((s) => s.active && (s.hostKey || UNSCOPED_HOST_GROUP_KEY) === g.groupKey))?.groupKey ?? null },
] as const);

export function resolveDrawerEffectiveHostKey(ctx: DrawerEffectiveHostContext): string | null {
  for (const r of DRAWER_EFFECTIVE_HOST_RESOLUTION_TABLE) {
    const m = r.resolve(ctx);
    if (m) return m;
  }
  return ctx.hostGroups[0]?.groupKey ?? null;
}

export function drawerFolderHasActiveSession(f: DrawerFolderLike): boolean {
  return f.items.some((s) => s.active) || f.otherItems.some((s) => s.active) || f.unclassifiedItems.some((s) => s.active);
}

export const DRAWER_CWD_FOLDER_SORT_RULE_TABLE = Object.freeze([
  { id: 'hasCeo', rank: (f: DrawerFolderLike) => (f.items.some((s) => s.collab?.role === 'ceo') || f.otherItems.some((s) => s.collab?.role === 'ceo') || f.unclassifiedItems.some((s) => s.collab?.role === 'ceo') ? 0 : 1) },
  { id: 'hasActive', rank: (f: DrawerFolderLike) => (drawerFolderHasActiveSession(f) ? 0 : 1) },
  { id: 'isUnknownCwd', rank: (f: DrawerFolderLike) => (f.cwd === 'cwd 未知' ? 1 : 0) },
  { id: 'hasMaster', rank: (f: DrawerFolderLike) => (f.items.some((s) => s.collab?.role === 'master') || f.otherItems.some((s) => s.collab?.role === 'master') ? 0 : 1) },
] as const);

export function compareDrawerCwdFolders(a: DrawerFolderLike, b: DrawerFolderLike, shorten: (cwd: string) => string): number {
  for (const r of DRAWER_CWD_FOLDER_SORT_RULE_TABLE) {
    const d = r.rank(a) - r.rank(b);
    if (d !== 0) return d;
  }
  return shorten(a.cwd).localeCompare(shorten(b.cwd), undefined, { numeric: true, sensitivity: 'base' });
}

export interface PropScalarFieldRow<T> { readonly field: string; readonly read: (t: T) => unknown; }

export const DRAWER_SCALAR_PROP_EQUALITY_TABLE: readonly PropScalarFieldRow<TerminalSessionDrawerProps>[] = Object.freeze([
  { field: 'open', read: (p) => p.open },
  { field: 'topInsetPx', read: (p) => p.topInsetPx },
  { field: 'bottomInsetPx', read: (p) => p.bottomInsetPx },
  { field: 'sessionGroupLayoutAxis', read: (p) => p.sessionGroupLayoutAxis },
  { field: 'terminalShellSkin', read: (p) => p.terminalShellSkin },
  { field: 'onClose', read: (p) => p.onClose },
  { field: 'onSelectSession', read: (p) => p.onSelectSession },
  { field: 'onCloseSession', read: (p) => p.onCloseSession },
  { field: 'onAssignSessionGroupSlot', read: (p) => p.onAssignSessionGroupSlot },
  { field: 'onHideSession', read: (p) => p.onHideSession },
  { field: 'onRestoreAllHiddenSessions', read: (p) => p.onRestoreAllHiddenSessions },
  { field: 'onRestoreHiddenSession', read: (p) => p.onRestoreHiddenSession },
  { field: 'selectedHostKey', read: (p) => p.selectedHostKey },
  { field: 'onSelectHost', read: (p) => p.onSelectHost },
  { field: 'onHideHost', read: (p) => p.onHideHost },
  { field: 'onRestoreHiddenHost', read: (p) => p.onRestoreHiddenHost },
  { field: 'onRestoreAllHiddenHosts', read: (p) => p.onRestoreAllHiddenHosts },
  { field: 'hiddenSessionCount', read: (p) => p.hiddenSessionCount },
  { field: 'unfilteredSessionCount', read: (p) => p.unfilteredSessionCount },
  { field: 'filterMode', read: (p) => p.filterMode ?? 'all' },
  { field: 'onFilterModeChange', read: (p) => p.onFilterModeChange },
  { field: 'onOpenQuickTabPicker', read: (p) => p.onOpenQuickTabPicker },
  { field: 'onDebugAddEvent', read: (p) => p.onDebugAddEvent },
]);

type HostSummaryItem = NonNullable<TerminalSessionDrawerProps['hostSummaries']>[number];
export interface DrawerArrayPropRow<Item = unknown> {
  readonly name: string;
  readonly select: (p: TerminalSessionDrawerProps) => readonly Item[];
  readonly itemFields?: readonly PropScalarFieldRow<Item>[];
}
const row = <Item,>(r: DrawerArrayPropRow<Item>): DrawerArrayPropRow => r as DrawerArrayPropRow;

export const DRAWER_ARRAY_PROP_EQUALITY_TABLE: readonly DrawerArrayPropRow[] = Object.freeze([
  row<string>({ name: 'hiddenHostKeys', select: (p) => p.hiddenHostKeys ?? [] }),
  row<HostSummaryItem>({ name: 'hostSummaries', select: (p) => p.hostSummaries ?? [], itemFields: [
    { field: 'hostKey', read: (s) => s.hostKey },
    { field: 'unfilteredSessionCount', read: (s) => s.unfilteredSessionCount },
    { field: 'hiddenSessionCount', read: (s) => s.hiddenSessionCount },
    { field: 'roleFilteredSessionCount', read: (s) => s.roleFilteredSessionCount },
  ] }),
  row<string>({ name: 'hiddenSessionNames', select: (p) => p.hiddenSessionNames ?? [] }),
  row<TerminalSessionDrawerItem>({ name: 'sessions', select: (p) => p.sessions, itemFields: [
    { field: 'stableKey', read: (s) => s.stableKey ?? s.id },
    { field: 'title', read: (s) => s.title ?? '' },
    { field: 'subtitle', read: (s) => s.subtitle ?? '' },
    { field: 'paneLabel', read: (s) => s.paneLabel ?? '' },
    { field: 'hostKey', read: (s) => s.hostKey ?? '' },
    { field: 'hostLabel', read: (s) => s.hostLabel ?? '' },
    { field: 'terminalBackend', read: (s) => s.terminalBackend ?? '' },
    { field: 'sessionGroupSlot', read: (s) => s.sessionGroupSlot ?? '' },
    { field: 'collab.role', read: (s) => s.collab?.role ?? '' },
    { field: 'collab.displayName', read: (s) => s.collab?.displayName ?? '' },
    { field: 'collab.agentState', read: (s) => s.collab?.agentState ?? '' },
    { field: 'active', read: (s) => Boolean(s.active) },
  ] }),
  row<TerminalSessionDrawerItem>({ name: 'unfilteredSessions', select: (p) => p.unfilteredSessions ?? [], itemFields: [
    { field: 'stableKey', read: (s) => s.stableKey ?? s.id },
    { field: 'title', read: (s) => s.title ?? '' },
    { field: 'collab.role', read: (s) => s.collab?.role ?? '' },
    { field: 'active', read: (s) => Boolean(s.active) },
  ] }),
  row<TerminalSessionDrawerHost>({ name: 'hosts', select: (p) => p.hosts ?? [], itemFields: [
    { field: 'hostKey', read: (h) => h.hostKey },
    { field: 'hostLabel', read: (h) => h.hostLabel },
  ] }),
]);

export function collectTerminalSessionDrawerPropMismatches(prev: TerminalSessionDrawerProps, next: TerminalSessionDrawerProps): string[] {
  const out: string[] = [];
  for (const r of DRAWER_SCALAR_PROP_EQUALITY_TABLE) if (r.read(prev) !== r.read(next)) out.push(r.field);
  for (const lr of DRAWER_ARRAY_PROP_EQUALITY_TABLE) {
    const a = lr.select(prev);
    const b = lr.select(next);
    if (a.length !== b.length) out.push(`${lr.name}.length`);
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i += 1) {
      if (!lr.itemFields) {
        if (a[i] !== b[i]) out.push(`${lr.name}[${i}]`);
      } else {
        for (const f of lr.itemFields) if (f.read(a[i]) !== f.read(b[i])) out.push(`${lr.name}[${i}].${f.field}`);
      }
    }
  }
  return out;
}
