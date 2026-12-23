// @policy-table
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { generateWorkspaceId } from '@zterm/shared';
import { useWorkspaceBook } from './hooks/useWorkspaceBook';
import { useWorkspaceEditor } from './hooks/useWorkspaceEditor';
import { UnifiedFourCornerShell, ShellPaneStage, resolveShellViewportProfile } from './lib/shell-skeleton';
import type {
  AnyShellModuleConfig,
  ModuleOperator,
  ShellGridLayoutId,
  ShellStageOverride,
  ShellViewportProfile,
  UnifiedFourCornerShellProps,
} from './lib/shell-skeleton';
import type { AndroidWorkspacePane, AndroidWorkspaceState, Host, WorkspaceContent } from './lib/types';
import type { TuiRuntimePort, TuiRuntimeSnapshot, TuiLiveSessionItem } from './modules/tui';
import type { StreamRuntimePort, StreamRuntimeSnapshot, StreamTargetItem } from './modules/stream';
import { WorkspaceTabStrip } from './pages/WorkspaceTabStrip';
import { WorkspaceLayoutEditor } from './pages/WorkspaceLayoutEditor';
import {
  WorkspaceFloatingWindowOverlay,
  reduceBusinessFloatingWindowMode,
  type BusinessFloatingEvent,
  type BusinessFloatingOpenMode,
  type WorkspaceFloatingWindowEntry,
} from './pages/WorkspaceFloatingWindowOverlay';
import { reconcileWorkspaceSplitTree } from './lib/workspace-split-tree';
import {
  closeWorkspaceFloatingIfTarget,
  isMonitorWorkspaceContent,
  resolveActiveWorkspacePane,
  resolveFloatingRestoreAction,
  resolveModularWorkspaceMode,
  resolveModuleSwitchAction,
  resolveNeighborWorkspaceId,
  resolvePaneContent,
  resolvePaneModuleId,
  resolveWorkspaceGridPreset,
  resolveWorkspaceLayoutMode,
  resolveWorkspacePaneCellStyle,
  resolveWorkspacePaneTitle,
  resolveWorkspaceVisiblePanes,
  selectFloatingTarget,
  transitionModularFloating,
  type ModularFloatingEvent,
  type ModularFloatingState,
  type ModularFloatingTarget,
} from './lib/modular-workspace-policy';
import './pages/modular-workspace.css';

const EMPTY_TUI_SNAPSHOT: TuiRuntimeSnapshot = {
  mode: 'mock',
  hosts: [],
  sessions: [],
  activeSessionId: null,
  activeHostName: null,
  connectionState: 'disconnected',
};

const EMPTY_STREAM_SNAPSHOT: StreamRuntimeSnapshot = {
  mode: 'mock',
  connectionReady: false,
  availableTargets: [],
  activeStreamByWindow: {},
};

export interface ModularWorkspaceShellProps extends Omit<UnifiedFourCornerShellProps, 'topChrome' | 'stageOverride'> {
  readonly tuiRuntimePort?: TuiRuntimePort;
  readonly streamRuntimePort?: StreamRuntimePort;
  readonly hosts?: readonly Host[];
}

interface WorkspacePaneStageProps {
  readonly pane: AndroidWorkspacePane;
  readonly content: WorkspaceContent | null;
  readonly config: AnyShellModuleConfig;
  readonly operator: ModuleOperator<unknown, unknown, unknown>;
  readonly focused: boolean;
  readonly showFocusChip: boolean;
  readonly stageLabel: string;
  readonly viewportProfile: ShellViewportProfile;
  readonly onFocus: (paneId: string) => void;
}

