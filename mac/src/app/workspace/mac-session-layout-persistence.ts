// @policy-table
import type { EditableHost, SplitTreeDirection, SplitTreeNode } from '@zterm/shared';
import { resolveMacRemoteStreamSourceKind, type MacRemoteStreamSourceKind } from '../../operators/mac-source-policy';
import type { MacAppTabContainer, MacWorkbenchTab } from './workbench-model';
import type { MacRemoteStreamAppDescriptor, MacRuntimeKey } from './workspace-store';

/**
 * Layer 1 (Pure Container Layout): stores ONLY app tabs, split tree geometry,
 * pane ids, sizes, and active ids — zero coupling to stream runtime state.
 */
export type MacPersistedLayoutTreeNode =
  | { readonly id: string; readonly type: 'leaf'; readonly paneId: string; readonly size?: number }
  | {
      readonly id: string;
      readonly type: 'split';
      readonly direction: SplitTreeDirection;
      readonly ratio: number;
      readonly first: MacPersistedLayoutTreeNode;
      readonly second: MacPersistedLayoutTreeNode;
    };

export interface MacPersistedAppTabLayout {
  readonly id: string;
  readonly title: string;
  readonly customTitle?: boolean;
  readonly floating?: boolean;
  readonly activePaneId: string;
  readonly paneTreeRoot?: MacPersistedLayoutTreeNode;
  readonly panes: ReadonlyArray<{
    readonly id: string;
    readonly size?: number;
    readonly activeTabId: string;
  }>;
}

/**
 * Layer 2 (Pure Pane Content Binding): each pane stores its own declarative binding.
 * Stream panes belonging to one host group share a stable `groupId` without fragile
 * cross-tab primary references.
 */
export interface MacPersistedStreamContentBinding {
  readonly id: string;
  readonly kind: 'remote-stream';
  readonly title: string;
  readonly runtimeKey?: MacRuntimeKey;
  readonly persistedHostId?: string;
  readonly sessionName?: string;
  readonly draftTarget?: EditableHost;
  readonly preferredTargetKind?: 'browser' | 'any';
  readonly sourceKind: MacRemoteStreamSourceKind;
  readonly groupId?: string;
  readonly targetId?: string;
  readonly appName?: string;
  readonly appBundleId?: string;
  readonly mode?: 'desktop' | 'multi-app' | 'fullscreen-app';
  readonly isolation?: 'merged' | 'standalone';
  readonly selectedTargetIds?: readonly string[];
  readonly selectedApps?: readonly MacRemoteStreamAppDescriptor[];
}

export interface MacPersistedNonStreamContentBinding {
  readonly id: string;
  readonly kind: 'empty' | 'connection' | 'local-tmux' | 'web';
  readonly title: string;
  readonly runtimeKey?: MacRuntimeKey;
  readonly persistedHostId?: string;
  readonly sessionName?: string;
  readonly draftTarget?: EditableHost;
  readonly localSessionName?: string;
  readonly webUrl?: string;
  readonly preferredTargetKind?: 'browser' | 'any';
}

export type MacPersistedPaneContentBinding =
  | MacPersistedStreamContentBinding
  | MacPersistedNonStreamContentBinding;

export interface MacPersistedSessionTwoLayerV2 {
  readonly version: 2;
  readonly layout: {
    readonly activeAppTabId?: string;
    readonly appTabs: readonly MacPersistedAppTabLayout[];
  };
  readonly content: Readonly<Record<string, Readonly<Record<string, readonly MacPersistedPaneContentBinding[]>>>>;
}

export interface MacLegacyAppTabsPayloadV1 {
  readonly activeAppTabId?: string;
  readonly appTabs: MacAppTabContainer[];
}

function resolveGroupHostKey(tab: Pick<MacWorkbenchTab, 'persistedHostId' | 'runtimeKey' | 'draftTarget'>): string {
return (tab.persistedHostId?.trim()) ? (() => { return tab.persistedHostId.trim(); })() : (tab.runtimeKey?.trim()) ? (() => { return tab.runtimeKey.trim(); })() : (tab.draftTarget?.bridgeHost?.trim()) ? (() => {
    return `${tab.draftTarget.bridgeHost.trim().toLowerCase()}:${tab.draftTarget.bridgePort || 0}`;
  })() : (() => {
return 'unknown';
})();
}

