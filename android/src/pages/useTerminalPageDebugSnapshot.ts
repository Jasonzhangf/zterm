import { useEffect, useRef } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import { registerClientDebugSnapshotSource } from '../lib/client-debug-snapshot';
import { getTwoFingerWheelDebugSnapshot } from '../lib/two-finger-wheel-debug-store';
import {
  toTerminalDebugSessionProjection,
  type TerminalDebugOverlayProps,
} from '../lib/plugin-debug-console/debug-console-contract';
import type { TerminalLayoutProfile } from '../lib/terminal-layout-profile';
import type { Session } from '../lib/types';

export interface UseTerminalPageDebugSnapshotParams {
  workspaceCandidate?: boolean;
  uiSessionId: string | null;
  uiSession: Session | null;
  interactiveSession: Session | null;
  sessionCount: number;
  renderedPaneCount: number;
  viewportMode: TerminalDebugOverlayProps['viewportMode'];
  getSessionDebugMetrics?: TerminalDebugOverlayProps['getSessionDebugMetrics'];
  debugOverlayVisible: boolean;
  setDebugOverlayVisible: Dispatch<SetStateAction<boolean>>;
  debugOverlayPos: { x: number; y: number };
  setDebugOverlayPos: Dispatch<SetStateAction<{ x: number; y: number }>>;
  debugOverlayDragRef: TerminalDebugOverlayProps['debugOverlayDragRef'];
  splitVisible: boolean;
  layoutProfile: TerminalLayoutProfile;
  landscape: boolean;
  quickBarCollapsed: boolean;
  headerTopInsetPx: number;
  quickBarHeight: number;
  terminalChromeBottomPx: number;
  shellHeight: number;
  rawShellHeight: number;
  keyboardInset: number;
  keyboardViewportAlreadyResized: boolean;
  effectiveKeyboardLiftPx: number;
  terminalKeyboardRequested: boolean;
  quickBarEditorFocused: boolean;
  terminalImeActive: boolean;
  terminalImeLiftPx: number;
  quickBarShellKeyboardLiftPx: number;
  terminalBottomChromeLiftPx: number;
  terminalStageBottomPx: number;
  visualViewportDebugHeight: number;
  visualViewportDebugWidth: number;
  visualViewportDebugOffsetTop: number;
  currentLayoutViewportDebugHeight: number;
  connectionIssueVisible: boolean;
  isAndroid: boolean;
  terminalWidthMode: string;
  copySelection: TerminalDebugOverlayProps['copySelection'];
  sessionDrawerOpen: boolean;
  sessionDrawerDebug: {
    lastEvent: string;
    eventSeq: number;
    callbackSeq: number;
    pageCallbackSeq: number;
  };
  sessionPickerDebugMode: string | null;
  getRemoteWindowInputDebug: TerminalDebugOverlayProps['getRemoteWindowInputDebug'];
}