function WorkspacePaneStage({
  pane,
  content,
  config,
  operator,
  focused,
  showFocusChip,
  stageLabel,
  viewportProfile,
  onFocus,
}: WorkspacePaneStageProps) {
  const tuiSessionId = content?.kind === 'tui' ? content.sessionId : null;
  const monitor = isMonitorWorkspaceContent(content);
  const streamTargetRef = content && content.kind !== 'tui' && !monitor ? content.targetRef : null;
  const streamTargetTitle = content && content.kind !== 'tui' && !monitor
    ? content.title ?? content.targetRef
    : '';

  useEffect(() => {
    tuiSessionId
      ? void operator.handleIntent(pane.id, { type: 'bind-live-session', sessionId: tuiSessionId })
      : undefined;
  }, [operator, pane.id, tuiSessionId]);

  useEffect(() => {
    streamTargetRef
      ? void operator.handleIntent(pane.id, {
          type: 'attach-target',
          targetWindowId: streamTargetRef,
          targetTitle: streamTargetTitle,
        })
      : undefined;
    return () => {
      streamTargetRef
        ? void operator.handleIntent(pane.id, { type: 'detach-target' })
        : undefined;
    };
  }, [operator, pane.id, streamTargetRef, streamTargetTitle]);

  return (
    <ShellPaneStage
      config={config}
      operator={operator}
      windowId={pane.id}
      focused={focused}
      showFocusChip={showFocusChip}
      stageLabel={stageLabel}
      viewportProfile={viewportProfile}
      onFocus={onFocus}
    />
  );
}

