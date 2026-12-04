/**
 * Mac pane workbench — renders shared PaneStage with Mac-specific terminal content.
 *
 * 核心：
 * - 每个 pane 渲染自己的 tab 列表（shared PaneTabs） + terminal surface
 * - 当 workbench.paneTreeRoot 存在时走递归 split tree 渲染（iTerm2 风格嵌套分屏）
 * - 无 paneTreeRoot 时回退 PaneStage flat 渲染
 * - desktop profile 从 shared pane-profile 读取
 *
 * 不变量：
 * - PaneTabs callback 只抛事件，workspace 状态由父组件 MacAppShell 持有
 * - 递归树的 ratio 变更通过 split node id 走 shared resizeSplitTreeNode
 * - pane 业务 payload（tabs）真源仍是 state.workspace.panes，tree 只表达布局结构
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { TerminalTabWizardAction as TabAction, TerminalTabWizardStep as TabStep, stepWorkspaceNewTab } from '@zterm/shared/workspace/terminal-tab-wizard';
import { DEFAULT_BRIDGE_PORT, MacTerminalView, PaneStage, PaneTabs, resolveLayoutProfile, resolvePaneProfile, resizePaneRatio, supportsRemoteWindowHost } from '@zterm/shared';
import type {
  BridgeSettings,
  Host,
  PanePlatform,
  PaneProfile,
  PaneSlotDefinition,
  PaneTabDescriptor,
  RemoteWindowStreamTargetManifest,
  WorkspacePane,
} from '@zterm/shared';
import {
  listSplitTreePaneIds,
  resolveSplitTreePaneNumbers,
  resizeSplitTreeNode as resizeSplitTreeWorkspace,
  type SplitTreeNode,
} from '@zterm/shared';
import {
  activateTab,
  resolveLocalTmuxSessionName,
  resolveTabRuntimeKey,
  resolveTabTarget,
  closeTab,
  closeWorkspacePane,
  createConnectionTab,
  createLocalTmuxTab,
  createRemoteStreamTab,
  createWebTab,
  moveTabToPane,
  renamePaneTab,
  setPaneContentTab,
  splitPaneInDirection,
  beginPendingSessionReplacement,
  setLauncherOpen,
  type MacPaneSplitDirection,
  type MacWorkbenchTab,
  type MacWorkbenchState,
} from './workbench';
import { MacRemoteWindowStage } from './remote-window/MacRemoteWindowStage';
import { useMacRuntimeState, type MacRuntimeRegistry } from './runtime/MacRuntimeRegistry';
import {
  applyPaneDockDrop,
  PANE_DOCK_CONFIG,
  promoteTabToAppTab,
  resolvePaneDropPreviewStyle,
  resolvePaneDropZone,
  type PaneDropZone,
} from './workspace/pane-dock-operator';

interface MacPaneWorkbenchProps {
  workbench: MacWorkbenchState;
  setWorkbench: (next: MacWorkbenchState | ((prev: MacWorkbenchState) => MacWorkbenchState)) => void;
  hosts: Host[];
  preferredHost?: Host | null;
  platform: PanePlatform;
  splitVisible: boolean;
  runtimeRegistry: MacRuntimeRegistry;
  bridgeSettings: BridgeSettings;
  pausedTabIds?: ReadonlySet<string>;
  onResumePausedTab?: (tabId: string) => void;
  onBindPaneHost?: (paneId: string, host: Host, mode: 'tui' | 'remote-stream' | 'web') => boolean | void;
  onAutoTitleTab?: (paneId: string, tabId: string, title: string) => void;
  onOpenFiles?: () => void;
}

function MacTerminalPane({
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
  renamingTab,
  onRenamingTabTitleChange,
  onCommitRenameTab,
  onCancelRenameTab,
  splitVisible,
  dropZone,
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
  renamingTab?: { paneId: string; tabId: string; title: string } | null;
  onRenamingTabTitleChange?: (title: string) => void;
  onCommitRenameTab?: () => void;
  onCancelRenameTab?: () => void;
  splitVisible?: boolean;
  dropZone?: PaneDropZone | null;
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
      // objectPosition: 'left center' in MacRemoteWindowStage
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

  const hideSoloStreamTabs = activeTab?.kind === 'remote-stream' && pane.tabs.length === 1 && !splitVisible;
  const canDragActiveTab = Boolean(activeTab && activeTab.kind !== 'empty');

  return (
    <div
      data-pane-id={pane.id}
      data-pane-active={isActivePane ? 'true' : 'false'}
      style={{ position: 'relative', display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 }}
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
      {!hideSoloStreamTabs ? (
        <div
          draggable={canDragActiveTab}
          data-testid={`mac-pane-drag-handle-${pane.id}`}
          onDragStart={(e) => {
            if (!activeTab || activeTab.kind === 'empty') return;
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData(
              'application/x-zterm-pane-tab',
              JSON.stringify({ sourcePaneId: pane.id, sourceTabId: activeTab.id }),
            );
            onDragStartTab?.(pane.id, activeTab.id);
          }}
          onDragEnd={() => onDragEndTab?.()}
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
          }}
        />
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
            thumbHostKey={activeTab.persistedHostId || resolveTabTarget(activeTab, hosts)?.bridgeHost}
            preferBrowserTarget={activeTab.preferredTargetKind === 'browser'}
            transport={runtimeKey ? runtimeRegistry.getRuntime(runtimeKey) : null}
            bridgeSettings={bridgeSettings}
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

interface MacPaneTreeNodeProps {
  node: SplitTreeNode<MacWorkbenchTab>;
  activePaneId: string;
  compact: boolean;
  panes: WorkspacePane<MacWorkbenchTab>[];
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
  renamingTab?: { paneId: string; tabId: string; title: string } | null;
  onRenamingTabTitleChange?: (title: string) => void;
  onCommitRenameTab?: () => void;
  onCancelRenameTab?: () => void;
  splitVisible: boolean;
  dropPreview: { targetPaneId: string; zone: PaneDropZone } | null;
  onDragStartTab: (paneId: string, tabId: string) => void;
  onDragEndTab: () => void;
  onPaneDragOver: (paneId: string, zone: PaneDropZone) => void;
  onPaneDragLeave: (paneId: string) => void;
  onPaneDrop: (sourcePaneId: string, sourceTabId: string, targetPaneId: string, zone: PaneDropZone) => void;
  onPaneRatioChange: (splitNodeId: string, ratio: number) => void;
  paneIndexLookup: Map<string, number>;
}

function MacPaneTreeNode({
  node,
  activePaneId,
  compact,
  panes,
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
  renamingTab,
  onRenamingTabTitleChange,
  onCommitRenameTab,
  onCancelRenameTab,
  splitVisible,
  dropPreview,
  onDragStartTab,
  onDragEndTab,
  onPaneDragOver,
  onPaneDragLeave,
  onPaneDrop,
  onPaneRatioChange,
  paneIndexLookup,
}: MacPaneTreeNodeProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  if (node.type === 'leaf') {
    const pane = panes.find((candidate) => candidate.id === node.pane.id) ?? {
      id: node.pane.id,
      tabs: node.pane.tabs,
      activeTabId: node.pane.activeTabId,
      size: 1,
    };
    const paneIndex = paneIndexLookup.get(pane.id) ?? 0;
    return (
      <div
        ref={containerRef as any}
        data-testid="pane-stage-frame"
        data-pane-id={pane.id}
        data-pane-active={pane.id === activePaneId ? 'true' : 'false'}
        style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, minWidth: 0 }}
      >
        <MacTerminalPane
          pane={pane as WorkspacePane<MacWorkbenchTab>}
          paneIndex={paneIndex}
          isActivePane={pane.id === activePaneId}
          hosts={hosts}
          platform={platform}
          profile={profile}
          runtimeRegistry={runtimeRegistry}
          bridgeSettings={bridgeSettings}
          onSelectTab={onSelectTab}
          onCloseTab={onCloseTab}
          onActivatePane={onActivatePane}
          onContextMenuTab={onContextMenuTab}
          onRenameTab={onRenameTab}
          onEmptyPaneClick={onEmptyPaneClick}
          onSelectPaneContent={onSelectPaneContent}
          onSplitPane={onSplitPane}
          onOpenFiles={onOpenFiles}
          pausedTabIds={pausedTabIds}
          onResumePausedTab={onResumePausedTab}
          onBindPaneHost={onBindPaneHost}
          onAutoTitleTab={onAutoTitleTab}
          renamingTab={renamingTab}
          onRenamingTabTitleChange={onRenamingTabTitleChange}
          onCommitRenameTab={onCommitRenameTab}
          onCancelRenameTab={onCancelRenameTab}
          splitVisible={splitVisible}
          dropZone={dropPreview?.targetPaneId === pane.id ? dropPreview.zone : null}
          onDragStartTab={onDragStartTab}
          onDragEndTab={onDragEndTab}
          onPaneDragOver={onPaneDragOver}
          onPaneDragLeave={onPaneDragLeave}
          onPaneDrop={onPaneDrop}
        />
      </div>
    );
  }
  const isRow = node.direction === 'row';
  const firstPct = `${(node.ratio * 100).toFixed(3)}%`;
  const secondPct = `${((1 - node.ratio) * 100).toFixed(3)}%`;
  const startDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const container = containerRef.current;
    if (!container) return;
    const apply = (clientX: number, clientY: number) => {
      const rect = container.getBoundingClientRect();
      const size = isRow ? rect.width : rect.height;
      if (size <= 0) return;
      const offset = isRow
        ? (clientX - rect.left) / size
        : (clientY - rect.top) / size;
      const ratio = Math.max(0.1, Math.min(0.9, offset));
      onPaneRatioChange(node.id, ratio);
    };
    apply(event.clientX, event.clientY);
    const move = (moveEvent: PointerEvent) => apply(moveEvent.clientX, moveEvent.clientY);
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  const firstHidden = compact && !listSplitTreePaneIds(node.first).includes(activePaneId);
  const secondHidden = compact && !listSplitTreePaneIds(node.second).includes(activePaneId);
  return (
    <div
      ref={containerRef}
      data-testid={isRow ? 'mac-pane-split-row' : 'mac-pane-split-col'}
      data-split-node-id={node.id}
      style={{
        display: 'flex',
        flexDirection: isRow ? 'row' : 'column',
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        width: '100%',
        height: '100%',
      }}
    >
      <div
        data-testid={`mac-pane-child-${node.first.id}`}
        hidden={firstHidden}
        style={{ flex: compact ? 1 : `0 0 ${firstPct}`, display: firstHidden ? 'none' : 'flex', minHeight: 0, minWidth: 0, overflow: 'hidden' }}
      >
        <MacPaneTreeNode
          node={node.first}
          activePaneId={activePaneId}
          compact={compact}
          panes={panes}
          hosts={hosts}
          platform={platform}
          profile={profile}
          runtimeRegistry={runtimeRegistry}
          bridgeSettings={bridgeSettings}
          onSelectTab={onSelectTab}
          onCloseTab={onCloseTab}
          onActivatePane={onActivatePane}
          onContextMenuTab={onContextMenuTab}
          onRenameTab={onRenameTab}
          onEmptyPaneClick={onEmptyPaneClick}
          onSelectPaneContent={onSelectPaneContent}
          onSplitPane={onSplitPane}
          onOpenFiles={onOpenFiles}
          pausedTabIds={pausedTabIds}
          onResumePausedTab={onResumePausedTab}
          onBindPaneHost={onBindPaneHost}
          onAutoTitleTab={onAutoTitleTab}
          renamingTab={renamingTab}
          onRenamingTabTitleChange={onRenamingTabTitleChange}
          onCommitRenameTab={onCommitRenameTab}
          onCancelRenameTab={onCancelRenameTab}
          splitVisible={splitVisible}
          dropPreview={dropPreview}
          onDragStartTab={onDragStartTab}
          onDragEndTab={onDragEndTab}
          onPaneDragOver={onPaneDragOver}
          onPaneDragLeave={onPaneDragLeave}
          onPaneDrop={onPaneDrop}
          onPaneRatioChange={onPaneRatioChange}
          paneIndexLookup={paneIndexLookup}
        />
      </div>
      <div
        className="mac-pane-divider"
        hidden={compact}
        data-testid={`mac-pane-divider-${node.id}`}
        style={{
          flex: '0 0 2px',
          cursor: isRow ? 'col-resize' : 'row-resize',
          background: 'var(--zterm-divider, rgba(255,255,255,0.08))',
          position: 'relative',
          zIndex: 2,
          touchAction: 'none',
        }}
        onPointerDown={startDrag}
      />
      <div
        data-testid={`mac-pane-child-${node.second.id}`}
        hidden={secondHidden}
        style={{ flex: compact ? 1 : `1 1 ${secondPct}`, display: secondHidden ? 'none' : 'flex', minHeight: 0, minWidth: 0, overflow: 'hidden' }}
      >
        <MacPaneTreeNode
          node={node.second}
          activePaneId={activePaneId}
          compact={compact}
          panes={panes}
          hosts={hosts}
          platform={platform}
          profile={profile}
          runtimeRegistry={runtimeRegistry}
          bridgeSettings={bridgeSettings}
          onSelectTab={onSelectTab}
          onCloseTab={onCloseTab}
          onActivatePane={onActivatePane}
          onContextMenuTab={onContextMenuTab}
          onRenameTab={onRenameTab}
          onEmptyPaneClick={onEmptyPaneClick}
          onSelectPaneContent={onSelectPaneContent}
          onSplitPane={onSplitPane}
          onOpenFiles={onOpenFiles}
          pausedTabIds={pausedTabIds}
          onResumePausedTab={onResumePausedTab}
          onBindPaneHost={onBindPaneHost}
          onAutoTitleTab={onAutoTitleTab}
          renamingTab={renamingTab}
          onRenamingTabTitleChange={onRenamingTabTitleChange}
          onCommitRenameTab={onCommitRenameTab}
          onCancelRenameTab={onCancelRenameTab}
          splitVisible={splitVisible}
          dropPreview={dropPreview}
          onDragStartTab={onDragStartTab}
          onDragEndTab={onDragEndTab}
          onPaneDragOver={onPaneDragOver}
          onPaneDragLeave={onPaneDragLeave}
          onPaneDrop={onPaneDrop}
          onPaneRatioChange={onPaneRatioChange}
          paneIndexLookup={paneIndexLookup}
        />
      </div>
    </div>
  );
}

interface MacPaneContextMenuState {
  paneId: string;
  tabId: string;
  left: number;
  top: number;
}

export function MacPaneWorkbench({
  workbench,
  setWorkbench,
  hosts,
  preferredHost,
  platform,
  splitVisible,
  runtimeRegistry,
  bridgeSettings,
  pausedTabIds,
  onResumePausedTab,
  onBindPaneHost,
  onOpenFiles,
}: MacPaneWorkbenchProps) {
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  const compact = splitVisible && resolveLayoutProfile({ width: windowWidth }).columns === 1;
  const profile = resolvePaneProfile({ platform, splitVisible: splitVisible && !compact });
  useEffect(() => {
    const updateWidth = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', updateWidth);
    return () => window.removeEventListener('resize', updateWidth);
  }, []);
  const [contextMenu, setContextMenu] = useState<MacPaneContextMenuState | null>(null);
  const [dropPreview, setDropPreview] = useState<{ targetPaneId: string; zone: PaneDropZone } | null>(null);
  const contextMenuRef = useRef<HTMLDivElement | null>(null);

  const handleDragStartTab = useCallback((_paneId: string, _tabId: string) => {
    setDropPreview(null);
  }, []);

  const handleDragEndTab = useCallback(() => {
    setDropPreview(null);
  }, []);

  const handlePaneDragOver = useCallback((paneId: string, zone: PaneDropZone) => {
    setDropPreview((prev) => (prev?.targetPaneId === paneId && prev.zone === zone ? prev : { targetPaneId: paneId, zone }));
  }, []);

  const handlePaneDragLeave = useCallback((paneId: string) => {
    setDropPreview((prev) => (prev?.targetPaneId === paneId ? null : prev));
  }, []);

  const handlePaneDrop = useCallback((
    sourcePaneId: string,
    sourceTabId: string,
    targetPaneId: string,
    zone: PaneDropZone,
  ) => {
    setDropPreview(null);
    setWorkbench((prev) => applyPaneDockDrop(prev, sourcePaneId, sourceTabId, targetPaneId, zone));
  }, [setWorkbench]);

  useEffect(() => {
    if (!contextMenu) return;
    const dismissOnPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && contextMenuRef.current?.contains(target)) {
        return;
      }
      setContextMenu(null);
    };
    const dismissOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setContextMenu(null);
      }
    };
    window.addEventListener('pointerdown', dismissOnPointerDown, true);
    window.addEventListener('keydown', dismissOnEscape);
    return () => {
      window.removeEventListener('pointerdown', dismissOnPointerDown, true);
      window.removeEventListener('keydown', dismissOnEscape);
    };
  }, [contextMenu]);

  useEffect(() => {
    if (!contextMenu) return;
    const stillExists = workbench.workspace.panes.some((pane) => (
      pane.id === contextMenu.paneId && pane.tabs.some((tab) => tab.id === contextMenu.tabId)
    ));
    if (!stillExists) {
      setContextMenu(null);
    }
  }, [contextMenu, workbench.workspace.panes]);

  const handleSelectTab = useCallback((paneId: string, tabId: string) => {
    setWorkbench((prev) => activateTab(prev, tabId, paneId));
  }, [setWorkbench]);

  const handleCloseTab = useCallback((paneId: string, tabId: string) => {
    setWorkbench((prev) => {
      if (!prev.workspace.panes.some((pane) => pane.id === paneId && pane.tabs.some((tab) => tab.id === tabId))) {
        return prev;
      }
      return closeTab(prev, tabId);
    });
  }, [setWorkbench]);

  const handleActivatePane = useCallback((paneId: string) => {
    setWorkbench((prev) => ({
      ...prev,
      workspace: { ...prev.workspace, activePaneId: paneId },
    }));
  }, [setWorkbench]);

  const handleContextMenuTab = useCallback((paneId: string, tabId: string, anchor: { left: number; top: number }) => {
    setContextMenu({ paneId, tabId, left: anchor.left, top: anchor.top });
  }, []);

  const [renamingPaneTab, setRenamingPaneTab] = useState<{ paneId: string; tabId: string; title: string } | null>(null);

  const handleRenameTab = useCallback((paneId: string, tabId: string) => {
    const pane = workbench.workspace.panes.find((p) => p.id === paneId);
    const tab = pane?.tabs.find((t) => t.id === tabId);
    if (!tab) return;
    setRenamingPaneTab({ paneId, tabId, title: tab.title });
  }, [workbench.workspace.panes]);

  const handleCommitRenamePaneTab = useCallback(() => {
    if (!renamingPaneTab) return;
    const { paneId, tabId, title } = renamingPaneTab;
    setRenamingPaneTab(null);
    if (title.trim()) {
      setWorkbench((prev) => renamePaneTab(prev, paneId, tabId, title));
    }
  }, [renamingPaneTab, setWorkbench]);

  const handleCancelRenamePaneTab = useCallback(() => {
    setRenamingPaneTab(null);
  }, []);

  const handleAutoTitleTab = useCallback((paneId: string, tabId: string, title: string) => {
    setWorkbench((prev) => renamePaneTab(prev, paneId, tabId, title));
  }, [setWorkbench]);

  const handleEmptyPaneClick = useCallback((paneId: string) => {
    setContextMenu(null);
    setWorkbench((prev) => ({
      ...setLauncherOpen(prev, true),
      workspace: { ...prev.workspace, activePaneId: paneId },
    }));
  }, [setWorkbench]);

  const handleSelectPaneContent = useCallback((paneId: string, kind: 'tui' | 'remote-stream' | 'web' | 'local-shell') => {
    setContextMenu(null);
    if (kind === 'tui') {
      handleEmptyPaneClick(paneId);
      return;
    }
    if (kind === 'local-shell') {
      const isWindowsHost = typeof navigator !== 'undefined' && /win/i.test(navigator.platform || navigator.userAgent);
      const sessionName = `zterm-local-${Date.now().toString(36).slice(-5)}`;
      if (isWindowsHost) {
        const localHost = hosts.find((h) => h.bridgeHost === '127.0.0.1' || h.bridgeHost === 'localhost');
        const target = localHost
          ? { ...localHost, sessionName }
          : {
              id: 'local-windows',
              name: '本机 (Windows)',
              bridgeHost: '127.0.0.1',
              bridgePort: DEFAULT_BRIDGE_PORT,
              sessionName,
              authType: 'password' as const,
              tags: [],
              pinned: false,
            };
        setWorkbench((prev) => setPaneContentTab(prev, paneId, createConnectionTab(target, localHost?.id)));
      } else {
        setWorkbench((prev) => setPaneContentTab(prev, paneId, createLocalTmuxTab(sessionName)));
      }
      return;
    }
    if (kind === 'web') {
      setWorkbench((prev) => setPaneContentTab(prev, paneId, createWebTab('https://www.google.com', 'Web')));
      return;
    }
    const existingTab = workbench.workspace.panes
      .flatMap((p) => p.tabs)
      .find((t) => Boolean(resolveTabTarget(t, hosts)));
    const existingTarget = existingTab ? resolveTabTarget(existingTab, hosts) : undefined;
    const fallbackHost = preferredHost ?? hosts[0];
    if (fallbackHost) {
      const existingStream = workbench.workspace.panes
        .flatMap((p) => p.tabs)
        .find((t) => {
          if (t.kind !== 'remote-stream') return false;
          if (t.persistedHostId === fallbackHost.id) return true;
          const tt = resolveTabTarget(t, hosts);
          return tt?.bridgeHost === fallbackHost.bridgeHost && tt?.bridgePort === fallbackHost.bridgePort;
        });
      if (existingStream) {
        setWorkbench((prev) => activateTab(prev, existingStream.id));
        return;
      }
      setWorkbench((prev) => setPaneContentTab(
        prev,
        paneId,
        createRemoteStreamTab(
          {
            name: fallbackHost.name,
            bridgeHost: fallbackHost.bridgeHost,
            bridgePort: fallbackHost.bridgePort,
            sessionName: fallbackHost.sessionName || 'main',
            authToken: fallbackHost.authToken,
            authType: fallbackHost.authType ?? 'none',
            tags: fallbackHost.tags ?? [],
            pinned: fallbackHost.pinned ?? false,
          },
          fallbackHost.id,
        ),
      ));
      return;
    }
    if (existingTarget) {
      setWorkbench((prev) => setPaneContentTab(
        prev,
        paneId,
        createRemoteStreamTab(existingTarget, existingTab?.persistedHostId),
      ));
      return;
    }
    handleEmptyPaneClick(paneId);
  }, [handleEmptyPaneClick, hosts, setWorkbench, workbench.workspace.panes]);

  const handleSplitPaneDirect = useCallback((paneId: string, direction: MacPaneSplitDirection) => {
    setContextMenu(null);
    setWorkbench((prev) => splitPaneInDirection(prev, paneId, direction));
  }, [setWorkbench]);

  const handleSplitContextPane = useCallback((direction: MacPaneSplitDirection) => {
    const current = contextMenu;
    if (!current) return;
    setContextMenu(null);
    setWorkbench((prev) => splitPaneInDirection(prev, current.paneId, direction));
  }, [contextMenu, setWorkbench]);

  const handleCloseContextPane = useCallback(() => {
    const current = contextMenu;
    if (!current) return;
    setContextMenu(null);
    setWorkbench((prev) => closeWorkspacePane(prev, current.paneId));
  }, [contextMenu, setWorkbench]);

  const handleChangeContextSession = useCallback(() => {
    const current = contextMenu;
    if (!current) return;
    setContextMenu(null);
    setWorkbench((prev) => beginPendingSessionReplacement(prev, current.paneId, current.tabId));
  }, [contextMenu, setWorkbench]);

  const handleMoveContextTab = useCallback((targetPaneId: string) => {
    const current = contextMenu;
    if (!current) return;
    setContextMenu(null);
    setWorkbench((prev) => moveTabToPane(prev, current.paneId, current.tabId, targetPaneId));
  }, [contextMenu, setWorkbench]);

  const paneIndexLookup = useMemo(() => {
    const map = new Map<string, number>();
    if (workbench.paneTreeRoot) {
      const numbers = resolveSplitTreePaneNumbers({
        tree: workbench.paneTreeRoot,
        activePaneId: workbench.workspace.activePaneId,
      });
      for (const { paneId, index } of numbers) {
        map.set(paneId, index);
      }
    } else {
      workbench.workspace.panes.forEach((pane, index) => {
        map.set(pane.id, index + 1);
      });
    }
    return map;
  }, [workbench.paneTreeRoot, workbench.workspace.activePaneId, workbench.workspace.panes]);

  const handleTreePaneRatioChange = useCallback((splitNodeId: string, ratio: number) => {
    setWorkbench((prev) => {
      if (!prev.paneTreeRoot) return prev;
      const next = resizeSplitTreeWorkspace(
        { tree: prev.paneTreeRoot, activePaneId: prev.workspace.activePaneId },
        splitNodeId,
        ratio,
      );
      return { ...prev, paneTreeRoot: next.tree };
    });
  }, [setWorkbench]);

  const moveTargetLookup = useMemo(() => {
    if (!workbench.paneTreeRoot) return new Map<string, number>();
    return new Map(
      listSplitTreePaneIds(workbench.paneTreeRoot).map((paneId, index) => [paneId, index + 1]),
    );
  }, [workbench.paneTreeRoot]);

  const renderTreeMode = Boolean(workbench.paneTreeRoot && splitVisible);

  const slots: PaneSlotDefinition[] = workbench.workspace.panes.map((pane, index) => ({
    id: pane.id,
    title: `Pane ${index + 1}`,
    size: pane.size,
    isActive: pane.id === workbench.workspace.activePaneId,
    tabIds: pane.tabs.map((t) => t.id),
    activeTabId: pane.activeTabId,
    render: () => (
      <MacTerminalPane
        pane={pane}
        paneIndex={index}
        isActivePane={pane.id === workbench.workspace.activePaneId}
        hosts={hosts}
        platform={platform}
        profile={profile}
        runtimeRegistry={runtimeRegistry}
        bridgeSettings={bridgeSettings}
        onSelectTab={handleSelectTab}
        onCloseTab={handleCloseTab}
        onActivatePane={handleActivatePane}
        onContextMenuTab={handleContextMenuTab}
        onRenameTab={handleRenameTab}
        onEmptyPaneClick={handleEmptyPaneClick}
        onSelectPaneContent={handleSelectPaneContent}
        onSplitPane={handleSplitPaneDirect}
        onOpenFiles={onOpenFiles}
        pausedTabIds={pausedTabIds}
        onResumePausedTab={onResumePausedTab}
        onBindPaneHost={onBindPaneHost}
        onAutoTitleTab={handleAutoTitleTab}
        renamingTab={renamingPaneTab}
        onRenamingTabTitleChange={(title) => setRenamingPaneTab((prev) => (prev ? { ...prev, title } : null))}
        onCommitRenameTab={handleCommitRenamePaneTab}
        onCancelRenameTab={handleCancelRenamePaneTab}
        splitVisible={splitVisible}
        dropZone={dropPreview?.targetPaneId === pane.id ? dropPreview.zone : null}
        onDragStartTab={handleDragStartTab}
        onDragEndTab={handleDragEndTab}
        onPaneDragOver={handlePaneDragOver}
        onPaneDragLeave={handlePaneDragLeave}
        onPaneDrop={handlePaneDrop}
      />
    ),
  }));

  return (
    <>
      {compact && (
        <nav className="mac-compact-panes" aria-label="Workspace panes">
          {workbench.workspace.panes.map((pane, index) => (
            <button
              key={pane.id}
              className="mac-secondary-button"
              type="button"
              data-testid={`mac-narrow-pane-${pane.id}`}
              aria-pressed={pane.id === workbench.workspace.activePaneId}
              onClick={() => handleActivatePane(pane.id)}
            >
              P{paneIndexLookup.get(pane.id) ?? index + 1} · {pane.tabs.find((tab) => tab.id === pane.activeTabId)?.title ?? 'New tab'}
            </button>
          ))}
        </nav>
      )}
      {renderTreeMode ? (
        <div
          data-testid="mac-pane-workbench-tree"
          style={{ display: 'flex', flexDirection: 'row', flex: 1, minHeight: 0, minWidth: 0, width: '100%', height: '100%' }}
        >
          <MacPaneTreeNode
            node={workbench.paneTreeRoot!}
            activePaneId={workbench.workspace.activePaneId}
            compact={compact}
            panes={workbench.workspace.panes}
            hosts={hosts}
            platform={platform}
            profile={profile}
            runtimeRegistry={runtimeRegistry}
            bridgeSettings={bridgeSettings}
            onSelectTab={handleSelectTab}
            onCloseTab={handleCloseTab}
            onActivatePane={handleActivatePane}
            onContextMenuTab={handleContextMenuTab}
            onRenameTab={handleRenameTab}
            onEmptyPaneClick={handleEmptyPaneClick}
            onSelectPaneContent={handleSelectPaneContent}
            onSplitPane={handleSplitPaneDirect}
            onOpenFiles={onOpenFiles}
            pausedTabIds={pausedTabIds}
            onResumePausedTab={onResumePausedTab}
            onBindPaneHost={onBindPaneHost}
            onAutoTitleTab={handleAutoTitleTab}
            renamingTab={renamingPaneTab}
            onRenamingTabTitleChange={(title) => setRenamingPaneTab((prev) => (prev ? { ...prev, title } : null))}
            onCommitRenameTab={handleCommitRenamePaneTab}
            onCancelRenameTab={handleCancelRenamePaneTab}
            splitVisible={splitVisible}
            dropPreview={dropPreview}
            onDragStartTab={handleDragStartTab}
            onDragEndTab={handleDragEndTab}
            onPaneDragOver={handlePaneDragOver}
            onPaneDragLeave={handlePaneDragLeave}
            onPaneDrop={handlePaneDrop}
            onPaneRatioChange={handleTreePaneRatioChange}
            paneIndexLookup={paneIndexLookup}
          />
        </div>
      ) : null}
      {!renderTreeMode ? (
        <PaneStage
          platform={platform}
          splitVisible={splitVisible && !compact}
          slots={compact ? slots.filter((slot) => slot.isActive) : slots}
          onActivatePane={handleActivatePane}
          onPaneRatioChange={(event) => {
            setWorkbench((prev) => ({
              ...prev,
              workspace: resizePaneRatio(prev.workspace, event.sourcePaneId, event.targetPaneId, event.ratio),
            }));
          }}
        />
      ) : null}
      {contextMenu ? (
        <div
          ref={contextMenuRef}
          className="mac-pane-context-menu"
          data-testid="mac-pane-context-menu"
          style={{ left: contextMenu.left, top: contextMenu.top }}
          role="menu"
        >
          <button type="button" role="menuitem" data-testid="mac-pane-split-up" onClick={() => handleSplitContextPane('up')}>
            向上分屏 (Split Up)
          </button>
          <button type="button" role="menuitem" data-testid="mac-pane-split-down" onClick={() => handleSplitContextPane('down')}>
            向下分屏 (Split Down)
          </button>
          <button type="button" role="menuitem" data-testid="mac-pane-split-left" onClick={() => handleSplitContextPane('left')}>
            向左分屏 (Split Left)
          </button>
          <button type="button" role="menuitem" data-testid="mac-pane-split-right" onClick={() => handleSplitContextPane('right')}>
            向右分屏 (Split Right)
          </button>
          <div style={{ height: 1, background: 'rgba(255,255,255,0.1)', margin: '4px 0' }} />
          <button
            type="button"
            role="menuitem"
            data-testid="mac-pane-rename-tab"
            onClick={() => {
              const current = contextMenu;
              if (!current) return;
              setContextMenu(null);
              handleRenameTab(current.paneId, current.tabId);
            }}
          >
            重命名标签页 (Rename Tab)
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="mac-pane-promote-tab"
            onClick={() => {
              const current = contextMenu;
              if (!current) return;
              setContextMenu(null);
              setWorkbench((prev) => promoteTabToAppTab(prev, current.paneId, current.tabId));
            }}
          >
            ↗ 独立为标签页 (Promote to Tab)
          </button>
          <button
            type="button"
            role="menuitem"
            data-testid="mac-pane-new-window"
            onClick={() => {
              setContextMenu(null);
              void window.ztermMac?.windowManager?.createWindow?.();
            }}
          >
            ↗ 新窗口 (New Window)
          </button>
          <button type="button" role="menuitem" data-testid="mac-pane-change-session" onClick={handleChangeContextSession}>
            Change session
          </button>
          <button type="button" role="menuitem" data-testid="mac-pane-close" onClick={handleCloseContextPane}>
            关闭面板 (Close Pane)
          </button>
          {workbench.workspace.panes
            .filter((pane) => pane.id !== contextMenu.paneId)
            .map((pane, index) => {
              const numberLabel = moveTargetLookup.get(pane.id)
                ?? paneIndexLookup.get(pane.id)
                ?? index + 1;
              return (
                <button
                  key={pane.id}
                  type="button"
                  role="menuitem"
                  onClick={() => handleMoveContextTab(pane.id)}
                >
                  Move to P{numberLabel}
                </button>
              );
            })}
        </div>
      ) : null}
    </>
  );
}