function stripTreeToLayoutOnly(node?: SplitTreeNode<MacWorkbenchTab>): MacPersistedLayoutTreeNode | undefined {
return (!node) ? (() => { return undefined; })() : (node.type === 'leaf') ? (() => {
    const paneId = node.pane?.id ?? (node as { paneId?: string }).paneId;
    return paneId ? {
      id: node.id ?? `leaf:${paneId}`,
      type: 'leaf',
      paneId,
    } : undefined;
  })() : (() => {
const first = stripTreeToLayoutOnly(node.first);
const second = stripTreeToLayoutOnly(node.second);
return (!first || !second) ? (() => { return first ?? second; })() : (() => {
return {
    id: node.id,
    type: 'split',
    direction: node.direction,
    ratio: node.ratio,
    first,
    second,
  };
})();
})();
}

function materializeTreeWithContent(
  node: MacPersistedLayoutTreeNode | undefined,
  panesById: ReadonlyMap<string, { id: string; size?: number; tabs: MacWorkbenchTab[]; activeTabId: string }>,
): SplitTreeNode<MacWorkbenchTab> | undefined {
return (!node) ? (() => { return undefined; })() : (node.type === 'leaf') ? (() => {
const pane = panesById.get(node.paneId);
return (!pane) ? (() => { return undefined; })() : (() => {
return {
      id: node.id,
      type: 'leaf',
      pane: {
        id: pane.id,
        ...(typeof pane.size === 'number' ? { size: pane.size } : {}),
        tabs: pane.tabs,
        activeTabId: pane.activeTabId,
      },
    };
})();
})() : (() => {
const first = materializeTreeWithContent(node.first, panesById);
const second = materializeTreeWithContent(node.second, panesById);
return (!first && !second) ? (() => { return undefined; })() : (!first) ? (() => { return second; })() : (!second) ? (() => { return first; })() : (() => {
return {
    id: node.id,
    type: 'split',
    direction: node.direction,
    ratio: node.ratio,
    first,
    second,
  };
})();
})();
}

function serializeTabToBinding(
  tab: MacWorkbenchTab,
  resolvedGroupIdByTabId: ReadonlyMap<string, string>,
): MacPersistedPaneContentBinding {
return (tab.kind !== 'remote-stream') ? (() => {
    return {
      id: tab.id,
      kind: tab.kind,
      title: tab.title,
      ...(tab.runtimeKey ? { runtimeKey: tab.runtimeKey } : {}),
      ...(tab.persistedHostId ? { persistedHostId: tab.persistedHostId } : {}),
      ...(tab.sessionName ? { sessionName: tab.sessionName } : {}),
      ...(tab.draftTarget ? { draftTarget: tab.draftTarget } : {}),
      ...(tab.localSessionName ? { localSessionName: tab.localSessionName } : {}),
      ...(tab.webUrl ? { webUrl: tab.webUrl } : {}),
      ...(tab.preferredTargetKind ? { preferredTargetKind: tab.preferredTargetKind } : {}),
    };
  })() : (() => {
const sourceKind = resolveMacRemoteStreamSourceKind(tab);
const isNonGroup = sourceKind !== 'group';
const groupId = isNonGroup ? undefined : resolvedGroupIdByTabId.get(tab.id);
const preserveSingleSelection = sourceKind === 'standalone' && tab.remoteStreamSelectedTargetIds?.length === 1;
const preserveSingleApps = sourceKind === 'standalone' && tab.remoteStreamSelectedApps?.length === 1;
const selectedTargetIds = preserveSingleSelection
    ? [...tab.remoteStreamSelectedTargetIds!]
    : (!isNonGroup && tab.remoteStreamSelectedTargetIds?.length ? [...tab.remoteStreamSelectedTargetIds] : undefined);
const selectedApps = preserveSingleApps
    ? tab.remoteStreamSelectedApps!.map((a) => ({ ...a }))
    : (!isNonGroup && tab.remoteStreamSelectedApps?.length ? tab.remoteStreamSelectedApps.map((a) => ({ ...a })) : undefined);
return {
    id: tab.id,
    kind: 'remote-stream',
    title: tab.title,
    ...(tab.runtimeKey ? { runtimeKey: tab.runtimeKey } : {}),
    ...(tab.persistedHostId ? { persistedHostId: tab.persistedHostId } : {}),
    ...(tab.sessionName ? { sessionName: tab.sessionName } : {}),
    ...(tab.draftTarget ? { draftTarget: tab.draftTarget } : {}),
    ...(tab.preferredTargetKind ? { preferredTargetKind: tab.preferredTargetKind } : {}),
    sourceKind,
    ...(groupId ? { groupId } : {}),
    ...(tab.remoteStreamTargetId ? { targetId: tab.remoteStreamTargetId } : {}),
    ...(tab.remoteStreamAppName ? { appName: tab.remoteStreamAppName } : {}),
    ...(tab.remoteStreamAppBundleId ? { appBundleId: tab.remoteStreamAppBundleId } : {}),
    ...(sourceKind === 'fullscreen'
      ? { mode: 'desktop' as const }
      : (tab.remoteStreamMode ? { mode: tab.remoteStreamMode } : {})),
    isolation: isNonGroup ? 'standalone' : 'merged',
    ...(selectedTargetIds ? { selectedTargetIds } : {}),
    ...(selectedApps ? { selectedApps } : {}),
  };
})();
}

