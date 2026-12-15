import {
  createContext, useContext, useLayoutEffect, useMemo, useRef, useState,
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
import { isRemoteWindowInputSupported } from './remote-window-overlay-helpers';
import type { UseRemoteWindowStreamStarterOptions } from './useRemoteWindowStreamStarter';

type Toolbar = ComponentPropsWithRef<typeof RemoteWindowLockedToolbar>;
type Dock = RemoteWindowBottomDocksProps;
type Register<T> = Dispatch<SetStateAction<T | null>>;
const ToolbarRegistration = createContext<Register<Toolbar> | null>(null);
const DockRegistration = createContext<Register<Dock> | null>(null);
export const WorkspaceDeckHost = createContext<HTMLDivElement | null>(null);
const Controls = createContext<{ toolbar: Toolbar | null; dock: Dock | null; setHost: Register<HTMLDivElement>; onLayout: () => void } | null>(null);
const Navigation = createContext<{
  corner: [RemoteWindowCorner | null, Register<RemoteWindowCorner>];
  blocked: boolean;
  selectedWindow: { current: { session: string; restore: () => void } | null };
} | null>(null);

export function WorkspaceControlsProvider({ children, onLayout, blocked }: {
  children: ReactNode; onLayout: () => void; blocked: boolean;
}) {
  const [toolbar, setToolbar] = useState<Toolbar | null>(null);
  const [dock, setDock] = useState<Dock | null>(null);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [corner, setCorner] = useState<RemoteWindowCorner | null>(null);
  const selectedWindow = useRef<{ session: string; restore: () => void } | null>(null);
  const navigation = useMemo(() => ({ corner: [corner, setCorner] as [typeof corner, typeof setCorner], blocked, selectedWindow }), [corner, blocked]);
  return <Navigation.Provider value={navigation}>
    <ToolbarRegistration.Provider value={setToolbar}>
      <DockRegistration.Provider value={setDock}>
        <WorkspaceDeckHost.Provider value={host}>
          <Controls.Provider value={{ toolbar, dock, setHost, onLayout }}>{children}</Controls.Provider>
        </WorkspaceDeckHost.Provider>
      </DockRegistration.Provider>
    </ToolbarRegistration.Provider>
  </Navigation.Provider>;
}

export const useWorkspaceNavigation = () => useContext(Navigation);

// Focus is exclusive across all receivers on one host. The selected atlas tile
// still needs fresh host focus after a separate browser takes the connection.
export function useWorkspaceFocus(facts: FocusFacts & {
  split: boolean; decoded: boolean; update?: UseRemoteWindowStreamStarterOptions['updateFocus'];
  atlasTarget?: RemoteWindowStreamTargetManifest; setFocus: Dispatch<SetStateAction<RemoteWindowDualStreamState>>;
}) {
  const owner = useWorkspaceNavigation()?.selectedWindow;
  const { state, session, decoded, update } = facts;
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
  const focus = grant.request ? facts.focus : null;
  const latest = useRef({ target, update, focus });
  useLayoutEffect(() => { latest.current = { target, update, focus }; });
  const setFocus = facts.setFocus;
  useLayoutEffect(() => {
    if (!owner || !identity.selected || !session) return;
    const streamId = identity.selected;
    let revision = 0;
    const registration = { session, restore: () => {
      const request = ++revision;
      setReceipt(undefined);
      const { target, update, focus } = latest.current;
      void (async () => {
        if (!target || !/^[1-9]\d*$/.test(target.videoTarget.windowId)) throw new Error('无法确认窗口编号');
        const result = update?.(session, streamId, target, request, true);
        if (!result) throw new Error('当前连接不支持窗口焦点确认');
        await result;
      })().then(() => {
        if (owner.current !== registration || request !== revision) return;
        if (focus && target) setFocus(current => {
          if (current.workspaceReceipt !== focus.workspaceReceipt || current.revision !== focus.revision) return current;
          const targetId = target.streamTargetId;
          const pending = beginRemoteWindowDualStreamSwitch(current, targetId);
          return commitRemoteWindowFocusProjection(acceptRemoteWindowFocusReady(pending, {
            targetId, streamId, revision: pending.revision,
          }));
        });
        setReceipt({ identity });
      }, error => {
        if (owner.current === registration && request === revision)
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
  const current = receipt?.identity === identity ? receipt : undefined;
  return { ...grant, request: grant.request && !requiresFocus,
    input: grant.input && (!requiresFocus || (!!current && !current.error)), error: current?.error };
}

// Registrations have no DOM. An old pane's cleanup can only revoke its own snapshot.
function useRegistration<T>(register: Register<T> | null, props: T) {
  useLayoutEffect(() => {
    if (!register) return;
    register(props);
    return () => register(current => current === props ? null : current);
  }, [register, props]);
}
export function WorkspaceToolbarBinding(props: Toolbar) {
  useRegistration(useContext(ToolbarRegistration), props);
  return null;
}
export function WorkspaceDockBinding(props: Dock) {
  useRegistration(useContext(DockRegistration), props);
  return null;
}

export function WorkspaceControls() {
  const controls = useContext(Controls);
  const blocked = useWorkspaceNavigation()?.blocked;
  const root = useRef<HTMLDivElement>(null);
  const setHost = controls?.setHost;
  const hasToolbar = Boolean(controls?.toolbar);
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
  const { toolbar, dock, onLayout } = controls;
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
