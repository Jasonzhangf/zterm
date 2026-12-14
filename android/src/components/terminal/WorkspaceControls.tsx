import {
  createContext, useContext, useLayoutEffect, useMemo, useRef, useState,
  type ComponentPropsWithRef, type Dispatch, type ReactNode, type SetStateAction,
} from 'react';
import { decideRow } from '@zterm/shared';
import { RemoteWindowLockedToolbar } from './RemoteWindowLockedToolbar';
import { RemoteWindowBottomDocks, type RemoteWindowBottomDocksProps } from './RemoteWindowBottomDocks';
import type { RemoteWindowCorner } from './remote-window-overlay-constants';
import type { RemoteWindowDualStreamState } from '../../lib/remote-window-dual-stream-runtime';
import type { RemoteWindowOverlayState } from '../../lib/remote-window-overlay-runtime';
import { isRemoteWindowInputSupported } from './remote-window-overlay-helpers';

type Toolbar = ComponentPropsWithRef<typeof RemoteWindowLockedToolbar>;
type Dock = RemoteWindowBottomDocksProps;
type Register<T> = Dispatch<SetStateAction<T | null>>;
const ToolbarRegistration = createContext<Register<Toolbar> | null>(null);
const DockRegistration = createContext<Register<Dock> | null>(null);
const Controls = createContext<{ toolbar: Toolbar | null; dock: Dock | null; onLayout: () => void } | null>(null);
const Navigation = createContext<{
  corner: [RemoteWindowCorner | null, Register<RemoteWindowCorner>];
  blocked: boolean;
} | null>(null);

export function WorkspaceControlsProvider({ children, onLayout, blocked }: {
  children: ReactNode; onLayout: () => void; blocked: boolean;
}) {
  const [toolbar, setToolbar] = useState<Toolbar | null>(null);
  const [dock, setDock] = useState<Dock | null>(null);
  const [corner, setCorner] = useState<RemoteWindowCorner | null>(null);
  const navigation = useMemo(() => ({ corner: [corner, setCorner] as [typeof corner, typeof setCorner], blocked }), [corner, blocked]);
  return <Navigation.Provider value={navigation}>
    <ToolbarRegistration.Provider value={setToolbar}>
      <DockRegistration.Provider value={setDock}>
        <Controls.Provider value={{ toolbar, dock, onLayout }}>{children}</Controls.Provider>
      </DockRegistration.Provider>
    </ToolbarRegistration.Provider>
  </Navigation.Provider>;
}

export const useWorkspaceNavigation = () => useContext(Navigation);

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
  useLayoutEffect(() => {
    const layer = root.current;
    const header = layer?.parentElement?.querySelector<HTMLElement>('.workspace-header');
    if (!layer || !header) return;
    const sync = () => layer.style.setProperty('--workspace-header-edge',
      Math.max(0, header.getBoundingClientRect().bottom - layer.getBoundingClientRect().top) + 'px');
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(header);
    observer.observe(layer);
    return () => observer.disconnect();
  }, [blocked, controls?.onLayout]);
  if (!controls) return null;
  const { toolbar, dock, onLayout } = controls;
  return <div ref={root} data-workspace-controls="" hidden={blocked} inert={blocked}>
    {toolbar && <RemoteWindowLockedToolbar {...toolbar}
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

// @table:decision object=WorkspaceFocus module=workspace-controls
export const WORKSPACE_FOCUS_RULES: readonly { when: (facts: FocusFacts) => boolean; plan: typeof inactive }[] = [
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