export function serializeMacSessionTwoLayer(payload: {
  readonly appTabs: readonly MacAppTabContainer[];
  readonly activeAppTabId?: string;
}): MacPersistedSessionTwoLayerV2 {
  const layoutTabs: MacPersistedAppTabLayout[] = [];
  const content: Record<string, Record<string, MacPersistedPaneContentBinding[]>> = {};

  for (const appTab of payload.appTabs) {
    const resolvedGroupIdByTabId = new Map<string, string>();
    const tabsById = new Map<string, MacWorkbenchTab>();
    for (const pane of appTab.workspace.panes) {
      for (const tab of pane.tabs) {
        tabsById.set(tab.id, tab);
      }
    }
    for (const pane of appTab.workspace.panes) {
      __policyT1: for (const tab of pane.tabs) {
        for (let __policyOnce1 = (tab.kind !== 'remote-stream') ? 1 : 0; __policyOnce1-- > 0;) { continue __policyT1; }
        for (let __policyOnce2 = (resolveMacRemoteStreamSourceKind(tab) !== 'group') ? 1 : 0; __policyOnce2-- > 0;) { continue __policyT1; }
        for (let __policyOnce3 = (tab.remoteStreamGroupId?.trim()) ? 1 : 0; __policyOnce3-- > 0;) {
          resolvedGroupIdByTabId.set(tab.id, tab.remoteStreamGroupId!.trim());
          continue __policyT1;
        }
        const primaryTab = tab.remoteStreamSourceKey ? tabsById.get(tab.remoteStreamSourceKey) : undefined;
        ((primaryTab && resolveMacRemoteStreamSourceKind(primaryTab) === 'group') ? (() => {
          const gid = primaryTab.remoteStreamGroupId?.trim() || `group:${primaryTab.id}`;
          resolvedGroupIdByTabId.set(tab.id, gid);
        })() : (() => {
          resolvedGroupIdByTabId.set(tab.id, `group:${tab.id}`);
        })());
      }
    }

    layoutTabs.push({
      id: appTab.id,
      title: appTab.title,
      ...(typeof appTab.customTitle === 'boolean' ? { customTitle: appTab.customTitle } : {}),
      ...(appTab.floating === true ? { floating: true } : {}),
      activePaneId: appTab.workspace.activePaneId,
      ...(appTab.paneTreeRoot ? { paneTreeRoot: stripTreeToLayoutOnly(appTab.paneTreeRoot) } : {}),
      panes: appTab.workspace.panes.map((pane) => ({
        id: pane.id,
        ...(typeof pane.size === 'number' ? { size: pane.size } : {}),
        activeTabId: pane.activeTabId,
      })),
    });

    const tabContent: Record<string, MacPersistedPaneContentBinding[]> = {};
    for (const pane of appTab.workspace.panes) {
      tabContent[pane.id] = pane.tabs.map((tab) => serializeTabToBinding(tab, resolvedGroupIdByTabId));
    }
    content[appTab.id] = tabContent;
  }

  return {
    version: 2,
    layout: {
      ...(payload.activeAppTabId ? { activeAppTabId: payload.activeAppTabId } : {}),
      appTabs: layoutTabs,
    },
    content,
  };
}

