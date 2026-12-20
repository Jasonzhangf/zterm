import {
  createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
  type ComponentPropsWithRef, type Dispatch, type ReactNode, type SetStateAction,
} from 'react';
import { decideRow } from '@zterm/shared';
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
import { isRemoteWindowInputSupported } from './remote-window-overlay-helpers';
import type { UseRemoteWindowStreamStarterOptions } from './useRemoteWindowStreamStarter';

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
    if (!mountedRef.current) return;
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
  }, []);

  const emitStoreChange = useCallback((immediate: boolean) => {
    if (!syncBurstResetScheduledRef.current) {
      syncBurstResetScheduledRef.current = true;
      queueMicrotask(() => {
        syncBurstCountRef.current = 0;
        syncBurstResetScheduledRef.current = false;
      });
    }
    if (immediate && syncBurstCountRef.current < 24) {
      syncBurstCountRef.current += 1;
      notifyScheduledRef.current = false;
      flushStoreChange();
      return;
    }
    if (notifyScheduledRef.current) return;
    notifyScheduledRef.current = true;
    queueMicrotask(flushStoreChange);
  }, [flushStoreChange]);

  const setToolbar = useCallback<Register<Toolbar>>((update) => {
    const prev = toolbarRef.current;
    const next = typeof update === 'function' ? update(prev) : update;
    if (Object.is(next, prev)) return;
    toolbarRef.current = next;
    emitStoreChange(true);
  }, [emitStoreChange]);

  const setDock = useCallback<Register<Dock>>((update) => {
    const prev = dockRef.current;
    const next = typeof update === 'function' ? update(prev) : update;
    if (Object.is(next, prev)) return;
    dockRef.current = next;
    emitStoreChange(true);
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
  return decideRow(
    WORKSPACE_FOCUS_ERROR_ACTION_ROWS,
    row => row.recoverable === recoverable && (row.reason === null || row.reason === classifiedReason),
  ).action;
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
    if (!owner || !identity.selected || !session) return;
    const streamId = identity.selected;
    let revision = 0;
    const registration = { session, restore: () => {
      const request = ++revision;
      setReceipt(undefined);
      const { target, update } = latest.current;
      void (async () => {
        if (!target || !/^[1-9]\d*$/.test(target.videoTarget.windowId)) throw new Error('无法确认窗口编号');
        const result = update?.(session, streamId, target, request, true);
        if (!result) throw new Error('当前连接不支持窗口焦点确认');
        await result;
      })().then(() => {
        if (owner.current !== registration || request !== revision) return;
        const slotId = latest.current.workspaceSlotId;
        if (target) setFocus(current => {
          const receiptMatches = Boolean(
            slotId
            && current.workspaceReceipt?.slotId === slotId
            && current.workspaceReceipt.sessionId === session
            && current.workspaceReceipt.streamId === streamId,
          );
          if (!receiptMatches) return current;
          const targetId = target.streamTargetId;
          const alreadyCommitted = current.phase === 'focus-committed'
            && current.activeTargetId === targetId
            && !current.pendingTargetId
            && !current.unresolvedAcceptance
            && current.focusStreamId === streamId
            && current.workspaceReceipt?.revision === current.revision;
          if (alreadyCommitted) return current;
          const pending = beginRemoteWindowDualStreamSwitch(current, targetId);
          return commitRemoteWindowFocusProjection(acceptRemoteWindowFocusReady(pending, {
            targetId, streamId, revision: pending.revision,
          }));
        });
        setReceipt({ identity });
      }, error => {
        if (owner.current !== registration || request !== revision) return;
        const recoveryTarget = latest.current.target;
        if (
          decideWorkspaceFocusErrorAction(error) === 'recover-stream'
          && recoveryTarget
          && latest.current.onRecoverStream?.(streamId, recoveryTarget)
        ) {
          return;
        }
        setReceipt({ identity, error: error instanceof Error ? error.message : String(error) });
      });
    } };
    owner.current = registration;
    registration.restore();
    return () => { if (owner.current === registration) owner.current = null; };
  }, [owner, identity, session, setFocus]);
  useLayoutEffect(() => {
    if (!owner || !session || !stream || !decoded || grant.input || grant.request) return;
    if (owner.current?.session === session) owner.current.restore();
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
    if (!owner || (!transportBecameReady && !appBecameForeground)) return;
    if (
      owner.current?.session === session
      && ((receipt?.identity === identity && receipt.error) || (grant.request && !grant.input))
    ) {
      owner.current?.restore();
    }
  }, [facts.appForegroundActive, facts.transportReady, grant.input, grant.request, identity, owner, receipt, session]);
  const current = receipt?.identity === identity ? receipt : undefined;
  return { ...grant, request: grant.request && !requiresFocus,
    input: grant.input && (!requiresFocus || (!!current && !current.error)), error: current?.error };
}

function shallowEqualProps<T extends object>(a: T | null, b: T | null): boolean {
  if (Object.is(a, b)) return true;
  if (!a || !b) return false;
  const keysA = Object.keys(a) as Array<keyof T>;
  const keysB = Object.keys(b) as Array<keyof T>;
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || !Object.is(a[key], b[key])) {
      return false;
    }
  }
  return true;
}

