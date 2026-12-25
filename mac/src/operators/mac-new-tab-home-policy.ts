// @policy-table
import type { EditableHost, Host, SplitTreeNode, WorkspacePane } from '@zterm/shared';
import { decideMacRangeRow, decideWorkspaceOrdered } from '@zterm/shared/workspace/workspace-policy-wasm';
import type { SyncedWindowGroup } from '@zterm/shared/workspace/synced-layout';
import {
  createConnectionTab,
  createLocalTmuxTab,
  createRemoteStreamTab,
  createWebTab,
  ensureAppTabs,
  type MacWorkbenchState,
  type MacWorkbenchTab,
} from '../app/workbench';

export type MacNewTabLayoutMode = 'wide' | 'medium' | 'narrow';
export type MacNewTabBatchPreset = 'auto' | 'horizontal' | 'vertical' | 'grid';

export interface MacNewTabLayoutConfig {
  readonly mode: MacNewTabLayoutMode;
  readonly hostColumns: number;
  readonly cloudColumns: number;
  readonly splitTwoColumn: boolean;
}

export type MacNewTabBatchItem =
  | {
      readonly key: string;
      readonly kind: 'tui';
      readonly label: string;
      readonly host: Host;
      readonly sessionName?: string;
    }
  | {
      readonly key: string;
      readonly kind: 'remote-stream';
      readonly label: string;
      readonly host: Host;
    }
  | {
      readonly key: string;
      readonly kind: 'stream:fullscreen';
      readonly label: string;
      readonly host: Host;
    }
  | {
      readonly key: string;
      readonly kind: 'stream:standalone';
      readonly label: string;
      readonly host: Host;
    }
  | {
      readonly key: string;
      readonly kind: 'remote-browser';
      readonly label: string;
      readonly host: Host;
    }
  | {
      readonly key: string;
      readonly kind: 'local-shell';
      readonly label: string;
      readonly sessionName?: string;
    }
  | {
      readonly key: string;
      readonly kind: 'web';
      readonly label: string;
      readonly url?: string;
    };

interface NewTabLayoutModeRule extends MacNewTabLayoutConfig {
  readonly minInclusive?: number;
  readonly maxExclusive?: number;
}

// @table:decisions id=mac_new_tab_home_policy.new_tab_layout_mode_rules object=MacWorkbench module=mac_new_tab_home_policy
export const NEW_TAB_LAYOUT_MODE_RULES: readonly NewTabLayoutModeRule[] = Object.freeze([
  { mode: 'wide', hostColumns: 2, cloudColumns: 1, splitTwoColumn: true, minInclusive: 920 },
  { mode: 'medium', hostColumns: 2, cloudColumns: 2, splitTwoColumn: false, minInclusive: 600, maxExclusive: 920 },
  { mode: 'narrow', hostColumns: 1, cloudColumns: 1, splitTwoColumn: false, maxExclusive: 600 },
]);

export function resolveMacNewTabLayout(width: number): MacNewTabLayoutConfig {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : 1024;
  const matched = decideMacRangeRow(NEW_TAB_LAYOUT_MODE_RULES, safeWidth);
  return {
    mode: matched.mode,
    hostColumns: matched.hostColumns,
    cloudColumns: matched.cloudColumns,
    splitTwoColumn: matched.splitTwoColumn,
  };
}

type BatchLayoutShape = 'single' | 'linear-row' | 'linear-column' | 'grid-2d';

interface BatchLayoutRule {
  readonly shape: BatchLayoutShape;
  readonly countLe1?: boolean;
  readonly countGt1?: boolean;
  readonly countEq2?: boolean;
  readonly countGe3?: boolean;
  readonly presetHorizontal?: boolean;
  readonly presetVertical?: boolean;
  readonly presetGrid?: boolean;
  readonly presetAuto?: boolean;
  readonly portrait?: boolean;
}

// @table:decisions id=mac_new_tab_home_policy.multi_pane_batch_layout_rules object=MacWorkbench module=mac_new_tab_home_policy
export const MULTI_PANE_BATCH_LAYOUT_RULES: readonly BatchLayoutRule[] = Object.freeze([
  { shape: 'single', countLe1: true },
  { shape: 'linear-row', countGt1: true, presetHorizontal: true },
  { shape: 'linear-column', countGt1: true, presetVertical: true },
  { shape: 'grid-2d', countGe3: true, presetGrid: true },
  { shape: 'linear-row', countEq2: true, presetGrid: true, portrait: false },
  { shape: 'linear-column', countEq2: true, presetGrid: true, portrait: true },
  { shape: 'linear-column', countEq2: true, presetAuto: true, portrait: true },
  { shape: 'linear-row', countEq2: true, presetAuto: true, portrait: false },
  { shape: 'grid-2d', countGe3: true, presetAuto: true },
]);