function hydrateBindingToTab(binding: MacPersistedPaneContentBinding): MacWorkbenchTab {
return (binding.kind !== 'remote-stream') ? (() => {
    return {
      id: binding.id,
      kind: binding.kind,
      title: binding.title,
      ...(binding.runtimeKey ? { runtimeKey: binding.runtimeKey } : {}),
      ...(binding.persistedHostId ? { persistedHostId: binding.persistedHostId } : {}),
      ...(binding.sessionName ? { sessionName: binding.sessionName } : {}),
      ...(binding.draftTarget ? { draftTarget: binding.draftTarget } : {}),
      ...(binding.localSessionName ? { localSessionName: binding.localSessionName } : {}),
      ...(binding.webUrl ? { webUrl: binding.webUrl } : {}),
      ...(binding.preferredTargetKind ? { preferredTargetKind: binding.preferredTargetKind } : {}),
    };
  })() : (() => {
const sourceKind = binding.sourceKind;
const isNonGroup = sourceKind !== 'group';
return {
    id: binding.id,
    kind: 'remote-stream',
    title: binding.title,
    ...(binding.runtimeKey ? { runtimeKey: binding.runtimeKey } : {}),
    ...(binding.persistedHostId ? { persistedHostId: binding.persistedHostId } : {}),
    ...(binding.sessionName ? { sessionName: binding.sessionName } : {}),
    ...(binding.draftTarget ? { draftTarget: binding.draftTarget } : {}),
    ...(binding.preferredTargetKind ? { preferredTargetKind: binding.preferredTargetKind } : {}),
    remoteStreamSourceKind: sourceKind,
    ...(!isNonGroup && binding.groupId ? { remoteStreamGroupId: binding.groupId } : {}),
    ...(binding.targetId ? { remoteStreamTargetId: binding.targetId } : {}),
    ...(binding.appName ? { remoteStreamAppName: binding.appName } : {}),
    ...(binding.appBundleId ? { remoteStreamAppBundleId: binding.appBundleId } : {}),
    remoteStreamIsolation: isNonGroup ? 'standalone' : 'merged',
    remoteStreamSlot: undefined,
    remoteStreamMode: sourceKind === 'fullscreen'
      ? 'desktop'
      : binding.mode,
    ...(binding.selectedTargetIds && binding.selectedTargetIds.length > 0
      ? { remoteStreamSelectedTargetIds: [...binding.selectedTargetIds] }
      : {}),
    ...(binding.selectedApps && binding.selectedApps.length > 0
      ? { remoteStreamSelectedApps: binding.selectedApps.map((a) => ({ ...a })) }
      : {}),
  };
})();
}

