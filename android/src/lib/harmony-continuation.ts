// @policy-table
import type { AndroidWorkspaceState, WorkspaceContent } from './types';

export type HarmonyContinuationRoute =
  | 'connections'
  | 'terminal'
  | 'stream'
  | 'settings'
  | 'connection-properties';

export interface HarmonyContinuationSnapshot {
  readonly version: 1;
  readonly route: HarmonyContinuationRoute;
  readonly workspaceId: string;
  readonly workspace: AndroidWorkspaceState;
}

export interface HarmonyContinuationBridge {
  publishSnapshot(snapshotJson: string): void;
  consumePending(): string;
}

declare global {
  interface Window {
    ZTermHarmonyContinuation?: HarmonyContinuationBridge;
  }
}

const VALID_ROUTES = new Set<HarmonyContinuationRoute>([
  'connections',
  'terminal',
  'stream',
  'settings',
  'connection-properties',
]);

function sanitizeWorkspaceContent(content: WorkspaceContent | undefined): WorkspaceContent | undefined {
return (!content || typeof content !== 'object') ? (() => { return undefined; })() : (content.kind === 'tui') ? (() => {
return (typeof content.sessionId !== 'string' || !content.sessionId) ? (() => { return undefined; })() : (() => {
return {
      kind: 'tui',
      sessionId: content.sessionId,
      ...(typeof content.connectionRef === 'string' && content.connectionRef
        ? { connectionRef: content.connectionRef }
        : {}),
    };
})();
})() : (content.kind !== 'stream' && content.kind !== 'host-browser') ? (() => { return undefined; })() : (typeof content.connectionRef !== 'string' || !content.connectionRef) ? (() => { return undefined; })() : (typeof content.targetRef !== 'string' || !content.targetRef) ? (() => { return undefined; })() : (() => {
return {
    kind: content.kind,
    connectionRef: content.connectionRef,
    targetRef: content.targetRef,
    ...(typeof content.title === 'string' ? { title: content.title } : {}),
    ...(typeof content.appBundleId === 'string' ? { appBundleId: content.appBundleId } : {}),
    ...(typeof content.ownerName === 'string' ? { ownerName: content.ownerName } : {}),
  };
})();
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
  return {
    activePaneId: workspace.activePaneId || panes[0]?.id || '',
    ...(workspace.quadLayout === 'left' || workspace.quadLayout === 'bottom'
      ? { quadLayout: workspace.quadLayout }
      : {}),
    ...(workspace.splitTree ? { splitTree: workspace.splitTree } : {}),
    panes,
  };
}

/** Build a persistence-safe HarmonyOS App Continuation snapshot without secrets or runtime tokens. */
export function buildHarmonyContinuationSnapshot(params: {
  route: HarmonyContinuationRoute;
  workspaceId: string;
  workspace: AndroidWorkspaceState;
}): HarmonyContinuationSnapshot {
  return {
    version: 1,
    route: params.route,
    workspaceId: params.workspaceId,
    workspace: sanitizeWorkspaceState(params.workspace),
  };
}

/** Publish the current layout snapshot to the HarmonyOS UIAbility continuation proxy when present. */
export function publishHarmonyContinuationSnapshot(snapshot: HarmonyContinuationSnapshot): void {
return (typeof window === 'undefined') ? (() => { return; })() : (() => {
const bridge = window.ZTermHarmonyContinuation;
return (!bridge) ? (() => { return; })() : (() => {
bridge.publishSnapshot(JSON.stringify(snapshot));
})();
})();
}

/** Parse and validate an incoming HarmonyOS App Continuation JSON payload. */
export function parseHarmonyContinuationSnapshot(raw: string): HarmonyContinuationSnapshot | null {
return (typeof raw !== 'string' || !raw.trim()) ? (() => { return null; })() : (() => {
let parsed: unknown;
try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
return (!parsed || typeof parsed !== 'object') ? (() => { return null; })() : (() => {
const candidate = parsed as Record<string, unknown>;
return (candidate.version !== 1) ? (() => { return null; })() : (typeof candidate.route !== 'string' || !VALID_ROUTES.has(candidate.route as HarmonyContinuationRoute)) ? (() => {
    return null;
  })() : (typeof candidate.workspaceId !== 'string' || !candidate.workspaceId) ? (() => { return null; })() : (!candidate.workspace || typeof candidate.workspace !== 'object') ? (() => { return null; })() : (() => {
const workspace = sanitizeWorkspaceState(candidate.workspace as AndroidWorkspaceState);
return (workspace.panes.length === 0 || !workspace.activePaneId) ? (() => { return null; })() : (() => {
return {
    version: 1,
    route: candidate.route as HarmonyContinuationRoute,
    workspaceId: candidate.workspaceId,
    workspace,
  };
})();
})();
})();
})();
}

/** Read and clear a pending HarmonyOS App Continuation snapshot if one was delivered to this ability. */
export function consumeHarmonyContinuationSnapshot(): HarmonyContinuationSnapshot | null {
return (typeof window === 'undefined') ? (() => { return null; })() : (() => {
const bridge = window.ZTermHarmonyContinuation;
return (!bridge) ? (() => { return null; })() : (() => {
return parseHarmonyContinuationSnapshot(bridge.consumePending());
})();
})();
}
