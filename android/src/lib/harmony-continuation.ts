import {
  canSplitSinglePaneFormFactor,
  decideHarmonyContinuationAdaptation,
  decideHarmonyContinuationRouteAction,
  isWideFormFactor,
  type ContinuationQuadCategory,
  type HarmonyContinuationRouteKind,
  type HarmonyDeviceFormFactor,
  type HarmonyDeviceProfile,
} from './harmony-continuation-policy';
import {
  readHarmonyDeviceProfile,
  readHarmonyJsonRecord,
  sanitizeHarmonyDeviceProfile,
  subscribeHarmonyDeviceProfile,
  type HarmonyContinuationBridge,
} from './harmony-device-profile';
import { reconcileWorkspaceSplitTree } from './workspace-split-tree';
import { computeAdaptiveVirtualDisplaySize, VIRTUAL_DISPLAY_TARGET_PREFIX } from '../pages/workspace-stream-target';
import type { AndroidWorkspacePane, AndroidWorkspaceState, AndroidWorkspaceTab, WorkspaceContent } from './types';

export type HarmonyContinuationRoute = HarmonyContinuationRouteKind;

export interface HarmonyContinuationSnapshot {
  readonly version: 1;
  readonly route: HarmonyContinuationRoute;
  readonly workspaceId: string;
  readonly workspace: AndroidWorkspaceState;
  readonly sourceDevice?: HarmonyDeviceProfile;
}

export {
  decideHarmonyContinuationRouteAction,
  readHarmonyDeviceProfile,
  subscribeHarmonyDeviceProfile,
  type HarmonyContinuationBridge,
  type HarmonyDeviceFormFactor,
  type HarmonyDeviceProfile,
};

const VALID_ROUTES = new Set<HarmonyContinuationRoute>([
  'connections',
  'terminal',
  'stream',
  'settings',
  'connection-properties',
]);

const VALID_QUAD_LAYOUTS = new Set(['auto', 'left', 'right', 'bottom', 'top']);
const QUAD_CATEGORY_BY_LAYOUT: Readonly<Record<string, ContinuationQuadCategory>> = Object.freeze({
  auto: 'auto',
  left: 'horizontal',
  right: 'horizontal',
  bottom: 'vertical',
  top: 'vertical',
});
const VIRTUAL_DISPLAY_REF_PREFIX = `app-window:0:${VIRTUAL_DISPLAY_TARGET_PREFIX}`;

function optionalTrimmedString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function sanitizeWorkspaceContent(content: WorkspaceContent | undefined): WorkspaceContent | undefined {
  const isObject = Boolean(content && typeof content === 'object');
  const isTui = isObject && content!.kind === 'tui' && typeof content!.sessionId === 'string' && Boolean(content!.sessionId);
  const isStream = isObject
    && (content!.kind === 'stream' || content!.kind === 'host-browser')
    && typeof content!.connectionRef === 'string'
    && Boolean(content!.connectionRef)
    && typeof content!.targetRef === 'string'
    && Boolean(content!.targetRef);
  const streamFields = isStream ? (content as Exclude<WorkspaceContent, { kind: 'tui' }>) : null;
  const adaptedAppRef = optionalTrimmedString(streamFields?.adaptedAppRef);
  const adaptedAppBundleId = optionalTrimmedString(streamFields?.adaptedAppBundleId);
  const adaptedAppOwnerName = optionalTrimmedString(streamFields?.adaptedAppOwnerName);
  const adaptedAppTitle = optionalTrimmedString(streamFields?.adaptedAppTitle);
  return isTui
    ? {
      kind: 'tui',
      sessionId: (content as Extract<WorkspaceContent, { kind: 'tui' }>).sessionId,
      ...(typeof content!.connectionRef === 'string' && content!.connectionRef
        ? { connectionRef: content!.connectionRef }
        : {}),
    }
    : isStream && streamFields
      ? {
        kind: streamFields.kind,
        connectionRef: streamFields.connectionRef,
        targetRef: streamFields.targetRef,
        ...(typeof streamFields.title === 'string' ? { title: streamFields.title } : {}),
        ...(typeof streamFields.appBundleId === 'string' ? { appBundleId: streamFields.appBundleId } : {}),
        ...(typeof streamFields.ownerName === 'string' ? { ownerName: streamFields.ownerName } : {}),
        ...(adaptedAppRef ? { adaptedAppRef } : {}),
        ...(adaptedAppBundleId ? { adaptedAppBundleId } : {}),
        ...(adaptedAppOwnerName ? { adaptedAppOwnerName } : {}),
        ...(adaptedAppTitle ? { adaptedAppTitle } : {}),
        ...(streamFields.streamIsolation === 'solo' ? { streamIsolation: 'solo' as const } : {}),
      }
      : undefined;
}