function relinkGroupedStreamTabs(tabs: MacWorkbenchTab[]): void {
  const groupBuckets = new Map<string, MacWorkbenchTab[]>();
  __policyT2: for (const tab of tabs) {
    for (let __policyOnce5 = (tab.kind !== 'remote-stream') ? 1 : 0; __policyOnce5-- > 0;) { continue __policyT2; }
    const sourceKind = resolveMacRemoteStreamSourceKind(tab);
    for (let __policyOnce1 = (sourceKind !== 'group') ? 1 : 0; __policyOnce1-- > 0;) {
      tab.remoteStreamSourceKey = undefined;
      tab.remoteStreamGroupId = undefined;
      tab.remoteStreamIsolation = 'standalone';
      ((sourceKind === 'fullscreen') ? (() => {
        tab.remoteStreamMode = 'desktop';
        tab.remoteStreamSelectedTargetIds = undefined;
        tab.remoteStreamSelectedApps = undefined;
      })() : (() => { ((sourceKind === 'browser') ? (() => {
        tab.remoteStreamSelectedTargetIds = undefined;
        tab.remoteStreamSelectedApps = undefined;
      })() : (() => {
        (((tab.remoteStreamSelectedTargetIds?.length ?? 0) !== 1) ? (() => {
          tab.remoteStreamSelectedTargetIds = undefined;
        })() : undefined);
        (((tab.remoteStreamSelectedApps?.length ?? 0) !== 1) ? (() => {
          tab.remoteStreamSelectedApps = undefined;
        })() : undefined);
      })()); })());
      continue __policyT2;
    }
    const groupId = tab.remoteStreamGroupId?.trim() || `group:${tab.id}`;
    const bucketKey = `${resolveGroupHostKey(tab)}::${groupId}`;
    const existing = groupBuckets.get(bucketKey);
    ((existing) ? (() => {
      existing.push(tab);
    })() : (() => {
      groupBuckets.set(bucketKey, [tab]);
    })());
  }

  for (const members of groupBuckets.values()) {
    const controller = members[0]!;
    const groupId = controller.remoteStreamGroupId?.trim() || `group:${controller.id}`;
    const unionTargetIds = Array.from(new Set([
      ...members.flatMap((m) => m.remoteStreamSelectedTargetIds ?? []),
      ...members.map((m) => m.remoteStreamTargetId).filter((id): id is string => Boolean(id)),
    ]));
    const appsById = new Map<string, MacRemoteStreamAppDescriptor>();
    for (const member of members) {
      for (const app of member.remoteStreamSelectedApps ?? []) {
        ((app.targetId && !appsById.has(app.targetId)) ? (() => {
          appsById.set(app.targetId, { ...app });
        })() : undefined);
      }
      ((member.remoteStreamTargetId && !appsById.has(member.remoteStreamTargetId)) ? (() => {
        appsById.set(member.remoteStreamTargetId, {
          targetId: member.remoteStreamTargetId,
          ...(member.remoteStreamAppName ? { appName: member.remoteStreamAppName } : {}),
          ...(member.remoteStreamAppBundleId ? { appBundleId: member.remoteStreamAppBundleId } : {}),
          title: member.remoteStreamAppName || member.title,
        });
      })() : undefined);
    }
    const unionApps = Array.from(appsById.values());

    members.forEach((member, idx) => {
      member.remoteStreamGroupId = groupId;
      member.remoteStreamSourceKind = 'group';
      member.remoteStreamIsolation = 'merged';
      member.remoteStreamSlot = undefined;
      ((idx === 0) ? (() => {
        member.remoteStreamSourceKey = undefined;
        ((unionTargetIds.length > 0) ? (() => {
          member.remoteStreamSelectedTargetIds = unionTargetIds;
        })() : undefined);
        ((unionApps.length > 0) ? (() => {
          member.remoteStreamSelectedApps = unionApps;
        })() : undefined);
      })() : (() => {
        member.remoteStreamSourceKey = controller.id;
        member.remoteStreamSelectedTargetIds = undefined;
        member.remoteStreamSelectedApps = undefined;
      })());
    });
  }
}

export function isMacSessionTwoLayerV2(raw: unknown): raw is MacPersistedSessionTwoLayerV2 {
return (!raw || typeof raw !== 'object') ? (() => { return false; })() : (() => {
const candidate = raw as Partial<MacPersistedSessionTwoLayerV2>;
return (
    candidate.version === 2
    && Boolean(candidate.layout && Array.isArray(candidate.layout.appTabs))
    && Boolean(candidate.content && typeof candidate.content === 'object')
  );
})();
}

/**
 * Phase A restores exact Layer-1 container layout (`appTabs`, split trees, pane sizes).
 * Phase B binds Layer-2 content into each pane and relinks grouped stream tabs sharing
 * the same `(hostKey, groupId)` while keeping standalone/fullscreen/browser tabs isolated.
 * Also seamlessly accepts legacy v1 `{ appTabs, activeAppTabId }` payloads.
 */
