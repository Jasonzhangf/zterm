import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { getBrowserStorage } from '../lib/browser-storage';
import {
  isDagpipeNativeCapable,
  runDagpipePhase5PreviewLattice,
} from '../lib/dagpipe-native-client';
import {
  JUNCTION_PREVIEW_HEADER_HEIGHT_PX,
  resolveJunctionPreviewLayout,
} from '../lib/junction-preview-layout';
import {
  clearJunctionPreviewCell,
  createEmptyJunctionPreviewLattice,
  findJunctionPreviewCellBySessionId,
  findNearestJunctionPreviewCell,
  projectJunctionPreviewLiveIds,
  readJunctionPreviewLattice,
  replaceJunctionPreviewFocusCell,
  resolveJunctionPreviewCell,
  setJunctionPreviewCell,
  writeJunctionPreviewLattice,
  type JunctionPreviewCoordinate,
  type JunctionPreviewLatticeV1,
  type JunctionPreviewTarget,
} from '../lib/junction-preview-lattice';
import {
  resolveCyclePreviewSession,
  resolvePinchVerticalCwdStep,
} from '../lib/junction-preview-navigation';
import type {
  TerminalSessionGroupSlotIds,
  TerminalSessionGroupSlotName,
} from '../lib/session-group-viewport';
import type { Host, Session, SessionGroupHistory } from '../lib/types';
import type { TerminalDialogPayload } from './useTerminalRemoteScreenshotDomain';

const PREVIEW_NEIGHBOR_DELTAS = [
  { col: -1, row: 0 },
  { col: 1, row: 0 },
  { col: 0, row: -1 },
  { col: 0, row: 1 },
] as const;

type DrawerRemoteSessionTarget = {
  name: string;
  bridgeHost: string;
  bridgePort: number;
  daemonHostId?: string;
  relayHostId?: string;
  authToken?: string;
  relayEndpointCandidates?: SessionGroupHistory['relayEndpointCandidates'];
  transportMode?: Host['transportMode'];
  sessionNames: string[];
  terminalBackend?: Host['terminalBackend'];
  expectedSessionIdentity?: string;
};

export interface UseTerminalSessionPreviewDomainOptions {
  sessions: Session[];
  activeSession: Session | null;
  uiSessionId: string | null;
  renderedPaneSessions: Session[];
  viewportWidth: number;
  currentLayoutViewportHeight: number;
  terminalFontSize: number;
  keyboardInset: number;
  terminalKeyboardRequestedRef: MutableRefObject<boolean>;
  effectiveSessionGroupSlotIds: TerminalSessionGroupSlotIds;
  sessionGroupFocusSlot: TerminalSessionGroupSlotName;
  setSessionGroupSlotIds: (slots: TerminalSessionGroupSlotIds) => void;
  setSessionGroupFocusSlot: (slot: TerminalSessionGroupSlotName) => void;
  drawerRemoteSessionsRef: MutableRefObject<{
    items: Array<{ id: string; cwd?: string }>;
    targets: Map<string, { target: DrawerRemoteSessionTarget; sessionName: string }>;
  }>;
  drawerRemoteSessionsItems: Array<{ id: string; cwd?: string }>;
  onOpenDrawerRemoteSession?: (
    target: DrawerRemoteSessionTarget,
    sessionName: string,
    options?: { activate?: boolean; navigate?: boolean },
  ) => string | null | undefined | void;
  onSwitchSessionFromChrome: (sessionId: string) => void;
  showDialog: (dialog: TerminalDialogPayload) => void;
}

