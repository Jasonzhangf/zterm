// @policy-table
import {
  closeSplitTreePane,
  distributeEvenPaneSizes,
  listSplitTreeLeaves,
  splitTreePane,
  type SplitTreeLeafNode,
  type SplitTreeNode,
} from '@zterm/shared';
import { makeV3Chip } from '@zterm/shared/chips/v3-chip-wasm';
import type { AndroidWorkspaceState, AndroidWorkspaceTab } from './types';
import { buildQuadMetaFields } from './workspace-split-meta';

export const MIN_QUAD_PANES = 2;
export const QUAD_PANE_COUNT = 4;
export const MAX_QUAD_PANES = 16;

interface WirePaneDesc {
  readonly id: string;
  readonly tabCount: number;
  readonly size: number;
}

interface WireQuadPlan {
  readonly op: 'empty' | 'maximize' | 'retain-grid';
  readonly activePaneId: string;
  readonly paneIds: string[];
  readonly evenSize: number;
  readonly retainedDraft: boolean;
  readonly changed: boolean;
}

const evalWorkspaceSplit = makeV3Chip<Record<string, unknown>, { readonly plan: WireQuadPlan }>(
  'workspace_split_eval',
);

function pickBool<T>(flag: boolean, whenTrue: T, whenFalse: T): T {
  const table: Record<'true' | 'false', T> = { true: whenTrue, false: whenFalse };
  return table[String(flag) as 'true' | 'false'];
}

function callBool<T>(flag: boolean, whenTrue: { (): T }, whenFalse: { (): T }): T {
  return pickBool(flag, whenTrue, whenFalse)();
}

function failMissingPane(id: string): never {
  throw new Error(`workspace tree references missing pane ${id}`);
}

function failEmptyWorkspaceTree(): never {
  throw new Error('workspace tree requires at least one pane');
}

function failInvalidQuadCount(): never {
  throw new Error(`多格布局仅支持 1 至 ${MAX_QUAD_PANES} 个面板`);
}

function toPaneDescriptors(panes: AndroidWorkspaceState['panes']): WirePaneDesc[] {
  const out: WirePaneDesc[] = [];
  function step(index: number): WirePaneDesc[] {
    return callBool(
      index >= panes.length,
      function done() { return out; },
      function next() {
        const pane = panes[index]!;
        out.push({ id: pane.id, tabCount: pane.tabs.length, size: pane.size });
        return step(index + 1);
      },
    );
  }
  return step(0);
}

function indexPanesById(
  panes: AndroidWorkspaceState['panes'],
): ReadonlyMap<string, AndroidWorkspaceState['panes'][number]> {
  const map = new Map<string, AndroidWorkspaceState['panes'][number]>();
  function step(index: number): ReadonlyMap<string, AndroidWorkspaceState['panes'][number]> {
    return callBool(
      index >= panes.length,
      function done() { return map; },
      function next() {
        const pane = panes[index]!;
        map.set(pane.id, pane);
        return step(index + 1);
      },
    );
  }
  return step(0);
}

function resolvePanesByIds(
  byId: ReadonlyMap<string, AndroidWorkspaceState['panes'][number]>,
  ids: readonly string[],
): AndroidWorkspaceState['panes'] {
  const out: AndroidWorkspaceState['panes'] = [];
  function step(index: number): AndroidWorkspaceState['panes'] {
    return callBool(
      index >= ids.length,
      function done() { return out; },
      function next() {
        const id = ids[index]!;
        const pane = byId.get(id);
        callBool(
          Boolean(pane),
          function keep() { out.push(pane!); },
          function skip() {},
        );
        return step(index + 1);
      },
    );
  }
  return step(0);
}

