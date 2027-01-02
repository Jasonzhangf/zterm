import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type Ref } from 'react';
import {
  MacTerminalView,
  PaneStage,
  PaneTabs,
  PANE_TREE_LAYOUT,
  resolveActiveTab,
  resolveLayoutProfile,
  resolvePaneProfile,
  resolveTerminalCtrlChord,
  resolveTerminalKeyboardInput,
  resolveUiSurfaceLayout,
  type PaneSlotDefinition,
  type PaneTabDescriptor,
  type WorkspacePane,
  type SplitTreePlacement,
} from '@zterm/shared';
import {
  createWindowsSessionControl,
  normalizeWindowsNewSessionName,
  projectWindowsTerminalBuffer,
  type WindowsTerminalSession,
  type WindowsTerminalTarget,
} from './windows-terminal-session';
import { createWindowsTerminalRegistry } from './windows-terminal-registry';
import { WindowsFileBrowserPanel } from './WindowsFileBrowserPanel';
import {
  activateWindowsWorkspacePane,
  activateWindowsWorkspaceTab,
  changeWindowsWorkspaceTabSession,
  closeWindowsWorkspaceTarget,
  closeWindowsWorkspaceTab,
  closeWindowsWorkspacePane,
  listWindowsWorkspaceRuntimeTabs,
  moveWindowsWorkspaceTab,
  openWindowsWorkspaceTab,
  openWindowsWorkspaceTabInPane,
  resizeWindowsWorkspaceSplit,
  zoomWindowsWorkspacePane,
  splitWindowsWorkspace,
  splitWindowsWorkspaceEmpty,
  type WindowsWorkspaceState,
  type WindowsWorkspaceTab,
} from './windows-workspace';
import {
  persistWindowsWorkspace,
  readPersistedWindowsWorkspace,
} from './windows-workspace-persistence';
import { WindowsConnectionStateIndicator, WindowsStatusBar } from './WindowsStatusBar';
import { createWindowsProfileStore, validateWindowsProfile, type WindowsConnectionProfile } from './windows-profile-store';

interface WindowsPaneContextMenuState {
  paneId: string;
  tabId: string;
  left: number;
  top: number;
}

const SPLIT_DIRECTIONS: ReadonlyArray<{ value: SplitTreePlacement; label: string }> = [
  { value: 'right', label: '向右' },
  { value: 'left', label: '向左' },
  { value: 'down', label: '向下' },
  { value: 'up', label: '向上' },
];

const SIDEBAR_EMPTY_COPY: Record<'loading' | 'error' | 'filtered' | 'idle', { title: string; hint: string }> = {
  loading: {
    title: '正在加载会话',
    hint: '正在从当前主机获取会话列表…',
  },
  error: {
    title: '无法加载会话',
    hint: '请检查主机连接设置后点击「刷新」。',
  },
  filtered: {
    title: '没有匹配的会话',
    hint: '请清空筛选关键字，或直接新建会话。',
  },
  idle: {
    title: '尚未加载会话',
    hint: '点击右上角「刷新」拉取会话，或点击右下角「连接设置」配置主机。',
  },
};

type ShellPanel = 'layout' | 'targets' | 'files' | 'connection';

function useShellLayout() {
  const shell = useRef<HTMLElement>(null);
  const [compact, setCompact] = useState(false);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([{ contentRect }]) => {
      // Leave room for two minimum-height panes, their divider and the shell bars.
      const { minHeight, dividerPx } = PANE_TREE_LAYOUT;
      setCompact(resolveLayoutProfile(contentRect).columns === 1
        || contentRect.height < 2 * minHeight + dividerPx + 128);
    });
    observer.observe(shell.current!);
    return () => observer.disconnect();
  }, []);
  return { shell, compact };
}

const WINDOWS_TERMINAL_SHORTCUTS: ReadonlyArray<{
  readonly id: string;
  readonly label: string;
  readonly title: string;
  readonly key: string;
  readonly ctrlKey?: boolean;
}> = [
  { id: 'esc', label: 'Esc', title: '发送 Escape', key: 'Escape' },
  { id: 'tab', label: 'Tab', title: '发送 Tab', key: 'Tab' },
  { id: 'left', label: '←', title: '发送左方向键', key: 'ArrowLeft' },
  { id: 'up', label: '↑', title: '发送上方向键', key: 'ArrowUp' },
  { id: 'down', label: '↓', title: '发送下方向键', key: 'ArrowDown' },
  { id: 'right', label: '→', title: '发送右方向键', key: 'ArrowRight' },
  { id: 'enter', label: 'Enter', title: '发送 Enter', key: 'Enter' },
  { id: 'ctrl-c', label: '^C', title: '发送 Ctrl+C', key: 'c', ctrlKey: true },
];

