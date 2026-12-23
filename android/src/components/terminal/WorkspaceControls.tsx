// @policy-table
import {
  createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type ComponentPropsWithRef, type Dispatch, type ReactNode, type SetStateAction,
} from 'react';
import { RemoteWindowLockedToolbar } from './RemoteWindowLockedToolbar';
import { RemoteWindowBottomDocks, type RemoteWindowBottomDocksProps } from './RemoteWindowBottomDocks';
import type { RemoteWindowCorner } from './remote-window-overlay-constants';
import {
  acceptRemoteWindowFocusReady, beginRemoteWindowDualStreamSwitch, commitRemoteWindowFocusProjection,
  type RemoteWindowDualStreamState,
} from '../../lib/remote-window-dual-stream-runtime';
import type { RemoteWindowStreamTargetManifest } from '../../lib/types';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import { REMOTE_WINDOW_WORKSPACE_FOCUS_TIMEOUT_MESSAGE } from '../../lib/remote-window-message-chips';
import type { UseRemoteWindowStreamStarterOptions } from './useRemoteWindowStreamStarter';
import { decideWorkspaceExact, decideWorkspaceFocusTable } from '@zterm/shared/workspace/workspace-policy-wasm';

type Toolbar = ComponentPropsWithRef<typeof RemoteWindowLockedToolbar>;
type Dock = RemoteWindowBottomDocksProps;
type Register<T> = Dispatch<SetStateAction<T | null>>;
const ToolbarRegistration = createContext<Register<Toolbar> | null>(null);
const DockRegistration = createContext<Register<Dock> | null>(null);
export const WorkspaceDeckHost = createContext<HTMLDivElement | null>(null);
type ControlsSnapshot = {
  toolbar: Toolbar | null;
  dock: Dock | null;
  version: number;
};
type ControlsStore = {
  getSnapshot: () => ControlsSnapshot;
  subscribe: (listener: () => void) => () => void;
  setHost: Register<HTMLDivElement>;
  onLayout: () => void;
};
const Controls = createContext<ControlsStore | null>(null);
const StreamSettingsBridge = createContext<{
  hasStreamToolbar: boolean;
  moreOpen: boolean;
  orientationLandscape: boolean;
  onToggleMore: () => void;
  onToggleOrientation?: () => void;
} | null>(null);
const Navigation = createContext<{
  corner: [RemoteWindowCorner | null, Register<RemoteWindowCorner>];
  blocked: boolean;
  selectedWindow: { current: { session: string; restore: () => void } | null };
} | null>(null);