export function setQuadLayout(
  layout: AndroidWorkspaceState,
  mode: NonNullable<AndroidWorkspaceState['quadLayout']>,
): AndroidWorkspaceState {
  const invalid = !layout.panes.length || layout.panes.length > MAX_QUAD_PANES;
  void (invalid && failInvalidQuadCount());
  const plan = evalWorkspaceSplit({
    op: 'set-quad-layout',
    panes: toPaneDescriptors(layout.panes),
    preferredActiveId: layout.activePaneId,
  }).plan;
  const unchanged = layout.quadLayout === mode && !plan.changed;
  return callBool(
    unchanged,
    function same() { return layout; },
    function update() {
      const panes = resolvePanesByIds(indexPanesById(layout.panes), plan.paneIds);
      return {
        quadLayout: mode,
        ...buildQuadMetaFields(layout, panes),
        panes: distributeEvenPaneSizes(panes),
        activePaneId: plan.activePaneId,
      };
    },
  );
}

function buildSinglePaneLayout(
  layout: AndroidWorkspaceState,
  pane: AndroidWorkspaceState['panes'][number],
  draft: boolean,
): AndroidWorkspaceState {
  return pickBool(
    draft,
    { ...layout, panes: [pane], activePaneId: pane.id },
    { panes: [pane], activePaneId: pane.id },
  );
}

export function closeQuadPane(layout: AndroidWorkspaceState, id: string, draft = false): AndroidWorkspaceState {
  const byId = indexPanesById(layout.panes);
  const closed = byId.get(id);
  const skip = (!layout.quadLayout && !draft) || !closed;
  return callBool(
    skip,
    function keepLayout() { return layout; },
    function applyClose() {
      const plan = evalWorkspaceSplit({
        op: 'close-quad-pane',
        panes: toPaneDescriptors(layout.panes),
        activePaneId: layout.activePaneId,
        closingId: id,
        draft,
      }).plan;
      const byOp: Record<WireQuadPlan['op'], { (): AndroidWorkspaceState }> = {
        empty: function onEmpty() {
          const emptyPane = { id, size: 1, tabs: [], activeTabId: '' };
          return buildSinglePaneLayout(layout, emptyPane, draft);
        },
        maximize: function onMaximize() {
          const single = byId.get(plan.paneIds[0]!)!;
          return buildSinglePaneLayout(layout, { ...single, size: 1 }, draft);
        },
        'retain-grid': function onRetain() {
          const remaining = resolvePanesByIds(byId, plan.paneIds);
          return {
            ...layout,
            panes: distributeEvenPaneSizes(remaining),
            activePaneId: plan.activePaneId,
          };
        },
      };
      return byOp[plan.op]();
    },
  );
}

function hasPaneId(leaves: readonly SplitTreeLeafNode<AndroidWorkspaceTab>[], paneId: string): boolean {
  function step(index: number): boolean {
    return callBool(
      index >= leaves.length,
      function miss() { return false; },
      function check() {
        return callBool(
          leaves[index]!.pane.id === paneId,
          function hit() { return true; },
          function next() { return step(index + 1); },
        );
      },
    );
  }
  return step(0);
}

function pruneTreeLeaves(
  initialTree: SplitTreeNode<AndroidWorkspaceTab> | undefined,
  nextPaneIds: ReadonlySet<string>,
  activePaneId: string,
): SplitTreeNode<AndroidWorkspaceTab> | undefined {
  return callBool(
    !initialTree,
    function none() { return undefined; },
    function prune() {
      const leaves = listSplitTreeLeaves(initialTree!);
      function step(
        index: number,
        acc: SplitTreeNode<AndroidWorkspaceTab> | undefined,
      ): SplitTreeNode<AndroidWorkspaceTab> | undefined {
        return callBool(
          index >= leaves.length || !acc,
          function done() { return acc; },
          function check() {
            const leaf = leaves[index]!;
            const nextAcc = callBool(
              nextPaneIds.has(leaf.pane.id),
              function keep() { return acc; },
              function close() {
                const closed = closeSplitTreePane({ tree: acc!, activePaneId }, leaf.pane.id);
                return pickBool(closed.tree === acc, undefined, closed.tree);
              },
            );
            return step(index + 1, nextAcc);
          },
        );
      }
      return step(0, initialTree);
    },
  );
}

