// @policy-table
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import type { AndroidWorkspacePane, AndroidWorkspaceState, WorkspaceBook, WorkspaceBookPage, WorkspaceContent } from './types';

// @table:objects module=workspace_shell
export const MODULAR_WORKSPACE_POLICY_OBJECTS = Object.freeze([
  { object: 'ModularWorkspaceMode', idField: 'paneId', authorityStore: 'workspace-shell-policy', derivedViews: 'ModularWorkspaceShell', owner: 'workspace_shell', stateful: false },
  { object: 'ModularWorkspaceLayout', idField: 'paneId', authorityStore: 'workspace-shell-policy', derivedViews: 'ModularWorkspaceShell', owner: 'workspace_shell', stateful: false },
  { object: 'ModularWorkspacePaneOrder', idField: 'paneId', authorityStore: 'workspace-shell-policy', derivedViews: 'ModularWorkspaceShell', owner: 'workspace_shell', stateful: false },
  { object: 'ModularPaneModule', idField: 'paneId', authorityStore: 'workspace-shell-policy', derivedViews: 'ModularWorkspaceShell', owner: 'workspace_shell', stateful: false },
  { object: 'ModularPaneTitle', idField: 'paneId', authorityStore: 'workspace-shell-policy', derivedViews: 'ModularWorkspaceShell', owner: 'workspace_shell', stateful: false },
  { object: 'ModularFloatingTransition', idField: 'paneId', authorityStore: 'workspace-shell-policy', derivedViews: 'ModularWorkspaceShell', owner: 'workspace_shell', stateful: false },
  { object: 'ModularFloatingCloseTarget', idField: 'paneId', authorityStore: 'workspace-shell-policy', derivedViews: 'ModularWorkspaceShell', owner: 'workspace_shell', stateful: false },
  { object: 'ModularFloatingRestore', idField: 'paneId', authorityStore: 'workspace-shell-policy', derivedViews: 'ModularWorkspaceShell', owner: 'workspace_shell', stateful: false },
  { object: 'ModularFloatingNeighbor', idField: 'paneId', authorityStore: 'workspace-shell-policy', derivedViews: 'ModularWorkspaceShell', owner: 'workspace_shell', stateful: false },
  { object: 'ModularGridLayoutMap', idField: 'paneId', authorityStore: 'workspace-shell-policy', derivedViews: 'ModularWorkspaceShell', owner: 'workspace_shell', stateful: false },
  { object: 'ModularModuleSwitch', idField: 'paneId', authorityStore: 'workspace-shell-policy', derivedViews: 'ModularWorkspaceShell', owner: 'workspace_shell', stateful: false },
  { object: 'ModularGridPreset', idField: 'paneId', authorityStore: 'workspace-shell-policy', derivedViews: 'ModularWorkspaceShell', owner: 'workspace_shell', stateful: false },
  { object: 'ModularFloatingTarget', idField: 'paneId', authorityStore: 'workspace-shell-policy', derivedViews: 'ModularWorkspaceShell', owner: 'workspace_shell', stateful: false },
]);

export type ModularWorkspaceMode = 'workspace' | 'standard';
export type ModularWorkspaceLayoutMode = 'single' | 'left' | 'bottom';
export type ModularPaneModuleId = 'tui' | 'stream' | 'monitor';

// @table:decisions object=ModularWorkspaceMode module=workspace_shell
const MODE_ROWS = [
  { hasTabs: true, multiPage: null, hasQuad: null, mode: 'workspace' },
  { hasTabs: false, multiPage: true, hasQuad: null, mode: 'workspace' },
  { hasTabs: false, multiPage: false, hasQuad: true, mode: 'workspace' },
  { hasTabs: false, multiPage: false, hasQuad: false, mode: 'standard' },
] as const;

export function resolveModularWorkspaceMode(book: WorkspaceBook, activePage: WorkspaceBookPage): ModularWorkspaceMode {
  const hasTabs = activePage.layout.panes.some((pane) => pane.tabs.length > 0);
  return decideWorkspaceExact(MODE_ROWS, {
    hasTabs,
    multiPage: book.pages.length > 1,
    hasQuad: Boolean(book.pages.some((page) => Boolean(page.layout.quadLayout))),
  }).mode;
}