function createBatchId(prefix: string, index: number): string {
  const rand = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10);
  return `${prefix}-batch-${index}-${rand}`;
}

function toEditableTarget(host: Host, overrideSession?: string): EditableHost {
  return {
    name: host.name,
    bridgeHost: host.bridgeHost,
    bridgePort: host.bridgePort,
    sessionName: (overrideSession ?? host.sessionName) || 'main',
    authToken: host.authToken,
    authType: host.authType ?? 'none',
    password: host.password,
    privateKey: host.privateKey,
    tags: host.tags ?? [],
    pinned: Boolean(host.pinned),
    lastConnected: host.lastConnected,
    autoCommand: host.autoCommand,
    relayHostId: host.relayHostId,
    daemonHostId: host.daemonHostId,
    relayDeviceId: host.relayDeviceId,
    relayEndpointCandidates: host.relayEndpointCandidates,
    tailscaleHost: host.tailscaleHost,
    ipv6Host: host.ipv6Host,
    ipv4Host: host.ipv4Host,
    signalUrl: host.signalUrl,
    transportMode: host.transportMode,
    hostCapabilities: host.hostCapabilities,
  };
}

function buildLinearTree(
  leaves: readonly SplitTreeNode<MacWorkbenchTab>[],
  direction: 'row' | 'column',
  keyPrefix: string,
): SplitTreeNode<MacWorkbenchTab> {
  return leaves.length === 1 ? leaves[0]! : (() => {
    const [head, ...tail] = leaves;
    return {
      id: `${keyPrefix}-${direction}-${tail.length}`,
      type: 'split',
      direction,
      ratio: 1 / leaves.length,
      first: head!,
      second: buildLinearTree(tail, direction, `${keyPrefix}-n`),
    };
  })();
}

export function buildMultiPaneSplitTree(
  panes: readonly WorkspacePane<MacWorkbenchTab>[],
  preset: MacNewTabBatchPreset,
  containerIsPortrait: boolean,
): SplitTreeNode<MacWorkbenchTab> | undefined {
  return panes.length === 0 ? undefined : (() => {
    const leaves: SplitTreeNode<MacWorkbenchTab>[] = panes.map((pane, idx) => ({
      id: `leaf-batch-${idx}-${pane.id}`,
      type: 'leaf',
      pane: {
        id: pane.id,
        tabs: pane.tabs,
        activeTabId: pane.activeTabId,
      },
    }));
    const rule = decideWorkspaceOrdered(MULTI_PANE_BATCH_LAYOUT_RULES, {
      countLe1: panes.length <= 1,
      countGt1: panes.length > 1,
      countEq2: panes.length === 2,
      countGe3: panes.length >= 3,
      presetHorizontal: preset === 'horizontal',
      presetVertical: preset === 'vertical',
      presetGrid: preset === 'grid',
      presetAuto: preset === 'auto',
      portrait: containerIsPortrait,
    });
    return rule.shape === 'single'
      ? leaves[0]
      : rule.shape === 'linear-row'
        ? buildLinearTree(leaves, 'row', 'split-row')
        : rule.shape === 'linear-column'
          ? buildLinearTree(leaves, 'column', 'split-col')
          : (() => {
              // Balanced 2D grid: split into rows (or columns when portrait) of up to ceil(sqrt(n)) items.
              const primaryDir: 'row' | 'column' = containerIsPortrait ? 'row' : 'column';
              const secondaryDir: 'row' | 'column' = containerIsPortrait ? 'column' : 'row';
              const groupCount = Math.ceil(Math.sqrt(leaves.length));
              const perGroup = Math.ceil(leaves.length / groupCount);
              const groups: SplitTreeNode<MacWorkbenchTab>[] = [];
              for (let i = 0; i < leaves.length; i += perGroup) {
                const slice = leaves.slice(i, i + perGroup);
                groups.push(buildLinearTree(slice, secondaryDir, `split-g${groups.length}`));
              }
              return buildLinearTree(groups, primaryDir, 'split-root');
            })();
  })();
}