export function ModularWorkspaceShell({
  modules,
  eventBus,
  operatorRegistry,
  workspaceOperator,
  overlayOperator,
  viewportOverride,
  onExitModularShell,
  renderConnectionSection,
  liveTerminalConfig,
  workspaceProfile,
  newTerminalTab,
  onOpenFileHub,
  onOpenClipboardHub,
  openConfigRequest,
  tuiRuntimePort,
  streamRuntimePort,
  hosts,
}: ModularWorkspaceShellProps) {
  const [tuiSnapshot, setTuiSnapshot] = useState<TuiRuntimeSnapshot>(
    () => tuiRuntimePort?.getSnapshot() ?? EMPTY_TUI_SNAPSHOT,
  );
  useEffect(() => {
    tuiRuntimePort ? setTuiSnapshot(tuiRuntimePort.getSnapshot()) : setTuiSnapshot(EMPTY_TUI_SNAPSHOT);
    return tuiRuntimePort?.subscribe(() => setTuiSnapshot(tuiRuntimePort.getSnapshot()));
  }, [tuiRuntimePort]);

  const [streamSnapshot, setStreamSnapshot] = useState<StreamRuntimeSnapshot>(
    () => streamRuntimePort?.getSnapshot() ?? EMPTY_STREAM_SNAPSHOT,
  );
  useEffect(() => {
    streamRuntimePort ? setStreamSnapshot(streamRuntimePort.getSnapshot()) : setStreamSnapshot(EMPTY_STREAM_SNAPSHOT);
    return streamRuntimePort?.subscribe(() => setStreamSnapshot(streamRuntimePort.getSnapshot()));
  }, [streamRuntimePort]);

  const workspaceSnapshot = useSyncExternalStore(workspaceOperator.subscribe, workspaceOperator.getSnapshot);

  const viewportProfile = useMemo(
    () => resolveShellViewportProfile({
      widthPx: viewportOverride?.widthPx ?? (typeof window !== 'undefined' ? window.innerWidth : 390),
      heightPx: viewportOverride?.heightPx ?? (typeof window !== 'undefined' ? window.innerHeight : 844),
    }),
    [viewportOverride],
  );

  const moduleMap = useMemo(
    () => new Map(modules.map((mod) => [mod.moduleId, mod])),
    [modules],
  );

  const sessionIds = useMemo(
    () => tuiSnapshot.sessions.map((session) => session.sessionId),
    [tuiSnapshot.sessions],
  );
  const workspaceBook = useWorkspaceBook(sessionIds, tuiSnapshot.activeSessionId);
  const book = workspaceBook.book;
  const activePage = workspaceBook.activePage;
  const workspaceMode = resolveModularWorkspaceMode(book, activePage);

  const sessionTitleById = useMemo(
    () => new Map(tuiSnapshot.sessions.map((session) => [session.sessionId, session.title])),
    [tuiSnapshot.sessions],
  );
  const sessionHostNameById = useMemo(
    () => new Map(tuiSnapshot.sessions.map((session) => [session.sessionId, session.hostName])),
    [tuiSnapshot.sessions],
  );
  const hostNameById = useMemo(() => {
    const merged = new Map<string, string>();
    hosts?.forEach((host) => merged.set(host.id, host.name));
    tuiSnapshot.hosts.forEach((host) => merged.set(host.hostId, host.name));
    return merged;
  }, [hosts, tuiSnapshot.hosts]);
  const describeWorkspaceContent = useCallback((content: WorkspaceContent | null): string | undefined => {
    const kind = content?.kind ?? 'tui';
    const kindLabel = content && content.kind !== 'tui' && isMonitorWorkspaceContent(content)
      ? '系统监控'
      : kind === 'tui'
        ? '终端'
        : kind === 'stream'
          ? '窗口串流'
          : '浏览器';
    const owner = content?.kind === 'tui'
      ? sessionHostNameById.get(content.sessionId)
      : content?.connectionRef
        ? hostNameById.get(content.connectionRef) ?? content.connectionRef
        : undefined;
    return [kindLabel, owner].filter(Boolean).join(' · ');
  }, [hostNameById, sessionHostNameById]);

  const editorCommit = useCallback((layout: AndroidWorkspaceState, newTab?: string) => {
    newTab
      ? workspaceBook.createWorkspace({ id: newTab, layout })
      : workspaceBook.setLayout(activePage.id, layout);
  }, [workspaceBook, activePage.id]);
  const { editor, send: edit, discard } = useWorkspaceEditor(activePage, editorCommit, undefined, { directCommit: true });

  const [pickerMulti, setPickerMulti] = useState(false);
  const [pickerSelection, setPickerSelection] = useState<ReadonlyArray<{ readonly key: string; readonly content: WorkspaceContent }>>([]);
  const latestDiscard = useRef(discard);
  latestDiscard.current = discard;

  useEffect(() => {
    (editor && editor.page !== activePage.id && !editor.newTab)
      ? (() => {
          setPickerMulti(false);
          setPickerSelection([]);
          latestDiscard.current();
        })()
      : undefined;
  }, [activePage.id, editor?.page, editor?.newTab]);

  useEffect(() => {
    setPickerSelection([]);
  }, [editor?.pane]);

  const [floatingState, setFloatingState] = useState<ModularFloatingState>({
    target: null,
    minimizedToOrb: false,
  });
  const [floatingOpenMode, setFloatingOpenMode] = useState<BusinessFloatingOpenMode>('window');
  const floatingRef = useRef(floatingState);
  floatingRef.current = floatingState;
  const floatingOpenModeRef = useRef(floatingOpenMode);
  floatingOpenModeRef.current = floatingOpenMode;

  const applyFloatingResult = useCallback((result: ReturnType<typeof transitionModularFloating>) => {
    floatingRef.current = result.state;
    setFloatingState(result.state);
    result.selectWorkspaceId
      ? workspaceBook.selectWorkspace(result.selectWorkspaceId)
      : undefined;
    result.restoreTarget
      ? (() => {
          const action = resolveFloatingRestoreAction(workspaceBook.book, result.restoreTarget);
          action.selectWorkspaceId
            ? workspaceBook.selectWorkspace(action.selectWorkspaceId)
            : undefined;
          action.layoutUpdate
            ? workspaceBook.setLayout(action.layoutUpdate.workspaceId, action.layoutUpdate.layout)
            : undefined;
        })()
      : undefined;
  }, [workspaceBook]);

  const applyFloatingEvent = useCallback((event: ModularFloatingEvent) => {
    applyFloatingResult(transitionModularFloating(floatingRef.current, event));
  }, [applyFloatingResult]);

  const activeTuiSession = tuiSnapshot.sessions.find((session) => session.sessionId === tuiSnapshot.activeSessionId)
    ?? tuiSnapshot.sessions[0];
  const activeTuiHostId = activeTuiSession?.hostId ?? tuiSnapshot.hosts[0]?.hostId ?? null;
  const streamConnectionRef = activeTuiHostId ?? 'modular';

  const activePane = resolveActiveWorkspacePane(activePage.layout);
  const activePaneContent = resolvePaneContent(activePane);
  const activePaneModuleId = resolvePaneModuleId(activePaneContent);
  const layoutMode = resolveWorkspaceLayoutMode(activePage.layout);
  const pendingNewTabRef = useRef(false);
  const trackedNewTerminalTab = useMemo(
    () => newTerminalTab
      ? {
          ...newTerminalTab,
          openHost: (hostId: string) => {
            const opened = newTerminalTab.openHost(hostId);
            pendingNewTabRef.current = opened || pendingNewTabRef.current;
            return opened;
          },
        }
      : undefined,
    [newTerminalTab],
  );
  useEffect(() => {
    const newSessionId = tuiSnapshot.activeSessionId;
    const shouldBind = pendingNewTabRef.current
      && Boolean(newSessionId)
      && Boolean(activePane?.id)
      && workspaceMode === 'workspace';
    shouldBind
      ? (() => {
          const session = tuiSnapshot.sessions.find((item) => item.sessionId === newSessionId);
          workspaceBook.attachContent(activePage.id, activePane!.id, newSessionId!, {
            kind: 'tui',
            sessionId: newSessionId!,
            connectionRef: session?.hostId ?? activeTuiHostId ?? 'local',
          });
          pendingNewTabRef.current = false;
        })()
      : undefined;
  }, [activePage.id, activePane?.id, activeTuiHostId, tuiSnapshot.activeSessionId, tuiSnapshot.sessions, workspaceBook, workspaceMode]);

  const standardFocusedWindow = workspaceSnapshot.windows.find(
    (win) => win.windowId === workspaceSnapshot.focusedWindowId,
  ) ?? workspaceSnapshot.windows[0];
  const standardFocusedModule = moduleMap.get(standardFocusedWindow?.moduleId ?? 'tui');

  const workspaceFloatingTarget: ModularFloatingTarget = {
    workspaceId: activePage.id,
    paneId: activePane?.id ?? '',
    title: resolveWorkspacePaneTitle(activePaneContent, sessionTitleById, '工作区窗口'),
  };
  const standardFloatingTarget: ModularFloatingTarget = {
    workspaceId: activePage.id,
    paneId: workspaceSnapshot.focusedWindowId,
    title: standardFocusedModule?.displayName ?? '工作区窗口',
  };
  const currentFloatingTarget = selectFloatingTarget(
    workspaceMode,
    workspaceFloatingTarget,
    standardFloatingTarget,
  );

  const streamCatalog = useMemo<ReadonlyArray<Exclude<WorkspaceContent, { kind: 'tui' }>>>(
    () => streamSnapshot.availableTargets.map((target) => ({
      kind: 'stream',
      connectionRef: streamConnectionRef,
      targetRef: target.targetWindowId,
      title: target.appName?.trim() || target.title,
      ...(target.appName ? { ownerName: target.appName, appBundleId: target.appName } : {}),
    })),
    [streamSnapshot.availableTargets, streamConnectionRef],
  );

  const handleSelectWorkspace = useCallback((id: string) => {
    setPickerMulti(false);
    setPickerSelection([]);
    editor ? discard() : undefined;
    workspaceBook.selectWorkspace(id);
  }, [discard, editor, workspaceBook]);

  const handleCloseWorkspace = useCallback((id: string) => {
    const closeResult = closeWorkspaceFloatingIfTarget(floatingRef.current, id);
    closeResult.state !== floatingRef.current ? applyFloatingResult(closeResult) : undefined;
    workspaceBook.closeWorkspace(id);
  }, [applyFloatingResult, workspaceBook]);

  const handleAddWorkspace = useCallback(() => {
    const id = generateWorkspaceId('workspace');
    const paneId = `pane-${id}`;
    const starter: AndroidWorkspaceState = {
      activePaneId: paneId,
      panes: [{ id: paneId, size: 1, tabs: [], activeTabId: '' }],
    };
    setPickerMulti(false);
    edit('edit', { page: { id, title: '', layout: starter } });
  }, [edit]);

  const handleToggleFloatingWindow = useCallback(() => {
    setFloatingOpenMode('window');
    applyFloatingEvent({ type: 'toggle-floating', target: currentFloatingTarget });
  }, [applyFloatingEvent, currentFloatingTarget]);

  const handleOpenEditor = useCallback(() => {
    edit('edit');
  }, [edit]);

  const handleEditorBack = useCallback(() => {
    setPickerMulti(false);
    setPickerSelection([]);
    edit('back');
  }, [edit]);

  const handleChoosePane = useCallback((paneId: string, options?: { multiSelect?: boolean }) => {
    setPickerMulti(Boolean(options?.multiSelect));
    setPickerSelection([]);
    edit('choose', { pane: paneId });
  }, [edit]);

  const handleFocusPane = useCallback((paneId: string) => {
    activePage.layout.activePaneId === paneId
      ? undefined
      : workspaceBook.setLayout(activePage.id, { ...activePage.layout, activePaneId: paneId });
  }, [activePage.id, activePage.layout, workspaceBook]);

  const handleSwitchModule = useCallback((moduleId: 'tui' | 'stream' | 'monitor') => {
    const action = resolveModuleSwitchAction(moduleId, {
      tuiSessionId: activeTuiSession?.sessionId ?? null,
      tuiHostId: activeTuiHostId,
      streamTarget: streamSnapshot.availableTargets[0] ?? null,
      streamConnectionRef,
    });
    action.action === 'picker' || !action.content
      ? handleChoosePane(activePane?.id ?? '', {})
      : (() => {
          const paneId = activePane?.id;
          paneId
            ? workspaceBook.attachContent(
                activePage.id,
                paneId,
                action.content!.kind === 'tui' ? action.content!.sessionId : action.content!.kind === 'stream' || action.content!.kind === 'host-browser' ? action.content!.targetRef : 'modular',
                action.content!,
              )
            : undefined;
        })();
  }, [activePane?.id, activePage.id, activeTuiHostId, activeTuiSession?.sessionId, handleChoosePane, streamConnectionRef, streamSnapshot.availableTargets, workspaceBook]);

  const handleSelectLayout = useCallback((layoutId: ShellGridLayoutId) => {
    const preset = resolveWorkspaceGridPreset(activePage.layout, layoutId, reconcileWorkspaceSplitTree);
    workspaceBook.setLayout(activePage.id, preset);
  }, [activePage.id, activePage.layout, workspaceBook]);

  const tuiPickContent = useCallback((session: TuiLiveSessionItem): WorkspaceContent => ({
    kind: 'tui',
    sessionId: session.sessionId,
    connectionRef: session.hostId,
  }), []);

  const streamPickContent = useCallback((target: StreamTargetItem): WorkspaceContent => ({
    kind: 'stream',
    connectionRef: streamConnectionRef,
    targetRef: target.targetWindowId,
    title: target.appName?.trim() || target.title,
    ...(target.appName ? { ownerName: target.appName, appBundleId: target.appName } : {}),
  }), [streamConnectionRef]);

  const togglePickerContent = useCallback((key: string, content: WorkspaceContent) => {
    setPickerSelection((prev) => prev.some((item) => item.key === key)
      ? prev.filter((item) => item.key !== key)
      : [...prev, { key, content }]);
  }, []);

  const pickSingleContent = useCallback((content: WorkspaceContent) => {
    setPickerMulti(false);
    setPickerSelection([]);
    edit('bind', { content, catalog: streamCatalog });
  }, [edit, streamCatalog]);

  const confirmPickerBatch = useCallback(() => {
    pickerSelection.length > 0
      ? (() => {
          edit('bind-batch', {
            contents: pickerSelection.map((item) => item.content),
            catalog: streamCatalog,
            autoApply: false,
          });
          setPickerSelection([]);
          setPickerMulti(false);
        })()
      : undefined;
  }, [edit, pickerSelection, streamCatalog]);

  const renderStageForPane = useCallback((
    pane: AndroidWorkspacePane,
    focused: boolean,
    showFocusChip: boolean,
  ): ReactNode => {
    const content = resolvePaneContent(pane);
    const moduleId = resolvePaneModuleId(content);
    const config = moduleMap.get(moduleId);
    const operator = config && operatorRegistry.hasOperator(moduleId)
      ? operatorRegistry.getOperator(moduleId)
      : undefined;
    const stageLabel = resolveWorkspacePaneTitle(
      content,
      sessionTitleById,
      config?.displayName ?? moduleId,
    );
    return config && operator ? (
      <WorkspacePaneStage
        key={pane.id}
        pane={pane}
        content={content}
        config={config}
        operator={operator}
        focused={focused}
        showFocusChip={showFocusChip}
        stageLabel={stageLabel}
        viewportProfile={viewportProfile}
        onFocus={handleFocusPane}
      />
    ) : null;
  }, [handleFocusPane, moduleMap, operatorRegistry, sessionTitleById, viewportProfile]);

  const visiblePanes = workspaceMode === 'workspace'
    ? resolveWorkspaceVisiblePanes(
        activePage.layout,
        floatingState.target && !floatingState.minimizedToOrb && floatingState.target.workspaceId === activePage.id
          ? floatingState.target.paneId
          : null,
      )
    : [];
  const mainPaneId = visiblePanes.find((pane) => pane.id === activePage.layout.activePaneId)?.id ?? visiblePanes[0]?.id;

  const workspaceGrid = (
    <div
      className="modular-workspace-grid"
      data-testid="modular-workspace-grid"
      data-layout={layoutMode}
    >
      {visiblePanes.map((pane, visibleIndex) => {
        const content = resolvePaneContent(pane);
        const cellStyle = resolveWorkspacePaneCellStyle(layoutMode, pane.id, mainPaneId, visibleIndex, visiblePanes.length);
        return (
          <div
            key={pane.id}
            className="modular-workspace-cell"
            data-testid={`modular-workspace-cell-${pane.id}`}
            data-main={pane.id === mainPaneId ? 'true' : 'false'}
            style={cellStyle}
          >
            {content ? renderStageForPane(pane, pane.id === mainPaneId, visiblePanes.length > 1) : (
              <div className="modular-workspace-empty">
                <button
                  type="button"
                  data-testid={`modular-workspace-empty-add-${pane.id}`}
                  onClick={() => handleChoosePane(pane.id)}
                >
                  ＋ 添加内容
                </button>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );

  const stageOverride: ShellStageOverride | undefined = workspaceMode === 'workspace' ? {
    focusedWindowId: mainPaneId ?? activePage.layout.activePaneId,
    focusedModuleId: activePaneModuleId,
    layout: 'workspace',
    content: workspaceGrid,
    onFocusWindow: handleFocusPane,
    onSwitchModule: handleSwitchModule,
    onSelectLayout: handleSelectLayout,
  } : undefined;

  const tabs = useMemo(
    () => book.pages.map((page) => ({
      id: page.id,
      title: page.title || '工作区',
      active: page.id === activePage.id,
    })),
    [book.pages, activePage.id],
  );

  const picker = editor?.pane ? (
    <div className="modular-workspace-picker" data-testid="modular-workspace-picker">
      <div className="mw-picker-section">终端会话</div>
      {tuiSnapshot.sessions.length === 0 ? (
        <div className="mw-picker-empty">暂无终端会话</div>
      ) : tuiSnapshot.sessions.map((session) => {
        const key = `tui:${session.sessionId}`;
        const selected = pickerSelection.some((item) => item.key === key);
        return (
          <button
            key={key}
            type="button"
            className="mw-picker-item"
            data-testid={`mw-picker-tui-${session.sessionId}`}
            aria-pressed={pickerMulti ? selected : undefined}
            onClick={() => {
              pickerMulti
                ? togglePickerContent(key, tuiPickContent(session))
                : pickSingleContent(tuiPickContent(session));
            }}
          >
            <span>{session.title || session.sessionId}</span>
            <span className="mw-picker-meta">{session.hostName}</span>
          </button>
        );
      })}
      <div className="mw-picker-section">远程窗口</div>
      {streamSnapshot.availableTargets.length === 0 ? (
        <div className="mw-picker-empty">暂无可用远程窗口</div>
      ) : streamSnapshot.availableTargets.map((target) => {
        const key = `stream:${target.targetWindowId}`;
        const selected = pickerSelection.some((item) => item.key === key);
        return (
          <button
            key={key}
            type="button"
            className="mw-picker-item"
            data-testid={`mw-picker-stream-${target.targetWindowId}`}
            aria-pressed={pickerMulti ? selected : undefined}
            onClick={() => {
              pickerMulti
                ? togglePickerContent(key, streamPickContent(target))
                : pickSingleContent(streamPickContent(target));
            }}
          >
            <span>{target.title || target.targetWindowId}</span>
            <span className="mw-picker-meta">{target.appName ?? target.resolution}</span>
          </button>
        );
      })}
      {pickerMulti ? (
        <div className="mw-picker-footer">
          <button
            type="button"
            data-testid="mw-picker-confirm"
            disabled={pickerSelection.length === 0}
            onClick={confirmPickerBatch}
          >
            添加所选（{pickerSelection.length}）
          </button>
        </div>
      ) : null}
    </div>
  ) : undefined;

  const topChrome = (
    <div className="modular-workspace-topbar" data-testid="modular-workspace-topbar">
      <WorkspaceTabStrip
        tabs={tabs}
        onSelect={handleSelectWorkspace}
        onAdd={handleAddWorkspace}
        onClose={handleCloseWorkspace}
        floatingWindowActive={Boolean(floatingState.target)}
        onToggleFloatingWindow={handleToggleFloatingWindow}
        actions={(
          <>
            <button type="button" data-testid="modular-workspace-edit-layout" onClick={handleOpenEditor}>
              分区布局
            </button>
            <button
              type="button"
              data-testid="modular-workspace-auto-restore"
              aria-pressed={book.autoRestore}
              onClick={() => workspaceBook.setAutoRestore(!book.autoRestore)}
            >
              启动时恢复上次布局：{book.autoRestore ? '已开启' : '已关闭'}
            </button>
          </>
        )}
      />
    </div>
  );

  const floatingEntryRecords: ReadonlyArray<{
    readonly entry: WorkspaceFloatingWindowEntry;
    readonly renderPreview: () => ReactNode;
  }> = workspaceMode === 'workspace'
    ? book.pages.flatMap((page) => page.layout.panes.flatMap((pane) => {
        const content = resolvePaneContent(pane);
        return content ? [{
          entry: {
            key: `${page.id}::${pane.id}`,
            workspaceId: page.id,
            paneId: pane.id,
            title: resolveWorkspacePaneTitle(content, sessionTitleById, pane.id),
            subtitle: describeWorkspaceContent(content),
          },
          renderPreview: () => renderStageForPane(pane, true, false),
        }] : [];
      }))
    : workspaceSnapshot.windows.map((win) => {
        const config = moduleMap.get(win.moduleId);
        const operator = config && operatorRegistry.hasOperator(win.moduleId)
          ? operatorRegistry.getOperator(win.moduleId)
          : undefined;
        return {
          entry: {
            key: `standard::${win.windowId}`,
            workspaceId: activePage.id,
            paneId: win.windowId,
            title: config?.displayName ?? win.windowId,
            subtitle: '模块窗口',
          },
          renderPreview: () => (
            config && operator ? (
              <ShellPaneStage
                config={config}
                operator={operator}
                windowId={win.windowId}
                focused
                showFocusChip={false}
                stageLabel={config.displayName}
                viewportProfile={viewportProfile}
                onFocus={() => workspaceOperator.focusWindow(win.windowId)}
              />
            ) : (
              <div className="modular-workspace-floating-placeholder">
                {config?.displayName ?? win.windowId}
              </div>
            )
          ),
        };
      });

  const floatingEntries = floatingEntryRecords.map((item) => item.entry);
  const activeFloatingRecord = floatingState.target
    ? floatingEntryRecords.find(
        (item) => item.entry.workspaceId === floatingState.target!.workspaceId
          && item.entry.paneId === floatingState.target!.paneId,
      ) ?? floatingEntryRecords.find((item) => item.entry.paneId === floatingState.target!.paneId) ?? null
    : null;
  const floatingOverlayMode: Exclude<'closed' | 'window' | 'expanded' | 'orb', 'closed'> =
    floatingState.minimizedToOrb ? 'orb' : floatingOpenMode;

  const dispatchFloatingOverlayEvent = useCallback(
    (event: Exclude<BusinessFloatingEvent, 'detach' | 'detach-orb' | 'switch-source'>) => {
      const currentTarget = floatingRef.current.target ?? currentFloatingTarget;
      const currentMode = floatingRef.current.minimizedToOrb ? 'orb' : floatingOpenModeRef.current;
      const reduced = reduceBusinessFloatingWindowMode(
        { mode: currentMode, lastOpenMode: floatingOpenModeRef.current },
        event,
      );
      floatingOpenModeRef.current = reduced.lastOpenMode;
      setFloatingOpenMode(reduced.lastOpenMode);
      const handlers: Readonly<Record<typeof event, () => void>> = {
        expand: () => applyFloatingEvent({ type: 'show-floating', target: currentTarget }),
        'shrink-window': () => applyFloatingEvent({ type: 'show-floating', target: currentTarget }),
        'minimize-orb': () => applyFloatingEvent({
          type: 'minimize-to-orb',
          target: currentTarget,
          neighborWorkspaceId: resolveNeighborWorkspaceId(book, activePage.id),
        }),
        'tap-orb': () => {
          applyFloatingEvent({ type: 'show-floating', target: currentTarget });
          (workspaceMode === 'workspace' && currentTarget.workspaceId
            ? workspaceBook.selectWorkspace(currentTarget.workspaceId)
            : undefined);
        },
        close: () => applyFloatingEvent({ type: 'close' }),
      };
      handlers[event]();
    },
    [activePage.id, applyFloatingEvent, book, currentFloatingTarget, workspaceBook, workspaceMode],
  );

  const floatingOverlay = floatingState.target && activeFloatingRecord ? (
    <WorkspaceFloatingWindowOverlay
      entries={floatingEntries}
      activeKey={activeFloatingRecord.entry.key}
      mode={floatingOverlayMode}
      viewportWidth={viewportProfile.widthPx}
      viewportHeight={viewportProfile.heightPx}
      onSelectSource={(key) => {
        const matched = floatingEntryRecords.find((item) => item.entry.key === key);
        const found = matched
          ? book.pages.flatMap((page) => page.layout.panes
              .filter((pane) => page.id === matched.entry.workspaceId && pane.id === matched.entry.paneId)
              .map((pane) => ({ page, pane })))[0]
          : undefined;
        matched
          ? (() => {
              applyFloatingEvent({
                type: 'show-floating',
                target: {
                  workspaceId: matched.entry.workspaceId,
                  paneId: matched.entry.paneId,
                  title: matched.entry.title,
                },
              });
              found
                ? (() => {
                    workspaceBook.selectWorkspace(found.page.id);
                    workspaceBook.setLayout(found.page.id, { ...found.page.layout, activePaneId: found.pane.id });
                  })()
                : undefined;
            })()
          : undefined;
      }}
      onDispatchEvent={dispatchFloatingOverlayEvent}
      streamContent={activeFloatingRecord.renderPreview()}
    />
  ) : null;

  const layoutEditor = editor ? (
    <WorkspaceLayoutEditor
      layout={editor.layout}
      editingPaneId={editor.pane}
      editingMultiSelect={pickerMulti}
      onChange={(layout) => edit('change', { layout })}
      onChoose={handleChoosePane}
      onCancel={handleEditorBack}
      onBack={handleEditorBack}
      onApply={() => edit('apply')}
      onLoad={(layout) => edit('load', { layout })}
      phase={editor.attempt?.phase}
      notice={editor.notice}
      error={editor.error}
      conflict={editor.conflict}
      hostName={(id) => hostNameById.get(id) ?? id}
      hosts={hosts ? [...hosts] : undefined}
      picker={picker}
    />
  ) : null;

  return (
    <>
      <UnifiedFourCornerShell
        modules={modules}
        eventBus={eventBus}
        operatorRegistry={operatorRegistry}
        workspaceOperator={workspaceOperator}
        overlayOperator={overlayOperator}
        viewportOverride={viewportOverride}
        onExitModularShell={onExitModularShell}
        renderConnectionSection={renderConnectionSection}
        openConfigRequest={openConfigRequest}
        liveTerminalConfig={liveTerminalConfig}
        workspaceProfile={workspaceProfile}
        newTerminalTab={trackedNewTerminalTab}
        onOpenFileHub={onOpenFileHub}
        onOpenClipboardHub={onOpenClipboardHub}
        topChrome={topChrome}
        stageOverride={stageOverride}
      />
      {floatingOverlay}
      {layoutEditor}
    </>
  );
}