// @table:decisions object=ModularWorkspaceLayout module=workspace_shell
const LAYOUT_MODE_ROWS = [
  { quad: 'left', mode: 'left' },
  { quad: 'bottom', mode: 'bottom' },
  { quad: 'none', mode: 'single' },
] as const;

export function resolveWorkspaceLayoutMode(layout: AndroidWorkspaceState): ModularWorkspaceLayoutMode {
  return decideWorkspaceExact(LAYOUT_MODE_ROWS, { quad: layout.quadLayout ?? 'none' }).mode;
}

// @table:decisions object=ModularWorkspacePaneOrder module=workspace_shell
const PANE_ORDER_ROWS = [
  { mode: 'single', order: 'active' },
  { mode: 'left', order: 'main-first' },
  { mode: 'bottom', order: 'main-last' },
] as const;

type PaneOrder = 'active' | 'main-first' | 'main-last';

const PANE_ORDER_BUILDERS: Readonly<Record<PaneOrder, (panes: readonly AndroidWorkspacePane[], main: AndroidWorkspacePane | undefined) => AndroidWorkspacePane[]>> = {
  active: (_panes, main) => (main ? [main] : []),
  'main-first': (panes, main) => (main ? [main, ...panes.filter((pane) => pane.id !== main.id)] : [...panes]),
  'main-last': (panes, main) => (main ? [...panes.filter((pane) => pane.id !== main.id), main] : [...panes]),
};

export function resolveWorkspaceVisiblePanes(
  layout: AndroidWorkspaceState,
  hiddenPaneId?: string | null,
): AndroidWorkspacePane[] {
  const main = layout.panes.find((pane) => pane.id === layout.activePaneId) ?? layout.panes[0];
  const mode = resolveWorkspaceLayoutMode(layout);
  const order = decideWorkspaceExact(PANE_ORDER_ROWS, { mode }).order as PaneOrder;
  return PANE_ORDER_BUILDERS[order](layout.panes, main)
    .filter((pane) => pane.id !== hiddenPaneId);
}

export function resolveActiveWorkspacePane(layout: AndroidWorkspaceState): AndroidWorkspacePane | undefined {
  return layout.panes.find((pane) => pane.id === layout.activePaneId) ?? layout.panes[0];
}

export function resolvePaneContent(pane: AndroidWorkspacePane | undefined): WorkspaceContent | null {
  const tab = pane?.tabs.find((item) => item.id === pane.activeTabId) ?? pane?.tabs[0];
  return tab ? tab.content ?? { kind: 'tui', sessionId: tab.sessionId } : null;
}

// @table:decisions object=ModularPaneModule module=workspace_shell
const PANE_MODULE_ROWS = [
  { kind: 'tui', monitor: null, moduleId: 'tui' },
  { kind: 'stream', monitor: true, moduleId: 'monitor' },
  { kind: 'stream', monitor: false, moduleId: 'stream' },
  { kind: 'host-browser', monitor: true, moduleId: 'monitor' },
  { kind: 'host-browser', monitor: false, moduleId: 'stream' },
] as const;

export const MODULAR_MONITOR_CONNECTION_REF = 'modular:monitor';

export function resolvePaneModuleId(content: WorkspaceContent | null): ModularPaneModuleId {
  const kind = content?.kind ?? 'tui';
  return decideWorkspaceExact(PANE_MODULE_ROWS, {
    kind,
    monitor: content?.kind !== 'tui' && content?.connectionRef === MODULAR_MONITOR_CONNECTION_REF,
  }).moduleId;
}

export function isMonitorWorkspaceContent(content: WorkspaceContent | null): boolean {
  return resolvePaneModuleId(content) === 'monitor';
}

// @table:decisions object=ModularPaneTitle module=workspace_shell
const PANE_TITLE_ROWS = [
  { kind: 'tui', hasTitle: null, source: 'session' },
  { kind: 'stream', hasTitle: true, source: 'content' },
  { kind: 'stream', hasTitle: false, source: 'fallback' },
  { kind: 'host-browser', hasTitle: true, source: 'content' },
  { kind: 'host-browser', hasTitle: false, source: 'fallback' },
] as const;