const NOOP_SUBSCRIBE = () => () => undefined;
const NULL_SNAPSHOT = () => null;

function WindowsTerminalShortcuts({ session, disabled }: {
  session: WindowsTerminalSession | null;
  disabled: boolean;
}) {
  const snapshot = useSyncExternalStore(
    session?.subscribe ?? NOOP_SUBSCRIBE,
    session?.getSnapshot ?? NULL_SNAPSHOT,
    session?.getSnapshot ?? NULL_SNAPSHOT,
  );
  const canSend = !disabled && Boolean(session && snapshot && snapshot.status === 'connected');
  const cursorKeysApp = Boolean(snapshot?.buffer?.cursorKeysApp);
  return (
    <div
      className="terminal-shortcuts"
      data-testid="windows-terminal-shortcuts"
      role="toolbar"
      aria-label="终端快捷按键"
    >
      {WINDOWS_TERMINAL_SHORTCUTS.map((sc) => (
        <button
          key={sc.id}
          type="button"
          className="title-command"
          title={sc.title}
          disabled={!canSend}
          onClick={() => {
if ((!canSend || !session)) return undefined;
const fakeEvent = {
              key: sc.key,
              ctrlKey: Boolean(sc.ctrlKey),
              altKey: false,
              metaKey: false,
              shiftKey: false,
            } as KeyboardEvent;
const sequence = sc.ctrlKey
              ? resolveTerminalCtrlChord(fakeEvent)
              : resolveTerminalKeyboardInput(fakeEvent, cursorKeysApp);
if ((sequence)) session.sendInput(sequence);
return undefined;
}}
        >
          {sc.label}
        </button>
      ))}
    </div>
  );
}

function QuickPaneSwitch({ workspace, onSwitch }: {
  workspace: WindowsWorkspaceState;
  onSwitch: (paneId: string) => void;
}) {
  const { panes, activePaneId } = workspace;
  const history = useRef<string[]>([]);
  const selected = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const ids = new Set(panes.map(pane => pane.id));
    history.current = [activePaneId, ...history.current.filter(id => id !== activePaneId && ids.has(id))];
    selected.current?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [workspace]);

  return (
    <nav className="quick-panes" aria-label="快速切窗">
      {panes.length > 1 && panes.map((pane, index) => {
        const active = pane.id === activePaneId;
        const title = pane.tabs.find(tab => tab.id === pane.activeTabId)!.title;
        return (
          <button type="button" key={pane.id} ref={active ? selected : null}
            aria-pressed={active} title={title}
            onClick={() => {
              const target = active ? history.current[1] : pane.id;
                            if ((target)) onSwitch(target);
            }}>
            {`P${index + 1} ${title}`}
          </button>
        );
      })}
    </nav>
  );
}

function hasWindowsWorkspaceTab(
  workspace: WindowsWorkspaceState,
  replacement: { paneId: string; tabId: string } | null,
) {
  return Boolean(replacement && workspace.panes.some((pane) => (
    pane.id === replacement.paneId && pane.tabs.some((tab) => tab.id === replacement.tabId)
  )));
}

