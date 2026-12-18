import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TerminalTabWizardAction as TabAction, TerminalTabWizardStep as TabStep, stepWorkspaceNewTab } from '@zterm/shared/workspace/terminal-tab-wizard';
import {
  DEFAULT_BRIDGE_PORT,
  MacTerminalView,
  PaneTabs,
  decideRow,
  isDesktopDisplayTarget,
  supportsRemoteWindowHost,
  type BridgeSettings,
  type Host,
  type PanePlatform,
  type PaneProfile,
  type PaneTabDescriptor,
  type RemoteWindowStreamTargetManifest,
  type WorkspacePane,
} from '@zterm/shared';
import {
  resolveLocalTmuxSessionName,
  resolveTabRuntimeKey,
  buildMacRemoteStreamScope,
  resolveTabTarget,
  type MacPaneSplitDirection,
  type MacWorkbenchTab,
} from './workbench';
import {
  MacRemoteWindowStage,
  releaseMacRemoteStreamScope,
  resolveTargetActiveGroupStatus,
  type MacPanelTargetMenuState,
  type MacRemoteTiledSlotProp,
} from './remote-window/MacRemoteWindowStage';
import { MacPanelScreenshot, type PanelScreenshotStream } from './MacPanelScreenshot';
import { useMacRuntimeState, type MacRuntimeRegistry } from './runtime/MacRuntimeRegistry';
import {
  PANE_DOCK_CONFIG,
  resolvePaneDropPreviewStyle,
  resolvePaneDropZone,
  type PaneDropZone,
} from './workspace/pane-dock-operator';

// @table:decisions module=MacTerminalPane object=MacWorkbench
export const MAC_PANE_TAB_BAR_VISIBILITY_RULES: readonly {
  readonly splitVisible: boolean | null;
  readonly isSoloRemoteStream: boolean | null;
  readonly showInnerTabBar: boolean;
}[] = Object.freeze([
  { splitVisible: true, isSoloRemoteStream: null, showInnerTabBar: false },
  { splitVisible: false, isSoloRemoteStream: true, showInnerTabBar: false },
  { splitVisible: false, isSoloRemoteStream: false, showInnerTabBar: true },
]);

export function resolveMacPaneInnerTabBarVisible(
  splitVisible: boolean,
  isSoloRemoteStream: boolean,
): boolean {
  return decideRow(
    MAC_PANE_TAB_BAR_VISIBILITY_RULES,
    (row) =>
      (row.splitVisible === null || row.splitVisible === splitVisible)
      && (row.isSoloRemoteStream === null || row.isSoloRemoteStream === isSoloRemoteStream),
  ).showInnerTabBar;
}

export const MAC_TAB_RENAME_KEY_ACTION_TABLE: Readonly<
  Record<string, (actions: { commit: () => void; cancel: () => void }) => void>
> = Object.freeze({
  Enter: ({ commit }) => commit(),
  Escape: ({ cancel }) => cancel(),
});

export const MAC_PANE_DRAG_HIT_TRANSITION_TABLE = Object.freeze([
  {
    id: 'dragOver',
    when: <THit,>(hit: THit | null, _prevHit: THit | null) => hit !== null,
    run: <THit extends { targetPaneId: string; zone: unknown }>(
      hit: THit | null,
      _prevHit: THit | null,
      cb: { over?: (id: string, zone: THit['zone']) => void; leave?: (id: string) => void },
    ) => { if (hit) cb.over?.(hit.targetPaneId, hit.zone); },
  },
  {
    id: 'dragLeave',
    when: <THit,>(hit: THit | null, prevHit: THit | null) => hit === null && prevHit !== null,
    run: <THit extends { targetPaneId: string; zone: unknown }>(
      _hit: THit | null,
      prevHit: THit | null,
      cb: { over?: (id: string, zone: THit['zone']) => void; leave?: (id: string) => void },
    ) => { if (prevHit) cb.leave?.(prevHit.targetPaneId); },
  },
] as const);