export function WorkspaceControlsProvider({ children, onLayout, blocked }: {
  children: ReactNode; onLayout: () => void; blocked: boolean;
}) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [corner, setCorner] = useState<RemoteWindowCorner | null>(null);
  const selectedWindow = useRef<{ session: string; restore: () => void } | null>(null);
  const toolbarRef = useRef<Toolbar | null>(null);
  const dockRef = useRef<Dock | null>(null);
  const snapshotRef = useRef<ControlsSnapshot>({ toolbar: null, dock: null, version: 0 });
  const listenersRef = useRef(new Set<() => void>());
  const notifyScheduledRef = useRef(false);
  const syncBurstCountRef = useRef(0);
  const syncBurstResetScheduledRef = useRef(false);
  const mountedRef = useRef(true);
  const onLayoutRef = useRef(onLayout);
  onLayoutRef.current = onLayout;
  const [toolbarMeta, setToolbarMeta] = useState<{
    hasStreamToolbar: boolean;
    moreOpen: boolean;
    displayOrientation: Toolbar['displayOrientation'];
    hasOrientationToggle: boolean;
  }>({
    hasStreamToolbar: false,
    moreOpen: false,
    displayOrientation: undefined,
    hasOrientationToggle: false,
  });

  useLayoutEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const flushStoreChange = useCallback(() => {
notifyScheduledRef.current = false;
return (!mountedRef.current) ? (() => { return; })() : (() => {
const nextToolbar = toolbarRef.current;
snapshotRef.current = {
      toolbar: nextToolbar,
      dock: dockRef.current,
      version: snapshotRef.current.version + 1,
    };
for (const listener of listenersRef.current) {
      listener();
    }
const nextMeta = {
      hasStreamToolbar: Boolean(nextToolbar),
      moreOpen: Boolean(nextToolbar?.moreOpen),
      displayOrientation: nextToolbar?.displayOrientation,
      hasOrientationToggle: Boolean(nextToolbar?.onToggleOrientation),
    };
setToolbarMeta((prev) =>
      prev.hasStreamToolbar === nextMeta.hasStreamToolbar
      && prev.moreOpen === nextMeta.moreOpen
      && prev.displayOrientation === nextMeta.displayOrientation
      && prev.hasOrientationToggle === nextMeta.hasOrientationToggle
        ? prev
        : nextMeta,
    );
})();
}, []);

  const emitStoreChange = useCallback((immediate: boolean) => {
((!syncBurstResetScheduledRef.current) ? (() => {
      syncBurstResetScheduledRef.current = true;
      queueMicrotask(() => {
        syncBurstCountRef.current = 0;
        syncBurstResetScheduledRef.current = false;
      });
    })() : undefined);
return (immediate && syncBurstCountRef.current < 24) ? (() => {
      syncBurstCountRef.current += 1;
      notifyScheduledRef.current = false;
      flushStoreChange();
      return;
    })() : (notifyScheduledRef.current) ? (() => { return; })() : (() => {
notifyScheduledRef.current = true;
queueMicrotask(flushStoreChange);
})();
}, [flushStoreChange]);

  const setToolbar = useCallback<Register<Toolbar>>((update) => {
const prev = toolbarRef.current;
const next = typeof update === 'function' ? update(prev) : update;
return (Object.is(next, prev)) ? (() => { return; })() : (() => {
toolbarRef.current = next;
emitStoreChange(true);
})();
}, [emitStoreChange]);

  const setDock = useCallback<Register<Dock>>((update) => {
const prev = dockRef.current;
const next = typeof update === 'function' ? update(prev) : update;
return (Object.is(next, prev)) ? (() => { return; })() : (() => {
dockRef.current = next;
emitStoreChange(true);
})();
}, [emitStoreChange]);

  const hasStreamToolbar = toolbarMeta.hasStreamToolbar;
  const moreOpen = toolbarMeta.moreOpen;
  const orientationLandscape = toolbarMeta.displayOrientation === 'landscape'
    || (toolbarMeta.displayOrientation !== 'portrait' && typeof window !== 'undefined' && window.innerWidth > window.innerHeight);
  const hasOrientationToggle = toolbarMeta.hasOrientationToggle;
  const onToggleMore = useCallback(() => {
    toolbarRef.current?.onToggleMore?.();
  }, []);
  const onToggleOrientation = useCallback(() => {
    toolbarRef.current?.onToggleOrientation?.();
  }, []);
  const streamSettingsBridge = useMemo(
    () => ({
      hasStreamToolbar,
      moreOpen,
      orientationLandscape,
      onToggleMore,
      onToggleOrientation: hasOrientationToggle ? onToggleOrientation : undefined,
    }),
    [hasOrientationToggle, hasStreamToolbar, moreOpen, onToggleMore, onToggleOrientation, orientationLandscape],
  );
  const navigation = useMemo(() => ({ corner: [corner, setCorner] as [typeof corner, typeof setCorner], blocked, selectedWindow }), [corner, blocked]);
  const stableOnLayout = useCallback(() => {
    onLayoutRef.current();
  }, []);
  const controlsStore = useMemo<ControlsStore>(() => ({
    getSnapshot: () => snapshotRef.current,
    subscribe: (listener: () => void) => {
      listenersRef.current.add(listener);
      return () => {
        listenersRef.current.delete(listener);
      };
    },
    setHost,
    onLayout: stableOnLayout,
  }), [stableOnLayout]);
  return <Navigation.Provider value={navigation}>
    <ToolbarRegistration.Provider value={setToolbar}>
      <DockRegistration.Provider value={setDock}>
        <WorkspaceDeckHost.Provider value={host}>
          <StreamSettingsBridge.Provider value={streamSettingsBridge}>
            <Controls.Provider value={controlsStore}>{children}</Controls.Provider>
          </StreamSettingsBridge.Provider>
        </WorkspaceDeckHost.Provider>
      </DockRegistration.Provider>
    </ToolbarRegistration.Provider>
  </Navigation.Provider>;
}