export function resolveWorkspacePaneTitle(
  content: WorkspaceContent | null,
  sessionTitleById: ReadonlyMap<string, string>,
  fallback: string,
): string {
  const kind = content?.kind ?? 'tui';
  const contentTitle = content && content.kind !== 'tui'
    ? (content.ownerName?.trim() || content.title)
    : undefined;
  const source = decideWorkspaceExact(PANE_TITLE_ROWS, {
    kind,
    hasTitle: Boolean(contentTitle),
  }).source;
  const sourceValue = {
    session: content?.kind === 'tui' ? sessionTitleById.get(content.sessionId) ?? content.sessionId : fallback,
    content: contentTitle,
    fallback,
  }[source];
  return sourceValue ?? fallback;
}

export interface ModularFloatingTarget {
  readonly workspaceId: string;
  readonly paneId: string;
  readonly title: string;
}

export interface ModularFloatingState {
  readonly target: ModularFloatingTarget | null;
  readonly minimizedToOrb: boolean;
}

export type ModularFloatingEvent =
  | { readonly type: 'toggle-floating'; readonly target: ModularFloatingTarget }
  | { readonly type: 'minimize-to-orb'; readonly target: ModularFloatingTarget; readonly neighborWorkspaceId?: string | null }
  | { readonly type: 'show-floating'; readonly target: ModularFloatingTarget }
  | { readonly type: 'restore' }
  | { readonly type: 'close' };

// @table:decisions object=ModularFloatingTransition module=workspace_shell
const FLOATING_ROWS = [
  { event: 'toggle-floating', hasTarget: true, sameTarget: null, orbActive: null, op: 'close' },
  { event: 'toggle-floating', hasTarget: false, sameTarget: null, orbActive: null, op: 'open-floating' },
  { event: 'minimize-to-orb', hasTarget: true, sameTarget: true, orbActive: true, op: 'close' },
  { event: 'minimize-to-orb', hasTarget: true, sameTarget: true, orbActive: false, op: 'minimize' },
  { event: 'minimize-to-orb', hasTarget: true, sameTarget: false, orbActive: null, op: 'minimize' },
  { event: 'minimize-to-orb', hasTarget: false, sameTarget: null, orbActive: null, op: 'minimize' },
  { event: 'show-floating', hasTarget: null, sameTarget: null, orbActive: null, op: 'open-floating' },
  { event: 'restore', hasTarget: null, sameTarget: null, orbActive: null, op: 'close' },
  { event: 'close', hasTarget: null, sameTarget: null, orbActive: null, op: 'close' },
] as const;

type FloatingOp = 'close' | 'open-floating' | 'minimize';

export interface ModularFloatingTransitionResult {
  readonly state: ModularFloatingState;
  readonly selectWorkspaceId: string | null;
  readonly restoreTarget: ModularFloatingTarget | null;
}

const RESTORE_TARGET_BY_EVENT: Readonly<Record<ModularFloatingEvent['type'], (state: ModularFloatingState) => ModularFloatingTarget | null>> = {
  'toggle-floating': () => null,
  'minimize-to-orb': () => null,
  'show-floating': () => null,
  restore: (state) => state.target,
  close: () => null,
};

const FLOATING_EFFECTS: Readonly<Record<FloatingOp, (state: ModularFloatingState, event: ModularFloatingEvent) => ModularFloatingTransitionResult>> = {
  close: (state, event) => ({
    state: { target: null, minimizedToOrb: false },
    selectWorkspaceId: null,
    restoreTarget: RESTORE_TARGET_BY_EVENT[event.type](state),
  }),
  'open-floating': (_state, event) => ({
    state: {
      target: event.type === 'toggle-floating' || event.type === 'show-floating' ? event.target : null,
      minimizedToOrb: false,
    },
    selectWorkspaceId: null,
    restoreTarget: null,
  }),
  minimize: (_state, event) => ({
    state: { target: event.type === 'minimize-to-orb' ? event.target : null, minimizedToOrb: true },
    selectWorkspaceId: event.type === 'minimize-to-orb' ? event.neighborWorkspaceId ?? null : null,
    restoreTarget: null,
  }),
};

export function transitionModularFloating(
  state: ModularFloatingState,
  event: ModularFloatingEvent,
): ModularFloatingTransitionResult {
  const target = 'target' in event ? event.target : null;
  const sameTarget = Boolean(
    state.target && target &&
      state.target.workspaceId === target.workspaceId &&
      state.target.paneId === target.paneId,
  );
  const plan = decideWorkspaceExact(FLOATING_ROWS, {
    event: event.type,
    hasTarget: Boolean(state.target),
    sameTarget,
    orbActive: state.minimizedToOrb,
  });
  return FLOATING_EFFECTS[plan.op as FloatingOp](state, event);
}