function sanitizeWorkspaceState(workspace: AndroidWorkspaceState): AndroidWorkspaceState {
  const panes = Array.isArray(workspace.panes)
    ? workspace.panes
      .filter((pane) => pane && typeof pane.id === 'string' && pane.id.length > 0)
      .map((pane) => {
        const tabs = Array.isArray(pane.tabs)
          ? pane.tabs
            .filter((tab) => tab && typeof tab.id === 'string' && typeof tab.sessionId === 'string')
            .map((tab) => {
              const content = sanitizeWorkspaceContent(tab.content);
              return {
                id: tab.id,
                sessionId: tab.sessionId,
                ...(content ? { content } : {}),
              };
            })
          : [];
        const activeTabId = typeof pane.activeTabId === 'string' ? pane.activeTabId : (tabs[0]?.id ?? '');
        return {
          id: pane.id,
          size: typeof pane.size === 'number' && Number.isFinite(pane.size) ? pane.size : 1,
          activeTabId,
          tabs,
        };
      })
    : [];
  const validQuad = typeof workspace.quadLayout === 'string' && VALID_QUAD_LAYOUTS.has(workspace.quadLayout)
    ? workspace.quadLayout
    : undefined;
  return {
    activePaneId: workspace.activePaneId || panes[0]?.id || '',
    ...(validQuad ? { quadLayout: validQuad } : {}),
    ...(workspace.quadFlip === true ? { quadFlip: true } : {}),
    ...(workspace.splitTree ? { splitTree: workspace.splitTree } : {}),
    panes,
  };
}

/** Subscribe to warm HarmonyOS App Continuation arrivals (`onNewWant`). */
export function subscribeHarmonyContinuation(listener: () => void): () => void {
  const hasWindow = typeof window !== 'undefined';
  void (hasWindow && window.addEventListener('zterm-harmony-continuation', listener));
  return () => {
    void (hasWindow && window.removeEventListener('zterm-harmony-continuation', listener));
  };
}

/** Build a persistence-safe HarmonyOS App Continuation snapshot without secrets or runtime tokens. */
export function buildHarmonyContinuationSnapshot(params: {
  route: HarmonyContinuationRoute;
  workspaceId: string;
  workspace: AndroidWorkspaceState;
  sourceDevice?: HarmonyDeviceProfile;
}): HarmonyContinuationSnapshot {
  const sourceDevice = params.sourceDevice ? sanitizeHarmonyDeviceProfile(params.sourceDevice) : undefined;
  return {
    version: 1,
    route: params.route,
    workspaceId: params.workspaceId,
    workspace: sanitizeWorkspaceState(params.workspace),
    ...(sourceDevice ? { sourceDevice } : {}),
  };
}

/** Publish the current layout snapshot to the HarmonyOS UIAbility continuation proxy when present. */
export function publishHarmonyContinuationSnapshot(snapshot: HarmonyContinuationSnapshot): void {
  const bridge = typeof window !== 'undefined' ? window.ZTermHarmonyContinuation : undefined;
  bridge?.publishSnapshot(JSON.stringify(snapshot));
}

/** Parse and validate an incoming HarmonyOS App Continuation JSON payload. */
export function parseHarmonyContinuationSnapshot(raw: string): HarmonyContinuationSnapshot | null {
  const candidate = typeof raw === 'string' && raw.trim() ? readHarmonyJsonRecord(raw) : null;
  const routeValid = Boolean(candidate && typeof candidate.route === 'string' && VALID_ROUTES.has(candidate.route as HarmonyContinuationRoute));
  const workspaceIdValid = Boolean(candidate && typeof candidate.workspaceId === 'string' && candidate.workspaceId);
  const workspaceObj = candidate && candidate.workspace && typeof candidate.workspace === 'object'
    ? sanitizeWorkspaceState(candidate.workspace as AndroidWorkspaceState)
    : null;
  const sourceDevice = candidate ? sanitizeHarmonyDeviceProfile(candidate.sourceDevice) : undefined;
  return candidate && candidate.version === 1 && routeValid && workspaceIdValid && workspaceObj && workspaceObj.panes.length > 0 && Boolean(workspaceObj.activePaneId)
    ? {
      version: 1,
      route: candidate.route as HarmonyContinuationRoute,
      workspaceId: candidate.workspaceId as string,
      workspace: workspaceObj,
      ...(sourceDevice ? { sourceDevice } : {}),
    }
    : null;
}

/** Read and clear a pending HarmonyOS App Continuation snapshot if one was delivered to this ability. */
export function consumeHarmonyContinuationSnapshot(): HarmonyContinuationSnapshot | null {
  const bridge = typeof window !== 'undefined' ? window.ZTermHarmonyContinuation : undefined;
  return bridge ? parseHarmonyContinuationSnapshot(bridge.consumePending()) : null;
}