export const useWorkspaceNavigation = () => useContext(Navigation);

export function useWorkspaceStreamSettingsBridge() {
  const bridge = useContext(StreamSettingsBridge);
  return bridge ?? {
    hasStreamToolbar: false,
    moreOpen: false,
    orientationLandscape: false,
    onToggleMore: undefined,
    onToggleOrientation: undefined,
  };
}

const RECOVERABLE_FOCUS_REASONS = new Set([
  'stream_not_found',
  'workspace_membership_requires_start_v2',
  'display_switch_requires_start_v2',
  'workspace_action_denied',
  'workspace_placement_pending',
  'workspace_focus_failed',
  'window_focus_failed',
]);

// @table:decisions object=RemoteWindowOverlay module=workspace-controls
const WORKSPACE_FOCUS_ERROR_ACTION_ROWS = [
  { recoverable: true, reason: 'stream_not_found', action: 'recover-stream' },
  { recoverable: true, reason: 'workspace_membership_requires_start_v2', action: 'recover-stream' },
  { recoverable: true, reason: 'display_switch_requires_start_v2', action: 'recover-stream' },
  { recoverable: true, reason: 'workspace_action_denied', action: 'recover-stream' },
  { recoverable: true, reason: 'workspace_placement_pending', action: 'recover-stream' },
  { recoverable: true, reason: 'workspace_focus_failed', action: 'recover-stream' },
  { recoverable: true, reason: 'window_focus_failed', action: 'recover-stream' },
  { recoverable: true, reason: 'focus_timeout', action: 'recover-stream' },
  { recoverable: true, reason: 'transport_not_ready', action: 'recover-stream' },
  { recoverable: false, reason: null, action: 'report-error' },
] as const;

export function decideWorkspaceFocusErrorAction(error: unknown): 'recover-stream' | 'report-error' {
  const rawReason = typeof error === 'object' && error !== null && 'focusSwitchReason' in error
    ? String((error as { focusSwitchReason?: unknown }).focusSwitchReason ?? '')
    : '';
  const message = error instanceof Error ? error.message : String(error ?? '');
  const classifiedReason = RECOVERABLE_FOCUS_REASONS.has(rawReason)
    ? rawReason
    : !rawReason && message.includes(REMOTE_WINDOW_WORKSPACE_FOCUS_TIMEOUT_MESSAGE)
      ? 'focus_timeout'
      : !rawReason && message.includes('requires an open daemon connection')
        ? 'transport_not_ready'
        : rawReason;
  const recoverable = Boolean(classifiedReason && (
    RECOVERABLE_FOCUS_REASONS.has(classifiedReason)
    || classifiedReason === 'focus_timeout'
    || classifiedReason === 'transport_not_ready'
  ));
  return decideWorkspaceExact(WORKSPACE_FOCUS_ERROR_ACTION_ROWS, {
    recoverable,
    reason: classifiedReason,
  }).action;
}

