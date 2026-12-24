// @policy-table
import {
  createStorageSchemaTable,
  extractCanonicalAppName,
  type SplitTreeNode,
} from '@zterm/shared';
import type { MacWorkbenchState, MacWorkbenchTab } from './workbench-model';

export const MAC_SHARED_GROUP_LAYOUTS_STORAGE_KEY = 'zterm:mac-shared-group-layouts:v1';

export type MacSharedGroupLayoutNode =
  | { readonly type: 'leaf'; readonly appKey: string; readonly appName?: string }
  | {
      readonly type: 'split';
      readonly direction: 'row' | 'column';
      readonly ratio: number;
      readonly first: MacSharedGroupLayoutNode;
      readonly second: MacSharedGroupLayoutNode;
    };

export interface MacSharedGroupLayoutRecord {
  readonly hostKey: string;
  readonly updatedAt: number;
  readonly tree: MacSharedGroupLayoutNode;
}

const MIN_RATIO = 0.15;
const MAX_RATIO = 0.85;

function clampRatio(value: number): number {
return (!Number.isFinite(value)) ? (() => { return 0.5; })() : (() => {
return Math.max(MIN_RATIO, Math.min(MAX_RATIO, value));
})();
}

function parseLayoutNode(raw: unknown, depth = 0): MacSharedGroupLayoutNode | null {
return (depth > 16 || !raw || typeof raw !== 'object') ? (() => { return null; })() : (() => {
const node = raw as Record<string, unknown>;
return (node.type === 'leaf' && typeof node.appKey === 'string' && node.appKey.trim()) ? (() => {
    const appName = typeof node.appName === 'string' && node.appName.trim() ? node.appName.trim().toLowerCase() : undefined;
    return {
      type: 'leaf',
      appKey: node.appKey.trim(),
      ...(appName ? { appName } : {}),
    };
  })() : (node.type === 'split' && (node.direction === 'row' || node.direction === 'column')) ? (() => {
const first = parseLayoutNode(node.first, depth + 1);
const second = parseLayoutNode(node.second, depth + 1);
return (!first || !second) ? (() => { return null; })() : (() => {
return {
      type: 'split',
      direction: node.direction,
      ratio: clampRatio(Number(node.ratio)),
      first,
      second,
    };
})();
})() : (() => {
return null;
})();
})();
}

const SHARED_GROUP_LAYOUT_STORAGE_TABLE = createStorageSchemaTable({
  layouts: {
    kind: 'custom',
    key: MAC_SHARED_GROUP_LAYOUTS_STORAGE_KEY,
    fallback: {} as Record<string, MacSharedGroupLayoutRecord>,
    parse: (raw): Record<string, MacSharedGroupLayoutRecord> => {
return (!raw) ? (() => { return {}; })() : (() => {
const parsed = JSON.parse(raw) as unknown;
return (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) ? (() => { return {}; })() : (() => {
const out: Record<string, MacSharedGroupLayoutRecord> = {};
__policyT1: for (const [hostKey, value] of Object.entries(parsed as Record<string, unknown>)) {
        for (let __policyOnce1 = (!value || typeof value !== 'object') ? 1 : 0; __policyOnce1-- > 0;) { continue __policyT1; }
        const entry = value as Record<string, unknown>;
        const tree = parseLayoutNode(entry.tree);
        for (let __policyOnce2 = (!tree) ? 1 : 0; __policyOnce2-- > 0;) { continue __policyT1; }
        out[hostKey] = {
          hostKey,
          updatedAt: typeof entry.updatedAt === 'number' && Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0,
          tree: tree!,
        };
      }
return out;
})();
})();
},
    serialize: (value) => JSON.stringify(value),
  },
  cleared: {
    kind: 'boolean',
    key: 'zterm:mac-cleared-shared-groups:v1',
    fallback: false,
    trueLiteral: '1',
    falseLiteral: '0',
  },
});

export function hasClearedLegacySharedGroupLayouts(): boolean {
  return SHARED_GROUP_LAYOUT_STORAGE_TABLE.cleared.read();
}

export function clearLegacySharedGroupLayouts(): void {
  SHARED_GROUP_LAYOUT_STORAGE_TABLE.layouts.clear();
  SHARED_GROUP_LAYOUT_STORAGE_TABLE.cleared.write(true);
}