function batchItemToTab(item: MacNewTabBatchItem, index: number): MacWorkbenchTab {
  return item.kind === 'tui'
    ? createConnectionTab(toEditableTarget(item.host, item.sessionName), item.host.id)
    : item.kind === 'remote-stream'
      ? createRemoteStreamTab(toEditableTarget(item.host), item.host.id, { sourceKind: 'group' })
      : item.kind === 'stream:fullscreen'
        ? createRemoteStreamTab(toEditableTarget(item.host), item.host.id, { sourceKind: 'fullscreen' })
        : item.kind === 'stream:standalone'
          ? createRemoteStreamTab(toEditableTarget(item.host), item.host.id, { sourceKind: 'standalone' })
          : item.kind === 'remote-browser'
            ? createRemoteStreamTab(toEditableTarget(item.host), item.host.id, { sourceKind: 'browser', preferredTargetKind: 'browser' })
            : item.kind === 'local-shell'
              ? createLocalTmuxTab(item.sessionName || `zterm-local-${Date.now().toString(36).slice(-5)}-${index}`)
              : createWebTab(item.url || 'https://www.google.com', item.label || 'Web');
}

export function materializeMultiPaneBatchInWorkbench(
  state: MacWorkbenchState,
  items: readonly MacNewTabBatchItem[],
  options: {
    preset?: MacNewTabBatchPreset;
    containerIsPortrait?: boolean;
  } = {},
): MacWorkbenchState {
  return items.length === 0 ? state : (() => {
    const preset = options.preset ?? 'auto';
    const containerIsPortrait = Boolean(options.containerIsPortrait);
    const equalSize = 1 / items.length;
    const panes: WorkspacePane<MacWorkbenchTab>[] = items.map((item, idx) => {
      const tab = batchItemToTab(item, idx);
      return {
        id: createBatchId('pane', idx),
        tabs: [tab],
        activeTabId: tab.id,
        size: equalSize,
      };
    });
    const nextWorkspace = {
      ...state.workspace,
      panes,
      activePaneId: panes[0]!.id,
    };
    const nextTree = buildMultiPaneSplitTree(panes, preset, containerIsPortrait);
    const nextBase: MacWorkbenchState = {
      ...state,
      workspace: nextWorkspace,
      paneTreeRoot: nextTree,
      launcherOpen: false,
      pendingSessionReplacement: undefined,
    };
    const { appTabs, activeAppTabId } = ensureAppTabs(nextBase);
    const summaryTitle = items.length === 1
      ? items[0]!.label
      : `${items.length} 个窗格 · ${items.slice(0, 2).map((i) => i.label).join(' + ')}`;
    return {
      ...nextBase,
      activeAppTabId,
      appTabs: appTabs.map((t) => (
        t.id === activeAppTabId && !t.customTitle ? { ...t, title: summaryTitle } : t
      )),
    };
  })();
}

export function resolveCloudLayoutHostKey(group: SyncedWindowGroup): string {
  const items = Array.isArray(group.items) ? group.items : [];
  const primary = items.find((item) => item.id === group.primaryItemId) ?? items[0];
  const host = primary?.host;
  const key = host?.daemonHostId?.trim()
    || host?.deviceId?.trim()
    || host?.hostname?.trim().toLowerCase()
    || '';
  return key ? `host:${key}` : `unscoped:${group.id}`;
}

export function dedupeCloudLayoutsPerHost(cloudLayouts: readonly SyncedWindowGroup[]): SyncedWindowGroup[] {
  const byHostKey = new Map<string, SyncedWindowGroup>();
  for (const group of cloudLayouts) {
    const hostKey = resolveCloudLayoutHostKey(group);
    const existing = byHostKey.get(hostKey);
    const existingTime = existing
      ? (typeof existing.updatedAt === 'number' ? existing.updatedAt : Date.parse(String(existing.updatedAt || '')) || 0)
      : 0;
    const nextTime = typeof group.updatedAt === 'number' ? group.updatedAt : Date.parse(String(group.updatedAt || '')) || 0;
    const existingVer = existing ? Number(existing.version) || 0 : 0;
    const nextVer = Number(group.version) || 0;
    const shouldReplace = !existing
      || nextTime > existingTime
      || (nextTime === existingTime && nextVer > existingVer);
    shouldReplace ? byHostKey.set(hostKey, group) : undefined;
  }
  return Array.from(byHostKey.values());
}