export function WindowsSidebar({
  searchRef,
  workspace,
  onSwitchTab,
  store,
  controlSnapshot,
  activeProfileId,
  newSessionName,
  filter,
  onFieldFocusChange,
  onActiveProfileChange,
  onNewSessionNameChange,
  onFilterChange,
  onRefresh,
  onCreateSession,
  onOpenSession,
  onCloseSession,
  controlTargetKey,
}: {
  searchRef: Ref<HTMLInputElement>;
  workspace: WindowsWorkspaceState;
  onSwitchTab: (paneId: string, tabId: string) => void;
  store: ReturnType<typeof createWindowsProfileStore>;
  controlSnapshot: { status: 'idle' | 'loading' | 'error'; error: string; sessions: string[] };
  activeProfileId: string | null;
  newSessionName: string;
  filter: string;
  onFieldFocusChange: (focused: boolean) => void;
  onActiveProfileChange: (profileId: string) => void;
  onNewSessionNameChange: (value: string) => void;
  onFilterChange: (value: string) => void;
  onRefresh: () => void;
  onCreateSession: () => void;
  onOpenSession: (sessionName: string) => void;
  onCloseSession: (sessionName: string) => void;
  controlTargetKey: string;
}) {
  const [pendingCloseSession, setPendingCloseSession] = useState<string | null>(null);
  const visibleSessions = controlSnapshot.sessions.filter((sessionName) =>
    sessionName.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  useEffect(() => {
    setPendingCloseSession(null);
  }, [activeProfileId, controlTargetKey]);
  useEffect(() => {
        if ((pendingCloseSession && !visibleSessions.includes(pendingCloseSession))) setPendingCloseSession(null);
  }, [pendingCloseSession, visibleSessions]);
  const emptyStateKey: 'loading' | 'error' | 'filtered' | 'idle' = controlSnapshot.status === 'loading'
    ? 'loading'
    : controlSnapshot.status === 'error'
      ? 'error'
      : filter.trim().length > 0 && controlSnapshot.sessions.length > 0
        ? 'filtered'
        : 'idle';
  const emptyStateCopy = SIDEBAR_EMPTY_COPY[emptyStateKey];
  return (
    <aside className="windows-sidebar" aria-label="连接与会话" data-testid="windows-sidebar">
      {workspace.panes.some(pane => pane.tabs.some(tab => tab.target)) && (
        <nav className="sidebar-section" aria-label="已打开的窗口">
          <div className="sidebar-title">当前窗口</div>
          {workspace.panes.flatMap((pane, index) => pane.tabs.map(tab => (
            <button type="button" key={tab.id} className="session-name" title={tab.title}
              aria-pressed={pane.id === workspace.activePaneId && tab.id === pane.activeTabId}
              onClick={() => onSwitchTab(pane.id, tab.id)}>
              {`P${index + 1} · ${tab.title}`}
            </button>
          )))}
        </nav>
      )}
      <div className="sidebar-section">
        <div className="sidebar-title">主机</div>
        {store.getSnapshot().profiles.map((profile) => (
          <label key={profile.id} className={`profile-row${profile.id === activeProfileId ? ' active' : ''}`}>
            <input
              type="radio"
              name="windows-profile"
              checked={profile.id === activeProfileId}
              onChange={() => onActiveProfileChange(profile.id)}
            />
            <span>{profile.name}</span>
            <span>{profile.bridgeHost}:{profile.bridgePort}</span>
          </label>
        ))}
      </div>
      <div className="sidebar-section">
        <div className="sidebar-title">
          <span>会话</span>
          <button className="secondary small" disabled={controlSnapshot.status === 'loading'} onClick={onRefresh}>刷新</button>
        </div>
        {controlSnapshot.error ? <div className="control-error">{controlSnapshot.error}</div> : null}
        <input ref={searchRef} aria-label="搜索会话" placeholder="筛选会话" value={filter}
          onFocus={() => onFieldFocusChange(true)} onBlur={() => onFieldFocusChange(false)}
          onChange={(event) => onFilterChange(event.target.value)} />
        <div className="session-create-row">
          <input aria-label="新建会话" placeholder="输入新会话名称" value={newSessionName}
            onFocus={() => onFieldFocusChange(true)} onBlur={() => onFieldFocusChange(false)}
            onChange={(event) => onNewSessionNameChange(event.target.value)} />
          <button className="secondary small" disabled={!normalizeWindowsNewSessionName(newSessionName) || controlSnapshot.status === 'loading'} onClick={onCreateSession}>新建</button>
        </div>
        <div className="session-list" aria-label="会话列表">
          {visibleSessions.length === 0 ? (
            <div className="session-empty empty-state" data-testid="windows-sidebar-empty">
              <div className="empty-state-title">{emptyStateCopy.title}</div>
              <div className="empty-state-hint">{emptyStateCopy.hint}</div>
            </div>
          ) : null}
          {visibleSessions.map((sessionName) => (
            pendingCloseSession === sessionName ? (
              <div className="file-browser-confirm session-close-confirm" key={sessionName} data-testid={`windows-session-close-confirm-${sessionName}`}>
                <span>关闭远程会话 {sessionName}？</span>
                <span className="workspace-toolbar-actions">
                  <button type="button" className="secondary small" aria-label={`取消关闭 ${sessionName}`} onClick={() => setPendingCloseSession(null)}>取消</button>
                  <button type="button" className="secondary small" aria-label={`确认关闭 ${sessionName}`} onClick={() => { setPendingCloseSession(null); onCloseSession(sessionName); }}>确认关闭</button>
                </span>
              </div>
            ) : (
              <div className="session-row" key={sessionName}>
                <button className="session-name" onClick={() => onOpenSession(sessionName)}>{sessionName}</button>
                <button className="session-close" aria-label={`关闭 ${sessionName}`} onClick={() => setPendingCloseSession(sessionName)}>×</button>
              </div>
            )
          ))}
        </div>
      </div>
    </aside>
  );
}

function WindowsTerminalPane({
  pane,
  paneIndex,
  active,
  inputEnabled,
  splitVisible,
  session,
  onSelectTab,
  onCloseTab,
  onActivatePane,
  onEmptyPaneClick,
  onContextMenuTab,
}: {
  pane: WorkspacePane<WindowsWorkspaceTab>;
  paneIndex: number;
  active: boolean;
  inputEnabled: boolean;
  splitVisible: boolean;
  session: WindowsTerminalSession | null;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onActivatePane: () => void;
  onEmptyPaneClick: () => void;
  onContextMenuTab: (tabId: string, anchor: { left: number; top: number }) => void;
}) {
  const profile = resolvePaneProfile({ platform: 'desktop', splitVisible });
  const snapshot = useSyncExternalStore(
    session?.subscribe ?? NOOP_SUBSCRIBE,
    session?.getSnapshot ?? NULL_SNAPSHOT,
    session?.getSnapshot ?? NULL_SNAPSHOT,
  );
  const tabs: PaneTabDescriptor[] = pane.tabs.map((tab) => ({
    id: tab.id,
    title: tab.title,
    badge: tab.target ? 'ws' : undefined,
    isActive: tab.id === pane.activeTabId,
  }));

  return (
    <div className="windows-pane" data-pane-id={pane.id}>
      <PaneTabs
        platform="desktop"
        profile={profile}
        paneId={pane.id}
        paneIndex={paneIndex}
        isActivePane={active}
        tabs={tabs}
        onSelectTab={onSelectTab}
        onCloseTab={onCloseTab}
        onActivatePane={onActivatePane}
        onContextMenuTab={onContextMenuTab}
        plusButton={{ onQuickNew: onEmptyPaneClick, onOpenTabManager: onEmptyPaneClick }}
      />
      <div className="terminal-stage">
        {!active && snapshot?.error ? <div className="error-banner">{snapshot.error}</div> : null}
        {snapshot && session ? (
          <MacTerminalView
            sessionId={snapshot.sessionId}
            projection={projectWindowsTerminalBuffer(snapshot.buffer)}
            active={active && snapshot.status === 'connected'}
            allowDomFocus={active && inputEnabled}
            onInput={active && inputEnabled ? session.sendInput : undefined}
            onViewportChange={(value) => session.requestVisibleRange(value as { startIndex?: number; endIndex?: number })}
          />
        ) : (
          <button className="terminal-empty" type="button" data-testid={`windows-empty-pane-select-${pane.id}`} onClick={onEmptyPaneClick}>
            选择会话
          </button>
        )}
      </div>
    </div>
  );
}

export function WindowsWorkspaceStage({
  workspace,
  inputEnabled,
  registry,
  onChange,
  onEmptyPaneSelect,
  onTabContextMenu,
}: {
  workspace: WindowsWorkspaceState;
  inputEnabled: boolean;
  registry: ReturnType<typeof createWindowsTerminalRegistry>;
  onChange: (next: WindowsWorkspaceState) => void;
  onEmptyPaneSelect: (paneId: string) => void;
  onTabContextMenu: (paneId: string, tabId: string, anchor: { left: number; top: number }) => void;
}) {
  const slots: PaneSlotDefinition[] = workspace.panes.map((pane, paneIndex) => {
    const activeTab = pane.tabs.find((tab) => tab.id === pane.activeTabId) ?? pane.tabs[0]!;
    return {
      id: pane.id,
      title: `窗格 ${paneIndex + 1}`,
      size: pane.size,
      isActive: pane.id === workspace.activePaneId,
      tabIds: pane.tabs.map((tab) => tab.id),
      activeTabId: pane.activeTabId,
      render: () => (
        <WindowsTerminalPane
          pane={pane}
          paneIndex={paneIndex}
          active={pane.id === workspace.activePaneId}
          inputEnabled={inputEnabled}
          splitVisible={workspace.panes.length > 1}
          session={registry.get(activeTab.id)}
          onSelectTab={(tabId) => onChange(activateWindowsWorkspaceTab(workspace, pane.id, tabId))}
          onCloseTab={(tabId) => onChange(closeWindowsWorkspaceTab(workspace, pane.id, tabId))}
          onActivatePane={() => onChange(activateWindowsWorkspacePane(workspace, pane.id))}
          onEmptyPaneClick={() => onEmptyPaneSelect(pane.id)}
          onContextMenuTab={(tabId, anchor) => onTabContextMenu(pane.id, tabId, anchor)}
        />
      ),
    };
  });
  return (
    <section className="windows-workspace" data-testid="windows-workspace">
      <PaneStage
        platform="desktop"
        splitVisible={workspace.panes.length > 1}
        slots={slots}
        splitTree={workspace.tree}
        zoomedPaneId={workspace.zoomedPaneId}
        onSplitResize={(splitNodeId, ratio) => onChange(resizeWindowsWorkspaceSplit(workspace, splitNodeId, ratio))}
        onActivatePane={(paneId) => onChange(activateWindowsWorkspacePane(workspace, paneId))}
      />
    </section>
  );
}

export function WindowsDesktopApp() {
  const { shell, compact } = useShellLayout();
  const registry = useMemo(() => createWindowsTerminalRegistry(), []);
  const sessionControl = useMemo(() => createWindowsSessionControl(), []);
  const controlSnapshot = useSyncExternalStore(sessionControl.subscribe, sessionControl.getSnapshot, sessionControl.getSnapshot);
  const profileStore = useMemo(() => createWindowsProfileStore(), []);
  const profileSnapshot = useSyncExternalStore(profileStore.subscribe, profileStore.getSnapshot, profileStore.getSnapshot);
  const [workspace, setWorkspace] = useState<WindowsWorkspaceState>(() => readPersistedWindowsWorkspace());
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  const winShellLayout = resolveUiSurfaceLayout({
    platform: 'win',
    surface: 'shell',
    presentation: compact ? 'compact' : 'normal',
  });
  useEffect(() => {
    persistWindowsWorkspace(workspace);
  }, [workspace]);
  useEffect(() => {
    const flushWorkspace = () => persistWindowsWorkspace(workspaceRef.current);
    const onVisibilityChange = () => {
      ((document.visibilityState === 'hidden') ? flushWorkspace() : undefined);
    };
    window.addEventListener('beforeunload', flushWorkspace);
    window.addEventListener('pagehide', flushWorkspace);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('beforeunload', flushWorkspace);
      window.removeEventListener('pagehide', flushWorkspace);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);
  const [registryRevision, setRegistryRevision] = useState(0);
  const [newSessionName, setNewSessionName] = useState('');
  const [sessionFilter, setSessionFilter] = useState('');
  const [profileDraft, setProfileDraft] = useState<WindowsConnectionProfile | null>(null);
  const [panel, setPanel] = useState<ShellPanel | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [fieldFocused, setFieldFocused] = useState(false);
  const [splitDirection, setSplitDirection] = useState<SplitTreePlacement>('right');
  const [contextMenu, setContextMenu] = useState<WindowsPaneContextMenuState | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);
  const [pendingSessionReplacement, setPendingSessionReplacement] = useState<{ paneId: string; tabId: string } | null>(null);

  useEffect(() => {
    const tabs = listWindowsWorkspaceRuntimeTabs(workspace);
    tabs.forEach((tab) => registry.ensure(tab));
    registry.retain(new Set(tabs.map((tab) => tab.id)));
    setRegistryRevision((revision) => revision + 1);
  }, [registry, workspace]);
  useEffect(() => () => registry.dispose(), [registry]);
  void registryRevision;

  useEffect(() => {
if ((!contextMenu)) return undefined;
const dismissOnPointerDown = (event: PointerEvent) => {
const target = event.target;
if ((target instanceof Node && contextMenuRef.current?.contains(target))) return undefined;
setContextMenu(null);
return undefined;
};
window.addEventListener('pointerdown', dismissOnPointerDown, true);
return () => window.removeEventListener('pointerdown', dismissOnPointerDown, true);
}, [contextMenu]);

  const dismissPanel = () => {
    setPanel(null);
    setFieldFocused(false);
    setPendingSessionReplacement(null);
  };
  useLayoutEffect(() => {
        if ((panel === 'targets')) searchRef.current?.focus();
        if ((!compact && (panel === 'layout' || panel === 'targets'))) setPanel(null);
  }, [panel, compact]);

  useEffect(() => {
if ((!contextMenu && !panel && !workspace.zoomedPaneId)) return undefined;
const dismiss = (event: KeyboardEvent) => {
if ((event.key !== 'Escape' || event.defaultPrevented || event.isComposing)) return undefined;
event.preventDefault();
event.stopPropagation();
if (contextMenu) setContextMenu(null);
else if (panel) dismissPanel();
else setWorkspace(current => zoomWindowsWorkspacePane(current, null));
return undefined;
};
window.addEventListener('keydown', dismiss, true);
return () => window.removeEventListener('keydown', dismiss, true);
}, [contextMenu, panel, workspace.zoomedPaneId]);

  useEffect(() => {
if ((!contextMenu)) return undefined;
const stillExists = workspace.panes.some((pane) => (
      pane.id === contextMenu.paneId && pane.tabs.some((tab) => tab.id === contextMenu.tabId)
    ));
if ((!stillExists)) setContextMenu(null);
return undefined;
}, [contextMenu, workspace.panes]);

  useEffect(() => {
if ((!pendingSessionReplacement)) return undefined;
if ((!hasWindowsWorkspaceTab(workspace, pendingSessionReplacement))) setPendingSessionReplacement(null);
return undefined;
}, [pendingSessionReplacement, workspace]);

  const activeProfile = profileSnapshot.profiles.find((profile) => profile.id === profileSnapshot.activeProfileId)
    ?? profileSnapshot.profiles[0]
    ?? null;
  const activeTab = resolveActiveTab(workspace);
  const showTargets = () => {
    setPanel(compact ? 'targets' : null);
        if ((!compact)) searchRef.current?.focus();
  };
  const splitEmpty = (placement: SplitTreePlacement) => {
    setPendingSessionReplacement(null);
    setWorkspace(current => splitWindowsWorkspaceEmpty(current, placement));
    showTargets();
  };
  const target = activeProfile ? profileStore.resolveTarget(activeProfile) : null;
  const controlTarget = target ? { bridgeHost: target.bridgeHost, bridgePort: target.bridgePort, authToken: target.authToken } : null;
  const validTarget = Boolean(target && !validateWindowsProfile(target));
  const draftError = profileDraft ? validateWindowsProfile(profileDraft) : null;
  const canConnect = profileDraft ? !draftError : validTarget;
  const targetForSession = (sessionName: string): WindowsTerminalTarget => target ? { ...target, sessionName } : target!;
  const openTarget = (split: boolean) => {
    let selectedTarget: WindowsTerminalTarget | null = null;
    if (profileDraft) {
      if (validateWindowsProfile(profileDraft)) return;
      const saved = profileStore.saveProfile(profileDraft);
      selectedTarget = profileStore.resolveTarget(saved);
      setProfileDraft(null);
    } else if (target) {
      selectedTarget = target;
    }
    if (!selectedTarget || validateWindowsProfile(selectedTarget)) return undefined;
    const liveSelectedTarget = selectedTarget;
setWorkspace((current) => (!split && hasWindowsWorkspaceTab(current, pendingSessionReplacement)) ? (changeWindowsWorkspaceTabSession(
          current,
          pendingSessionReplacement!.paneId,
          pendingSessionReplacement!.tabId,
          liveSelectedTarget,
        )) : (split ? splitWindowsWorkspace(current, liveSelectedTarget) : openWindowsWorkspaceTab(current, liveSelectedTarget)));
dismissPanel();
return undefined;
};
  const openSessionInActivePane = (sessionName: string) => {
const nextTarget = targetForSession(sessionName);
if ((!target)) return undefined;
setWorkspace((current) => {
const replacement = pendingSessionReplacement;
return (replacement && hasWindowsWorkspaceTab(current, replacement)) ? (changeWindowsWorkspaceTabSession(
          current,
          replacement.paneId,
          replacement.tabId,
          nextTarget,
        )) : (openWindowsWorkspaceTabInPane(current, current.activePaneId, nextTarget));
});
dismissPanel();
return undefined;
};
  const handleEmptyPaneSelect = (paneId: string) => {
    setPendingSessionReplacement(null);
    setWorkspace((current) => activateWindowsWorkspacePane(current, paneId));
    showTargets();
  };
  const handleChangeContextSession = () => {
const current = contextMenu;
if ((!current)) return undefined;
setPendingSessionReplacement({ paneId: current.paneId, tabId: current.tabId });
setProfileDraft(profileDraft ?? activeProfile);
setPanel('connection');
setWorkspace((workspace) => activateWindowsWorkspacePane(workspace, current.paneId));
setContextMenu(null);
return undefined;
};
  const handleMoveContextTab = (targetPaneId: string) => {
const current = contextMenu;
if ((!current)) return undefined;
setWorkspace((workspace) => moveWindowsWorkspaceTab(workspace, current.paneId, current.tabId, targetPaneId));
setContextMenu(null);
return undefined;
};
  const refreshSessions = () => {
        if ((controlTarget)) void sessionControl.refresh(controlTarget).catch(() => undefined);
  };
  const createSession = () => {
const sessionName = normalizeWindowsNewSessionName(newSessionName);
if ((!sessionName)) return undefined;
if ((!controlTarget || !activeProfile)) return undefined;
void sessionControl.create(controlTarget, sessionName).then(
      () => {
        profileStore.saveProfile({ ...activeProfile, sessionName });
        setNewSessionName('');
      },
      () => undefined,
    );
return undefined;
};
  const closeSession = (sessionName: string) => {
if ((!controlTarget || !target)) return undefined;
void sessionControl.close(controlTarget, sessionName).then(
      () => {
        setWorkspace((current) => closeWindowsWorkspaceTarget(current, { ...target, sessionName }));
      },
      () => undefined,
    );
return undefined;
};
  return (
    <main ref={shell} className="windows-shell" data-compact={compact} data-platform={window.ztermWindows?.platform || 'browser'}>
      <header className="titlebar">
        <div className="layout-actions">
          {compact && (
            <button className="title-command" aria-expanded={panel === 'layout'}
              onClick={() => {
                setPendingSessionReplacement(null);
                setPanel(panel === 'layout' ? null : 'layout');
              }}>{panel === 'layout' ? '退出布局' : '布局'}</button>
          )}
          {(winShellLayout.showToolbar || panel === 'layout') && (
            <div className="windows-pane-toolbar" role="group" aria-label="窗格布局">
              <select aria-label="分屏方向" value={splitDirection}
                onChange={event => setSplitDirection(event.target.value as SplitTreePlacement)}>
                {SPLIT_DIRECTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
              </select>
              <button className="title-command" data-testid="windows-split-current-tab"
                title="将当前会话分屏到新窗格" aria-label="将当前会话分屏到新窗格"
                disabled={!activeTab?.target} onClick={() => {
if ((!activeTab?.target)) return undefined;
setWorkspace(splitWindowsWorkspace(workspace, activeTab.target, splitDirection));
dismissPanel();
return undefined;
}}>分屏当前会话</button>
              <button className="title-command" data-testid="windows-split-new-session"
                title="新建空白窗格并选择会话" aria-label="新建空白窗格并选择会话"
                onClick={() => splitEmpty(splitDirection)}>新建分屏</button>
              <button className="title-command" aria-label="关闭当前窗格" onClick={() => {
                setWorkspace(closeWindowsWorkspacePane(workspace, workspace.activePaneId));
                dismissPanel();
              }}>关闭窗格</button>
            </div>
          )}
          <button className="title-command" aria-label={workspace.zoomedPaneId ? '恢复窗格布局' : '放大当前窗格'}
            onClick={() => {
              dismissPanel();
              setWorkspace(zoomWindowsWorkspacePane(workspace, workspace.zoomedPaneId ? null : workspace.activePaneId));
            }}>{workspace.zoomedPaneId ? '返回布局' : '放大'}</button>
        </div>
        <WindowsConnectionStateIndicator registry={registry} workspace={workspace} />
        <button className="title-command" aria-label="窗口与会话" aria-expanded={compact ? panel === 'targets' : undefined}
          onClick={() => panel === 'targets' ? dismissPanel() : showTargets()}>窗口与会话</button>
      </header>
      <div className="windows-body">
        {(winShellLayout.showSidebar || panel === 'targets') && <WindowsSidebar
          searchRef={searchRef}
          workspace={workspace}
          onSwitchTab={(paneId, tabId) => {
            setWorkspace(activateWindowsWorkspaceTab(workspace, paneId, tabId));
            dismissPanel();
          }}
          store={profileStore}
          controlSnapshot={controlSnapshot}
          activeProfileId={profileSnapshot.activeProfileId}
          newSessionName={newSessionName}
          filter={sessionFilter}
          onFieldFocusChange={setFieldFocused}
          onActiveProfileChange={id => {
            profileStore.setActiveProfile(id);
            setProfileDraft(null);
            setPendingSessionReplacement(null);
                        if ((panel === 'connection')) setPanel(null);
          }}
          onNewSessionNameChange={setNewSessionName}
          onFilterChange={setSessionFilter}
          onRefresh={refreshSessions}
          onCreateSession={createSession}
          onOpenSession={openSessionInActivePane}
          onCloseSession={closeSession}
          controlTargetKey={target ? `${target.bridgeHost}:${target.bridgePort}:${target.authToken ?? ''}` : 'none'}
        />}
        <WindowsWorkspaceStage
          workspace={workspace}
          inputEnabled={!panel && !contextMenu && !fieldFocused}
          registry={registry}
          onChange={setWorkspace}
          onEmptyPaneSelect={handleEmptyPaneSelect}
          onTabContextMenu={(paneId, tabId, anchor) => setContextMenu({ paneId, tabId, left: anchor.left, top: anchor.top })}
        />
      {contextMenu ? (
        <div ref={contextMenuRef} className="windows-pane-context-menu" data-testid="windows-pane-context-menu" role="menu" style={{ left: contextMenu.left, top: contextMenu.top }}>
          <button type="button" role="menuitem" onClick={handleChangeContextSession}>
            切换会话
          </button>
          {workspace.panes
            .filter((pane) => pane.id !== contextMenu.paneId)
            .map((pane) => (
              <button key={pane.id} type="button" role="menuitem" onClick={() => handleMoveContextTab(pane.id)}>
                移动到 P{workspace.panes.findIndex((candidate) => candidate.id === pane.id) + 1}
              </button>
            ))}
        </div>
      ) : null}
        {winShellLayout.showStatusBar && <WindowsStatusBar
          profile={activeProfile}
          registry={registry}
          workspace={workspace}
        />}
      </div>
      {winShellLayout.showDock && <div className="workspace-dock">
        <button className="title-command" aria-expanded={panel === 'files'}
          onClick={() => {
            setPendingSessionReplacement(null);
            setPanel(panel === 'files' ? null : 'files');
          }}>文件</button>
        <button
          className="title-command"
          data-testid="windows-dock-hub-btn"
          onClick={() => {
            const hubApi = (window as Window & { ztermWindows?: { fileHub?: { togglePopover?: () => void } } }).ztermWindows?.fileHub;
            hubApi?.togglePopover?.();
          }}
        >中转站</button>
        <div className="dock-center">
          {!compact && (
            <WindowsTerminalShortcuts
              session={activeTab ? registry.get(activeTab.id) : null}
              disabled={Boolean(panel || contextMenu || fieldFocused)}
            />
          )}
          <QuickPaneSwitch workspace={workspace} onSwitch={paneId => {
            dismissPanel();
            setWorkspace(activateWindowsWorkspacePane(workspace, paneId));
          }} />
        </div>
        <button className="primary" title="连接设置" aria-label="连接设置" aria-expanded={panel === 'connection'}
          onClick={() => {
            setProfileDraft(profileDraft ?? activeProfile);
            setPanel('connection');
          }}>连接设置</button>
      </div>}
      <WindowsFileBrowserPanel open={panel === 'files'} onClose={dismissPanel} />
      {panel === 'connection' && profileDraft ? (
        <aside className="connection-panel" aria-label="连接设置" role="complementary">
          <div className="panel-title">连接配置</div>
          <label>名称<input value={profileDraft.name} onChange={(event) => setProfileDraft({ ...profileDraft, name: event.target.value })} /></label>
          <label>主机<input value={profileDraft.bridgeHost} onChange={(event) => setProfileDraft({ ...profileDraft, bridgeHost: event.target.value })} /></label>
          <label>端口<input type="number" value={profileDraft.bridgePort} onChange={(event) => setProfileDraft({ ...profileDraft, bridgePort: Number(event.target.value) })} /></label>
          <label>会话<input value={profileDraft.sessionName} onChange={(event) => setProfileDraft({ ...profileDraft, sessionName: event.target.value })} /></label>
          <label>Token<input type="password" value={profileDraft.authToken || ''} onChange={(event) => setProfileDraft({ ...profileDraft, authToken: event.target.value || undefined })} /></label>
          {draftError ? <div className="control-error">{draftError}</div> : null}
          <div className="panel-actions">
            <button className="secondary" type="button" onClick={() => splitEmpty('right')}>空分屏</button>
            <button className="secondary" disabled={!canConnect} onClick={() => openTarget(true)}>分屏连接</button>
            <button className="secondary" type="button" onClick={() => { setProfileDraft(null); dismissPanel(); }}>取消</button>
            <button className="secondary" disabled={Boolean(draftError)} onClick={() => {
if ((draftError)) return undefined;
profileStore.saveProfile(profileDraft);
setProfileDraft(null);
dismissPanel();
return undefined;
}}>保存</button>
            <button className="primary" disabled={!canConnect} onClick={() => openTarget(false)}>连接</button>
          </div>
        </aside>
      ) : null}
    </main>
  );
}