export function resolveSharedGroupHostKey(
  tab: Pick<MacWorkbenchTab, 'persistedHostId' | 'runtimeKey' | 'draftTarget'> | null | undefined,
): string | null {
return (!tab) ? (() => { return null; })() : (tab.persistedHostId?.trim()) ? (() => { return `host:${tab.persistedHostId.trim()}`; })() : (tab.runtimeKey?.trim()) ? (() => { return `rt:${tab.runtimeKey.trim()}`; })() : (tab.draftTarget?.bridgeHost?.trim()) ? (() => {
    return `addr:${tab.draftTarget.bridgeHost.trim().toLowerCase()}:${tab.draftTarget.bridgePort ?? 0}`;
  })() : (() => {
return null;
})();
}

export function resolveSharedGroupAppKeys(input: {
  targetId?: string;
  appBundleId?: string;
  appName?: string;
  title?: string;
}): string[] {
  const keys: string[] = [];
  const bundle = input.appBundleId?.trim().toLowerCase();
  ((bundle) ? (() => { keys.push(`bundle:${bundle}`); })() : undefined);
  const canonical = extractCanonicalAppName(input.appName || input.title || '', input.appBundleId).trim().toLowerCase();
  ((canonical) ? (() => { keys.push(`app:${canonical}`); })() : undefined);
  const tid = input.targetId?.trim();
  ((tid) ? (() => { keys.push(`target:${tid}`); })() : undefined);
  return keys;
}

export function resolvePrimarySharedGroupAppKey(input: {
  targetId?: string;
  appBundleId?: string;
  appName?: string;
  title?: string;
}): string | null {
  return resolveSharedGroupAppKeys(input)[0] ?? null;
}

function countLayoutLeaves(node: MacSharedGroupLayoutNode): number {
  return node.type === 'leaf' ? 1 : countLayoutLeaves(node.first) + countLayoutLeaves(node.second);
}

function projectSplitTreeToGroup(
  node: SplitTreeNode<MacWorkbenchTab>,
  paneAppInfoMap: ReadonlyMap<string, { appKey: string; appName?: string }>,
): MacSharedGroupLayoutNode | null {
return (node.type === 'leaf') ? (() => {
    const info = paneAppInfoMap.get(node.pane.id);
    return info
      ? {
          type: 'leaf',
          appKey: info.appKey,
          ...(info.appName ? { appName: info.appName } : {}),
        }
      : null;
  })() : (() => {
const first = projectSplitTreeToGroup(node.first, paneAppInfoMap);
const second = projectSplitTreeToGroup(node.second, paneAppInfoMap);
return (first && second) ? (() => {
    return {
      type: 'split',
      direction: node.direction,
      ratio: clampRatio(node.ratio),
      first,
      second,
    };
  })() : (() => {
return first ?? second;
})();
})();
}

export function extractSharedGroupLayoutRecord(
  state: MacWorkbenchState,
  sourceTabId: string,
  hostKey: string,
  nowMs = Date.now(),
): MacSharedGroupLayoutRecord | null {
return (!state.paneTreeRoot || !hostKey.trim()) ? (() => { return null; })() : (() => {
const paneAppInfoMap = new Map<string, { appKey: string; appName?: string }>();
__policyT2: for (const pane of state.workspace.panes) {
    const groupTab = pane.tabs.find(
      (tab) => tab.id === sourceTabId || tab.remoteStreamSourceKey === sourceTabId,
    );
    for (let __policyOnce6 = (!groupTab) ? 1 : 0; __policyOnce6-- > 0;) { continue __policyT2; }
    const liveGroupTab = groupTab!;
    const descriptor = liveGroupTab.id === sourceTabId
      ? liveGroupTab.remoteStreamSelectedApps?.find((app) => app.targetId === (liveGroupTab.remoteStreamSlot?.targetId || liveGroupTab.remoteStreamTargetId))
      : undefined;
    const rawBundle = liveGroupTab.remoteStreamAppBundleId || descriptor?.appBundleId;
    const rawName = liveGroupTab.remoteStreamAppName || descriptor?.appName;
    const rawTitle = liveGroupTab.remoteStreamSlot?.title || liveGroupTab.title;
    const appKey = resolvePrimarySharedGroupAppKey({
      targetId: liveGroupTab.remoteStreamSlot?.targetId || liveGroupTab.remoteStreamTargetId,
      appBundleId: rawBundle,
      appName: rawName,
      title: rawTitle,
    });
    const canonicalName = extractCanonicalAppName(rawName || rawTitle || '', rawBundle).trim().toLowerCase() || undefined;
    ((appKey) ? (() => {
      paneAppInfoMap.set(pane.id, { appKey, ...(canonicalName ? { appName: canonicalName } : {}) });
    })() : undefined);
  }
return (paneAppInfoMap.size < 2) ? (() => { return null; })() : (() => {
const tree = projectSplitTreeToGroup(state.paneTreeRoot, paneAppInfoMap);
return (!tree || countLayoutLeaves(tree) < 2) ? (() => { return null; })() : (() => {
return {
    hostKey: hostKey.trim(),
    updatedAt: nowMs,
    tree,
  };
})();
})();
})();
}