function insertMissingTreePanes(
  seededTree: SplitTreeNode<AndroidWorkspaceTab>,
  panes: AndroidWorkspaceState['panes'],
  activePaneId: string,
): SplitTreeNode<AndroidWorkspaceTab> {
  function step(index: number, acc: SplitTreeNode<AndroidWorkspaceTab>): SplitTreeNode<AndroidWorkspaceTab> {
    return callBool(
      index >= panes.length,
      function done() { return acc; },
      function check() {
        const pane = panes[index]!;
        const leaves = listSplitTreeLeaves(acc);
        const nextAcc = callBool(
          hasPaneId(leaves, pane.id),
          function existing() { return acc; },
          function insert() {
            const target = leaves[leaves.length - 1]!;
            return splitTreePane(
              { tree: acc, activePaneId },
              target.pane.id,
              'right',
              pane.tabs[0] ?? null,
              pane.id,
            ).tree;
          },
        );
        return step(index + 1, nextAcc);
      },
    );
  }
  return step(0, seededTree);
}

function projectSplitTreeNode(
  node: SplitTreeNode<AndroidWorkspaceTab>,
  byId: ReadonlyMap<string, AndroidWorkspaceState['panes'][number]>,
): SplitTreeNode<AndroidWorkspaceTab> {
  return callBool<SplitTreeNode<AndroidWorkspaceTab>>(
    node.type === 'leaf',
    function projectLeaf() {
      const leaf = node as SplitTreeLeafNode<AndroidWorkspaceTab>;
      const pane = byId.get(leaf.pane.id) ?? failMissingPane(leaf.pane.id);
      return { ...leaf, pane };
    },
    function projectSplit() {
      const split = node as Exclude<SplitTreeNode<AndroidWorkspaceTab>, SplitTreeLeafNode<AndroidWorkspaceTab>>;
      return {
        ...split,
        first: projectSplitTreeNode(split.first, byId),
        second: projectSplitTreeNode(split.second, byId),
      };
    },
  );
}

function projectLeafPanes(
  leaves: readonly SplitTreeLeafNode<AndroidWorkspaceTab>[],
  byId: ReadonlyMap<string, AndroidWorkspaceState['panes'][number]>,
): AndroidWorkspaceState['panes'] {
  const out: AndroidWorkspaceState['panes'] = [];
  function step(index: number): AndroidWorkspaceState['panes'] {
    return callBool(
      index >= leaves.length,
      function done() { return out; },
      function next() {
        const pane = leaves[index]!.pane;
        out.push({ ...pane, size: byId.get(pane.id)!.size });
        return step(index + 1);
      },
    );
  }
  return step(0);
}

function rebuildSplitTree(
  next: AndroidWorkspaceState,
  previousTree?: SplitTreeNode<AndroidWorkspaceTab>,
): AndroidWorkspaceState {
  const byId = indexPanesById(next.panes);
  const nextPaneIds = new Set(byId.keys());
  const prunedTree = pruneTreeLeaves(next.splitTree ?? previousTree, nextPaneIds, next.activePaneId);
  const seededTree: SplitTreeNode<AndroidWorkspaceTab> = prunedTree
    ?? { id: `leaf-${next.panes[0]!.id}`, type: 'leaf', pane: next.panes[0]! };
  const tree = insertMissingTreePanes(seededTree, next.panes, next.activePaneId);
  const splitTree = projectSplitTreeNode(tree, byId);
  return {
    ...next,
    splitTree,
    panes: projectLeafPanes(listSplitTreeLeaves(splitTree), byId),
  };
}

/** Existing flat consumers are a projection of the same owner's tree leaves. */
export function reconcileWorkspaceSplitTree(
  next: AndroidWorkspaceState,
  previousTree?: SplitTreeNode<AndroidWorkspaceTab>,
): AndroidWorkspaceState {
  void (!next.panes.length && failEmptyWorkspaceTree());
  const plan = evalWorkspaceSplit({
    op: 'reconcile-tree',
    panes: toPaneDescriptors(next.panes),
    activePaneId: next.activePaneId,
    hasQuadLayout: Boolean(next.quadLayout),
  }).plan;
  return callBool(
    Boolean(next.quadLayout),
    function quad() { return setQuadLayout(next, next.quadLayout!); },
    function tree() {
      return rebuildSplitTree({ ...next, activePaneId: plan.activePaneId }, previousTree);
    },
  );
}