export function MacTerminalPane({
  pane,
  paneIndex,
  isActivePane,
  hosts,
  platform,
  profile,
  runtimeRegistry,
  bridgeSettings,
  onSelectTab,
  onCloseTab,
  onActivatePane,
  onContextMenuTab,
  onRenameTab,
  onEmptyPaneClick,
  onSelectPaneContent,
  onSplitPane,
  onTogglePaneZoom,
  onTogglePaneFullscreen,
  zoomed = false,
  paneFullscreen = false,
  onOpenFiles,
  pausedTabIds,
  onResumePausedTab,
  onBindPaneHost,
  onAutoTitleTab,
  onRemoteStreamTargetChange,
  onRemoteTiledSlotsChange,
  onToggleSplitDirection,
  onOpenDedicatedStreamTab,
  onOpenStandaloneAppPanels,
  onDetachPanelStandaloneApp,
  onAssignPanelAppTarget,
  renamingTab,
  onRenamingTabTitleChange,
  onCommitRenameTab,
  onCancelRenameTab,
  splitVisible,
  dropZone,
  isBeingDragged,
  onDragStartTab,
  onDragEndTab,
  onPaneDragOver,
  onPaneDragLeave,
  onPaneDrop,
}: {
  pane: WorkspacePane<MacWorkbenchTab>;
  paneIndex: number;
  isActivePane: boolean;
  hosts: Host[];
  platform: PanePlatform;
  profile: PaneProfile;
  runtimeRegistry: MacRuntimeRegistry;
  bridgeSettings: BridgeSettings;
  onSelectTab: (paneId: string, tabId: string) => void;
  onCloseTab: (paneId: string, tabId: string) => void;
  onActivatePane: (paneId: string) => void;
  onContextMenuTab: (paneId: string, tabId: string, anchor: { left: number; top: number }) => void;
  onRenameTab: (paneId: string, tabId: string) => void;
  onEmptyPaneClick: (paneId: string) => void;
  onSelectPaneContent: (paneId: string, kind: 'tui' | 'remote-stream' | 'web' | 'local-shell') => void;
  onSplitPane: (paneId: string, direction: MacPaneSplitDirection) => void;
  onTogglePaneZoom?: (paneId: string) => void;
  onTogglePaneFullscreen?: (paneId: string) => void;
  zoomed?: boolean;
  paneFullscreen?: boolean;
  onOpenFiles?: () => void;
  pausedTabIds?: ReadonlySet<string>;
  onResumePausedTab?: (tabId: string) => void;
  onBindPaneHost?: (paneId: string, host: Host, mode: 'tui' | 'remote-stream' | 'web') => boolean | void;
  onAutoTitleTab?: (paneId: string, tabId: string, title: string) => void;
  onRemoteStreamTargetChange?: (
    paneId: string,
    tabId: string,
    info: { targetId: string; isolation?: 'merged' | 'standalone'; selectedTargetIds?: string[] },
  ) => void;
  onRemoteTiledSlotsChange?: (paneId: string, tabId: string, slots: MacRemoteTiledSlotProp[]) => void;
  onToggleSplitDirection?: (paneId: string) => void;
  onOpenDedicatedStreamTab?: (
    paneId: string,
    tabId: string,
    mode: 'desktop' | 'fullscreen-app',
    appTarget?: { targetId: string; title: string },
  ) => void;
  onOpenStandaloneAppPanels?: (
    paneId: string,
    tabId: string,
    apps: ReadonlyArray<{ targetId: string; title: string }>,
  ) => void;
  onDetachPanelStandaloneApp?: (
    paneId: string,
    tabId: string,
    target: RemoteWindowStreamTargetManifest,
  ) => void;
  onAssignPanelAppTarget?: (paneId: string, tabId: string, slot: MacRemoteTiledSlotProp) => void;
  renamingTab?: { paneId: string; tabId: string; title: string } | null;
  onRenamingTabTitleChange?: (title: string) => void;
  onCommitRenameTab?: () => void;
  onCancelRenameTab?: () => void;
  splitVisible?: boolean;
  dropZone?: PaneDropZone | null;
  isBeingDragged?: boolean;
  onDragStartTab?: (paneId: string, tabId: string) => void;
  onDragEndTab?: () => void;
  onPaneDragOver?: (paneId: string, zone: PaneDropZone) => void;
  onPaneDragLeave?: (paneId: string) => void;
  onPaneDrop?: (sourcePaneId: string, sourceTabId: string, targetPaneId: string, zone: PaneDropZone) => void;
}) {
  const activeTab = pane.tabs.find((t) => t.id === pane.activeTabId) ?? pane.tabs[0] ?? null;
  const activeTarget = resolveTabTarget(activeTab, hosts);
  const localTmuxSessionName = resolveLocalTmuxSessionName(activeTab);
  const runtimeKey = resolveTabRuntimeKey(activeTab, hosts);
  const runtimeState = useMacRuntimeState(runtimeRegistry, runtimeKey);
  const [tabStep, setTabStep] = useState<ReturnType<typeof stepWorkspaceNewTab>>(TabStep.Type);
  const [choosingWeb, setChoosingWeb] = useState(false);
  const [switchingHost, setSwitchingHost] = useState(false);
  const [bindError, setBindError] = useState('');
  const pendingBindKind = choosingWeb ? 'web' : tabStep === TabStep.Host ? 'tui' : tabStep === TabStep.StreamHost ? 'remote-stream' : null;
  const returnToTabTypes = () => {
    setChoosingWeb(false);
    setBindError('');
    setTabStep((current) => stepWorkspaceNewTab(current, TabAction.Back));
  };
  useEffect(() => {
    setSwitchingHost(false);
    setTargetMenuOpen(false);
    setPanelTargetMenuState(null);
  }, [activeTab?.id]);
  const [panelTargetMenuState, setPanelTargetMenuState] = useState<MacPanelTargetMenuState | null>(null);
  const [targetMenuOpen, setTargetMenuOpen] = useState(false);
  const [mergeAppInMenu, setMergeAppInMenu] = useState(true);
  const targetMenuRef = useRef<HTMLDivElement | null>(null);
  const targetSwitcherBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!switchingHost) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setSwitchingHost(false);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [switchingHost]);

  useEffect(() => {
    if (!targetMenuOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (targetMenuRef.current?.contains(target) || targetSwitcherBtnRef.current?.contains(target))) {
        return;
      }
      setTargetMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setTargetMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [targetMenuOpen]);

  const handleRequestSwitchHost = useCallback(() => {
    setBindError('');
    setTargetMenuOpen(false);
    setSwitchingHost((prev) => !prev);
  }, []);

  const tabDescriptors: PaneTabDescriptor[] = pane.tabs.map((tab) => ({
    id: tab.id,
    title: tab.title,
    isActive: tab.id === pane.activeTabId,
    badge: tab.kind === 'connection'
      ? '·'
      : tab.kind === 'local-tmux'
        ? 'tmux'
        : tab.kind === 'remote-stream'
          ? '串流'
          : tab.kind === 'web'
            ? 'web'
            : undefined,
  }));
  const [webUrlDraft, setWebUrlDraft] = useState(activeTab?.webUrl || 'https://www.google.com');
  const [webUrlActive, setWebUrlActive] = useState(activeTab?.webUrl || 'https://www.google.com');
  const webviewRef = useRef<HTMLElement & {
    goBack?: () => void;
    goForward?: () => void;
    reload?: () => void;
  } | null>(null);
  const isElectronWebviewSupported = typeof window !== 'undefined' && Boolean((window as unknown as { ztermMac?: unknown }).ztermMac);
  const paneSurfaceRef = useRef<HTMLDivElement | null>(null);
  const [screenshotStream, setScreenshotStream] = useState<{ tabId: string; stream: PanelScreenshotStream } | null>(null);
  useEffect(() => {
    if (activeTab?.kind === 'web' && activeTab.webUrl) {
      setWebUrlDraft(activeTab.webUrl);
      setWebUrlActive(activeTab.webUrl);
    }
  }, [activeTab?.id, activeTab?.kind, activeTab?.webUrl]);

  useEffect(() => {
    const view = webviewRef.current;
    if (!view || !isElectronWebviewSupported || activeTab?.kind !== 'web') {
      return;
    }
    const handleNavigate = (event: Event) => {
      const nextUrl = (event as Event & { url?: string }).url;
      if (nextUrl) {
        setWebUrlDraft(nextUrl);
      }
    };
    view.addEventListener('did-navigate', handleNavigate);
    view.addEventListener('did-navigate-in-page', handleNavigate);
    return () => {
      view.removeEventListener('did-navigate', handleNavigate);
      view.removeEventListener('did-navigate-in-page', handleNavigate);
    };
  }, [activeTab?.id, activeTab?.kind, isElectronWebviewSupported]);
  const terminalLabel = activeTab?.kind === 'local-tmux'
    ? `Local tmux · ${localTmuxSessionName}`
    : activeTarget
      ? activeTarget.name || activeTarget.sessionName
      : '';
  const hasTerminal = Boolean(activeTarget || localTmuxSessionName);
  const terminalSizeLabel = `${runtimeState.render.cols || 0}x${runtimeState.render.rows || 0}`;
  const connectionError = 'error' in runtimeState.connection ? runtimeState.connection.error : '';

  const [paneDragGhost, setPaneDragGhost] = useState<{ x: number; y: number; title: string } | null>(null);
  const startPointerPaneDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !activeTab) return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const anchorRect = e.currentTarget.getBoundingClientRect();
    const title = activeTab.remoteStreamSlot?.title || activeTab.title || 'Panel';
    let dragging = false;
    let currentHit: { targetPaneId: string; zone: PaneDropZone } | null = null;
    const prevBodyCursor = document.body.style.cursor;
    const prevBodySelect = document.body.style.userSelect;

    const findHit = (clientX: number, clientY: number): { targetPaneId: string; zone: PaneDropZone } | null => {
      const nodes = document.querySelectorAll<HTMLElement>('[data-pane-id][data-pane-active]');
      let best: { el: HTMLElement; rect: DOMRect; paneId: string } | null = null;
      for (const el of Array.from(nodes)) {
        const pid = el.getAttribute('data-pane-id');
        if (!pid) continue;
        // Skip leaf wrapper duplicates; prefer the MacTerminalPane root (which has no data-testid="pane-stage-frame")
        if (el.getAttribute('data-testid') === 'pane-stage-frame') continue;
        if (pid === pane.id && pane.tabs.length <= 1) continue;
        const r = el.getBoundingClientRect();
        if (clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom) {
          if (!best || (r.width * r.height) < (best.rect.width * best.rect.height)) {
            best = { el, rect: r, paneId: pid };
          }
        }
      }
      if (!best) return null;
      return {
        targetPaneId: best.paneId,
        zone: resolvePaneDropZone(best.rect, clientX, clientY),
      };
    };

    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      if (!dragging && Math.hypot(dx, dy) < 5) return;
      if (!dragging) {
        dragging = true;
        document.body.style.cursor = 'grabbing';
        document.body.style.userSelect = 'none';
        onDragStartTab?.(pane.id, activeTab.id);
      }
      setPaneDragGhost({ x: ev.clientX, y: ev.clientY, title });
      const hit = findHit(ev.clientX, ev.clientY);
      const prevHit = currentHit;
      currentHit = hit;
      const dragRule = MAC_PANE_DRAG_HIT_TRANSITION_TABLE.find((r) => r.when(hit, prevHit));
      dragRule?.run(hit, prevHit, { over: onPaneDragOver, leave: onPaneDragLeave });
    };

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onCancel, true);
      window.removeEventListener('keydown', onKeyDown, true);
      document.body.style.cursor = prevBodyCursor;
      document.body.style.userSelect = prevBodySelect;
      setPaneDragGhost(null);
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        cleanup();
        onDragEndTab?.();
      }
    };

    const onUp = () => {
      cleanup();
      if (!dragging) {
        onActivatePane(pane.id);
        return;
      }
      if (currentHit) {
        onPaneDrop?.(pane.id, activeTab.id, currentHit.targetPaneId, currentHit.zone);
      } else {
        onDragEndTab?.();
      }
    };

    const onCancel = () => {
      cleanup();
      onDragEndTab?.();
    };

    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onCancel, true);
    window.addEventListener('keydown', onKeyDown, true);
  };

  const isSoloRemoteStream = activeTab?.kind === 'remote-stream' && pane.tabs.length === 1;
  const showInnerTabBar = resolveMacPaneInnerTabBarVisible(Boolean(splitVisible), isSoloRemoteStream);
  const canDragActiveTab = Boolean(activeTab);

  return (
    <div
      data-pane-id={pane.id}
      data-pane-active={isActivePane ? 'true' : 'false'}
      data-pane-dragging={isBeingDragged ? 'true' : 'false'}
      style={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        opacity: isBeingDragged ? 0.42 : 1,
        outline: isBeingDragged ? '1.5px dashed rgba(56, 189, 248, 0.7)' : undefined,
        outlineOffset: isBeingDragged ? '-2px' : undefined,
        transition: 'opacity 120ms ease',
      }}
      onDragOver={(e) => {
        if (!onPaneDragOver) return;
        if (!e.dataTransfer.types.includes('application/x-zterm-pane-tab')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        const zone = resolvePaneDropZone(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY);
        onPaneDragOver(pane.id, zone);
      }}
      onDragLeave={(e) => {
        if (!onPaneDragLeave) return;
        if (e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget)) return;
        onPaneDragLeave(pane.id);
      }}
      onDrop={(e) => {
        const raw = e.dataTransfer.getData('application/x-zterm-pane-tab');
        if (!raw || !onPaneDrop) return;
        e.preventDefault();
        const zone = resolvePaneDropZone(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY);
        try {
          const payload = JSON.parse(raw) as { sourcePaneId?: string; sourceTabId?: string };
          if (payload.sourcePaneId && payload.sourceTabId) {
            onPaneDrop(payload.sourcePaneId, payload.sourceTabId, pane.id, zone);
          }
        } catch {
          // ignore malformed drag payload
        }
      }}
      onContextMenu={undefined}
    >
      {activeTab || splitVisible || zoomed || paneFullscreen ? (
        <div
          data-testid={`mac-pane-rex-header-${pane.id}`}
          className="mac-pane-heading"
          style={{ position: 'relative' }}
          onContextMenu={(event) => {
            if (!activeTab) return;
            event.preventDefault();
            event.stopPropagation();
            onContextMenuTab(pane.id, activeTab.id, { left: event.clientX, top: event.clientY });
          }}
        >
          <div
            data-testid={`mac-pane-move-handle-${pane.id}`}
            title="按住拖拽可移动此面板并预览合并布局"
            onPointerDown={activeTab ? startPointerPaneDrag : undefined}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              minWidth: 0,
              flex: 1,
              height: '100%',
              cursor: activeTab ? (isBeingDragged ? 'grabbing' : 'grab') : 'default',
              fontSize: 11,
              fontWeight: 600,
              touchAction: 'none',
            }}
          >
            <span style={{ opacity: 0.85, fontSize: 12, letterSpacing: '-1px' }}>⋮⋮</span>
            {activeTab?.kind === 'remote-stream' ? (
              <button
                ref={targetSwitcherBtnRef}
                type="button"
                data-testid={`mac-pane-target-switcher-${pane.id}`}
                aria-expanded={targetMenuOpen}
                title="切换此面板的远端显示器或窗口"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  setTargetMenuOpen((prev) => {
                    const next = !prev;
                    if (next) panelTargetMenuState?.refreshTargets();
                    return next;
                  });
                }}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  minWidth: 0,
                  maxWidth: '100%',
                  background: targetMenuOpen ? 'rgba(99, 102, 241, 0.18)' : 'transparent',
                  border: '1px solid transparent',
                  borderRadius: 5,
                  color: 'inherit',
                  padding: '2px 6px',
                  fontSize: 11,
                  fontWeight: 600,
                  cursor: 'pointer',
                }}
              >
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {activeTab?.remoteStreamSlot?.title || activeTab?.title || `分屏 ${paneIndex}`}
                </span>
                <span aria-hidden="true" style={{ opacity: 0.75, fontSize: 10 }}>▾</span>
              </button>
            ) : (
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {activeTab?.remoteStreamSlot?.title || activeTab?.title || `分屏 ${paneIndex}`}
              </span>
            )}
          </div>
          {targetMenuOpen && activeTab?.kind === 'remote-stream' ? (
            <div
              ref={targetMenuRef}
              data-testid={`mac-pane-target-menu-${pane.id}`}
              role="menu"
              aria-label="切换面板串流目标"
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => event.stopPropagation()}
              style={{
                position: 'absolute',
                top: 'calc(100% + 4px)',
                left: 8,
                zIndex: 45,
                minWidth: 250,
                maxWidth: 340,
                maxHeight: 360,
                overflowY: 'auto',
                borderRadius: 10,
                border: '1px solid var(--shell-border, rgba(148, 163, 184, 0.32))',
                background: 'var(--shell-panelSurface, #161b26)',
                color: 'var(--shell-panelText, #e2e8f0)',
                boxShadow: '0 14px 36px rgba(0, 0, 0, 0.45)',
                padding: 8,
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '2px 4px' }}>
                <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--shell-panelMuted, #94a3b8)' }}>
                  面板 {paneIndex} · 切换显示器 / 窗口
                </span>
                <button
                  type="button"
                  className="mac-secondary-button"
                  data-testid={`mac-pane-target-refresh-${pane.id}`}
                  onClick={() => panelTargetMenuState?.refreshTargets()}
                  style={{ minHeight: 22, padding: '0 6px', fontSize: 10 }}
                >
                  刷新
                </button>
              </div>
              {panelTargetMenuState && panelTargetMenuState.activeGroups.length > 0 ? (
                <div
                  data-testid={`mac-pane-active-groups-${pane.id}`}
                  style={{ display: 'flex', flexDirection: 'column', gap: 4, paddingBottom: 4, borderBottom: '1px solid rgba(148, 163, 184, 0.16)' }}
                >
                  <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--shell-panelMuted, #94a3b8)', padding: '2px 4px' }}>
                    正在串流的编码组 ({panelTargetMenuState.activeGroups.length})
                  </div>
                  {panelTargetMenuState.activeGroups.map((group) => {
                    const isAppGroup = group.kind === 'app-group';
                    return (
                      <div
                        key={group.groupId}
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4,
                          padding: '5px 6px',
                          borderRadius: 6,
                          border: '1px solid rgba(148, 163, 184, 0.22)',
                          background: 'var(--shell-panelBg, #0f172a)',
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 10 }}>
                          <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {group.title}
                          </span>
                          <span style={{ color: 'var(--shell-panelMuted, #94a3b8)', flexShrink: 0 }}>
                            {group.subscriberCount} 端
                          </span>
                        </div>
                        {isAppGroup && group.members.length > 0 ? (
                          <div style={{ fontSize: 10, color: 'var(--shell-panelMuted, #94a3b8)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {group.members.map((m) => m.title).join(' · ')}
                          </div>
                        ) : null}
                        <div style={{ display: 'flex', gap: 4 }}>
                          <button
                            type="button"
                            className="mac-primary-button"
                            style={{ flex: 1, fontSize: 10, minHeight: 22, padding: '2px 6px' }}
                            onClick={() => {
                              panelTargetMenuState.joinGroup(group);
                              setTargetMenuOpen(false);
                            }}
                          >
                            {isAppGroup ? '加入组合' : '加入此流'}
                          </button>
                          {isAppGroup ? (
                            <button
                              type="button"
                              className="mac-secondary-button"
                              style={{ fontSize: 10, minHeight: 22, padding: '2px 6px' }}
                              onClick={() => {
                                panelTargetMenuState.editGroup(group);
                                setTargetMenuOpen(false);
                              }}
                            >
                              修改组合
                            </button>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : null}
              {panelTargetMenuState && panelTargetMenuState.displays.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--shell-panelMuted, #94a3b8)', padding: '2px 4px' }}>
                    对端显示器 ({panelTargetMenuState.displays.length})
                  </div>
                  {panelTargetMenuState.displays.map((disp) => {
                    const isCurrent = panelTargetMenuState.activeTarget?.streamTargetId === disp.streamTargetId;
                    return (
                      <button
                        key={disp.streamTargetId}
                        type="button"
                        role="menuitem"
                        data-testid={`mac-pane-target-option-${disp.streamTargetId}`}
                        className="mac-secondary-button"
                        onClick={() => {
                          panelTargetMenuState.selectDisplay(disp);
                          setTargetMenuOpen(false);
                        }}
                        style={{
                          width: '100%',
                          justifyContent: 'space-between',
                          textAlign: 'left',
                          fontSize: 11,
                          minHeight: 26,
                          padding: '3px 8px',
                          borderColor: isCurrent ? 'var(--shell-accent, #6366f1)' : undefined,
                        }}
                      >
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {disp.videoTarget.title || disp.videoTarget.windowId}
                        </span>
                        {isCurrent ? <span>✓</span> : null}
                      </button>
                    );
                  })}
                </div>
              ) : null}
              {panelTargetMenuState && panelTargetMenuState.appTargets.length > 0 ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '2px 4px', gap: 6 }}>
                    <span style={{ fontSize: 10, fontWeight: 600, color: 'var(--shell-panelMuted, #94a3b8)' }}>
                      对端窗口 ({panelTargetMenuState.appTargets.length})
                    </span>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 10, color: 'var(--shell-panelText, #e2e8f0)', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        data-testid={`mac-pane-target-merge-${pane.id}`}
                        checked={mergeAppInMenu}
                        onChange={(e) => setMergeAppInMenu(e.currentTarget.checked)}
                      />
                      <span>合并一起串流</span>
                    </label>
                  </div>
                  {panelTargetMenuState.appTargets.map((win) => {
                    const isCurrent = panelTargetMenuState.activeTarget?.streamTargetId === win.streamTargetId;
                    const winLabel = win.videoTarget.ownerName || win.videoTarget.title || win.videoTarget.windowId;
                    const winSubTitle = win.videoTarget.title && win.videoTarget.title !== winLabel ? win.videoTarget.title : '';
                    const activeStatus = resolveTargetActiveGroupStatus(win.streamTargetId, panelTargetMenuState.activeGroups);
                    return (
                      <div
                        key={win.streamTargetId}
                        style={{ display: 'flex', alignItems: 'center', gap: 4 }}
                      >
                        <button
                          type="button"
                          role="menuitem"
                          data-testid={`mac-pane-target-option-${win.streamTargetId}`}
                          className="mac-secondary-button"
                          onClick={() => {
                            panelTargetMenuState.selectAppTarget(win, mergeAppInMenu);
                            setTargetMenuOpen(false);
                          }}
                          style={{
                            flex: 1,
                            minWidth: 0,
                            justifyContent: 'space-between',
                            textAlign: 'left',
                            fontSize: 11,
                            minHeight: 26,
                            padding: '3px 8px',
                            borderColor: isCurrent ? 'var(--shell-accent, #6366f1)' : undefined,
                          }}
                        >
                          <span style={{ minWidth: 0, flex: 1 }}>
                            <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {winLabel}
                            </span>
                            {winSubTitle ? (
                              <span style={{ display: 'block', fontSize: 9, color: 'var(--shell-panelMuted, #94a3b8)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {winSubTitle}
                              </span>
                            ) : null}
                          </span>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                            {activeStatus.label ? (
                              <span style={{ fontSize: 9, padding: '1px 4px', borderRadius: 4, background: 'rgba(16, 185, 129, 0.18)', color: '#6ee7b7' }}>
                                {activeStatus.label}
                              </span>
                            ) : null}
                            {isCurrent ? <span>✓</span> : null}
                          </span>
                        </button>
                        <button
                          type="button"
                          className="mac-secondary-button"
                          title="单独起一路独立串流"
                          onClick={() => {
                            panelTargetMenuState.startStandaloneApp(win);
                            setTargetMenuOpen(false);
                          }}
                          style={{ fontSize: 10, minHeight: 26, padding: '0 6px', flexShrink: 0 }}
                        >
                          独立流
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : null}
              {!panelTargetMenuState || (panelTargetMenuState.displays.length === 0 && panelTargetMenuState.appTargets.length === 0) ? (
                <div style={{ fontSize: 11, color: 'var(--shell-panelMuted, #94a3b8)', padding: '4px 6px' }}>
                  正在等待对端显示器与窗口列表…
                </div>
              ) : null}
              {hosts.some(supportsRemoteWindowHost) && onBindPaneHost ? (
                <button
                  type="button"
                  role="menuitem"
                  className="mac-secondary-button"
                  onClick={() => {
                    setTargetMenuOpen(false);
                    setSwitchingHost(true);
                  }}
                  style={{ width: '100%', fontSize: 11, minHeight: 26, justifyContent: 'center' }}
                >
                  换机器…
                </button>
              ) : null}
            </div>
          ) : null}
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
            {activeTab?.kind === 'remote-stream' && hosts.some(supportsRemoteWindowHost) && onBindPaneHost ? (
              <button
                type="button"
                data-testid={`mac-pane-switch-host-${pane.id}`}
                title={switchingHost ? '退出换机器并回到当前画面 (Esc)' : '回退到主机列表重新选择串流机器'}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  handleRequestSwitchHost();
                }}
              >
                {switchingHost ? '退出切换' : '换机器'}
              </button>
            ) : null}
            {onTogglePaneZoom ? (
              <button
                type="button"
                data-testid={`mac-pane-zoom-${pane.id}`}
                aria-label={zoomed ? '还原面板' : '放大面板'}
                title={zoomed ? '还原分屏 (Esc)' : '在本窗口内单独放大此分屏'}
                aria-pressed={zoomed}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  onTogglePaneZoom(pane.id);
                }}
              >
                {zoomed ? '还原' : '放大'}
              </button>
            ) : null}
            {onTogglePaneFullscreen ? (
              <button
                type="button"
                data-testid={`mac-pane-fullscreen-${pane.id}`}
                aria-label={paneFullscreen ? '退出单屏全屏' : '单格全屏'}
                title={paneFullscreen ? '退出单格全屏并恢复分屏 (Esc)' : '将此分屏单独全屏铺满当前显示器'}
                aria-pressed={paneFullscreen}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation();
                  onTogglePaneFullscreen(pane.id);
                }}
              >
                {paneFullscreen ? '退出全屏' : '单格全屏'}
              </button>
            ) : null}
            <button
              type="button"
              title="向右分屏"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onSplitPane(pane.id, 'right');
              }}
            >
              ◫
            </button>
            <button
              type="button"
              title="向下分屏"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onSplitPane(pane.id, 'down');
              }}
            >
              ⬓
            </button>
            {activeTab ? (
              <button
                type="button"
                data-testid={`mac-pane-close-${pane.id}`}
                title="关闭面板"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onCloseTab(pane.id, activeTab.id);
                }}
              >
                ×
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {showInnerTabBar ? (
        <div
          data-testid={`mac-pane-drag-handle-${pane.id}`}
          onPointerDown={(e) => {
            // Allow pointer-drag from the tab bar background / active tab when dragging out
            if ((e.target as HTMLElement | null)?.closest('button,input')) return;
            startPointerPaneDrag(e);
          }}
          style={{ cursor: canDragActiveTab ? 'grab' : undefined }}
        >
          <PaneTabs
            platform={platform}
            profile={profile}
            paneId={pane.id}
            paneIndex={paneIndex}
            isActivePane={isActivePane}
            tabs={tabDescriptors}
            onSelectTab={(tabId) => onSelectTab(pane.id, tabId)}
            onCloseTab={(tabId) => onCloseTab(pane.id, tabId)}
            onActivatePane={onActivatePane}
            onContextMenuTab={(tabId, anchor) => onContextMenuTab(pane.id, tabId, anchor)}
            onRenameTab={(tabId) => onRenameTab(pane.id, tabId)}
          />
        </div>
      ) : null}
      {renamingTab?.paneId === pane.id ? (
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px', background: 'var(--shell-panelSurface)', borderBottom: '1px solid color-mix(in srgb, var(--shell-panelMuted) 30%, transparent)' }}>
          <input
            type="text"
            autoFocus
            data-testid={`mac-pane-tab-rename-input-${pane.id}`}
            value={renamingTab.title}
            onChange={(e) => onRenamingTabTitleChange?.(e.target.value)}
            onBlur={() => onCommitRenameTab?.()}
            onKeyDown={(e) => {
              if (Object.prototype.hasOwnProperty.call(MAC_TAB_RENAME_KEY_ACTION_TABLE, e.key)) {
                e.preventDefault();
                MAC_TAB_RENAME_KEY_ACTION_TABLE[e.key]!({
                  commit: () => onCommitRenameTab?.(),
                  cancel: () => onCancelRenameTab?.(),
                });
              }
            }}
            style={{ flex: 1, background: 'var(--shell-panelBg)', color: 'var(--shell-panelText)', border: '1px solid var(--shell-panelMuted)', borderRadius: 4, padding: '2px 6px', fontSize: 12 }}
          />
        </div>
      ) : null}
      {paneDragGhost ? (
        <div
          data-testid="mac-pane-drag-ghost"
          style={{
            position: 'fixed',
            left: paneDragGhost.x + 12,
            top: paneDragGhost.y + 12,
            zIndex: 9999,
            pointerEvents: 'none',
            padding: '5px 10px',
            borderRadius: 8,
            background: 'rgba(15, 23, 42, 0.94)',
            border: '1px solid rgba(59, 130, 246, 0.75)',
            color: '#e0f2fe',
            fontSize: 12,
            fontWeight: 600,
            boxShadow: '0 8px 24px rgba(0, 0, 0, 0.5)',
          }}
        >
          ✥ 移动 · {paneDragGhost.title}
        </div>
      ) : null}
      {dropZone ? (
        <div
          data-testid="mac-pane-drop-preview"
          data-drop-zone={dropZone}
          style={{
            position: 'absolute',
            ...resolvePaneDropPreviewStyle(dropZone),
            background: PANE_DOCK_CONFIG.previewBackground,
            border: PANE_DOCK_CONFIG.previewBorder,
            borderRadius: 6,
            pointerEvents: 'none',
            zIndex: 50,
            transition: PANE_DOCK_CONFIG.previewTransition,
            boxSizing: 'border-box',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <span
            style={{
              fontSize: 12,
              fontWeight: 700,
              color: '#eff6ff',
              background: 'rgba(30, 64, 175, 0.9)',
              padding: '4px 10px',
              borderRadius: 999,
            }}
          >
            {dropZone === 'up'
              ? '放在上方分屏'
              : dropZone === 'down'
                ? '放在下方分屏'
                : dropZone === 'left'
                  ? '放在左侧分屏'
                  : dropZone === 'right'
                    ? '放在右侧分屏'
                    : '合并到此面板'}
          </span>
        </div>
      ) : null}
      <div
        ref={paneSurfaceRef}
        className="mac-terminal-surface"
        style={{ position: 'relative' }}
      >
        <MacPanelScreenshot
          key={activeTab?.id}
          paneId={pane.id}
          surface={paneSurfaceRef}
          stream={activeTab?.kind === 'remote-stream' && screenshotStream?.tabId === activeTab.id ? screenshotStream.stream : null}
        />
        {activeTab && pausedTabIds?.has(activeTab.id) ? (
          <div
            data-testid={`mac-paused-tab-${activeTab.id}`}
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 12,
              flex: 1,
              width: '100%',
              height: '100%',
              padding: 24,
              background: 'var(--shell-panelBg)',
              color: 'var(--shell-panelText)',
            }}
          >
            <div style={{ fontSize: 15, fontWeight: 600 }}>⏸ 已暂停自动恢复 · {activeTab.title}</div>
            <div style={{ fontSize: 12, color: 'var(--shell-panelMuted)' }}>
              {activeTab.kind === 'remote-stream' ? '桌面串流未自动建立，点击下方按钮立即连接。' : 'TUI 会话未自动建立，点击下方按钮立即恢复。'}
            </div>
            <button
              type="button"
              className="mac-primary-button"
              data-testid={`mac-resume-paused-tab-${activeTab.id}`}
              onClick={() => onResumePausedTab?.(activeTab.id)}
            >
              ▶ 立即恢复连接
            </button>
          </div>
        ) : activeTab?.kind === 'remote-stream' ? (
          <>
            <MacRemoteWindowStage
              key={runtimeKey ? buildMacRemoteStreamScope(runtimeKey, activeTab.id) : activeTab.id}
              open
              embedded
              active={isActivePane && !switchingHost}
              persistKey={runtimeKey ? buildMacRemoteStreamScope(runtimeKey, activeTab.id) : undefined}
              sourcePersistKey={runtimeKey && activeTab.remoteStreamSourceKey
                ? buildMacRemoteStreamScope(runtimeKey, activeTab.remoteStreamSourceKey)
                : undefined}
              slotCrop={activeTab.remoteStreamSlot}
              dedicatedStreamMode={activeTab.remoteStreamMode}
              dedicatedTargetId={activeTab.remoteStreamTargetId}
              preferredSelectedTargetIds={activeTab.remoteStreamSelectedTargetIds}
              thumbHostKey={activeTab.persistedHostId || resolveTabTarget(activeTab, hosts)?.bridgeHost}
              hostEndpoint={activeTarget}
              preferBrowserTarget={activeTab.preferredTargetKind === 'browser'}
              transport={runtimeKey ? runtimeRegistry.getRuntime(runtimeKey) : null}
              onReconnectTransport={runtimeKey ? () => { runtimeRegistry.reconnectRuntime(runtimeKey); } : undefined}
              bridgeSettings={bridgeSettings}
              onRemoteStreamTargetChange={(info) => onRemoteStreamTargetChange?.(pane.id, activeTab.id, info)}
              onTiledSlotsChange={(slots) => onRemoteTiledSlotsChange?.(pane.id, activeTab.id, slots)}
              onToggleSplitDirection={() => onToggleSplitDirection?.(pane.id)}
              onOpenDedicatedStreamTab={(mode, appTarget) => onOpenDedicatedStreamTab?.(pane.id, activeTab.id, mode, appTarget)}
              onOpenStandaloneAppPanels={(apps) => onOpenStandaloneAppPanels?.(pane.id, activeTab.id, apps)}
              onDetachPanelStandaloneApp={(target) => onDetachPanelStandaloneApp?.(pane.id, activeTab.id, target)}
              onAssignPanelAppTarget={(slot) => onAssignPanelAppTarget?.(pane.id, activeTab.id, slot)}
              onStreamSnapshot={(stream) => setScreenshotStream({ tabId: activeTab.id, stream })}
              onPanelTargetMenuStateChange={setPanelTargetMenuState}
              onActiveTargetChange={(target) => {
                if (!target || !onAutoTitleTab) return;
                const hostLabel = activeTab.draftTarget?.name?.trim() || activeTab.draftTarget?.bridgeHost?.trim() || 'Remote';
                const targetLabel = isDesktopDisplayTarget(target)
                  ? (target.videoTarget.title?.trim() || '显示器')
                  : target.videoTarget.kind === 'iterm2-pane'
                  ? (target.videoTarget.title?.trim() || 'Pane')
                  : target.videoTarget.kind === 'app-window'
                    ? (target.videoTarget.ownerName?.trim() || target.videoTarget.title?.trim() || 'Window')
                    : (target.videoTarget.title?.trim() || '桌面');
                const nextTitle = `${hostLabel} · ${targetLabel}`;
                if (nextTitle !== activeTab.title) {
                  onAutoTitleTab(pane.id, activeTab.id, nextTitle);
                }
              }}
              onOpenFiles={onOpenFiles}
              onSwitchHost={hosts.some(supportsRemoteWindowHost) && onBindPaneHost ? handleRequestSwitchHost : undefined}
              onSplitPane={(dir) => onSplitPane(pane.id, dir)}
              onClose={() => onCloseTab(pane.id, activeTab.id)}
            />
            {switchingHost ? (
              <div
                className="mac-terminal-empty"
                data-testid={`mac-pane-switch-host-picker-${pane.id}`}
                style={{
                  position: 'absolute',
                  inset: 0,
                  zIndex: 15,
                  background: 'var(--shell-panelBg)',
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'safe center',
                  gap: 14,
                  width: '100%',
                  height: '100%',
                  padding: 24,
                  overflowY: 'auto',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', maxWidth: 420 }}>
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid={`mac-pane-switch-host-cancel-${pane.id}`}
                    onClick={() => setSwitchingHost(false)}
                    style={{ minHeight: 26, padding: '0 8px', fontSize: 11 }}
                  >
                    ← 返回当前画面 (Esc)
                  </button>
                  <div style={{ fontSize: 14, fontWeight: 600 }}>重新选择机器 · 远程桌面串流</div>
                </div>
                <div style={{ width: '100%', maxWidth: 420, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {hosts.filter(supportsRemoteWindowHost).map((host) => (
                    <button
                      key={host.id}
                      type="button"
                      className="mac-secondary-button"
                      data-testid={`mac-pane-switch-bind-stream-${host.id}`}
                      onClick={() => {
                        try {
                          const prevScope = activeTab?.kind === 'remote-stream' && runtimeKey
                            ? buildMacRemoteStreamScope(runtimeKey, activeTab.id)
                            : null;
                          const prevHostId = activeTab?.persistedHostId ?? resolveTabTarget(activeTab, hosts)?.bridgeHost;
                          if (onBindPaneHost?.(pane.id, host, 'remote-stream') === false) return;
                          if (prevScope && prevHostId !== host.id && prevHostId !== host.bridgeHost) {
                            releaseMacRemoteStreamScope(prevScope);
                          }
                          setSwitchingHost(false);
                        } catch (error) {
                          setBindError(error instanceof Error ? error.message : String(error));
                        }
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        width: '100%',
                        padding: '10px 12px',
                        minHeight: 44,
                        textAlign: 'left',
                      }}
                    >
                      <span style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {host.name || host.bridgeHost}
                      </span>
                      <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)', maxWidth: '55%', overflowWrap: 'anywhere' }}>
                        {host.bridgeHost}:{host.bridgePort}
                      </span>
                    </button>
                  ))}
                </div>
                {bindError && <p role="status">{bindError}</p>}
              </div>
            ) : null}
          </>
        ) : activeTab?.kind === 'web' ? (
          <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, background: 'var(--shell-panelBg)' }}>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const normalized = /^https?:\/\//i.test(webUrlDraft.trim())
                  ? webUrlDraft.trim()
                  : `https://${webUrlDraft.trim()}`;
                setWebUrlDraft(normalized);
                setWebUrlActive(normalized);
              }}
              className="mac-web-controls"
            >
              {isElectronWebviewSupported ? (
                <>
                  <button type="button" className="mac-secondary-button" style={{ fontSize: 12, padding: '2px 7px' }} title="后退" onClick={() => webviewRef.current?.goBack?.()}>←</button>
                  <button type="button" className="mac-secondary-button" style={{ fontSize: 12, padding: '2px 7px' }} title="前进" onClick={() => webviewRef.current?.goForward?.()}>→</button>
                  <button type="button" className="mac-secondary-button" style={{ fontSize: 12, padding: '2px 7px' }} title="刷新" onClick={() => webviewRef.current?.reload?.()}>↻</button>
                </>
              ) : null}
              <input
                type="text"
                value={webUrlDraft}
                onChange={(e) => setWebUrlDraft(e.target.value)}
                style={{
                  flex: 1,
                  minWidth: 0,
                  background: 'var(--shell-panelBg)',
                  color: 'var(--shell-panelText)',
                  border: '1px solid var(--shell-panelMuted)',
                  borderRadius: 6,
                  padding: '4px 8px',
                  fontSize: 12,
                }}
              />
              <button type="submit" className="mac-secondary-button" style={{ fontSize: 12 }}>
                前往
              </button>
            </form>
            {isElectronWebviewSupported ? (
              <webview
                ref={webviewRef}
                src={webUrlActive}
                style={{ flex: 1, width: '100%', height: '100%', border: 'none', background: '#ffffff' }}
              />
            ) : (
              <iframe
                title={activeTab.title}
                src={webUrlActive}
                style={{ flex: 1, width: '100%', border: 'none', background: '#ffffff' }}
                sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
              />
            )}
          </div>
        ) : hasTerminal ? (
          <>
            <div className="mac-terminal-meta">
              <span className={`mac-runtime-pill ${runtimeState.connection.status}`}>{runtimeState.connection.status}</span>
              <span>{terminalLabel}</span>
              <span className="mac-terminal-size">{terminalSizeLabel}</span>
              {connectionError ? <span className="mac-terminal-error">{connectionError}</span> : null}
              <button
                className="mac-terminal-control"
                type="button"
                data-testid={`mac-terminal-reconnect-${pane.id}`}
                disabled={!runtimeKey}
                onClick={() => runtimeRegistry.reconnectRuntime(runtimeKey)}
              >
                Reconnect
              </button>
              <button
                className="mac-terminal-control"
                type="button"
                data-testid={`mac-terminal-disconnect-${pane.id}`}
                disabled={!runtimeKey}
                onClick={() => runtimeRegistry.disconnectRuntime(runtimeKey)}
              >
                Disconnect
              </button>
            </div>
            <div className="mac-terminal-canvas">
              <MacTerminalView
                projection={runtimeState.render}
                active={isActivePane}
                allowDomFocus
                onInput={(data: string) => runtimeRegistry.sendInput(runtimeKey, data)}
                onResize={(cols: number, rows: number) => runtimeRegistry.resizeTerminal(runtimeKey, cols, rows)}
                onViewportChange={(viewState) => runtimeRegistry.updateViewport(runtimeKey, viewState as any)}
              />
            </div>
          </>
        ) : (
          <div
            className="mac-terminal-empty"
            data-testid={`mac-empty-pane-chooser-${pane.id}`}
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'safe center',
              gap: 14,
              flex: 1,
              width: '100%',
              height: '100%',
              padding: 24,
              overflowY: 'auto',
            }}
          >
            {pendingBindKind === null ? (
              <>
                <div style={{ fontSize: 14, fontWeight: 600 }}>选择新建内容类型</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10, justifyContent: 'center' }}>
                  <button
                    className="mac-secondary-button"
                    type="button"
                    data-testid={`mac-empty-pane-select-${pane.id}`}
                    onClick={() => {
                      if (hosts.length > 0 && onBindPaneHost) {
                        setTabStep((current) => stepWorkspaceNewTab(current, TabAction.Terminal));
                      } else {
                        onEmptyPaneClick(pane.id);
                      }
                    }}
                  >
                    终端 TUI
                  </button>
                  <button
                    className="mac-secondary-button"
                    type="button"
                    data-testid={`mac-empty-pane-stream-${pane.id}`}
                    onClick={() => {
                      if (hosts.length > 0 && onBindPaneHost) {
                        setTabStep((current) => stepWorkspaceNewTab(current, TabAction.Stream));
                      } else {
                        onSelectPaneContent(pane.id, 'remote-stream');
                      }
                    }}
                  >
                    远程桌面串流
                  </button>
                  <button
                    className="mac-secondary-button"
                    type="button"
                    data-testid={`mac-empty-pane-web-${pane.id}`}
                    onClick={() => {
                      if (hosts.length > 0 && onBindPaneHost) {
                        setChoosingWeb(true);
                      } else {
                        onSelectPaneContent(pane.id, 'web');
                      }
                    }}
                  >
                    浏览器 Web
                  </button>
                  <button
                    className="mac-secondary-button"
                    type="button"
                    data-testid={`mac-empty-pane-local-${pane.id}`}
                    onClick={() => onSelectPaneContent(pane.id, 'local-shell')}
                  >
                    本地终端
                  </button>
                </div>
              </>
            ) : (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', maxWidth: 420 }}>
                  <button
                    type="button"
                    className="mac-secondary-button"
                    data-testid={`mac-empty-pane-back-${pane.id}`}
                    onClick={returnToTabTypes}
                    style={{ minHeight: 26, padding: '0 8px', fontSize: 11 }}
                  >
                    ← 返回
                  </button>
                  <div style={{ fontSize: 14, fontWeight: 600 }}>
                    选择机器 · {pendingBindKind === 'tui' ? '终端 TUI' : pendingBindKind === 'web' ? '浏览器 Web' : '远程桌面串流'}
                  </div>
                </div>
                <div
                  data-testid={`mac-empty-pane-hosts-${pane.id}`}
                  style={{
                    width: '100%',
                    maxWidth: 420,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                  }}
                >
                  {pendingBindKind === 'web' ? (
                    <button
                      type="button"
                      className="mac-secondary-button"
                      data-testid={`mac-pane-bind-web-local-${pane.id}`}
                      onClick={() => {
                        returnToTabTypes();
                        onSelectPaneContent(pane.id, 'web');
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        width: '100%',
                        padding: '10px 12px',
                        minHeight: 44,
                        textAlign: 'left',
                      }}
                    >
                      <span style={{ fontSize: 13, fontWeight: 600 }}>本机 (Local Browser)</span>
                      <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)' }}>本地内置浏览器</span>
                    </button>
                  ) : null}
                  {(pendingBindKind === 'tui' ? hosts : hosts.filter(supportsRemoteWindowHost)).map((host) => (
                    <button
                      key={host.id}
                      type="button"
                      className="mac-secondary-button"
                      data-testid={`mac-pane-bind-${pendingBindKind === 'tui' ? 'tui' : pendingBindKind === 'web' ? 'web' : 'stream'}-${host.id}`}
                      onClick={() => {
                        try {
                          if (onBindPaneHost?.(pane.id, host, pendingBindKind) === false) return;
                          if (pendingBindKind === 'web') returnToTabTypes();
                          else setTabStep((current) => {
                            const next = stepWorkspaceNewTab(current, TabAction.HostCommitted);
                            return next === TabStep.Opened ? TabStep.Type : next;
                          });
                        } catch (error) {
                          setBindError(error instanceof Error ? error.message : String(error));
                        }
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        width: '100%',
                        padding: '10px 12px',
                        minHeight: 44,
                        textAlign: 'left',
                      }}
                    >
                      <span style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {host.name || host.bridgeHost}
                      </span>
                      <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)', maxWidth: '55%', overflowWrap: 'anywhere' }}>
                        {host.bridgeHost}:{host.bridgePort}
                      </span>
                    </button>
                  ))}
                </div>
                {bindError && <p role="status">{bindError}</p>}
                {pendingBindKind === 'tui' ? (
                  <button
                    className="mac-secondary-button"
                    type="button"
                    data-testid={`mac-empty-pane-new-tui-${pane.id}`}
                    onClick={() => {
                      returnToTabTypes();
                      onEmptyPaneClick(pane.id);
                    }}
                    style={{ fontSize: 12 }}
                  >
                    + 新建 / 配置 TUI 连接
                  </button>
                ) : null}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