export function loadMacSharedGroupLayout(
  hostKey: string,
  storage?: Storage | null,
): MacSharedGroupLayoutRecord | null {
return (!hostKey.trim()) ? (() => { return null; })() : (() => {
const all = SHARED_GROUP_LAYOUT_STORAGE_TABLE.layouts.read(storage);
return all[hostKey.trim()] ?? null;
})();
}

export function saveMacSharedGroupLayout(
  record: MacSharedGroupLayoutRecord,
  storage?: Storage | null,
): void {
const hostKey = record.hostKey.trim();
return (!hostKey) ? (() => { return; })() : (() => {
const all = { ...SHARED_GROUP_LAYOUT_STORAGE_TABLE.layouts.read(storage) };
all[hostKey] = { ...record, hostKey };
SHARED_GROUP_LAYOUT_STORAGE_TABLE.layouts.write(all, storage);
})();
}

export interface SharedGroupLeafCandidate {
  readonly leaf: SplitTreeNode<MacWorkbenchTab>;
  readonly keys: readonly string[];
}

export function buildTreeFromSavedSharedGroupLayout(
  record: MacSharedGroupLayoutRecord | null | undefined,
  candidates: readonly SharedGroupLeafCandidate[],
  createSplitId: () => string,
): SplitTreeNode<MacWorkbenchTab> | null {
return (!record || candidates.length < 2) ? (() => { return null; })() : (() => {
const usedIndices = new Set<number>();
const takeCandidateForLeaf = (leaf: { appKey: string; appName?: string }): SplitTreeNode<MacWorkbenchTab> | null => {
const exactIndex = candidates.findIndex(
      (candidate, idx) => !usedIndices.has(idx) && candidate.keys.includes(leaf.appKey),
    );
return (exactIndex >= 0) ? (() => {
      usedIndices.add(exactIndex);
      return candidates[exactIndex]!.leaf;
    })() : (() => {
for (let __policyOnce1 = (leaf.appName) ? 1 : 0; __policyOnce1-- > 0;) {
      const appKeyFallback = `app:${leaf.appName!.toLowerCase()}`;
      const fallbackIndex = candidates.findIndex(
        (candidate, idx) => !usedIndices.has(idx) && candidate.keys.includes(appKeyFallback),
      );
      for (let __policyOnce8 = (fallbackIndex >= 0) ? 1 : 0; __policyOnce8-- > 0;) {
        usedIndices.add(fallbackIndex);
        return candidates[fallbackIndex]!.leaf;
      }
    }
return null;
})();
};
const materialize = (node: MacSharedGroupLayoutNode): SplitTreeNode<MacWorkbenchTab> | null => {
return (node.type === 'leaf') ? (() => {
      return takeCandidateForLeaf(node);
    })() : (() => {
const first = materialize(node.first);
const second = materialize(node.second);
return (first && second) ? (() => {
      return {
        id: createSplitId(),
        type: 'split',
        direction: node.direction,
        ratio: clampRatio(node.ratio),
        first,
        second,
      };
    })() : (() => {
return first ?? second;
})();
})();
};
let rebuilt = materialize(record.tree);
return (!rebuilt) ? (() => { return null; })() : (usedIndices.size < 2 && candidates.length >= 2) ? (() => { return null; })() : (() => {
__policyT3: for (let i = 0; i < candidates.length; i += 1) {
    for (let __policyOnce9 = (usedIndices.has(i)) ? 1 : 0; __policyOnce9-- > 0;) { continue __policyT3; }
    rebuilt = {
      id: createSplitId(),
      type: 'split',
      direction: 'row',
      ratio: Math.max(MIN_RATIO, Math.min(MAX_RATIO, usedIndices.size / (usedIndices.size + 1))),
      first: rebuilt,
      second: candidates[i]!.leaf,
    };
    usedIndices.add(i);
  }
return rebuilt;
})();
})();
}
