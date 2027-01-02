import { memo as ReactMemo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { PaneStage, paintTuiBufferPreviewToCanvas, type PanePlatform, type PaneSlotDefinition, type SplitTreeNode, type SplitTreeTab, type SplitTreePlacement } from "@zterm/shared";
import { TerminalView } from "../components/TerminalView";
import { AmbientButton, MinimalIcon } from "../components/ambient";
import type { SessionRenderBufferStore } from "../lib/session-render-buffer-store";
import { TerminalTabSwipeSurface } from "../components/terminal/TerminalTabSwipeSurface";
import { resolveTerminalOrientation } from "../lib/terminal-viewport-metrics";
import { resolveTerminalLayoutProfile } from "../lib/terminal-layout-profile";
import type { TerminalShellSkin } from "../lib/bridge-settings";
import { terminalPageRenderedSessionUiKey, terminalPageRenderedSessionsUiKey, resolveRenderedSessionsInputEpochKey } from "./terminal-page-render-keys";
import type { AndroidWorkspacePane, Session, TerminalResizeHandler, TerminalViewportChangeHandler, TerminalWidthMode } from "../lib/types";
import type { CopySelectionState } from "./useTerminalPageCopyRuntime";

function ScaledTuiPreviewShell({
  scaled,
  sessionId,
  sessionBufferStore,
  fontSize,
  children,
}: {
  scaled: boolean;
  sessionId: string;
  sessionBufferStore?: SessionRenderBufferStore | null;
  fontSize: number;
  children: ReactNode;
}) {
  const outerRef = useRef<HTMLDivElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [thumbSize, setThumbSize] = useState<{ width: number; height: number } | null>(null);
  const [bufferCols, setBufferCols] = useState<number>(
    () => sessionBufferStore?.getSnapshot(sessionId)?.buffer.cols || 80,
  );
  const useCanvasPreview = Boolean(scaled && sessionBufferStore);

  useLayoutEffect(() => {
if ((!scaled)) return undefined;
const node = outerRef.current;
if ((!node)) return undefined;
const measure = () => {
const rect = node.getBoundingClientRect();
if ((rect.width <= 0 || rect.height <= 0)) return undefined;
const width = Math.round(rect.width);
const height = Math.round(rect.height);
setThumbSize((prev) =>
        prev && prev.width === width && prev.height === height ? prev : { width, height },
      );
return undefined;
};
measure();
if ((typeof ResizeObserver === "undefined")) return undefined;
const observer = new ResizeObserver(measure);
observer.observe(node);
return () => observer.disconnect();
}, [scaled]);

  useEffect(() => {
if ((!scaled || !sessionBufferStore)) return undefined;
const syncPreview = () => {
      const snapshot = sessionBufferStore.getSnapshot(sessionId);
      const nextCols = snapshot?.buffer.cols || 80;
      setBufferCols((prev) => (prev === nextCols ? prev : nextCols));
      const canvas = previewCanvasRef.current;
      if (canvas) {
        paintTuiBufferPreviewToCanvas(canvas, snapshot?.buffer ?? null, { fontSize });
      }
    };
syncPreview();
return sessionBufferStore.subscribe(sessionId, syncPreview);
}, [fontSize, scaled, sessionBufferStore, sessionId]);

  const effectiveCols = Math.max(40, bufferCols || 80);
  const charWidthPx = Math.max(6, fontSize * 0.62);
  const virtualW = Math.min(1200, Math.max(360, Math.ceil(effectiveCols * charWidthPx + 16)));
  const measured = thumbSize !== null;
  const scale = thumbSize && thumbSize.width > 0 ? Math.min(1, thumbSize.width / virtualW) : 1;
  const virtualH = thumbSize && thumbSize.height > 0 && scale > 0
    ? Math.ceil(thumbSize.height / scale)
    : 0;

  return (
    <div
      ref={outerRef}
      style={{
        flex: 1,
        minHeight: 0,
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        position: "relative",
        overflow: "hidden",
        pointerEvents: scaled ? "none" : undefined,
      }}
    >
      <div
        data-testid={scaled ? "tui-preview-scale-surface" : undefined}
        data-preview-scale={scaled && measured ? scale.toFixed(4) : undefined}
        style={
          scaled
            ? {
                position: "absolute",
                top: 0,
                left: 0,
                width: `${virtualW}px`,
                height: `${virtualH}px`,
                transform: `scale(${scale})`,
                transformOrigin: "top left",
                display: "flex",
                flexDirection: "column",
                pointerEvents: "none",
                visibility: measured ? "visible" : "hidden",
              }
            : {
                flex: 1,
                minHeight: 0,
                width: "100%",
                height: "100%",
                display: "flex",
                flexDirection: "column",
                position: "relative",
                overflow: "hidden",
              }
        }
      >
        {useCanvasPreview ? (
          <canvas
            ref={previewCanvasRef}
            data-testid="tui-preview-canvas"
            style={{ width: "100%", height: "100%", display: "block", pointerEvents: "none" }}
          />
        ) : (
          children
        )}
      </div>
    </div>
  );
}

const TerminalStageShell = ReactMemo(
  function TerminalStageShell({
    interactiveSession,
    sessionBufferStore,
    renderedPaneSessions,
    visiblePaneEntries,
    splitVisible,
    splitTree,
    panePlatform,
    quadLayout,
    quadMainPaneIds,
    previewRailBottomReservePx = 0,
    onSelectPreviewRailPane,
    onSplitResize,
    zoomedPaneId,
    onSplitPane,
    canSplitPane = true,
    onTogglePaneZoom,
    activePaneId,
    terminalChromeBottomPx,
    terminalChromeTopPx = 0,
    inputResetEpochBySession,
    followResetEpoch,
    inputIntentFollowResetEpoch,
    terminalKeyboardRequested,
    isAndroid,
    onResize,
    onTerminalInput,
    onTerminalWidthModeChange,
    handleTerminalViewportChange,
    handleSwipeTab,
    handleActiveTerminalActivateInput,
    onActivatePane,
    onOpenPaneSessionPicker,
    onTerminalFocusOwnerActivate,
    focusNonce,
    terminalFontSize,
    terminalThemeId,
    terminalShellSkin = "black",
    terminalWidthMode,
    absoluteLineNumbersVisible,
    copySelection,
    onLongPressRow,
    onCopySelectionDismiss,
    onPreviewRailAdd,
    onPreviewRailReorder,
    onQuadLayoutEdgeDrop,
    onVisiblePreviewPanesChange,
    landscape: landscapeProp,
  }: {
    interactiveSession: Session | null;
    sessionBufferStore?: SessionRenderBufferStore | null;
    renderedPaneSessions: Session[];
    visiblePaneEntries: {
      pane: AndroidWorkspacePane;
      paneIndex: number;
      session: Session | null;
      title?: string;
      content?: React.ReactNode;
      actions?: React.ReactNode;
      mountKey?: string;
      sourceAspect?: number;
      detachedToFloating?: boolean;
      renderRailPreview?: () => React.ReactNode;
      railActions?: React.ReactNode;
    }[];
    splitVisible: boolean;
    splitTree?: SplitTreeNode<SplitTreeTab>;
    panePlatform?: PanePlatform;
    quadLayout?: 'left' | 'right' | 'bottom' | 'top';
    quadMainPaneIds?: readonly string[];
    previewRailBottomReservePx?: number;
    onSelectPreviewRailPane?: (paneId: string) => void;
    onSplitResize?: (splitNodeId: string, ratio: number) => void;
    zoomedPaneId?: string | null;
    onSplitPane?: (paneId: string, placement: SplitTreePlacement) => void;
    canSplitPane?: boolean;
    onTogglePaneZoom?: (paneId: string) => void;
    activePaneId: string;
    terminalChromeBottomPx: number;
    terminalChromeTopPx?: number;
    inputResetEpochBySession?: Record<string, number>;
    followResetEpoch?: number;
    inputIntentFollowResetEpoch?: number;
    terminalKeyboardRequested: boolean;
    isAndroid: boolean;
    onResize?: TerminalResizeHandler;
    onTerminalInput?: (sessionId: string, data: string) => void;
    onTerminalWidthModeChange?: (
      sessionId: string,
      mode: TerminalWidthMode,
      cols?: number | null,
    ) => void;
    handleTerminalViewportChange: TerminalViewportChangeHandler;
    handleSwipeTab: (sessionId: string, direction: "previous" | "next") => void;
    handleActiveTerminalActivateInput: () => void;
    onActivatePane?: (paneId: string) => void;
    onOpenPaneSessionPicker?: (paneId: string) => void;
    onTerminalFocusOwnerActivate?: () => void;
    focusNonce: number;
    terminalFontSize: number;
    terminalThemeId?: string;
    terminalShellSkin?: TerminalShellSkin;
    terminalWidthMode: TerminalWidthMode;
    absoluteLineNumbersVisible: boolean;
    copySelection: CopySelectionState;
    onLongPressRow: (
      sessionId: string,
      rowIndex: number,
      clientX: number,
      clientY: number,
    ) => void;
    onCopySelectionDismiss?: () => void;
    onPreviewRailAdd?: (edge: 'start' | 'end') => void;
    onPreviewRailReorder?: (fromPaneId: string, toPaneId: string) => void;
    onQuadLayoutEdgeDrop?: (edge: 'top' | 'bottom' | 'left' | 'right') => void;
    onVisiblePreviewPanesChange?: (visiblePaneIds: ReadonlySet<string>) => void;
    landscape?: boolean;
  }) {
    const landscape = landscapeProp ?? (
      typeof window !== "undefined"
        ? resolveTerminalOrientation() === "landscape"
        : false
    );
    const [splitMenuPaneId, setSplitMenuPaneId] = useState<string | null>(null);
    useEffect(() => { setSplitMenuPaneId(null); }, [activePaneId, zoomedPaneId]);
    useEffect(() => {
if ((!splitMenuPaneId)) return undefined;
const dismiss = (event: KeyboardEvent) => {
if ((event.key !== 'Escape')) return undefined;
event.preventDefault();
event.stopPropagation();
setSplitMenuPaneId(null);
return undefined;
};
document.addEventListener('keydown', dismiss, true);
return () => document.removeEventListener('keydown', dismiss, true);
}, [splitMenuPaneId]);
    const paneProfile = useMemo(
      () => resolveTerminalLayoutProfile({
        splitVisible,
        landscape,
        sessionGroupVisible: false,
      }),
      [landscape, splitVisible],
    );

    const renderTerminal = useCallback(
      (
        session: Session,
        sessionIsActive: boolean,
        renderInstanceKey?: string,
      ) => (
        <TerminalTabSwipeSurface
          key={renderInstanceKey || session.id}
          sessionId={session.id}
          active={sessionIsActive}
          enabled={terminalWidthMode !== "mirror-fixed"}
          allowedStartEdge={terminalWidthMode === "mirror-fixed" ? "left" : "both"}
          allowedDirections={terminalWidthMode === "mirror-fixed" ? "previous" : "both"}
          onSwipeTab={handleSwipeTab}
        >
          <TerminalView
            sessionId={session.id}
            sessionBufferStore={sessionBufferStore}
            active={sessionIsActive}
            live
            inputResetEpoch={inputResetEpochBySession?.[session.id] || 0}
            followResetEpoch={
              sessionIsActive
                ? (followResetEpoch || 0) + (inputIntentFollowResetEpoch || 0)
                : 0
            }
            allowDomFocus={
              isAndroid ? false : sessionIsActive && terminalKeyboardRequested
            }
            domInputOffscreen={isAndroid}
            onActivateInput={
              isAndroid && sessionIsActive
                ? handleActiveTerminalActivateInput
                : undefined
            }
            onResize={sessionIsActive && !isAndroid ? onResize : undefined}
            onWidthModeChange={
              sessionIsActive ? onTerminalWidthModeChange : undefined
            }
            onInput={sessionIsActive ? onTerminalInput : undefined}
            onViewportChange={handleTerminalViewportChange}
            focusNonce={isAndroid ? 0 : sessionIsActive ? focusNonce : 0}
            fontSize={terminalFontSize}
            rowHeight={`${Math.max(terminalFontSize + 4, Math.ceil(terminalFontSize * 1.5))}px`}
            themeId={terminalThemeId || "default"}
            widthMode={terminalWidthMode}
            showAbsoluteLineNumbers={absoluteLineNumbersVisible}
            copyModeActive={
              copySelection.active &&
              (copySelection.sessionId === null ||
                copySelection.sessionId === session.id)
            }
            copyStartRowIndex={
              copySelection.sessionId === session.id
                ? copySelection.startRowIndex
                : null
            }
            copyEndRowIndex={
              copySelection.sessionId === session.id
                ? copySelection.endRowIndex
                : null
            }
            copyPreviewRowIndex={
              copySelection.sessionId === session.id
                ? (copySelection.menu?.rowIndex ?? null)
                : null
            }
            onLongPressRow={onLongPressRow}
            onCopySelectionDismiss={onCopySelectionDismiss}
            splitVisible={splitVisible}
            reserveRightEdgeSwipe={false}
          />
        </TerminalTabSwipeSurface>
      ),
      [
        absoluteLineNumbersVisible,
        focusNonce,
        followResetEpoch,
        inputIntentFollowResetEpoch,
        handleActiveTerminalActivateInput,
        handleSwipeTab,
        handleTerminalViewportChange,
        inputResetEpochBySession,
        isAndroid,
        onResize,
        onTerminalInput,
        onTerminalWidthModeChange,
        sessionBufferStore,
        terminalFontSize,
        terminalKeyboardRequested,
        terminalThemeId,
        terminalWidthMode,
        copySelection,
        onLongPressRow,
        onCopySelectionDismiss,
      ],
    );

    const workspaceStage = visiblePaneEntries.some(entry => entry.actions != null);
    const stageSlots = useMemo<PaneSlotDefinition[]>(() => {
      const entries = splitVisible || visiblePaneEntries.some(entry => entry.content != null || entry.actions)
        ? visiblePaneEntries
        : (renderedPaneSessions.length > 0 ? renderedPaneSessions : [null]).map((session, index) => ({
            pane: {
              id: index === 0 ? (splitTree?.type === 'leaf' ? splitTree.pane.id : "pane-main") : `pane-hidden-${session?.id ?? index}`,
              size: 1,
              tabs: [],
              activeTabId: session?.id ?? "",
            } as AndroidWorkspacePane,
            paneIndex: index,
            session,
            title: undefined,
            content: undefined,
            actions: undefined,
            mountKey: undefined,
            sourceAspect: undefined,
            detachedToFloating: undefined,
            renderRailPreview: undefined,
            railActions: undefined,
          }));
      return entries.map(({ pane, paneIndex, session, title, content, actions, mountKey, sourceAspect, detachedToFloating, renderRailPreview, railActions }) => {
        const sessionIsActive = Boolean(session && session.id === interactiveSession?.id && (!splitVisible || pane.id === activePaneId));
        return {
          id: pane.id,
          mountKey,
          title: title ?? `Pane ${paneIndex + 1}`,
          size: pane.size ?? 1,
          isActive: splitVisible || actions ? pane.id === activePaneId : sessionIsActive,
          sourceAspect,
          detachedToFloating,
          renderRailPreview,
          railActions,
          activeTabId: session?.id ?? null,
          tabIds: session ? [session.id] : [],
          render: () => (content != null) ? (<>{actions}{content}</>) : (!session) ? ((
                <AmbientButton
                  type="button"
                  data-testid={`terminal-empty-pane-${pane.id}`}
                  aria-label={`选择 Pane ${paneIndex + 1} 的 session`}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    onTerminalFocusOwnerActivate?.();
                    onActivatePane?.(pane.id);
                    onOpenPaneSessionPicker?.(pane.id);
                  }}
                  style={{
                    flex: 1,
                    minHeight: 0,
                    width: "100%",
                    border: "1px dashed var(--zterm-panel-border)",
                    borderRadius: paneProfile.stage.paneRadius,
                    backgroundColor: "var(--zterm-stage-bg)",
                    color: "var(--zterm-stage-muted)",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "6px",
                    fontSize: "13px",
                    fontWeight: 600,
                  }}
                >
                  <span style={{ color: "var(--zterm-stage-text)" }}>Pane {paneIndex + 1}</span>
                  <span>选择 session</span>
                </AmbientButton>
              )) : ((
              <div
                data-testid="terminal-pane-shell"
                data-pane-id={pane.id}
                onPointerDown={() => {
if ((quadLayout && pane.id !== activePaneId)) return undefined;
onTerminalFocusOwnerActivate?.();
onActivatePane?.(pane.id);
return undefined;
}}
                style={{
                  flex: "1 1 0%",
                  width: "100%",
                  minHeight: 0,
                  height: "100%",
                  display: 'flex',
                  flexDirection: 'column',
                  position: "relative",
                  overflow: "hidden",
                  backgroundColor: "var(--zterm-stage-bg)",
                  borderWidth: "0px",
                  borderStyle: "none",
                  boxSizing: "border-box",
                }}
              >
                {actions ?? (onSplitPane || onTogglePaneZoom ? (
                  <div role="toolbar" aria-label={`Pane ${paneIndex + 1} 布局`} onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); }}
                    onClick={(event) => event.stopPropagation()}
                    style={{ display: 'flex', flexWrap: 'nowrap', flexShrink: 0, position: 'relative', zIndex: 1, background: 'var(--zterm-stage-bg)' }}>
                    {onSplitPane ? <AmbientButton aria-label="拆分窗格" aria-expanded={splitMenuPaneId === pane.id}
                      onClick={() => setSplitMenuPaneId((current) => current === pane.id ? null : pane.id)} style={{ width: 44, height: 44 }}>
                      <MinimalIcon name="split" size={18} />
                    </AmbientButton> : null}
                    {onTogglePaneZoom ? <AmbientButton aria-label={zoomedPaneId === pane.id ? '还原窗格' : '放大窗格'}
                      onClick={() => { onTerminalFocusOwnerActivate?.(); onActivatePane?.(pane.id); onTogglePaneZoom(pane.id); }} style={{ minHeight: 44 }}>{zoomedPaneId === pane.id ? '还原' : '放大'}</AmbientButton> : null}
                  </div>
                ) : null)}
                {splitMenuPaneId === pane.id && onSplitPane ? (
                  <div role="group" aria-label="选择拆分方向" onPointerDown={(event) => { event.preventDefault(); event.stopPropagation(); }} onClick={(event) => event.stopPropagation()}
                    style={{ position: 'absolute', top: 44, left: 0, right: 0, zIndex: 2, padding: 4, background: 'var(--zterm-stage-bg)', maxHeight: 'calc(100% - 44px)', overflowY: 'auto' }}>
                    {!canSplitPane ? <div role="status">窗格已满，不可拆分</div> : null}
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' }}>
                      {([{ placement: 'left', label: '向左拆分' }, { placement: 'right', label: '向右拆分' },
                        { placement: 'up', label: '向上拆分' }, { placement: 'down', label: '向下拆分' }] as const).map(({ placement, label }) => (
                        <AmbientButton key={placement} aria-label={label} disabled={!canSplitPane} onClick={() => { setSplitMenuPaneId(null); onSplitPane(pane.id, placement); }} style={{ minHeight: 44 }}>{label}</AmbientButton>
                      ))}
                    </div>
                    <AmbientButton onClick={() => setSplitMenuPaneId(null)} style={{ minHeight: 44 }}>返回收起</AmbientButton>
                  </div>
                ) : null}
                <ScaledTuiPreviewShell
                  scaled={Boolean(quadLayout && pane.id !== activePaneId)}
                  sessionId={session.id}
                  sessionBufferStore={sessionBufferStore}
                  fontSize={terminalFontSize}
                >
                  {renderTerminal(session, sessionIsActive, splitVisible ? `${pane.id}:${session.id}` : session.id)}
                </ScaledTuiPreviewShell>
              </div>
            )),
        };
      });
    }, [activePaneId, interactiveSession?.id, onActivatePane, onOpenPaneSessionPicker, onTerminalFocusOwnerActivate, paneProfile.stage.paneRadius, quadLayout, renderedPaneSessions, renderTerminal, sessionBufferStore, splitVisible, terminalFontSize, visiblePaneEntries, onSplitPane, onTogglePaneZoom, zoomedPaneId, splitTree, splitMenuPaneId, canSplitPane]);

    return (
      <div
        data-testid="terminal-stage-shell"
        data-terminal-shell-skin={terminalShellSkin}
        style={{
          position: "absolute",
          top: `${Math.max(0, Math.floor(terminalChromeTopPx))}px`,
          left: 0,
          right: 0,
          bottom: `${terminalChromeBottomPx}px`,
          display: "flex",
        }}
      >
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
            margin: workspaceStage ? 0 : paneProfile.stage.outerMargin,
            borderRadius: paneProfile.stage.containerRadius,
            backgroundColor: splitVisible
              ? "transparent"
              : "var(--zterm-stage-bg)",
            overflow: "hidden",
            borderWidth: "0px",
            borderStyle: "none",
            position: "relative",
            overscrollBehaviorY: "contain",
          }}
        >
          {interactiveSession || stageSlots.length > 0 ? (
            <PaneStage
              platform={panePlatform ?? "phone"}
              splitVisible={splitVisible}
              slots={stageSlots}
              splitTree={workspaceStage || splitVisible ? splitTree : undefined}
              quadLayout={quadLayout}
              quadMainPaneIds={quadMainPaneIds}
              previewRailBottomReservePx={previewRailBottomReservePx}
              onSelectPreviewRailPane={onSelectPreviewRailPane}
              onSplitResize={onSplitResize}
              zoomedPaneId={zoomedPaneId}
              landscape={landscape}
              onActivatePane={onActivatePane}
              onPreviewRailAdd={onPreviewRailAdd}
              onPreviewRailReorder={onPreviewRailReorder}
              onQuadLayoutEdgeDrop={onQuadLayoutEdgeDrop}
              onVisiblePreviewPanesChange={onVisiblePreviewPanesChange}
            />
          ) : (
            <div
              style={{
                height: "100%",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                justifyContent: "center",
                color: "var(--zterm-stage-muted)",
                gap: "10px",
              }}
            >
              <div style={{ fontSize: "18px", fontWeight: 600 }}>
                No terminal attached
              </div>
              <div style={{ fontSize: "14px" }}>
                Go back to Connections and open a host card.
              </div>
            </div>
          )}
        </div>
      </div>
    );
  },
  (prev, next) =>
    terminalPageRenderedSessionUiKey(prev.interactiveSession) ===
      terminalPageRenderedSessionUiKey(next.interactiveSession) &&
    terminalPageRenderedSessionsUiKey(prev.renderedPaneSessions) ===
      terminalPageRenderedSessionsUiKey(next.renderedPaneSessions) &&
    prev.sessionBufferStore === next.sessionBufferStore &&
    prev.splitVisible === next.splitVisible &&
    prev.splitTree === next.splitTree &&
    prev.panePlatform === next.panePlatform &&
    prev.quadLayout === next.quadLayout &&
    prev.previewRailBottomReservePx === next.previewRailBottomReservePx &&
    (prev.quadMainPaneIds?.join('\0') ?? '') === (next.quadMainPaneIds?.join('\0') ?? '') &&
    prev.onSelectPreviewRailPane === next.onSelectPreviewRailPane &&
    prev.onSplitResize === next.onSplitResize &&
    prev.zoomedPaneId === next.zoomedPaneId &&
    prev.onSplitPane === next.onSplitPane &&
    prev.canSplitPane === next.canSplitPane &&
    prev.onTogglePaneZoom === next.onTogglePaneZoom &&
    prev.activePaneId === next.activePaneId &&
    prev.landscape === next.landscape &&
    prev.terminalChromeTopPx === next.terminalChromeTopPx &&
    prev.terminalChromeBottomPx === next.terminalChromeBottomPx &&
    resolveRenderedSessionsInputEpochKey(
      prev.inputResetEpochBySession,
      prev.renderedPaneSessions,
    ) ===
      resolveRenderedSessionsInputEpochKey(
        next.inputResetEpochBySession,
        next.renderedPaneSessions,
      ) &&
    prev.followResetEpoch === next.followResetEpoch &&
    prev.inputIntentFollowResetEpoch === next.inputIntentFollowResetEpoch &&
    prev.terminalKeyboardRequested === next.terminalKeyboardRequested &&
    prev.isAndroid === next.isAndroid &&
    prev.onResize === next.onResize &&
    prev.onTerminalInput === next.onTerminalInput &&
    prev.onTerminalWidthModeChange === next.onTerminalWidthModeChange &&
    prev.handleTerminalViewportChange === next.handleTerminalViewportChange &&
    prev.handleSwipeTab === next.handleSwipeTab &&
    prev.handleActiveTerminalActivateInput ===
      next.handleActiveTerminalActivateInput &&
    prev.focusNonce === next.focusNonce &&
    prev.terminalFontSize === next.terminalFontSize &&
    prev.terminalThemeId === next.terminalThemeId &&
    prev.terminalShellSkin === next.terminalShellSkin &&
    prev.terminalWidthMode === next.terminalWidthMode &&
    prev.absoluteLineNumbersVisible === next.absoluteLineNumbersVisible &&
    prev.copySelection === next.copySelection &&
    prev.onLongPressRow === next.onLongPressRow &&
    prev.onCopySelectionDismiss === next.onCopySelectionDismiss &&
    prev.visiblePaneEntries.every((entry, index) => (
      entry.content === next.visiblePaneEntries[index]?.content
      && entry.detachedToFloating === next.visiblePaneEntries[index]?.detachedToFloating
    )) &&
    prev.visiblePaneEntries
      .map((entry) => `${entry.pane.id}:${entry.session?.id || ""}`)
      .join("||") ===
      next.visiblePaneEntries
        .map((entry) => `${entry.pane.id}:${entry.session?.id || ""}`)
        .join("||") &&
    prev.onActivatePane === next.onActivatePane &&
    prev.onOpenPaneSessionPicker === next.onOpenPaneSessionPicker &&
    prev.onPreviewRailAdd === next.onPreviewRailAdd &&
    prev.onPreviewRailReorder === next.onPreviewRailReorder &&
    prev.onQuadLayoutEdgeDrop === next.onQuadLayoutEdgeDrop &&
    prev.onVisiblePreviewPanesChange === next.onVisiblePreviewPanesChange,
);

export type TerminalStageShellProps = ComponentProps<typeof TerminalStageShell>;
export { TerminalStageShell };
