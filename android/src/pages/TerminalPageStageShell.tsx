import { memo as ReactMemo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { PaneStage, TERMINAL_DRAWER_EDGE_SWIPE_START_PX, type PanePlatform, type PaneSlotDefinition, type SplitTreeNode, type SplitTreeTab, type SplitTreePlacement } from "@zterm/shared";
import { TerminalView } from "../components/TerminalView";
import { AmbientButton } from "../components/ambient";
import type { SessionRenderBufferStore } from "../lib/session-render-buffer-store";
import { TerminalTabSwipeSurface } from "../components/terminal/TerminalTabSwipeSurface";
import { TerminalPreviewGrid } from "../components/terminal/TerminalPreviewGrid";
import {
  beginTerminalTabSwipeGesture,
  createTerminalTabSwipeGestureState,
  resolveTerminalTabSwipeDirection,
  updateTerminalTabSwipeGesture,
} from "../lib/terminal-tab-swipe-gesture";
import type {
  JunctionPreviewCoordinate,
  JunctionPreviewLatticeV1,
} from "../lib/junction-preview-lattice";
import {
  beginSessionPreviewGesture,
  createSessionPreviewGestureState,
  resolveSessionPreviewGesture,
  updateSessionPreviewGesture,
} from "../lib/session-preview-gesture";
import { resolveTerminalOrientation } from "../lib/terminal-viewport-metrics";
import {
  resolveTerminalLayoutProfile,
  type TerminalSessionGroupLayoutAxis,
} from "../lib/terminal-layout-profile";
import type { TerminalShellSkin } from "../lib/bridge-settings";
import { getServerIdentityTone, resolveServerDisplayName, resolveServerIdentityKey } from "../lib/server-identity";
import type { TerminalSessionGroupSlotName, TerminalSessionGroupViewportProjection } from "../lib/session-group-viewport";
import type { TerminalSessionDrawerItem } from "../lib/plugin-session-drawer/session-drawer-contract";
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
  const [thumbSize, setThumbSize] = useState<{ width: number; height: number }>({
    width: 117,
    height: 163,
  });
  const [bufferCols, setBufferCols] = useState<number>(
    () => sessionBufferStore?.getSnapshot(sessionId)?.buffer.cols || 80,
  );

  useLayoutEffect(() => {
    if (!scaled) return;
    const node = outerRef.current;
    if (!node) return;
    const measure = () => {
      const rect = node.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const width = Math.round(rect.width);
      const height = Math.round(rect.height);
      setThumbSize((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [scaled]);

  useEffect(() => {
    if (!scaled || !sessionBufferStore) return;
    const syncCols = () => {
      const nextCols = sessionBufferStore.getSnapshot(sessionId)?.buffer.cols || 80;
      setBufferCols((prev) => (prev === nextCols ? prev : nextCols));
    };
    syncCols();
    return sessionBufferStore.subscribe(sessionId, syncCols);
  }, [scaled, sessionBufferStore, sessionId]);

  const effectiveCols = Math.max(40, bufferCols || 80);
  const charWidthPx = Math.max(6, fontSize * 0.62);
  const virtualW = Math.min(1200, Math.max(360, Math.ceil(effectiveCols * charWidthPx + 16)));
  const scale = thumbSize.width > 0 ? Math.min(1, thumbSize.width / virtualW) : 1;
  const virtualH = thumbSize.height > 0 && scale > 0
    ? Math.ceil(thumbSize.height / scale)
    : thumbSize.height;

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
        data-preview-scale={scaled ? scale.toFixed(4) : undefined}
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
        {children}
      </div>
    </div>
  );
}

const TerminalStageShell = ReactMemo(
  function TerminalStageShell({
    interactiveSession,
    sessionBufferStore,
    renderedPaneSessions,
    sessionGroupViewport,
    sessionGroupLayoutAxis = "vertical",
    visiblePaneEntries,
    splitVisible,
    splitTree,
    panePlatform,
    quadLayout,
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
    onActivateSession,
    onTerminalFocusOwnerActivate,
    focusNonce,
    terminalFontSize,
    terminalThemeId,
    terminalShellSkin = "light",
    terminalWidthMode,
    allowSessionDrawerSwipe = false,
    absoluteLineNumbersVisible,
    copySelection,
    onLongPressRow,
    onCopySelectionDismiss,
    sessionPreviewOpen = false,
    sessionPreviewLattice,
    sessionPreviewFocus,
    sessionPreviewCandidates = [],
    sessionPreviewSlotMenuCandidates = [],
    sessionPreviewSideEdge,
    sessionPreviewViewportWidth,
    sessionPreviewViewportHeight,
    onOpenSessionPreview,
    onCloseSessionPreview,
    onPreviewFocusChange,
    onSetPreviewCell,
    onClearPreviewCell,
    onCycleSession,
    onPinchVerticalCwdStep,
    onOpenSessionDrawer,
    onPreviewRailAdd,
    onPreviewRailReorder,
    onVisiblePreviewPanesChange,
  }: {
    interactiveSession: Session | null;
    sessionBufferStore?: SessionRenderBufferStore | null;
    renderedPaneSessions: Session[];
    sessionGroupViewport?: TerminalSessionGroupViewportProjection<Session> | null;
    sessionGroupLayoutAxis?: TerminalSessionGroupLayoutAxis;
    visiblePaneEntries: {
      pane: AndroidWorkspacePane;
      paneIndex: number;
      session: Session | null;
      content?: React.ReactNode;
      actions?: React.ReactNode;
      mountKey?: string;
    }[];
    splitVisible: boolean;
    splitTree?: SplitTreeNode<SplitTreeTab>;
    panePlatform?: PanePlatform;
    quadLayout?: 'left' | 'bottom';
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
    onActivateSession?: (sessionId: string, sourceSlot?: TerminalSessionGroupSlotName) => void;
    onTerminalFocusOwnerActivate?: () => void;
    focusNonce: number;
    terminalFontSize: number;
    terminalThemeId?: string;
    terminalShellSkin?: TerminalShellSkin;
    terminalWidthMode: TerminalWidthMode;
    allowSessionDrawerSwipe?: boolean;
    absoluteLineNumbersVisible: boolean;
    copySelection: CopySelectionState;
    onLongPressRow: (
      sessionId: string,
      rowIndex: number,
      clientX: number,
      clientY: number,
    ) => void;
    onCopySelectionDismiss?: () => void;
    sessionPreviewOpen?: boolean;
    sessionPreviewLattice?: JunctionPreviewLatticeV1 | null;
    sessionPreviewFocus?: JunctionPreviewCoordinate | null;
    sessionPreviewCandidates?: Session[];
    sessionPreviewSlotMenuCandidates?: TerminalSessionDrawerItem[];
    sessionPreviewSideEdge?: 'left' | 'right';
    sessionPreviewViewportWidth?: number;
    sessionPreviewViewportHeight?: number;
    onOpenSessionPreview?: () => void;
    onCloseSessionPreview?: () => void;
    onPreviewFocusChange?: (coordinate: JunctionPreviewCoordinate) => void;
    onSetPreviewCell?: (coordinate: JunctionPreviewCoordinate, sessionId: string) => void;
    onClearPreviewCell?: (coordinate: JunctionPreviewCoordinate) => void;
    onCycleSession?: (direction: 'next' | 'previous') => void;
    onPinchVerticalCwdStep?: (direction: 'next' | 'previous') => void;
    onOpenSessionDrawer?: () => void;
    onPreviewRailAdd?: (edge: 'start' | 'end') => void;
    onPreviewRailReorder?: (fromPaneId: string, toPaneId: string) => void;
    onVisiblePreviewPanesChange?: (visiblePaneIds: ReadonlySet<string>) => void;
  }) {
    const previewGestureRef = useRef(createSessionPreviewGestureState());
    const drawerGestureRef = useRef(createTerminalTabSwipeGestureState());
    const drawerGestureStartRef = useRef<{ x: number; y: number } | null>(null);
    const landscape =
      typeof window !== "undefined"
        ? resolveTerminalOrientation() === "landscape"
        : false;
    const [slideSlot, setSlideSlot] = useState<TerminalSessionGroupSlotName | null>(null);
    const slideTimerRef = useRef<number | null>(null);
    const [splitMenuPaneId, setSplitMenuPaneId] = useState<string | null>(null);
    useEffect(() => { setSplitMenuPaneId(null); }, [activePaneId, zoomedPaneId]);
    useEffect(() => {
      if (!splitMenuPaneId) return;
      const dismiss = (event: KeyboardEvent) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        setSplitMenuPaneId(null);
      };
      document.addEventListener('keydown', dismiss, true);
      return () => document.removeEventListener('keydown', dismiss, true);
    }, [splitMenuPaneId]);
    const sessionGroupVisible = Boolean(
      !splitVisible &&
        !landscape &&
        sessionGroupViewport?.slots.center,
    );
    const paneProfile = useMemo(
      () => resolveTerminalLayoutProfile({
        splitVisible,
        landscape,
        sessionGroupVisible,
        sessionGroupAxis: sessionGroupLayoutAxis,
      }),
      [landscape, sessionGroupLayoutAxis, sessionGroupVisible, splitVisible],
    );

    const sessionGroup = useMemo(() => {
      if (!sessionGroupVisible || !sessionGroupViewport?.slots.center) {
        return null;
      }
      return {
        top: sessionGroupViewport.slots.top,
        center: sessionGroupViewport.slots.center,
        bottom: sessionGroupViewport.slots.bottom,
        visible: sessionGroupViewport.visible,
      };
    }, [sessionGroupViewport, sessionGroupVisible]);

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
          enabled={allowSessionDrawerSwipe || terminalWidthMode !== "mirror-fixed"}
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
            reserveRightEdgeSwipe={Boolean(onOpenSessionPreview && sessionPreviewCandidates.length > 0)}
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
        allowSessionDrawerSwipe,
        copySelection,
        onLongPressRow,
        onCopySelectionDismiss,
        sessionPreviewCandidates.length,
        onOpenSessionPreview,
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
            content: undefined,
            actions: undefined,
            mountKey: undefined,
          }));
      return entries.map(({ pane, paneIndex, session, content, actions, mountKey }) => {
        const sessionIsActive = Boolean(session && session.id === interactiveSession?.id && (!splitVisible || pane.id === activePaneId));
        return {
          id: pane.id,
          mountKey,
          title: `Pane ${paneIndex + 1}`,
          size: pane.size ?? 1,
          isActive: splitVisible || actions ? pane.id === activePaneId : sessionIsActive,
          activeTabId: session?.id ?? null,
          tabIds: session ? [session.id] : [],
          render: () => {
            if (content != null) return <>{content}{actions}</>;
            if (!session) {
              return (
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
                    fontWeight: 800,
                  }}
                >
                  <span style={{ color: "var(--zterm-stage-text)" }}>Pane {paneIndex + 1}</span>
                  <span>选择 session</span>
                </AmbientButton>
              );
            }
            return (
              <div
                data-testid="terminal-pane-shell"
                data-pane-id={pane.id}
                onPointerDown={() => {
                  if (quadLayout && pane.id !== activePaneId) return;
                  onTerminalFocusOwnerActivate?.();
                  onActivatePane?.(pane.id);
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
                      <svg aria-hidden="true" width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="2" y="3" width="16" height="14" rx="2"/><path d="M10 3v14"/></svg>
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
            );
          },
        };
      });
    }, [activePaneId, interactiveSession?.id, onActivatePane, onOpenPaneSessionPicker, onTerminalFocusOwnerActivate, paneProfile.stage.paneRadius, quadLayout, renderedPaneSessions, renderTerminal, sessionBufferStore, splitVisible, terminalFontSize, visiblePaneEntries, onSplitPane, onTogglePaneZoom, zoomedPaneId, splitTree, splitMenuPaneId, canSplitPane]);

    const activateSessionGroupSlot = useCallback((session: Session, slot: TerminalSessionGroupSlotName) => {
      if (slot === "center") {
        onActivateSession?.(session.id, slot);
        return;
      }
      if (slideTimerRef.current !== null) {
        window.clearTimeout(slideTimerRef.current);
      }
      setSlideSlot(slot);
      slideTimerRef.current = window.setTimeout(() => {
        slideTimerRef.current = null;
        setSlideSlot(null);
        onActivateSession?.(session.id, slot);
      }, 180);
    }, [onActivateSession]);

    useEffect(() => {
      return () => {
        if (slideTimerRef.current !== null) {
          window.clearTimeout(slideTimerRef.current);
          slideTimerRef.current = null;
        }
      };
    }, []);

    const renderSessionGroupPeek = useCallback(
      (session: Session | null, slot: "top" | "bottom", visible: boolean) => {
        if (!visible || !session) {
          return null;
        }
        const sideLabel = sessionGroupLayoutAxis === "horizontal"
          ? (slot === "top" ? "左侧" : "右侧")
          : (slot === "top" ? "上方" : "下方");
        const serverTone = getServerIdentityTone(session);
        const serverKey = resolveServerIdentityKey(session);
        const serverLabel = resolveServerDisplayName(session);
        const title = session.customName || session.title || session.sessionName || session.id;
        const detail = session.sessionName || session.title || session.id;
        return (
        <AmbientButton
          type="button"
          data-testid={`terminal-session-group-peek-${slot}`}
          data-server-key={serverKey}
          onClick={() => { if (session) activateSessionGroupSlot(session, slot); }}
          disabled={!session}
          style={{
            height: sessionGroupLayoutAxis === "horizontal" ? "100%" : "13%",
            minHeight: sessionGroupLayoutAxis === "horizontal" ? 0 : "42px",
            maxHeight: sessionGroupLayoutAxis === "horizontal" ? "none" : "62px",
            width: sessionGroupLayoutAxis === "horizontal" ? "clamp(92px, 13vw, 136px)" : "100%",
            minWidth: sessionGroupLayoutAxis === "horizontal" ? "92px" : undefined,
            maxWidth: sessionGroupLayoutAxis === "horizontal" ? "136px" : undefined,
            border: `1px solid ${serverTone.lightCardBorder}`,
            borderRadius: "14px",
            background: serverTone.previewBackground,
            color: "var(--zterm-stage-text)",
            display: "flex",
            flexDirection: "column",
            alignItems: "stretch",
            justifyContent: "center",
            gap: sessionGroupLayoutAxis === "horizontal" ? "9px" : "5px",
            padding: sessionGroupLayoutAxis === "horizontal" ? "68px 10px 26px" : "7px 10px",
            textAlign: "left",
            boxSizing: "border-box",
            overflow: "hidden",
            touchAction: "manipulation",
            opacity: 1,
          }}
        >
          <span
              style={{
                display: "flex",
                flexDirection: sessionGroupLayoutAxis === "horizontal" ? "column" : "row",
                alignItems: sessionGroupLayoutAxis === "horizontal" ? "flex-start" : "baseline",
                gap: sessionGroupLayoutAxis === "horizontal" ? "6px" : "7px",
                minWidth: 0,
              }}
            >
              <span
                style={{
                  flexShrink: 0,
                  fontSize: "10px",
                  fontWeight: 800,
                  letterSpacing: "0.08em",
                  textTransform: "uppercase",
                  color: serverTone.previewText,
                }}
              >
                {sideLabel}
              </span>
              <span
              style={{
                minWidth: 0,
                fontSize: sessionGroupLayoutAxis === "horizontal" ? "15px" : "13px",
                fontWeight: 820,
                color: "var(--zterm-stage-text)",
                whiteSpace: sessionGroupLayoutAxis === "horizontal" ? "normal" : "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
                wordBreak: sessionGroupLayoutAxis === "horizontal" ? "break-word" : undefined,
                display: sessionGroupLayoutAxis === "horizontal" ? "-webkit-box" : undefined,
                WebkitBoxOrient: sessionGroupLayoutAxis === "horizontal" ? "vertical" : undefined,
                WebkitLineClamp: sessionGroupLayoutAxis === "horizontal" ? 2 : undefined,
                lineHeight: sessionGroupLayoutAxis === "horizontal" ? 1.12 : undefined,
                }}
              >
                {title}
              </span>
            </span>
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: "6px",
              minWidth: 0,
            }}
          >
            <span
              style={{
                width: "8px",
                height: "8px",
                borderRadius: "999px",
                background: serverTone.accent,
                flexShrink: 0,
              }}
            />
            <span
              style={{
                minWidth: 0,
                fontSize: sessionGroupLayoutAxis === "horizontal" ? "10.5px" : "9.5px",
                color: serverTone.previewText,
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {serverLabel}
            </span>
          </span>
          <span
            style={{
              fontSize: sessionGroupLayoutAxis === "horizontal" ? "10.5px" : "9.5px",
              color: "var(--zterm-stage-muted)",
              whiteSpace: sessionGroupLayoutAxis === "horizontal" ? "normal" : "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
              wordBreak: sessionGroupLayoutAxis === "horizontal" ? "break-word" : undefined,
              display: sessionGroupLayoutAxis === "horizontal" ? "-webkit-box" : undefined,
              WebkitBoxOrient: sessionGroupLayoutAxis === "horizontal" ? "vertical" : undefined,
              WebkitLineClamp: sessionGroupLayoutAxis === "horizontal" ? 2 : undefined,
              lineHeight: sessionGroupLayoutAxis === "horizontal" ? 1.18 : undefined,
            }}
          >
            {detail}
          </span>
        </AmbientButton>
      );
      },
      [activateSessionGroupSlot, sessionGroupLayoutAxis],
    );

    const sessionGroupContainerTransform = sessionGroupLayoutAxis === "horizontal"
      ? slideSlot === "top"
        ? "translateX(calc(100% - 76px))"
        : slideSlot === "bottom"
          ? "translateX(calc(-100% + 76px))"
          : "translateX(0)"
      : slideSlot === "top"
        ? "translateY(calc(100% - 76px))"
        : slideSlot === "bottom"
          ? "translateY(calc(-100% + 76px))"
          : "translateY(0)";

    return (
      <div
        data-testid="terminal-stage-shell"
        data-terminal-shell-skin={terminalShellSkin}
        onTouchStartCapture={(event) => {
          const touch = event.touches[0];
          const width = window.visualViewport?.width || window.innerWidth || 0;
          drawerGestureStartRef.current = null;
          drawerGestureRef.current = createTerminalTabSwipeGestureState();
          if (touch && onOpenSessionDrawer && touch.clientX <= TERMINAL_DRAWER_EDGE_SWIPE_START_PX) {
            drawerGestureStartRef.current = { x: touch.clientX, y: touch.clientY };
            drawerGestureRef.current = beginTerminalTabSwipeGesture(touch.clientX, touch.clientY);
            previewGestureRef.current = createSessionPreviewGestureState();
            return;
          }
          if (sessionPreviewOpen || !onOpenSessionPreview || sessionPreviewCandidates.length === 0) {
            previewGestureRef.current = createSessionPreviewGestureState();
            return;
          }
          previewGestureRef.current = touch
            ? beginSessionPreviewGesture(touch.clientX, touch.clientY, width)
            : createSessionPreviewGestureState();
        }}
        onTouchMoveCapture={(event) => {
          const touch = event.touches[0];
          if (!touch) return;
          if (drawerGestureStartRef.current) {
            drawerGestureRef.current = updateTerminalTabSwipeGesture(
              drawerGestureRef.current,
              touch.clientX,
              touch.clientY,
            );
            const drawerGesture = drawerGestureRef.current;
            if (drawerGesture.axis === 'horizontal' && drawerGesture.deltaX > 0) {
              event.preventDefault();
              event.stopPropagation();
            }
          }
          previewGestureRef.current = updateSessionPreviewGesture(
            previewGestureRef.current,
            touch.clientX,
            touch.clientY,
          );
          const state = previewGestureRef.current;
          if (state.armed && state.axis === 'horizontal' && state.currentX < state.startX) {
            event.preventDefault();
            event.stopPropagation();
          }
        }}
        onTouchEndCapture={(event) => {
          const drawerDirection = drawerGestureStartRef.current
            ? resolveTerminalTabSwipeDirection(drawerGestureRef.current)
            : null;
          drawerGestureStartRef.current = null;
          drawerGestureRef.current = createTerminalTabSwipeGestureState();
          if (drawerDirection === 'previous') {
            event.preventDefault();
            event.stopPropagation();
            previewGestureRef.current = createSessionPreviewGestureState();
            onOpenSessionDrawer?.();
            return;
          }
          const intent = resolveSessionPreviewGesture(previewGestureRef.current);
          previewGestureRef.current = createSessionPreviewGestureState();
          if (intent === 'open-preview') onOpenSessionPreview?.();
        }}
        onTouchCancelCapture={() => {
          drawerGestureStartRef.current = null;
          drawerGestureRef.current = createTerminalTabSwipeGestureState();
          previewGestureRef.current = createSessionPreviewGestureState();
        }}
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
          {sessionPreviewOpen && sessionPreviewLattice && sessionPreviewFocus ? (
            <TerminalPreviewGrid
              lattice={sessionPreviewLattice}
              focus={sessionPreviewFocus}
              candidates={sessionPreviewCandidates}
              slotMenuCandidates={sessionPreviewSlotMenuCandidates}
              sessionBufferStore={sessionBufferStore}
              fontSize={terminalFontSize}
              themeId={terminalThemeId}
              viewportWidth={sessionPreviewViewportWidth}
              viewportHeight={sessionPreviewViewportHeight}
              sideEdge={sessionPreviewSideEdge}
              onFocusChange={(coordinate) => onPreviewFocusChange?.(coordinate)}
              onSetCell={(coordinate, sessionId) => onSetPreviewCell?.(coordinate, sessionId)}
              onClearCell={(coordinate) => onClearPreviewCell?.(coordinate)}
              onCycleSession={onCycleSession}
              onPinchVerticalCwdStep={onPinchVerticalCwdStep}
              onClose={() => onCloseSessionPreview?.()}
            />
          ) : sessionGroup ? (
            <div
              data-testid="terminal-session-group-stage"
              data-layout-mode={paneProfile.mode}
              style={{
                height: "100%",
                minHeight: 0,
                display: "flex",
                flexDirection: sessionGroupLayoutAxis === "horizontal" ? "row" : "column",
                gap: "7px",
                padding: sessionGroupLayoutAxis === "horizontal" ? "0" : "24px 0 0",
                boxSizing: "border-box",
                transform: sessionGroupContainerTransform,
                transition: slideSlot ? "transform 180ms ease-out" : "none",
              }}
            >
              {renderSessionGroupPeek(sessionGroup.top, "top", sessionGroup.visible.top)}
              <div
                data-testid="terminal-session-group-center"
                style={{
                  flex: "1 1 auto",
                  minHeight: 0,
                  position: "relative",
                  overflow: "hidden",
                  borderWidth: "0px",
                  borderStyle: "none",
                  borderRadius: paneProfile.stage.paneRadius,
                  backgroundColor: "var(--zterm-stage-bg)",
                }}
              >
                {onSplitPane && stageSlots[0]
                  ? stageSlots[0].render()
                  : renderTerminal(sessionGroup.center, true, `group-center:${sessionGroup.center.id}`)}
              </div>
              {renderSessionGroupPeek(sessionGroup.bottom, "bottom", sessionGroup.visible.bottom)}
            </div>
          ) : interactiveSession || stageSlots.length > 0 ? (
            <PaneStage
              platform={panePlatform ?? "phone"}
              splitVisible={splitVisible}
              slots={stageSlots}
              splitTree={workspaceStage || splitVisible ? splitTree : undefined}
              quadLayout={quadLayout}
              onSplitResize={onSplitResize}
              zoomedPaneId={zoomedPaneId}
              landscape={landscape}
              onActivatePane={onActivatePane}
              onPreviewRailAdd={onPreviewRailAdd}
              onPreviewRailReorder={onPreviewRailReorder}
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
              <div style={{ fontSize: "18px", fontWeight: 700 }}>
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
    terminalPageRenderedSessionsUiKey([
      prev.sessionGroupViewport?.slots.top,
      prev.sessionGroupViewport?.slots.center,
      prev.sessionGroupViewport?.slots.bottom,
    ].filter((session): session is Session => Boolean(session))) ===
      terminalPageRenderedSessionsUiKey([
        next.sessionGroupViewport?.slots.top,
        next.sessionGroupViewport?.slots.center,
        next.sessionGroupViewport?.slots.bottom,
      ].filter((session): session is Session => Boolean(session))) &&
    prev.sessionGroupViewport?.visible.top === next.sessionGroupViewport?.visible.top &&
    prev.sessionGroupViewport?.visible.bottom === next.sessionGroupViewport?.visible.bottom &&
    prev.sessionGroupLayoutAxis === next.sessionGroupLayoutAxis &&
    prev.splitVisible === next.splitVisible &&
    prev.splitTree === next.splitTree &&
    prev.panePlatform === next.panePlatform &&
    prev.quadLayout === next.quadLayout &&
    prev.onSplitResize === next.onSplitResize &&
    prev.zoomedPaneId === next.zoomedPaneId &&
    prev.onSplitPane === next.onSplitPane &&
    prev.canSplitPane === next.canSplitPane &&
    prev.onTogglePaneZoom === next.onTogglePaneZoom &&
    prev.activePaneId === next.activePaneId &&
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
    prev.onActivateSession === next.onActivateSession &&
    prev.focusNonce === next.focusNonce &&
    prev.terminalFontSize === next.terminalFontSize &&
    prev.terminalThemeId === next.terminalThemeId &&
    prev.terminalShellSkin === next.terminalShellSkin &&
    prev.terminalWidthMode === next.terminalWidthMode &&
    prev.allowSessionDrawerSwipe === next.allowSessionDrawerSwipe &&
    prev.absoluteLineNumbersVisible === next.absoluteLineNumbersVisible &&
    prev.copySelection === next.copySelection &&
    prev.onLongPressRow === next.onLongPressRow &&
    prev.onCopySelectionDismiss === next.onCopySelectionDismiss &&
    prev.sessionPreviewOpen === next.sessionPreviewOpen &&
    prev.sessionPreviewLattice === next.sessionPreviewLattice &&
    prev.sessionPreviewFocus?.col === next.sessionPreviewFocus?.col &&
    prev.sessionPreviewFocus?.row === next.sessionPreviewFocus?.row &&
    prev.sessionPreviewSideEdge === next.sessionPreviewSideEdge &&
    prev.sessionPreviewViewportWidth === next.sessionPreviewViewportWidth &&
    prev.sessionPreviewViewportHeight === next.sessionPreviewViewportHeight &&
    terminalPageRenderedSessionsUiKey(prev.sessionPreviewCandidates || []) ===
      terminalPageRenderedSessionsUiKey(next.sessionPreviewCandidates || []) &&
    (prev.sessionPreviewSlotMenuCandidates || [])
      .map((candidate) => `${candidate.id}:${candidate.title}:${candidate.hostKey || ""}:${candidate.sessionName || ""}`)
      .join("||") ===
      (next.sessionPreviewSlotMenuCandidates || [])
        .map((candidate) => `${candidate.id}:${candidate.title}:${candidate.hostKey || ""}:${candidate.sessionName || ""}`)
        .join("||") &&
    prev.onOpenSessionPreview === next.onOpenSessionPreview &&
    prev.onCloseSessionPreview === next.onCloseSessionPreview &&
    prev.onPreviewFocusChange === next.onPreviewFocusChange &&
    prev.onSetPreviewCell === next.onSetPreviewCell &&
    prev.onClearPreviewCell === next.onClearPreviewCell &&
    prev.onOpenSessionDrawer === next.onOpenSessionDrawer &&
    prev.visiblePaneEntries.every((entry, index) => entry.content === next.visiblePaneEntries[index]?.content) &&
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
    prev.onVisiblePreviewPanesChange === next.onVisiblePreviewPanesChange,
);

export type TerminalStageShellProps = ComponentProps<typeof TerminalStageShell>;
export { TerminalStageShell };