// Registrations have no DOM. An old pane's cleanup can only revoke its own snapshot.
function useRegistration<T extends object>(register: Register<T> | null, props: T) {
  const registeredRef = useRef<T | null>(null);
  useLayoutEffect(() => {
    if (!register) return;
    if (shallowEqualProps(registeredRef.current, props)) return;
    registeredRef.current = props;
    register(props);
  });
  useLayoutEffect(() => {
    if (!register) return;
    return () => {
      const owned = registeredRef.current;
      registeredRef.current = null;
      if (owned) {
        register((current) => (current === owned ? null : current));
      }
    };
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
  return decideRow(WORKSPACE_BACK, row => row.editing === editing
    && (row.corner === null || row.corner === corner)).action;
}

const EMPTY_CONTROLS_SNAPSHOT: ControlsSnapshot = { toolbar: null, dock: null, version: 0 };

export function WorkspaceControls() {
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
    if (!layer || !header || !strip) return;
    // The strip already includes the system inset. Never anchor a global
    // entry to a pane, which can move when the user selects a preview.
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
  }, [blocked, controls?.onLayout, setHost, hasToolbar]);
  if (!controls) return null;
  const { toolbar, dock } = snapshot;
  const { onLayout } = controls;
  return <div ref={root} data-workspace-controls="" hidden={blocked} inert={blocked}>
    {toolbar && <RemoteWindowLockedToolbar {...toolbar} inWorkspaceHeader={Boolean(host)}
      onToggleCorner={corner => corner === 'layout' ? onLayout() : toolbar.onToggleCorner?.(corner)} />}
    {dock && <RemoteWindowBottomDocks {...dock} workspace />}
  </div>;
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
const selected = (f: FocusFacts) => !f.candidate && (!f.workspace || f.focused === true);
const visible = (f: FocusFacts) => selected(f) && !f.blocked;
const receiver = (f: FocusFacts) => f.state.phase === 'targetLocked' && !!f.session && !!f.state.streamId
  && f.state.streamStatus !== 'error' && (!f.workspace || (f.state.streamStarted && !f.state.streamHandoff
    && !!f.workspaceSlotId && f.focus.workspaceReceipt?.slotId === f.workspaceSlotId
    && f.focus.workspaceReceipt.sessionId === f.session && f.focus.workspaceReceipt.streamId === f.state.streamId));
const live = (f: FocusFacts) => visible(f) && receiver(f);
const slotMatches = (f: FocusFacts) => !f.atlas || (!!f.requested && f.requested === f.slot && f.atlas.includes(f.requested));
const projected = (f: FocusFacts) => live(f) && slotMatches(f);
const pending = (f: FocusFacts) => f.state.phase === 'targetLocked' && f.state.streamId === f.focus.focusStreamId
  && (f.focus.phase === 'focus-committed'
    ? !!f.focus.activeTargetId && f.focus.activeTargetId !== f.state.target.streamTargetId
    : !!f.focus.pendingTargetId && (f.focus.phase !== 'error' || f.focus.unresolvedAcceptance === true));
const confirmed = (f: FocusFacts) => f.state.phase === 'targetLocked'
  && (!f.atlas || f.requested === f.state.target.streamTargetId)
  && f.focus.phase === 'focus-committed' && !f.focus.pendingTargetId && !f.focus.unresolvedAcceptance
  && f.focus.focusStreamId === f.state.streamId && f.focus.activeTargetId === f.state.target.streamTargetId
  && f.focus.workspaceReceipt?.revision === f.focus.revision;
const bound = (f: FocusFacts) => projected(f) && (f.workspace ? confirmed(f) : !pending(f));
const editable = (f: FocusFacts) => f.state.phase === 'targetLocked' && isRemoteWindowInputSupported(f.state.target);

type WorkspaceFocusRule = { when: (facts: FocusFacts) => boolean; plan: typeof inactive };

// @table:decisions object=WorkspaceFocus module=workspace-controls
export const WORKSPACE_FOCUS_RULES: readonly WorkspaceFocusRule[] = [
  { when: f => !selected(f), plan: inactive },
  { when: f => selected(f) && !!f.blocked, plan: { ...inactive, controls: true } },
  { when: f => visible(f) && !receiver(f), plan: readOnly },
  { when: f => live(f) && !slotMatches(f), plan: switching },
  { when: f => projected(f) && f.workspace && !!f.atlas && !confirmed(f), plan: { ...switching, request: true } },
  { when: f => projected(f) && f.workspace && !f.atlas && !confirmed(f) && !pending(f), plan: readOnly },
  { when: f => projected(f) && (!f.workspace || !f.atlas) && pending(f), plan: switching },
  { when: f => bound(f) && !editable(f), plan: readOnly },
  { when: f => bound(f) && editable(f), plan: { ...readOnly, input: true } },
];

export function decideWorkspaceFocus(facts: FocusFacts) {
  return decideRow(WORKSPACE_FOCUS_RULES, row => row.when(facts)).plan;
}