// @table:decisions object=ModularFloatingCloseTarget module=workspace_shell
const CLOSE_TARGET_ROWS = [
  { match: true, op: 'close' },
  { match: false, op: 'keep' },
] as const;

export function closeWorkspaceFloatingIfTarget(
  state: ModularFloatingState,
  workspaceId: string,
): ModularFloatingTransitionResult {
  const plan = decideWorkspaceExact(CLOSE_TARGET_ROWS, {
    match: state.target?.workspaceId === workspaceId,
  });
  return plan.op === 'close'
    ? transitionModularFloating(state, { type: 'close' })
    : { state, selectWorkspaceId: null, restoreTarget: null };
}

// @table:decisions object=ModularFloatingRestore module=workspace_shell
const RESTORE_PANE_ROWS = [
  { pageFound: true, paneFound: true, selectWorkspaceId: 'page', layoutUpdate: 'active-pane' },
  { pageFound: true, paneFound: false, selectWorkspaceId: 'page', layoutUpdate: null },
  { pageFound: false, paneFound: null, selectWorkspaceId: null, layoutUpdate: null },
] as const;

export interface ModularFloatingRestoreAction {
  readonly selectWorkspaceId: string | null;
  readonly layoutUpdate: { readonly workspaceId: string; readonly layout: AndroidWorkspaceState } | null;
}

export function resolveFloatingRestoreAction(book: WorkspaceBook, target: ModularFloatingTarget): ModularFloatingRestoreAction {
  const page = book.pages.find((item) => item.id === target.workspaceId);
  const paneFound = Boolean(page?.layout.panes.some((pane) => pane.id === target.paneId));
  const plan = decideWorkspaceExact(RESTORE_PANE_ROWS, {
    pageFound: Boolean(page),
    paneFound,
  });
  const selectWorkspaceId = plan.selectWorkspaceId === 'page' && page ? page.id : null;
  const layoutUpdate = plan.layoutUpdate === 'active-pane' && page
    ? { workspaceId: page.id, layout: { ...page.layout, activePaneId: target.paneId } }
    : null;
  return { selectWorkspaceId, layoutUpdate };
}

// @table:decisions object=ModularFloatingNeighbor module=workspace_shell
const NEIGHBOR_ROWS = [
  { pageCount: 1, nextWorkspaceId: null },
  { pageCount: 2, nextWorkspaceId: 'next' },
] as const;

export function resolveNeighborWorkspaceId(book: WorkspaceBook, activeWorkspaceId: string): string | null {
  const count = Math.min(book.pages.length, 2);
  const plan = decideWorkspaceExact(NEIGHBOR_ROWS, { pageCount: count });
  const index = book.pages.findIndex((page) => page.id === activeWorkspaceId);
  const next = book.pages[(index + 1) % book.pages.length];
  return plan.nextWorkspaceId === 'next' && next && next.id !== activeWorkspaceId ? next.id : null;
}

// @table:decisions object=ModularGridLayoutMap module=workspace_shell
const GRID_LAYOUT_MAP_ROWS = [
  { layout: '1x1', action: 'single' },
  { layout: '1x2', action: 'keep' },
  { layout: '2x1', action: 'keep' },
  { layout: '1+2', action: 'left' },
] as const;

export function resolveWorkspaceGridLayoutAction(layoutId: string): 'single' | 'keep' | 'left' {
  return decideWorkspaceExact(GRID_LAYOUT_MAP_ROWS, { layout: layoutId }).action;
}

// @table:decisions object=ModularModuleSwitch module=workspace_shell
const MODULE_SWITCH_ROWS = [
  { moduleId: 'tui', hasStream: null, action: 'attach', source: 'tui' },
  { moduleId: 'stream', hasStream: true, action: 'attach', source: 'stream' },
  { moduleId: 'stream', hasStream: false, action: 'picker', source: null },
  { moduleId: 'monitor', hasStream: null, action: 'attach', source: 'monitor' },
] as const;

export interface ModularModuleSwitchContext {
  readonly tuiSessionId: string | null;
  readonly tuiHostId: string | null;
  readonly streamTarget: { readonly targetWindowId: string; readonly title: string; readonly appName?: string } | null;
  readonly streamConnectionRef: string;
}