export function useTerminalPageDebugSnapshot(
  params: UseTerminalPageDebugSnapshotParams,
): TerminalDebugOverlayProps {
  const {
    uiSessionId,
    uiSession,
    interactiveSession,
    sessionCount,
    renderedPaneCount,
    viewportMode,
    getSessionDebugMetrics,
    debugOverlayVisible,
    setDebugOverlayVisible,
    debugOverlayPos,
    setDebugOverlayPos,
    debugOverlayDragRef,
    splitVisible,
    layoutProfile,
    landscape,
    quickBarCollapsed,
    headerTopInsetPx,
    quickBarHeight,
    terminalChromeBottomPx,
    shellHeight,
    rawShellHeight,
    keyboardInset,
    keyboardViewportAlreadyResized,
    effectiveKeyboardLiftPx,
    terminalKeyboardRequested,
    quickBarEditorFocused,
    terminalImeActive,
    terminalImeLiftPx,
    quickBarShellKeyboardLiftPx,
    terminalBottomChromeLiftPx,
    terminalStageBottomPx,
    visualViewportDebugHeight,
    visualViewportDebugWidth,
    visualViewportDebugOffsetTop,
    currentLayoutViewportDebugHeight,
    connectionIssueVisible,
    isAndroid,
    terminalWidthMode,
    copySelection,
    sessionDrawerOpen,
    sessionDrawerDebug,
    sessionPickerDebugMode,
    getRemoteWindowInputDebug,
  } = params;

  // Use a ref to hold the live snapshot lambda so the registration useEffect
  // never needs to re-run. The producer reads ref.current, which is kept fresh
  // every render. This decouples the snapshot source from all reactive deps,
  // stopping the 27-item useEffect dep chain that fires on every keyboard/tick change.
  const terminalPageSnapshotProducerRef = useRef<() => Record<string, unknown>>(() => ({}));
  terminalPageSnapshotProducerRef.current = () => ({
    activeSessionId: uiSessionId,
    activeSessionState: uiSession?.state || null,
    activeSessionRoute: {
      resolvedPath: uiSession?.resolvedPath || null,
      resolvedRelayTransport: uiSession?.resolvedRelayTransport || null,
      resolvedEndpoint: uiSession?.resolvedEndpoint || null,
      selectedIcePair: uiSession?.selectedIcePair || null,
      lastConnectStage: uiSession?.lastConnectStage || null,
      lastError: uiSession?.lastError || null,
    },
    sessionCount,
    splitVisible,
    layoutProfile,
    headerTopInsetPx,
    quickBarHeight,
    terminalChromeBottomPx,
    shellHeight,
    layoutViewportHeight: shellHeight,
    keyboardInset,
    keyboardViewportAlreadyResized,
    effectiveKeyboardLiftPx,
    terminalKeyboardRequested,
    quickBarEditorFocused,
    terminalImeActive,
    terminalImeLiftPx,
    quickBarShellKeyboardLiftPx,
    terminalBottomChromeLiftPx,
    terminalStageBottomPx,
    connectionIssueVisible,
    isAndroid,
    widthMode: terminalWidthMode,
  });

  // A hidden candidate coexists with the live page until all hosts acknowledge.
  // React releases the previous owner before promoting the retained candidate.
  useEffect(() => {
    if (params.workspaceCandidate) return;
    return registerClientDebugSnapshotSource('terminal-page', () => terminalPageSnapshotProducerRef.current());
  }, [params.workspaceCandidate]);

  return {
    visible: debugOverlayVisible,
    session: toTerminalDebugSessionProjection(interactiveSession),
    visiblePaneCount: renderedPaneCount,
    viewportMode,
    wheelDebug: getTwoFingerWheelDebugSnapshot(),
    getSessionDebugMetrics,
    debugOverlayPos,
    debugOverlayDragRef,
    onClose: () => setDebugOverlayVisible(false),
    onMove: setDebugOverlayPos,
    keyboardInset,
    shellHeight,
    rawShellHeight,
    visualViewportHeight: visualViewportDebugHeight,
    visualViewportWidth: visualViewportDebugWidth,
    visualViewportOffsetTop: visualViewportDebugOffsetTop,
    currentLayoutViewportHeight: currentLayoutViewportDebugHeight,
    terminalKeyboardRequested,
    keyboardViewportAlreadyResized,
    containerHeightPx: undefined,
    viewportRows: undefined,
    effectiveKeyboardLiftPx,
    terminalImeLiftPx,
    quickBarShellKeyboardLiftPx,
    quickBarHeight,
    terminalChromeBottomPx: terminalStageBottomPx,
    layoutMode: layoutProfile.mode,
    landscape,
    splitVisible,
    quickBarCollapsed,
    copySelection,
    sessionDrawerDebug: {
      open: sessionDrawerOpen,
      lastEvent: sessionDrawerDebug.lastEvent,
      eventSeq: sessionDrawerDebug.eventSeq,
      callbackSeq: sessionDrawerDebug.callbackSeq,
      pageCallbackSeq: sessionDrawerDebug.pageCallbackSeq,
      pickerMode: sessionPickerDebugMode,
    },
    getRemoteWindowInputDebug,
  };
}