// Focus is exclusive across all receivers on one host. The selected atlas tile
// still needs fresh host focus after a separate browser takes the connection.
export function useWorkspaceFocus(facts: FocusFacts & {
  split: boolean; decoded: boolean; update?: UseRemoteWindowStreamStarterOptions['updateFocus'];
  atlasTarget?: RemoteWindowStreamTargetManifest; setFocus: Dispatch<SetStateAction<RemoteWindowDualStreamState>>;
  transportReady?: boolean;
  appForegroundActive?: boolean;
  onRecoverStream?: (streamId: string, target: RemoteWindowStreamTargetManifest) => boolean;
}) {
  const owner = useWorkspaceNavigation()?.selectedWindow;
  const { state, session, decoded, update, onRecoverStream } = facts;
  const grant = decideWorkspaceFocus(facts);
  const split = owner && facts.workspace && facts.split && !facts.candidate;
  const target = split && state.phase === 'targetLocked' && state.streamStarted && !state.streamHandoff
    && state.streamStatus !== 'error' ? (facts.atlas ? facts.atlasTarget : state.target) : null;
  const stream = target && state.phase === 'targetLocked' ? state.streamId : null;
  const video = target?.videoTarget;
  const requiresFocus = !!target && video?.kind === 'app-window' && video.pid > 0;
  const selected = (grant.input || grant.request) && requiresFocus && decoded && session && stream ? stream : null;
  const identity = useMemo(() => ({ selected }), [selected, session, facts.workspaceSlotId, target?.streamTargetId, video?.pid, video?.windowId]);
  const [receipt, setReceipt] = useState<{ identity: typeof identity; error?: string }>();
  const latest = useRef({ target, update, onRecoverStream, workspaceSlotId: facts.workspaceSlotId });
  useLayoutEffect(() => { latest.current = { target, update, onRecoverStream, workspaceSlotId: facts.workspaceSlotId }; });
  const setFocus = facts.setFocus;
  useLayoutEffect(() => {
return (!owner || !identity.selected || !session) ? (() => { return; })() : (() => {
const streamId = identity.selected;
let revision = 0;
const registration = { session, restore: () => {
      const request = ++revision;
      setReceipt(undefined);
      const { target, update } = latest.current;
      void (async () => {
return (!target || !/^[1-9]\d*$/.test(target.videoTarget.windowId)) ? (() => { throw new Error('无法确认窗口编号'); })() : (async () => {
const result = update?.(session, streamId, target, request, true);
return (!result) ? (() => { throw new Error('当前连接不支持窗口焦点确认'); })() : (async () => {
await result;
})();
})();
})().then(() => {
return (owner.current !== registration || request !== revision) ? (() => { return; })() : (() => {
const slotId = latest.current.workspaceSlotId;
((target) ? (() => { setFocus(current => {
const receiptMatches = Boolean(
            slotId
            && current.workspaceReceipt?.slotId === slotId
            && current.workspaceReceipt.sessionId === session
            && current.workspaceReceipt.streamId === streamId,
          );
return (!receiptMatches) ? (() => { return current; })() : (() => {
const targetId = target.streamTargetId;
const alreadyCommitted = current.phase === 'focus-committed'
            && current.activeTargetId === targetId
            && !current.pendingTargetId
            && !current.unresolvedAcceptance
            && current.focusStreamId === streamId
            && current.workspaceReceipt?.revision === current.revision;
return (alreadyCommitted) ? (() => { return current; })() : (() => {
const pending = beginRemoteWindowDualStreamSwitch(current, targetId);
return commitRemoteWindowFocusProjection(acceptRemoteWindowFocusReady(pending, {
            targetId, streamId, revision: pending.revision,
          }));
})();
})();
}); })() : undefined);
setReceipt({ identity });
})();
}, error => {
return (owner.current !== registration || request !== revision) ? (() => { return; })() : (() => {
const recoveryTarget = latest.current.target;
return (decideWorkspaceFocusErrorAction(error) === 'recover-stream'
          && recoveryTarget
          && latest.current.onRecoverStream?.(streamId, recoveryTarget)) ? (() => {
          return;
        })() : (() => {
setReceipt({ identity, error: error instanceof Error ? error.message : String(error) });
})();
})();
});
    } };
owner.current = registration;
registration.restore();
return () => { ((owner.current === registration) ? (() => { owner.current = null; })() : undefined); };
})();
}, [owner, identity, session, setFocus]);
  useLayoutEffect(() => {
return (!owner || !session || !stream || !decoded || grant.input || grant.request) ? (() => { return; })() : (() => {
((owner.current?.session === session) ? (() => { owner.current.restore(); })() : undefined);
})();
}, [owner, session, stream, decoded]);
  const prevResumeSignalRef = useRef({
    transportReady: facts.transportReady,
    appForegroundActive: facts.appForegroundActive,
  });
  useLayoutEffect(() => {
const prev = prevResumeSignalRef.current;
prevResumeSignalRef.current = {
      transportReady: facts.transportReady,
      appForegroundActive: facts.appForegroundActive,
    };
const transportBecameReady = Boolean(facts.transportReady && prev.transportReady === false);
const appBecameForeground = Boolean(facts.appForegroundActive && prev.appForegroundActive === false);
return (!owner || (!transportBecameReady && !appBecameForeground)) ? (() => { return; })() : (() => {
((owner.current?.session === session
      && ((receipt?.identity === identity && receipt.error) || (grant.request && !grant.input))) ? (() => {
      owner.current?.restore();
    })() : undefined);
})();
}, [facts.appForegroundActive, facts.transportReady, grant.input, grant.request, identity, owner, receipt, session]);
  const current = receipt?.identity === identity ? receipt : undefined;
  return { ...grant, request: grant.request && !requiresFocus,
    input: grant.input && (!requiresFocus || (!!current && !current.error)), error: current?.error };
}