function retargetVirtualDisplaysForTarget(
  panes: readonly AndroidWorkspacePane[],
  targetProfile: HarmonyDeviceProfile,
): AndroidWorkspacePane[] {
  const size = computeAdaptiveVirtualDisplaySize(
    targetProfile.widthVp,
    targetProfile.heightVp,
    targetProfile.deviceType,
  );
  const nextRef = `${VIRTUAL_DISPLAY_REF_PREFIX}${size.width}x${size.height}`;
  return panes.map((pane) => ({
    ...pane,
    tabs: pane.tabs.map((tab) => {
      const content = tab.content;
      const isVirtual = Boolean(
        content
        && content.kind !== 'tui'
        && content.targetRef.startsWith(VIRTUAL_DISPLAY_REF_PREFIX),
      );
      return isVirtual && content && content.kind !== 'tui'
        ? { ...tab, content: { ...content, targetRef: nextRef } }
        : tab;
    }),
  }));
}

function promoteSinglePaneToTwoPanes(workspace: AndroidWorkspaceState): AndroidWorkspaceState {
  const pane = workspace.panes[0]!;
  const activeTab = pane.tabs.find((tab) => tab.id === pane.activeTabId) ?? pane.tabs[0]!;
  const secondTab = pane.tabs.find((tab) => tab.id !== activeTab.id)!;
  const remainingPrimaryTabs: AndroidWorkspaceTab[] = pane.tabs.filter((tab) => tab.id !== secondTab.id);
  const secondaryPaneId = `${pane.id}-cont-2`;
  const primaryPane: AndroidWorkspacePane = {
    ...pane,
    size: 0.5,
    tabs: remainingPrimaryTabs,
    activeTabId: activeTab.id,
  };
  const secondaryPane: AndroidWorkspacePane = {
    id: secondaryPaneId,
    size: 0.5,
    tabs: [secondTab],
    activeTabId: secondTab.id,
  };
  return reconcileWorkspaceSplitTree({
    activePaneId: primaryPane.id,
    panes: [primaryPane, secondaryPane],
  });
}

function applyContinuationLayoutAction(
  workspace: AndroidWorkspaceState,
  action: ReturnType<typeof decideHarmonyContinuationAdaptation>['action'],
): AndroidWorkspaceState {
  return action === 'promote-split-two-panes'
    ? promoteSinglePaneToTwoPanes(workspace)
    : action === 'normalize-quad-auto-wide' || action === 'compact-quad-auto-narrow'
      ? reconcileWorkspaceSplitTree({ ...workspace, quadLayout: 'auto' })
      : workspace;
}

/** Adapt a continuation snapshot to the receiving HarmonyOS device form factor and viewport size. */
export function adaptHarmonyContinuationSnapshotForTarget(
  snapshot: HarmonyContinuationSnapshot,
  targetProfile: HarmonyDeviceProfile,
): HarmonyContinuationSnapshot {
  const sanitizedTarget = sanitizeHarmonyDeviceProfile(targetProfile) ?? readHarmonyDeviceProfile();
  const sourceFormFactor: HarmonyDeviceFormFactor = snapshot.sourceDevice?.formFactor ?? 'phone';
  const activePane = snapshot.workspace.panes.find((pane) => pane.id === snapshot.workspace.activePaneId)
    ?? snapshot.workspace.panes[0];
  const hasVirtualDisplayTarget = snapshot.workspace.panes.some((pane) => (
    pane.tabs.some((tab) => Boolean(tab.content && tab.content.kind !== 'tui' && tab.content.targetRef.startsWith(VIRTUAL_DISPLAY_REF_PREFIX)))
  ));
  const savedQuadLayout: ContinuationQuadCategory = snapshot.workspace.quadLayout
    ? (QUAD_CATEGORY_BY_LAYOUT[snapshot.workspace.quadLayout] ?? 'none')
    : 'none';
  const decision = decideHarmonyContinuationAdaptation({
    targetWide: isWideFormFactor(sanitizedTarget.formFactor),
    targetCanSplitSinglePane: canSplitSinglePaneFormFactor(sanitizedTarget.formFactor),
    sourceFormFactor,
    targetFormFactor: sanitizedTarget.formFactor,
    paneCount: snapshot.workspace.panes.length,
    activePaneTabCount: activePane?.tabs.length ?? 0,
    savedQuadLayout,
    hasVirtualDisplayTarget,
  });
  const retargetedWorkspace: AndroidWorkspaceState = decision.recomputeVirtualDisplays && hasVirtualDisplayTarget
    ? { ...snapshot.workspace, panes: retargetVirtualDisplaysForTarget(snapshot.workspace.panes, sanitizedTarget) }
    : snapshot.workspace;
  const adaptedWorkspace = applyContinuationLayoutAction(retargetedWorkspace, decision.action);
  return {
    ...snapshot,
    workspace: adaptedWorkspace,
  };
}

export function scheduleDeferredHarmonyContinuation(callback: () => void): () => void {
  if (typeof window === 'undefined') {
    callback();
    return () => {};
  }
  let timerId: number | null = window.setTimeout(() => {
    timerId = null;
    callback();
  }, 0);
  return () => {
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
  };
}
