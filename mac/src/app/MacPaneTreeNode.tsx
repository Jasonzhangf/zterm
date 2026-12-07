import { useRef } from 'react';
import {
  listSplitTreePaneIds,
  type BridgeSettings,
  type Host,
  type PanePlatform,
  type PaneProfile,
  type SplitTreeNode,
  type WorkspacePane,
} from '@zterm/shared';
import type { MacPaneSplitDirection, MacWorkbenchTab } from './workbench';
import type { MacRuntimeRegistry } from './runtime/MacRuntimeRegistry';
import type { PaneDropZone } from './workspace/pane-dock-operator';
import { MacTerminalPane } from './MacTerminalPane';
import type { MacRemoteTiledSlotProp } from './remote-window/MacRemoteWindowStage';

export interface MacPaneTreeNodeProps {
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
  splitVisible: boolean;
  dropPreview: { targetPaneId: string; zone: PaneDropZone } | null;
  draggingPaneId?: string | null;
  onDragStartTab: (paneId: string, tabId: string) => void;
  onDragEndTab: () => void;
  onPaneDragOver: (paneId: string, zone: PaneDropZone) => void;
  onPaneDragLeave: (paneId: string) => void;
  onPaneDrop: (sourcePaneId: string, sourceTabId: string, targetPaneId: string, zone: PaneDropZone) => void;
  onPaneRatioChange: (splitNodeId: string, ratio: number) => void;
  paneIndexLookup: Map<string, number>;
}

export function MacPaneTreeNode({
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
  onRemoteTiledSlotsChange,
  onToggleSplitDirection,
  onOpenDedicatedStreamTab,
  onAssignPanelAppTarget,
  renamingTab,
  onRenamingTabTitleChange,
  onCommitRenameTab,
  onCancelRenameTab,
  splitVisible,
  dropPreview,
  draggingPaneId,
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
          onRemoteTiledSlotsChange={onRemoteTiledSlotsChange}
          onToggleSplitDirection={onToggleSplitDirection}
          onOpenDedicatedStreamTab={onOpenDedicatedStreamTab}
          onAssignPanelAppTarget={onAssignPanelAppTarget}
          renamingTab={renamingTab}
          onRenamingTabTitleChange={onRenamingTabTitleChange}
          onCommitRenameTab={onCommitRenameTab}
          onCancelRenameTab={onCancelRenameTab}
          splitVisible={splitVisible}
          dropZone={dropPreview?.targetPaneId === pane.id ? dropPreview.zone : null}
          isBeingDragged={draggingPaneId === pane.id}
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
    event.stopPropagation();
    event.currentTarget.setPointerCapture?.(event.pointerId);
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
          onRemoteTiledSlotsChange={onRemoteTiledSlotsChange}
          onToggleSplitDirection={onToggleSplitDirection}
          onOpenDedicatedStreamTab={onOpenDedicatedStreamTab}
          onAssignPanelAppTarget={onAssignPanelAppTarget}
          renamingTab={renamingTab}
          onRenamingTabTitleChange={onRenamingTabTitleChange}
          onCommitRenameTab={onCommitRenameTab}
          onCancelRenameTab={onCancelRenameTab}
          splitVisible={splitVisible}
          dropPreview={dropPreview}
          draggingPaneId={draggingPaneId}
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
        title={isRow ? '拖拽调整左右面板宽度' : '拖拽调整上下面板高度'}
        onMouseEnter={(e) => {
          e.currentTarget.style.background = 'rgba(59, 130, 246, 0.65)';
        }}
        onMouseLeave={(e) => {
          e.currentTarget.style.background = 'var(--zterm-divider, rgba(148, 163, 184, 0.25))';
        }}
        style={{
          flex: '0 0 8px',
          cursor: isRow ? 'col-resize' : 'row-resize',
          background: 'var(--zterm-divider, rgba(148, 163, 184, 0.25))',
          transition: 'background 120ms ease',
          position: 'relative',
          zIndex: 10,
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
          onRemoteTiledSlotsChange={onRemoteTiledSlotsChange}
          onToggleSplitDirection={onToggleSplitDirection}
          onOpenDedicatedStreamTab={onOpenDedicatedStreamTab}
          onAssignPanelAppTarget={onAssignPanelAppTarget}
          renamingTab={renamingTab}
          onRenamingTabTitleChange={onRenamingTabTitleChange}
          onCommitRenameTab={onCommitRenameTab}
          onCancelRenameTab={onCancelRenameTab}
          splitVisible={splitVisible}
          dropPreview={dropPreview}
          draggingPaneId={draggingPaneId}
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
