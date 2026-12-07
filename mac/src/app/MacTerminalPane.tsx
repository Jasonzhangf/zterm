import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TerminalTabWizardAction as TabAction, TerminalTabWizardStep as TabStep, stepWorkspaceNewTab } from '@zterm/shared/workspace/terminal-tab-wizard';
import {
  DEFAULT_BRIDGE_PORT,
  MacTerminalView,
  PaneTabs,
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
  resolveTabTarget,
  type MacPaneSplitDirection,
  type MacWorkbenchTab,
} from './workbench';
import { MacRemoteWindowStage, type MacRemoteTiledSlotProp } from './remote-window/MacRemoteWindowStage';
import { useMacRuntimeState, type MacRuntimeRegistry } from './runtime/MacRuntimeRegistry';
import {
  PANE_DOCK_CONFIG,
  resolvePaneDropPreviewStyle,
  resolvePaneDropZone,
  type PaneDropZone,
} from './workspace/pane-dock-operator';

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
  onOpenFiles,
  pausedTabIds,
  onResumePausedTab,
  onBindPaneHost,
  onAutoTitleTab,
  onRemoteTiledSlotsChange,
  onToggleSplitDirection,
  onOpenDedicatedStreamTab,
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
  onOpenFiles?: () => void;
  pausedTabIds?: ReadonlySet<string>;
  onResumePausedTab?: (tabId: string) => void;
  onBindPaneHost?: (paneId: string, host: Host, mode: 'tui' | 'remote-stream' | 'web') => boolean | void;
  onAutoTitleTab?: (paneId: string, tabId: string, title: string) => void;
  onRemoteTiledSlotsChange?: (paneId: string, tabId: string, slots: MacRemoteTiledSlotProp[]) => void;
  onToggleSplitDirection?: (paneId: string) => void;
  onOpenDedicatedStreamTab?: (
    paneId: string,
    tabId: string,
    mode: 'desktop' | 'fullscreen-app',
    appTarget?: { targetId: string; title: string },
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
  const [bindError, setBindError] = useState('');
  const pendingBindKind = choosingWeb ? 'web' : tabStep === TabStep.Host ? 'tui' : tabStep === TabStep.StreamHost ? 'remote-stream' : null;
  const returnToTabTypes = () => {
    setChoosingWeb(false);
    setBindError('');
    setTabStep((current) => stepWorkspaceNewTab(current, TabAction.Back));
  };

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
  const [shotMenuOpen, setShotMenuOpen] = useState(false);
  const [selectingRegion, setSelectingRegion] = useState(false);
  const [pickingApp, setPickingApp] = useState(false);
  const [dragBox, setDragBox] = useState<{ startX: number; startY: number; endX: number; endY: number } | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<{
    mode: 'full' | 'region' | 'app';
    label: string;
    rect: { left: number; top: number; width: number; height: number };
  } | null>(null);
  const [shotToast, setShotToast] = useState<string | null>(null);
  const [pendingShotSave, setPendingShotSave] = useState<{ pngBase64: string; width?: number; height?: number; syncedRemote?: boolean } | null>(null);
  const [streamSnapshot, setStreamSnapshot] = useState<{
    targets: RemoteWindowStreamTargetManifest[];
    activeTarget: RemoteWindowStreamTargetManifest | null;
    getVideoElement: () => HTMLVideoElement | null;
    refreshTargets?: () => Promise<RemoteWindowStreamTargetManifest[]>;
    syncImageToRemoteClipboard?: (pngBase64: string) => boolean;
  } | null>(null);

  const isRemoteDesktopTarget = useCallback((target: RemoteWindowStreamTargetManifest | null | undefined): boolean => {
    if (!target) return false;
    return target.videoTarget.windowId.startsWith('display:')
      || target.videoTarget.appBundleId === 'com.zterm.desktop'
      || target.streamTargetId.startsWith('display:');
  }, []);

  const mapRemoteTargetToPanelRect = useCallback((
    target: RemoteWindowStreamTargetManifest,
    surfaceEl: HTMLElement,
  ): { left: number; top: number; width: number; height: number } | null => {
    const surfaceRect = surfaceEl.getBoundingClientRect();
    const videoEl = streamSnapshot?.getVideoElement() ?? null;
    const activeTarget = streamSnapshot?.activeTarget ?? null;
    if (!videoEl || surfaceRect.width < 2 || surfaceRect.height < 2) {
      return { left: 0, top: 0, width: surfaceRect.width, height: surfaceRect.height };
    }
    const videoBox = videoEl.getBoundingClientRect();
    const isDesktopStream = isRemoteDesktopTarget(activeTarget);
    const disp = activeTarget?.capture.displayBoundsTopLeftPx
      || (isDesktopStream ? activeTarget?.videoTarget.windowBoundsTopLeftPx : undefined)
      || target.capture.displayBoundsTopLeftPx;
    const vw = videoEl.videoWidth || disp?.width || videoBox.width;
    const vh = videoEl.videoHeight || disp?.height || videoBox.height;
    let renderedW = videoBox.width;
    let renderedH = videoBox.height;
    let offsetX = videoBox.left - surfaceRect.left;
    let offsetY = videoBox.top - surfaceRect.top;
    if (vw > 0 && vh > 0 && videoBox.width > 0 && videoBox.height > 0) {
      const scale = Math.min(videoBox.width / vw, videoBox.height / vh);
      renderedW = vw * scale;
      renderedH = vh * scale;
      // objectPosition: 'center center' in MacRemoteWindowStage
      offsetX += (videoBox.width - renderedW) / 2;
      offsetY += (videoBox.height - renderedH) / 2;
    }
    const win = target.videoTarget.windowBoundsTopLeftPx;
    if (isDesktopStream && !isRemoteDesktopTarget(target) && disp && win && disp.width > 0 && disp.height > 0) {
      const relX = (win.x - disp.x) / disp.width;
      const relY = (win.y - disp.y) / disp.height;
      const relW = win.width / disp.width;
      const relH = win.height / disp.height;
      const left = Math.max(0, Math.min(surfaceRect.width - 8, offsetX + relX * renderedW));
      const top = Math.max(0, Math.min(surfaceRect.height - 8, offsetY + relY * renderedH));
      const width = Math.max(16, Math.min(surfaceRect.width - left, relW * renderedW));
      const height = Math.max(16, Math.min(surfaceRect.height - top, relH * renderedH));
      return { left, top, width, height };
    }
    return {
      left: Math.max(0, offsetX),
      top: Math.max(0, offsetY),
      width: Math.max(16, Math.min(surfaceRect.width, renderedW)),
      height: Math.max(16, Math.min(surfaceRect.height, renderedH)),
    };
  }, [isRemoteDesktopTarget, streamSnapshot]);

  const getPanelScreenshotApi = () => (window as unknown as {
    ztermMac?: {
      panelScreenshot?: {
        captureRect: (r: { x: number; y: number; width: number; height: number }) => Promise<{
          ok: boolean;
          pngBase64?: string;
          width?: number;
          height?: number;
          error?: string;
        }>;
        saveToDownloads: (pngBase64: string, fileName?: string) => Promise<{
          ok: boolean;
          filePath?: string;
          error?: string;
        }>;
      };
    };
  }).ztermMac?.panelScreenshot;

  const runPanelScreenshot = useCallback(async (rect: { x: number; y: number; width: number; height: number }) => {
    const api = getPanelScreenshotApi();
    if (!api) {
      setShotToast('当前环境不支持截屏');
      window.setTimeout(() => setShotToast(null), 2500);
      return;
    }
    setShotMenuOpen(false);
    setSelectingRegion(false);
    setPickingApp(false);
    setDragBox(null);
    setPendingConfirm(null);
    setPendingShotSave(null);
    await new Promise<void>((resolve) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())));
    const res = await api.captureRect(rect);
    if (res.ok && res.pngBase64) {
      const syncedRemote = streamSnapshot?.syncImageToRemoteClipboard?.(res.pngBase64) ?? false;
      setPendingShotSave({ pngBase64: res.pngBase64, width: res.width, height: res.height, syncedRemote });
      setShotToast(null);
    } else {
      setShotToast(`截屏失败: ${res.error || 'unknown'}`);
      window.setTimeout(() => setShotToast(null), 3000);
    }
  }, [streamSnapshot]);

  const handleSaveShotLocally = useCallback(async () => {
    if (!pendingShotSave) return;
    const api = getPanelScreenshotApi();
    if (!api?.saveToDownloads) return;
    const res = await api.saveToDownloads(pendingShotSave.pngBase64);
    setPendingShotSave(null);
    if (res.ok) {
      setShotToast(`已保存到 ${res.filePath || 'Downloads/ZTerm'}`);
    } else {
      setShotToast(`保存失败: ${res.error || 'unknown'}`);
    }
    window.setTimeout(() => setShotToast(null), 3500);
  }, [pendingShotSave]);

  useEffect(() => {
    if (!selectingRegion && !pickingApp && !pendingConfirm) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setSelectingRegion(false);
        setPickingApp(false);
        setDragBox(null);
        setPendingConfirm(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectingRegion, pickingApp, pendingConfirm]);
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
      if (hit) {
        onPaneDragOver?.(hit.targetPaneId, hit.zone);
      } else if (prevHit) {
        onPaneDragLeave?.(prevHit.targetPaneId);
      }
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
        onContextMenuTab(pane.id, activeTab.id, { left: anchorRect.left, top: anchorRect.bottom + 4 });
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

  const hideSoloStreamTabs = activeTab?.kind === 'remote-stream' && pane.tabs.length === 1;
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
      onContextMenu={(e) => {
        if (e.defaultPrevented) {
          return;
        }
        e.preventDefault();
        onActivatePane(pane.id);
        onContextMenuTab(pane.id, activeTab?.id ?? pane.activeTabId ?? '', { left: e.clientX, top: e.clientY });
      }}
    >
      {activeTab ? (
        <div
          data-testid={`mac-pane-rex-header-${pane.id}`}
          style={{
            height: 26,
            flexShrink: 0,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            padding: '0 8px',
            background: isActivePane ? 'rgba(30, 41, 59, 0.96)' : 'rgba(15, 23, 42, 0.94)',
            borderBottom: isActivePane
              ? '1px solid rgba(56, 189, 248, 0.45)'
              : '1px solid rgba(148, 163, 184, 0.16)',
            userSelect: 'none',
          }}
        >
          <div
            data-testid={`mac-pane-move-handle-${pane.id}`}
            title="按住拖拽可移动此面板并预览合并布局；点击打开面板设置"
            onPointerDown={startPointerPaneDrag}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              minWidth: 0,
              flex: 1,
              height: '100%',
              cursor: isBeingDragged ? 'grabbing' : 'grab',
              color: isActivePane ? '#e2e8f0' : '#94a3b8',
              fontSize: 11,
              fontWeight: 600,
              touchAction: 'none',
            }}
          >
            <span style={{ opacity: 0.85, fontSize: 12, letterSpacing: '-1px' }}>⋮⋮</span>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {activeTab.remoteStreamSlot?.title || activeTab.title || 'Panel'}
            </span>
          </div>
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 2, flexShrink: 0 }}>
            <button
              type="button"
              title="向右分屏"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onSplitPane(pane.id, 'right');
              }}
              style={{
                background: 'transparent',
                border: 'none',
                color: '#94a3b8',
                cursor: 'pointer',
                padding: '2px 5px',
                borderRadius: 4,
                fontSize: 12,
                lineHeight: 1,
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
              style={{
                background: 'transparent',
                border: 'none',
                color: '#94a3b8',
                cursor: 'pointer',
                padding: '2px 5px',
                borderRadius: 4,
                fontSize: 12,
                lineHeight: 1,
              }}
            >
              ⬓
            </button>
            <button
              type="button"
              title="关闭面板"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                onCloseTab(pane.id, activeTab.id);
              }}
              style={{
                background: 'transparent',
                border: 'none',
                color: '#94a3b8',
                cursor: 'pointer',
                padding: '2px 5px',
                borderRadius: 4,
                fontSize: 13,
                lineHeight: 1,
              }}
            >
              ×
            </button>
          </div>
        </div>
      ) : null}
      {!hideSoloStreamTabs ? (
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
          {renamingTab?.paneId === pane.id ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, padding: '4px 8px', background: '#0f172a', borderBottom: '1px solid rgba(59,130,246,0.35)' }}>
              <input
                type="text"
                autoFocus
                data-testid={`mac-pane-tab-rename-input-${pane.id}`}
                value={renamingTab.title}
                onChange={(e) => onRenamingTabTitleChange?.(e.target.value)}
                onBlur={() => onCommitRenameTab?.()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    onCommitRenameTab?.();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    onCancelRenameTab?.();
                  }
                }}
                style={{ flex: 1, background: '#1e293b', color: '#f8fafc', border: '1px solid rgba(59,130,246,0.7)', borderRadius: 4, padding: '2px 6px', fontSize: 12 }}
              />
            </div>
          ) : null}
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
        <div
          style={{
            position: 'absolute',
            top: 8,
            right: 10,
            zIndex: 45,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'flex-end',
            gap: 4,
          }}
        >
          <button
            type="button"
            className="mac-secondary-button"
            data-testid={`mac-pane-shot-trigger-${pane.id}`}
            onClick={(e) => {
              e.stopPropagation();
              setShotMenuOpen((prev) => !prev);
            }}
            style={{
              padding: '3px 8px',
              fontSize: 11,
              background: 'rgba(15, 23, 42, 0.82)',
              backdropFilter: 'blur(6px)',
              border: '1px solid rgba(148, 163, 184, 0.28)',
            }}
            title="截取当前 Panel"
          >
            📷 截屏
          </button>
          {shotMenuOpen ? (
            <div
              data-testid={`mac-pane-shot-menu-${pane.id}`}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                padding: 6,
                borderRadius: 8,
                background: 'rgba(15, 23, 42, 0.96)',
                border: '1px solid rgba(148, 163, 184, 0.3)',
                boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
                minWidth: 136,
              }}
            >
              <button
                type="button"
                className="mac-secondary-button"
                data-testid={`mac-pane-shot-full-${pane.id}`}
                style={{ fontSize: 12, padding: '5px 8px', textAlign: 'left' }}
                onClick={(e) => {
                  e.stopPropagation();
                  const el = paneSurfaceRef.current;
                  if (!el) return;
                  const r = el.getBoundingClientRect();
                  setShotMenuOpen(false);
                  setPendingConfirm({
                    mode: 'full',
                    label: '当前 Panel 全部',
                    rect: { left: 0, top: 0, width: r.width, height: r.height },
                  });
                }}
              >
                全部 (当前 Panel)
              </button>
              <button
                type="button"
                className="mac-secondary-button"
                data-testid={`mac-pane-shot-region-${pane.id}`}
                style={{ fontSize: 12, padding: '5px 8px', textAlign: 'left' }}
                onClick={(e) => {
                  e.stopPropagation();
                  setShotMenuOpen(false);
                  setDragBox(null);
                  setPendingConfirm(null);
                  setPickingApp(false);
                  setSelectingRegion(true);
                }}
              >
                框选矩形区域
              </button>
              {activeTab?.kind === 'remote-stream' && (streamSnapshot?.targets?.length ?? 0) > 0 ? (
                <button
                  type="button"
                  className="mac-secondary-button"
                  data-testid={`mac-pane-shot-app-${pane.id}`}
                  style={{ fontSize: 12, padding: '5px 8px', textAlign: 'left' }}
                  onClick={(e) => {
                    e.stopPropagation();
                    setShotMenuOpen(false);
                    setSelectingRegion(false);
                    setPendingConfirm(null);
                    setPickingApp(true);
                    void streamSnapshot?.refreshTargets?.();
                  }}
                >
                  APP 截屏 (点击选择 APP)
                </button>
              ) : null}
            </div>
          ) : null}
          {pendingShotSave ? (
            <div
              data-testid={`mac-pane-shot-save-prompt-${pane.id}`}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                padding: 8,
                borderRadius: 8,
                background: 'rgba(15, 23, 42, 0.96)',
                border: '1px solid rgba(56, 189, 248, 0.45)',
                boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
                minWidth: 180,
              }}
            >
              <span style={{ fontSize: 11, color: '#e0f2fe' }}>
                {pendingShotSave.syncedRemote ? '已同步到本机与远端剪贴板' : '已复制到剪贴板'} ({pendingShotSave.width ?? ''}×{pendingShotSave.height ?? ''})，是否保存到本地？
              </span>
              <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                <button
                  type="button"
                  className="mac-secondary-button"
                  data-testid={`mac-pane-shot-dismiss-${pane.id}`}
                  style={{ fontSize: 11, padding: '3px 8px' }}
                  onClick={(e) => {
                    e.stopPropagation();
                    setPendingShotSave(null);
                  }}
                >
                  仅剪贴板
                </button>
                <button
                  type="button"
                  className="mac-primary-button"
                  data-testid={`mac-pane-shot-save-${pane.id}`}
                  style={{ fontSize: 11, padding: '3px 8px' }}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleSaveShotLocally();
                  }}
                >
                  存盘 (Downloads/ZTerm)
                </button>
              </div>
            </div>
          ) : null}
          {shotToast ? (
            <div
              data-testid={`mac-pane-shot-toast-${pane.id}`}
              style={{
                padding: '4px 8px',
                borderRadius: 6,
                background: 'rgba(15, 23, 42, 0.92)',
                border: '1px solid rgba(56, 189, 248, 0.45)',
                color: '#e0f2fe',
                fontSize: 11,
                whiteSpace: 'nowrap',
              }}
            >
              {shotToast}
            </div>
          ) : null}
        </div>
        {selectingRegion ? (
          <div
            data-testid={`mac-pane-shot-overlay-${pane.id}`}
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 60,
              cursor: 'crosshair',
              background: 'rgba(2, 6, 23, 0.28)',
              userSelect: 'none',
            }}
            onMouseDown={(e) => {
              const el = paneSurfaceRef.current;
              if (!el) return;
              const r = el.getBoundingClientRect();
              const x = Math.max(0, Math.min(r.width, e.clientX - r.left));
              const y = Math.max(0, Math.min(r.height, e.clientY - r.top));
              setDragBox({ startX: x, startY: y, endX: x, endY: y });
            }}
            onMouseMove={(e) => {
              if (!dragBox) return;
              const el = paneSurfaceRef.current;
              if (!el) return;
              const r = el.getBoundingClientRect();
              const x = Math.max(0, Math.min(r.width, e.clientX - r.left));
              const y = Math.max(0, Math.min(r.height, e.clientY - r.top));
              setDragBox((prev) => (prev ? { ...prev, endX: x, endY: y } : null));
            }}
            onMouseUp={() => {
              const el = paneSurfaceRef.current;
              if (!el || !dragBox) {
                setSelectingRegion(false);
                setDragBox(null);
                return;
              }
              const r = el.getBoundingClientRect();
              const left = Math.min(dragBox.startX, dragBox.endX);
              const top = Math.min(dragBox.startY, dragBox.endY);
              const width = Math.abs(dragBox.endX - dragBox.startX);
              const height = Math.abs(dragBox.endY - dragBox.startY);
              if (width < 8 || height < 8) {
                setDragBox(null);
                return;
              }
              setSelectingRegion(false);
              setDragBox(null);
              setPendingConfirm({
                mode: 'region',
                label: `框选区域 ${Math.round(width)}×${Math.round(height)}`,
                rect: { left, top, width, height },
              });
            }}
          >
            <div
              style={{
                position: 'absolute',
                top: 10,
                left: 12,
                padding: '4px 10px',
                borderRadius: 6,
                background: 'rgba(15, 23, 42, 0.9)',
                color: '#f8fafc',
                fontSize: 12,
                pointerEvents: 'none',
              }}
            >
              拖拽画矩形框选截屏区域，按 Esc 取消
            </div>
            {dragBox ? (
              <div
                data-testid={`mac-pane-shot-rect-${pane.id}`}
                style={{
                  position: 'absolute',
                  left: Math.min(dragBox.startX, dragBox.endX),
                  top: Math.min(dragBox.startY, dragBox.endY),
                  width: Math.abs(dragBox.endX - dragBox.startX),
                  height: Math.abs(dragBox.endY - dragBox.startY),
                  border: '2px solid #38bdf8',
                  background: 'rgba(56, 189, 248, 0.14)',
                  boxSizing: 'border-box',
                  pointerEvents: 'none',
                }}
              />
            ) : null}
          </div>
        ) : null}
        {pickingApp ? (
          <div
            data-testid={`mac-pane-shot-app-overlay-${pane.id}`}
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 60,
              cursor: 'pointer',
              background: 'rgba(2, 6, 23, 0.35)',
              display: 'flex',
              flexDirection: 'column',
              justifyContent: 'space-between',
              padding: 12,
            }}
            onClick={(e) => {
              const el = paneSurfaceRef.current;
              if (!el) return;
              const surfaceRect = el.getBoundingClientRect();
              const clickX = e.clientX - surfaceRect.left;
              const clickY = e.clientY - surfaceRect.top;
              void (async () => {
                const latestTargets = (await streamSnapshot?.refreshTargets?.()) ?? streamSnapshot?.targets ?? [];
                const appTargets = latestTargets.filter((t) => t.videoTarget.kind === 'app-window' && !isRemoteDesktopTarget(t));
                const matched = appTargets.find((t) => {
                  const mapped = mapRemoteTargetToPanelRect(t, el);
                  return mapped
                    && clickX >= mapped.left
                    && clickX <= mapped.left + mapped.width
                    && clickY >= mapped.top
                    && clickY <= mapped.top + mapped.height;
                }) ?? streamSnapshot?.activeTarget ?? appTargets[0] ?? null;
                if (!matched) return;
                const mapped = mapRemoteTargetToPanelRect(matched, el);
                if (!mapped) return;
                setPickingApp(false);
                setPendingConfirm({
                  mode: 'app',
                  label: matched.videoTarget.ownerName || matched.videoTarget.title || 'APP 窗口',
                  rect: mapped,
                });
              })();
            }}
          >
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 6,
                padding: 8,
                borderRadius: 8,
                background: 'rgba(15, 23, 42, 0.94)',
                border: '1px solid rgba(56, 189, 248, 0.35)',
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <span style={{ fontSize: 12, color: '#e0f2fe', alignSelf: 'center', marginRight: 6 }}>
                点击画面中的 APP 或直接选择窗口：
              </span>
              {(streamSnapshot?.targets ?? []).filter((t) => t.videoTarget.kind === 'app-window' && !isRemoteDesktopTarget(t)).slice(0, 12).map((t) => (
                <button
                  key={t.streamTargetId}
                  type="button"
                  className="mac-secondary-button"
                  data-testid={`mac-pane-shot-app-item-${t.streamTargetId}`}
                  style={{ fontSize: 11, padding: '4px 8px' }}
                  onClick={() => {
                    const el = paneSurfaceRef.current;
                    if (!el) return;
                    const mapped = mapRemoteTargetToPanelRect(t, el);
                    if (!mapped) return;
                    setPickingApp(false);
                    setPendingConfirm({
                      mode: 'app',
                      label: `${t.videoTarget.ownerName || 'APP'}${t.videoTarget.title ? ` · ${t.videoTarget.title}` : ''}`,
                      rect: mapped,
                    });
                  }}
                >
                  {t.videoTarget.ownerName || t.videoTarget.title}
                </button>
              ))}
              <button
                type="button"
                className="mac-secondary-button"
                data-testid={`mac-pane-shot-app-cancel-${pane.id}`}
                style={{ fontSize: 11, padding: '4px 8px', marginLeft: 'auto' }}
                onClick={() => setPickingApp(false)}
              >
                取消
              </button>
            </div>
          </div>
        ) : null}
        {pendingConfirm ? (
          <div
            data-testid={`mac-pane-shot-confirm-overlay-${pane.id}`}
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 62,
              background: 'rgba(2, 6, 23, 0.25)',
              pointerEvents: 'auto',
            }}
          >
            <div
              style={{
                position: 'absolute',
                left: pendingConfirm.rect.left,
                top: pendingConfirm.rect.top,
                width: pendingConfirm.rect.width,
                height: pendingConfirm.rect.height,
                border: '2px solid #38bdf8',
                background: 'rgba(56, 189, 248, 0.12)',
                boxSizing: 'border-box',
                pointerEvents: 'none',
              }}
            />
            <div
              style={{
                position: 'absolute',
                left: Math.max(8, pendingConfirm.rect.left),
                top: Math.max(8, pendingConfirm.rect.top + 8),
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                padding: '6px 10px',
                borderRadius: 8,
                background: 'rgba(15, 23, 42, 0.96)',
                border: '1px solid rgba(56, 189, 248, 0.5)',
                boxShadow: '0 8px 24px rgba(0,0,0,0.45)',
              }}
            >
              <span style={{ fontSize: 12, color: '#e0f2fe' }}>
                截取「{pendingConfirm.label}」？
              </span>
              <button
                type="button"
                className="mac-primary-button"
                data-testid={`mac-pane-shot-confirm-${pane.id}`}
                style={{ fontSize: 11, padding: '4px 10px' }}
                onClick={() => {
                  const el = paneSurfaceRef.current;
                  if (!el) return;
                  const r = el.getBoundingClientRect();
                  void runPanelScreenshot({
                    x: r.left + pendingConfirm.rect.left,
                    y: r.top + pendingConfirm.rect.top,
                    width: pendingConfirm.rect.width,
                    height: pendingConfirm.rect.height,
                  });
                }}
              >
                确认截屏
              </button>
              <button
                type="button"
                className="mac-secondary-button"
                data-testid={`mac-pane-shot-cancel-${pane.id}`}
                style={{ fontSize: 11, padding: '4px 10px' }}
                onClick={() => setPendingConfirm(null)}
              >
                取消
              </button>
            </div>
          </div>
        ) : null}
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
              background: '#0b0f17',
              color: '#e2e8f0',
            }}
          >
            <div style={{ fontSize: 15, fontWeight: 600 }}>⏸ 已暂停自动恢复 · {activeTab.title}</div>
            <div style={{ fontSize: 12, color: '#94a3b8' }}>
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
          <MacRemoteWindowStage
            open
            embedded
            persistKey={activeTab.id}
            sourcePersistKey={activeTab.remoteStreamSourceKey}
            slotCrop={activeTab.remoteStreamSlot}
            dedicatedStreamMode={activeTab.remoteStreamMode}
            dedicatedTargetId={activeTab.remoteStreamTargetId}
            thumbHostKey={activeTab.persistedHostId || resolveTabTarget(activeTab, hosts)?.bridgeHost}
            preferBrowserTarget={activeTab.preferredTargetKind === 'browser'}
            transport={runtimeKey ? runtimeRegistry.getRuntime(runtimeKey) : null}
            onReconnectTransport={runtimeKey ? () => { runtimeRegistry.reconnectRuntime(runtimeKey); } : undefined}
            bridgeSettings={bridgeSettings}
            onTiledSlotsChange={(slots) => onRemoteTiledSlotsChange?.(pane.id, activeTab.id, slots)}
            onToggleSplitDirection={() => onToggleSplitDirection?.(pane.id)}
            onOpenDedicatedStreamTab={(mode, appTarget) => onOpenDedicatedStreamTab?.(pane.id, activeTab.id, mode, appTarget)}
            onAssignPanelAppTarget={(slot) => onAssignPanelAppTarget?.(pane.id, activeTab.id, slot)}
            onStreamSnapshot={setStreamSnapshot}
            onActiveTargetChange={(target) => {
              if (!target || !onAutoTitleTab) return;
              const hostLabel = activeTab.draftTarget?.name?.trim() || activeTab.draftTarget?.bridgeHost?.trim() || 'Remote';
              const targetLabel = target.videoTarget.kind === 'iterm2-pane'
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
            onSplitPane={(dir) => onSplitPane(pane.id, dir)}
            onClose={() => onCloseTab(pane.id, activeTab.id)}
          />
        ) : activeTab?.kind === 'web' ? (
          <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, background: '#0f172a' }}>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const normalized = /^https?:\/\//i.test(webUrlDraft.trim())
                  ? webUrlDraft.trim()
                  : `https://${webUrlDraft.trim()}`;
                setWebUrlDraft(normalized);
                setWebUrlActive(normalized);
              }}
              style={{ display: 'flex', gap: 6, padding: '6px 10px', borderBottom: '1px solid rgba(255,255,255,0.1)', background: '#111827', alignItems: 'center' }}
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
                  background: '#1f2937',
                  color: '#f8fafc',
                  border: '1px solid #374151',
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
              justifyContent: 'center',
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
                <div style={{ fontSize: 14, fontWeight: 600, color: '#e2e8f0' }}>选择新建内容类型</div>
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
                  <div style={{ fontSize: 14, fontWeight: 600, color: '#e2e8f0' }}>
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
                      <span style={{ fontSize: 13, fontWeight: 600, color: '#f8fafc' }}>本机 (Local Browser)</span>
                      <span style={{ fontSize: 11, color: '#94a3b8' }}>本地内置浏览器</span>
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
                      <span style={{ fontSize: 13, fontWeight: 600, color: '#f8fafc', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {host.name || host.bridgeHost}
                      </span>
                      <span style={{ fontSize: 11, color: '#94a3b8', flexShrink: 0 }}>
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