export function useTerminalSessionPreviewDomain({
  sessions,
  activeSession,
  uiSessionId,
  renderedPaneSessions,
  viewportWidth,
  currentLayoutViewportHeight,
  terminalFontSize,
  keyboardInset,
  terminalKeyboardRequestedRef,
  effectiveSessionGroupSlotIds,
  sessionGroupFocusSlot,
  setSessionGroupSlotIds,
  setSessionGroupFocusSlot,
  drawerRemoteSessionsRef,
  drawerRemoteSessionsItems,
  onOpenDrawerRemoteSession,
  onSwitchSessionFromChrome,
  showDialog,
}: UseTerminalSessionPreviewDomainOptions) {
  const initialSessionPreviewRead = useMemo(() => {
    const storage = getBrowserStorage();
    return storage
      ? readJunctionPreviewLattice(storage)
      : { status: 'empty' as const, lattice: createEmptyJunctionPreviewLattice() };
  }, []);
  const [sessionPreviewLattice, setSessionPreviewLattice] =
    useState<JunctionPreviewLatticeV1>(() =>
      initialSessionPreviewRead.status === 'invalid'
        ? createEmptyJunctionPreviewLattice()
        : initialSessionPreviewRead.lattice,
    );
  const [sessionPreviewOpen, setSessionPreviewOpen] = useState(false);
  const [sessionPreviewFocus, setSessionPreviewFocus] =
    useState<JunctionPreviewCoordinate>({ col: 0, row: 0 });
  const [sessionPreviewSideEdge, setSessionPreviewSideEdge] = useState<'left' | 'right'>('left');
  const sessionPreviewEntryRef = useRef<{
    activeSessionId: string | null;
    slotIds: TerminalSessionGroupSlotIds;
    focusSlot: TerminalSessionGroupSlotName;
  } | null>(null);
  const handleCancelSessionPreviewRef = useRef<(() => void) | null>(null);

  const showSessionPreviewError = useCallback(
    (message: string, detail?: string) => {
      showDialog({
        tone: 'error',
        title: '终端预览',
        message,
        detail,
      });
    },
    [showDialog],
  );

  useEffect(() => {
    if (initialSessionPreviewRead.status === 'invalid') {
      showSessionPreviewError('预览格子存储损坏，已回退为空。');
    }
  }, [initialSessionPreviewRead.status, showSessionPreviewError]);

  const sessionPreviewLayout = useMemo(
    () =>
      sessionPreviewOpen
        ? resolveJunctionPreviewLayout({
            viewportWidth: Math.max(1, viewportWidth),
            viewportHeight: Math.max(
              1,
              currentLayoutViewportHeight - JUNCTION_PREVIEW_HEADER_HEIGHT_PX,
            ),
            fontSize: Math.max(1, terminalFontSize),
            focus: sessionPreviewFocus,
            sideEdge: sessionPreviewSideEdge,
          })
        : null,
    [
      currentLayoutViewportHeight,
      sessionPreviewFocus,
      sessionPreviewOpen,
      sessionPreviewSideEdge,
      terminalFontSize,
      viewportWidth,
    ],
  );

  const sessionPreviewVisibleSessions = useMemo(() => {
    const layoutCells = sessionPreviewLayout?.visibleCells || [];
    const neighborCells = sessionPreviewOpen
      ? PREVIEW_NEIGHBOR_DELTAS.map((delta) => ({
          col: sessionPreviewFocus.col + delta.col,
          row: sessionPreviewFocus.row + delta.row,
        }))
      : [];
    const seen = new Set<string>();
    return [...layoutCells, ...neighborCells]
      .filter((cell) => {
        const key = `${cell.col}:${cell.row}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      })
      .map((cell) => resolveJunctionPreviewCell(sessionPreviewLattice, cell, sessions))
      .filter((session): session is NonNullable<typeof session> => Boolean(session));
  }, [sessionPreviewLayout, sessionPreviewLattice, sessionPreviewOpen, sessionPreviewFocus, sessions]);

  const sessionPreviewFocusSession = sessionPreviewOpen
    ? resolveJunctionPreviewCell(sessionPreviewLattice, sessionPreviewFocus, sessions)
    : null;

  useEffect(() => {
    if (!sessionPreviewOpen) {
      return;
    }
    if (sessionPreviewFocusSession) return;
    const fallbackCoordinate = findNearestJunctionPreviewCell(
      sessionPreviewLattice,
      sessionPreviewFocus,
      sessions,
    );
    const fallback = fallbackCoordinate
      ? resolveJunctionPreviewCell(sessionPreviewLattice, fallbackCoordinate, sessions)
      : null;
    if (!fallback) {
      handleCancelSessionPreviewRef.current?.();
      return;
    }
    if (fallbackCoordinate) setSessionPreviewFocus(fallbackCoordinate);
  }, [
    sessionPreviewOpen,
    sessionPreviewFocusSession,
    sessionPreviewLattice,
    sessionPreviewFocus,
    sessions,
  ]);

  const sessionPreviewCandidates = useMemo(
    () => sessions.filter((session) => session.state !== 'closed'),
    [sessions],
  );

  const livePaneSessionIds = useMemo(
    () =>
      projectJunctionPreviewLiveIds(
        renderedPaneSessions.map((session) => session.id),
        sessionPreviewVisibleSessions.map((session) => session.id),
        sessionPreviewOpen,
      ),
    [renderedPaneSessions, sessionPreviewOpen, sessionPreviewVisibleSessions],
  );

  const persistSessionPreviewLattice = useCallback(
    (next: JunctionPreviewLatticeV1) => {
      setSessionPreviewLattice(next);
      const storage = getBrowserStorage();
      if (!storage) {
        showSessionPreviewError('无法访问预览格子存储。');
        return;
      }
      const result = writeJunctionPreviewLattice(storage, next);
      if (!result.ok) showSessionPreviewError('保存预览格子失败。');
    },
    [showSessionPreviewError],
  );

  const previewDrawerSessions = useMemo(
    () => drawerRemoteSessionsItems.map((item) => ({ id: item.id, cwd: item.cwd })),
    [drawerRemoteSessionsItems],
  );

  const resolveSessionPreviewTargetFromDrawerSelection = useCallback(
    (sessionId: string): JunctionPreviewTarget | null => {
      const openSession = sessions.find(
        (candidate) => candidate.id === sessionId && candidate.state !== 'closed',
      );
      if (openSession) {
        return {
          sessionId: openSession.id,
          daemonHostId: openSession.daemonHostId,
          bridgeHost: openSession.bridgeHost,
          bridgePort: openSession.bridgePort,
          sessionName: openSession.sessionName,
        };
      }

      const remoteTarget = drawerRemoteSessionsRef.current.targets.get(sessionId);
      if (!remoteTarget) {
        showSessionPreviewError('该 session 尚未打开，不能加入实时预览。');
        return null;
      }

      const openedSessionId = onOpenDrawerRemoteSession?.(
        remoteTarget.target,
        remoteTarget.sessionName,
        {
          activate: false,
          navigate: false,
        },
      );
      const materializedSessionId =
        typeof openedSessionId === 'string' ? openedSessionId.trim() : '';
      if (!materializedSessionId) {
        showSessionPreviewError('无法打开该 session，不能加入实时预览。');
        return null;
      }

      const materializedSession = sessions.find(
        (candidate) =>
          candidate.id === materializedSessionId && candidate.state !== 'closed',
      );
      if (materializedSession) {
        return {
          sessionId: materializedSession.id,
          daemonHostId: materializedSession.daemonHostId,
          bridgeHost: materializedSession.bridgeHost,
          bridgePort: materializedSession.bridgePort,
          sessionName: materializedSession.sessionName,
        };
      }

      return {
        sessionId: materializedSessionId,
        daemonHostId: remoteTarget.target.daemonHostId,
        bridgeHost: remoteTarget.target.bridgeHost,
        bridgePort: remoteTarget.target.bridgePort,
        sessionName: remoteTarget.sessionName,
      };
    },
    [drawerRemoteSessionsRef, onOpenDrawerRemoteSession, sessions, showSessionPreviewError],
  );

  const handleSetSessionPreviewCell = useCallback(
    (coordinate: JunctionPreviewCoordinate, sessionId: string) => {
      const target = resolveSessionPreviewTargetFromDrawerSelection(sessionId);
      if (!target) return;
      const result = setJunctionPreviewCell(sessionPreviewLattice, coordinate, target);
      if (!result.ok) {
        showSessionPreviewError('该格无法指定 session。');
        return;
      }
      persistSessionPreviewLattice(result.lattice);
    },
    [
      persistSessionPreviewLattice,
      resolveSessionPreviewTargetFromDrawerSelection,
      sessionPreviewLattice,
      showSessionPreviewError,
    ],
  );

  const handleAssignFocusCellFromDrawer = useCallback(
    (sessionId: string) => {
      handleSetSessionPreviewCell(sessionPreviewFocus, sessionId);
    },
    [handleSetSessionPreviewCell, sessionPreviewFocus],
  );

  const handleClearSessionPreviewCell = useCallback(
    (coordinate: JunctionPreviewCoordinate) => {
      persistSessionPreviewLattice(
        clearJunctionPreviewCell(sessionPreviewLattice, coordinate),
      );
    },
    [persistSessionPreviewLattice, sessionPreviewLattice],
  );

  const handlePreviewFocusChange = useCallback(
    (coordinate: JunctionPreviewCoordinate) => {
      setSessionPreviewSideEdge((current) => {
        if (coordinate.col < sessionPreviewFocus.col) return 'right';
        if (coordinate.col > sessionPreviewFocus.col) return 'left';
        return current;
      });
      setSessionPreviewFocus(coordinate);
    },
    [sessionPreviewFocus],
  );

  const handleCyclePreviewSession = useCallback(
    (direction: 'next' | 'previous') => {
      const result = resolveCyclePreviewSession({
        focus: sessionPreviewFocus,
        cells: sessionPreviewLattice.cells,
        sessions: previewDrawerSessions,
        direction,
      });
      if (result.action !== 'focus') return;
      handlePreviewFocusChange(result.coordinate);
    },
    [handlePreviewFocusChange, previewDrawerSessions, sessionPreviewFocus, sessionPreviewLattice.cells],
  );

  const handlePinchVerticalCwdStep = useCallback(
    (direction: 'next' | 'previous') => {
      const result = resolvePinchVerticalCwdStep({
        focus: sessionPreviewFocus,
        cells: sessionPreviewLattice.cells,
        sessions: previewDrawerSessions,
        direction,
      });
      if (result.action !== 'replace') return;
      const target = resolveSessionPreviewTargetFromDrawerSelection(result.sessionId);
      if (!target) return;
      const replaceResult = replaceJunctionPreviewFocusCell(
        sessionPreviewLattice,
        result.coordinate,
        target,
      );
      if (!replaceResult.ok) {
        showSessionPreviewError('该格无法指定 session。');
        return;
      }
      persistSessionPreviewLattice(replaceResult.lattice);
    },
    [
      persistSessionPreviewLattice,
      previewDrawerSessions,
      resolveSessionPreviewTargetFromDrawerSelection,
      sessionPreviewFocus,
      sessionPreviewLattice,
      showSessionPreviewError,
    ],
  );

  const handleOpenSessionPreview = useCallback(async () => {
    if (keyboardInset > 0 || terminalKeyboardRequestedRef.current) {
      showSessionPreviewError('请先收起输入法再进入终端预览。');
      return;
    }
    const activeId = activeSession?.id || uiSessionId;
    const activeSessionRecord = activeId
      ? sessions.find((session) => session.id === activeId && session.state !== 'closed') || null
      : null;
    if (!activeSessionRecord) {
      showSessionPreviewError('当前没有可进入预览的活动 session。');
      return;
    }
    if (isDagpipeNativeCapable()) {
      try {
        const gate = await runDagpipePhase5PreviewLattice({
          execution_id: `preview-open:${activeSessionRecord.id}`,
          attempt_id: '1',
          inputs: {
            'arc.preview_open_intent': {
              sessionId: activeSessionRecord.id,
            },
            'arc.preview_select': {},
            'arc.focus_pan': {},
          },
        });
        if (!gate.ok) {
          showSessionPreviewError('DAGpipe 预览门禁未通过。', gate.error);
          return;
        }
      } catch (error) {
        showSessionPreviewError(
          'DAGpipe 预览门禁执行失败。',
          error instanceof Error ? error.message : String(error),
        );
        return;
      }
    }
    sessionPreviewEntryRef.current = {
      activeSessionId: activeSession?.id || null,
      slotIds: { ...effectiveSessionGroupSlotIds },
      focusSlot: sessionGroupFocusSlot,
    };
    const activeCoordinate = findJunctionPreviewCellBySessionId(
      sessionPreviewLattice,
      activeSessionRecord.id,
    );
    const activeCoordinateHasCurrentIdentity = activeCoordinate
      ? resolveJunctionPreviewCell(sessionPreviewLattice, activeCoordinate, [
          activeSessionRecord,
        ]) !== null
      : false;
    if (activeCoordinate && activeCoordinateHasCurrentIdentity) {
      setSessionPreviewFocus(activeCoordinate);
      setSessionPreviewSideEdge(activeCoordinate.col < 0 ? 'right' : 'left');
      setSessionPreviewOpen(true);
      return;
    }

    const target = {
      sessionId: activeSessionRecord.id,
      daemonHostId: activeSessionRecord.daemonHostId,
      bridgeHost: activeSessionRecord.bridgeHost,
      bridgePort: activeSessionRecord.bridgePort,
      sessionName: activeSessionRecord.sessionName,
    };
    const coordinate = { col: 0, row: 0 };
    const result = setJunctionPreviewCell(sessionPreviewLattice, coordinate, target);
    if (!result.ok) {
      showSessionPreviewError('无法把当前 session 放入预览焦点格。');
      return;
    }
    persistSessionPreviewLattice(result.lattice);
    setSessionPreviewFocus(coordinate);
    setSessionPreviewSideEdge('left');
    setSessionPreviewOpen(true);
  }, [
    activeSession?.id,
    effectiveSessionGroupSlotIds,
    keyboardInset,
    persistSessionPreviewLattice,
    sessionGroupFocusSlot,
    sessionPreviewLattice,
    sessions,
    showSessionPreviewError,
    terminalKeyboardRequestedRef,
    uiSessionId,
  ]);

  const handleCancelSessionPreview = useCallback(() => {
    const entry = sessionPreviewEntryRef.current;
    sessionPreviewEntryRef.current = null;
    setSessionPreviewOpen(false);
    if (!entry) return;
    setSessionGroupSlotIds(entry.slotIds);
    setSessionGroupFocusSlot(entry.focusSlot);
    const restoreSessionId =
      sessionPreviewFocusSession?.id || entry.activeSessionId || null;
    if (restoreSessionId && restoreSessionId !== activeSession?.id) {
      const restoreStillOpen = sessions.some(
        (session) => session.id === restoreSessionId,
      );
      if (!restoreStillOpen) {
        showSessionPreviewError('进入预览前的 session 已关闭，无法恢复。');
        return;
      }
      onSwitchSessionFromChrome(restoreSessionId);
    }
  }, [
    activeSession?.id,
    onSwitchSessionFromChrome,
    sessionPreviewFocusSession,
    sessions,
    setSessionGroupFocusSlot,
    setSessionGroupSlotIds,
    showSessionPreviewError,
  ]);
  handleCancelSessionPreviewRef.current = handleCancelSessionPreview;

  useEffect(() => {
    if (!sessionPreviewOpen) return;
    let disposed = false;
    let listenerHandle: { remove: () => Promise<void> | void } | null = null;
    void Promise.resolve(
      CapacitorApp.addListener('backButton', handleCancelSessionPreview),
    )
      .then((handle) => {
        if (disposed) {
          void handle.remove();
          return;
        }
        listenerHandle = handle;
      })
      .catch((error) => {
        showSessionPreviewError(
          `系统返回监听失败：${error instanceof Error ? error.message : String(error)}`,
        );
      });
    return () => {
      disposed = true;
      if (listenerHandle) void listenerHandle.remove();
    };
  }, [handleCancelSessionPreview, sessionPreviewOpen, showSessionPreviewError]);

  return {
    sessionPreviewOpen,
    sessionPreviewLattice,
    sessionPreviewFocus,
    sessionPreviewSideEdge,
    sessionPreviewFocusSession,
    sessionPreviewCandidates,
    livePaneSessionIds,
    handleOpenSessionPreview,
    handleCancelSessionPreview,
    handleSetSessionPreviewCell,
    handleAssignFocusCellFromDrawer,
    handleClearSessionPreviewCell,
    handlePreviewFocusChange,
    handleCyclePreviewSession,
    handlePinchVerticalCwdStep,
  };
}