function shallowEqualProps<T extends object>(a: T | null, b: T | null): boolean {
return (Object.is(a, b)) ? (() => { return true; })() : (!a || !b) ? (() => { return false; })() : (() => {
const keysA = Object.keys(a) as Array<keyof T>;
const keysB = Object.keys(b) as Array<keyof T>;
return (keysA.length !== keysB.length) ? (() => { return false; })() : (() => {
for (const key of keysA) {
    for (let __policyOnce6 = (!Object.prototype.hasOwnProperty.call(b, key) || !Object.is(a[key], b[key])) ? 1 : 0; __policyOnce6-- > 0;) {
      return false;
    }
  }
return true;
})();
})();
}

// Registrations have no DOM. An old pane's cleanup can only revoke its own snapshot.
function useRegistration<T extends object>(register: Register<T> | null, props: T) {
  const registeredRef = useRef<T | null>(null);
  useLayoutEffect(() => {
return (!register) ? (() => { return; })() : (shallowEqualProps(registeredRef.current, props)) ? (() => { return; })() : (() => {
registeredRef.current = props;
register(props);
})();
});
  useLayoutEffect(() => {
return (!register) ? (() => { return; })() : (() => {
return () => {
      const owned = registeredRef.current;
      registeredRef.current = null;
      ((owned) ? (() => {
        register((current) => (current === owned ? null : current));
      })() : undefined);
    };
})();
}, [register]);
}
export function WorkspaceToolbarBinding(props: Toolbar) {
  useRegistration(useContext(ToolbarRegistration), props);
  return null;
}
export function WorkspaceDockBinding(props: Dock) {
  useRegistration(useContext(DockRegistration), props);
  return null;
}

// @table:decisions object=WorkspaceBack module=workspace-controls
const WORKSPACE_BACK = [
  { editing: true, corner: null, action: 'editor' },
  { editing: false, corner: true, action: 'dismiss' },
  { editing: false, corner: false, action: 'exit' },
] as const;

export function decideWorkspaceBack(editing: boolean, corner: boolean) {
  return decideWorkspaceExact(WORKSPACE_BACK, { editing, corner }).action;
}

const EMPTY_CONTROLS_SNAPSHOT: ControlsSnapshot = { toolbar: null, dock: null, version: 0 };