export interface ModularModuleSwitchAction {
  readonly action: 'attach' | 'picker';
  readonly content: WorkspaceContent | null;
}

export function resolveModuleSwitchAction(
  moduleId: ModularPaneModuleId,
  context: ModularModuleSwitchContext,
): ModularModuleSwitchAction {
  const plan = decideWorkspaceExact(MODULE_SWITCH_ROWS, {
    moduleId,
    hasStream: Boolean(context.streamTarget),
  });
  const contents: Record<string, WorkspaceContent | null> = {
    tui: {
      kind: 'tui',
      sessionId: context.tuiSessionId ?? 'dev-claude',
      connectionRef: context.tuiHostId ?? 'local',
    },
    stream: context.streamTarget
      ? {
          kind: 'stream',
          connectionRef: context.streamConnectionRef,
          targetRef: context.streamTarget.targetWindowId,
          title: context.streamTarget.title,
          ...(context.streamTarget.appName ? { appBundleId: context.streamTarget.appName } : {}),
        }
      : null,
    monitor: {
      kind: 'stream',
      connectionRef: MODULAR_MONITOR_CONNECTION_REF,
      targetRef: MODULAR_MONITOR_CONNECTION_REF,
      title: '资源监控',
    },
  };
  return {
    action: plan.action as 'attach' | 'picker',
    content: plan.source ? contents[plan.source] ?? null : null,
  };
}

// @table:decisions object=ModularGridPreset module=workspace_shell
const GRID_PRESET_ROWS = [
  { layout: '1x1', multiple: null, op: 'single' },
  { layout: '1+2', multiple: true, op: 'left' },
  { layout: '1+2', multiple: false, op: 'keep' },
  { layout: '1x2', multiple: null, op: 'keep' },
  { layout: '2x1', multiple: null, op: 'keep' },
] as const;

export function resolveWorkspaceGridPreset(
  layout: AndroidWorkspaceState,
  layoutId: string,
  reconcile: (layout: AndroidWorkspaceState) => AndroidWorkspaceState,
): AndroidWorkspaceState {
  const plan = decideWorkspaceExact(GRID_PRESET_ROWS, {
    layout: layoutId,
    multiple: layout.panes.length > 1,
  });
  const main = layout.panes.find((pane) => pane.id === layout.activePaneId) ?? layout.panes[0];
  const builders: Readonly<Record<string, () => AndroidWorkspaceState>> = {
    single: () => reconcile(main
      ? { activePaneId: main.id, quadLayout: undefined, panes: [{ ...main, size: 1 }] }
      : layout),
    left: () => reconcile({ ...layout, quadLayout: 'left' }),
    keep: () => layout,
  };
  return builders[plan.op]();
}

export function resolveWorkspacePaneCellStyle(
  layoutMode: ModularWorkspaceLayoutMode,
  paneId: string,
  mainPaneId: string | undefined,
  visibleIndex: number,
  visibleCount: number,
): { readonly gridColumn?: string; readonly gridRow?: string } {
  const isMain = paneId === mainPaneId;
  const builders: Readonly<Record<ModularWorkspaceLayoutMode, () => { readonly gridColumn?: string; readonly gridRow?: string }>> = {
    single: () => ({}),
    left: () => (isMain
      ? { gridColumn: '1', gridRow: `1 / span ${Math.max(1, visibleCount - 1)}` }
      : { gridColumn: '2', gridRow: String(visibleIndex) }),
    bottom: () => (isMain
      ? { gridColumn: '1 / -1', gridRow: '2' }
      : { gridColumn: String(visibleIndex + 1), gridRow: '1' }),
  };
  return builders[layoutMode]();
}

// @table:decisions object=ModularFloatingTarget module=workspace_shell
const TARGET_PICK_ROWS = [
  { mode: 'workspace', source: 'workspace' },
  { mode: 'standard', source: 'standard' },
] as const;

export function selectFloatingTarget(
  mode: ModularWorkspaceMode,
  workspaceTarget: ModularFloatingTarget,
  standardTarget: ModularFloatingTarget,
): ModularFloatingTarget {
  const plan = decideWorkspaceExact(TARGET_PICK_ROWS, { mode });
  return { workspace: workspaceTarget, standard: standardTarget }[plan.source];
}