export function restoreMacSessionTwoLayer(
  raw: unknown,
): { appTabs: MacAppTabContainer[]; activeAppTabId?: string } | null {
return (!raw || typeof raw !== 'object') ? (() => { return null; })() : (() => {
let normalized!: MacPersistedSessionTwoLayerV2;
for (const __policyCond3 of [(isMacSessionTwoLayerV2(raw))]) { for (let __policyOnce3 = __policyCond3 ? 1 : 0; __policyOnce3-- > 0;) {
    normalized = raw as MacPersistedSessionTwoLayerV2;
  } for (let __policyElse3 = __policyCond3 ? 0 : 1; __policyElse3-- > 0;) {
    const legacy = raw as Partial<MacLegacyAppTabsPayloadV1>;
    for (let __policyOnce13 = (!Array.isArray(legacy.appTabs) || legacy.appTabs.length === 0) ? 1 : 0; __policyOnce13-- > 0;) { return null; }
    normalized = serializeMacSessionTwoLayer({
      appTabs: legacy.appTabs!,
      activeAppTabId: legacy.activeAppTabId,
    });
  } }
return (normalized.layout.appTabs.length === 0) ? (() => { return null; })() : (() => {
const restoredAppTabs: MacAppTabContainer[] = [];
__policyT3: for (const layoutTab of normalized.layout.appTabs) {
    // Phase A: build pane containers from pure layout metadata.
    const tabContentMap = normalized.content[layoutTab.id] ?? {};
    const panesById = new Map<string, { id: string; size?: number; tabs: MacWorkbenchTab[]; activeTabId: string }>();
    const allTabsInAppTab: MacWorkbenchTab[] = [];

    const restoredPanes = layoutTab.panes.map((layoutPane) => {
      // Phase B: hydrate content bindings into the restored pane container.
      const bindings = tabContentMap[layoutPane.id] ?? [];
      const hydratedTabs: MacWorkbenchTab[] = bindings.length > 0
        ? bindings.map(hydrateBindingToTab)
        : [{ id: `empty:${layoutPane.id}`, kind: 'empty', title: 'New tab' }];
      allTabsInAppTab.push(...hydratedTabs);
      const activeTabId = hydratedTabs.some((t) => t.id === layoutPane.activeTabId)
        ? layoutPane.activeTabId
        : hydratedTabs[0]!.id;
      const paneObj = {
        id: layoutPane.id,
        size: typeof layoutPane.size === 'number' ? layoutPane.size : 1,
        tabs: hydratedTabs,
        activeTabId,
      };
      panesById.set(paneObj.id, paneObj);
      return paneObj;
    });

    for (let __policyOnce14 = (restoredPanes.length === 0) ? 1 : 0; __policyOnce14-- > 0;) { continue __policyT3; }
    relinkGroupedStreamTabs(allTabsInAppTab);

    const activePaneId = restoredPanes.some((p) => p.id === layoutTab.activePaneId)
      ? layoutTab.activePaneId
      : restoredPanes[0]!.id;
    const paneTreeRoot = materializeTreeWithContent(layoutTab.paneTreeRoot, panesById);

    restoredAppTabs.push({
      id: layoutTab.id,
      title: layoutTab.title,
      ...(typeof layoutTab.customTitle === 'boolean' ? { customTitle: layoutTab.customTitle } : {}),
      ...(layoutTab.floating === true ? { floating: true } : {}),
      workspace: {
        panes: restoredPanes,
        activePaneId,
      },
      ...(paneTreeRoot ? { paneTreeRoot } : {}),
    });
  }
return (restoredAppTabs.length === 0) ? (() => { return null; })() : (() => {
const activeAppTabId = normalized.layout.activeAppTabId
    && restoredAppTabs.some((t) => t.id === normalized.layout.activeAppTabId)
    ? normalized.layout.activeAppTabId
    : restoredAppTabs[0]!.id;
return { appTabs: restoredAppTabs, activeAppTabId };
})();
})();
})();
}