export function WorkspaceControls({ hideToolbar = false }: { hideToolbar?: boolean } = {}) {
const controls = useContext(Controls);
const subscribe = useCallback(
    (listener: () => void) => (controls ? controls.subscribe(listener) : () => {}),
    [controls],
  );
const getSnapshot = useCallback(
    () => (controls ? controls.getSnapshot() : EMPTY_CONTROLS_SNAPSHOT),
    [controls],
  );
const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
const navigation = useWorkspaceNavigation();
const blocked = navigation?.blocked;
const root = useRef<HTMLDivElement>(null);
const setHost = controls?.setHost;
const hasToolbar = Boolean(snapshot.toolbar);
const host = useContext(WorkspaceDeckHost);
useLayoutEffect(() => {
const layer = root.current;
const header = layer?.parentElement?.querySelector<HTMLElement>('.workspace-header');
setHost?.(header?.querySelector<HTMLDivElement>('.workspace-stream-status') ?? null);
const strip = header?.querySelector<HTMLElement>('.workspace-strip');
return (!layer || !header || !strip) ? (() => { return; })() : (() => {
header.toggleAttribute('data-stream-corners', hasToolbar);
const sync = () => layer.style.setProperty('--workspace-strip-top',
      Math.max(0, strip.getBoundingClientRect().top - layer.getBoundingClientRect().top) + 'px');
sync();
const observer = new ResizeObserver(sync);
observer.observe(header);
observer.observe(strip);
observer.observe(layer);
return () => {
      observer.disconnect();
      header.removeAttribute('data-stream-corners');
      layer.style.removeProperty('--workspace-strip-top');
    };
})();
}, [blocked, controls?.onLayout, setHost, hasToolbar]);
return (!controls) ? (() => { return null; })() : (() => {
const { toolbar, dock } = snapshot;
const { onLayout } = controls;
return <div ref={root} data-workspace-controls="" hidden={blocked} inert={blocked}>
    {!blocked && !hideToolbar && toolbar && <RemoteWindowLockedToolbar {...toolbar} inWorkspaceHeader={Boolean(host)}
      onToggleCorner={corner => corner === 'layout' ? onLayout() : toolbar.onToggleCorner?.(corner)} />}
    {!blocked && dock && <RemoteWindowBottomDocks {...dock} workspace />}
  </div>;
})();
}

interface FocusFacts {
  workspaceSlotId?: string;
  workspace: boolean; candidate: boolean; focused: boolean; blocked?: boolean;
  session?: string | null; state: RemoteWindowOverlayState; focus: RemoteWindowDualStreamState;
  atlas?: readonly string[]; requested?: string; slot?: string;
}
const inactive = { controls: false, interact: false, input: false, pending: false, request: false };
const readOnly = { ...inactive, controls: true, interact: true };
const switching = { ...readOnly, pending: true };
type WorkspaceFocusCondition =
  | 'not-selected' | 'selected-blocked' | 'visible-no-receiver' | 'live-slot-mismatch'
  | 'projected-workspace-atlas-unconfirmed'
  | 'projected-workspace-no-atlas-unconfirmed-not-pending'
  | 'projected-no-workspace-or-no-atlas-pending'
  | 'bound-not-editable' | 'bound-editable';

type WorkspaceFocusRule = { condition: WorkspaceFocusCondition; plan: typeof inactive };

// @table:decisions object=WorkspaceFocus module=workspace-controls
export const WORKSPACE_FOCUS_RULES: readonly WorkspaceFocusRule[] = [
  { condition: 'not-selected', plan: inactive },
  { condition: 'selected-blocked', plan: { ...inactive, controls: true } },
  { condition: 'visible-no-receiver', plan: readOnly },
  { condition: 'live-slot-mismatch', plan: switching },
  { condition: 'projected-workspace-atlas-unconfirmed', plan: { ...switching, request: true } },
  { condition: 'projected-workspace-no-atlas-unconfirmed-not-pending', plan: readOnly },
  { condition: 'projected-no-workspace-or-no-atlas-pending', plan: switching },
  { condition: 'bound-not-editable', plan: readOnly },
  { condition: 'bound-editable', plan: { ...readOnly, input: true } },
];

export function decideWorkspaceFocus(facts: FocusFacts) {
  return decideWorkspaceFocusTable<WorkspaceFocusRule>(WORKSPACE_FOCUS_RULES, facts).plan;
}
