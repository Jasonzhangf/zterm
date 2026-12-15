import { useMemo, useState, type ReactNode } from 'react';
import { formatRemoteWindowAppName } from '@zterm/shared';
import type {
  RemoteWindowInputContext,
  TerminalRemoteWindowSlot,
} from '../lib/plugin-remote-window/remote-window-contract';
import { workspaceComposition } from '../lib/workspace-composition';
import type {
  AndroidWorkspacePane,
  AndroidWorkspaceState,
  Host,
  RemoteWindowStreamTargetManifest,
  Session,
} from '../lib/types';
import type { WorkspaceControl } from '../hooks/useWorkspaceEditor';
import type { TerminalPageProps } from './terminal-page-types';
import { WorkspaceTabStrip } from './WorkspaceTabStrip';
import { WorkspaceStreamPane } from './WorkspaceStreamPane';
import { TERMINAL_PANE_CLOSE_CHIPS } from './terminal-page-chips';

export interface VisibleWorkspacePaneEntry {
  readonly pane: AndroidWorkspacePane;
  readonly paneIndex: number;
  readonly session: Session | null;
  readonly actions?: ReactNode;
  readonly mountKey?: string;
  readonly content?: ReactNode;
}

type SharedRemoteWindowSlotProps = Omit<
  Parameters<TerminalRemoteWindowSlot['render']>[0],
  | 'sessionTransportReady'
  | 'routeLatencyFacts'
  | 'onOpenResourceDrawer'
  | 'pendingStreamLaunchIntent'
  | 'onStreamPlaying'
  | 'onStreamLaunchIntentConsumed'
>;

export interface UseTerminalWorkspaceStageProjectionOptions {
  readonly workspace: AndroidWorkspaceState;
  readonly workspaceId?: string;
  readonly workspaceLayout?: AndroidWorkspaceState;
  readonly workspaceTabs?: Array<{ id: string; title: string; active: boolean }>;
  readonly workspaceAutoRestore?: boolean;
  readonly workspaceCandidate?: boolean;
  readonly workspaceHosts?: Host[];
  readonly workspaceControls?: Session[];
  readonly visiblePaneEntries: readonly VisibleWorkspacePaneEntry[];
  readonly splitVisible: boolean;
  readonly viewportWidth: number;
  readonly currentMaxSplitCount: number;
  readonly sessions: readonly Session[];
  readonly activeSessionId: string | null;
  readonly pendingStreamLaunchIntent: {
    nonce: number;
    sessionId: string;
    target: RemoteWindowStreamTargetManifest;
  } | null;
  readonly sharedRemoteWindowSlotProps: SharedRemoteWindowSlotProps;
  readonly renderRemoteWindow?: TerminalRemoteWindowSlot['render'];
  readonly onRequestRemoteWindowStreamStart: TerminalPageProps['onRequestRemoteWindowStreamStart'];
  readonly onPrepareStreamHost?: (host: Host) => string | void;
  readonly onWorkspaceLayoutChange?: (layout: AndroidWorkspaceState) => void;
  readonly onWorkspaceSelect?: (id: string) => void;
  readonly onWorkspaceAdd?: () => void;
  readonly onAddWorkspaceContent?: (paneId: string) => void;
  readonly onEditWorkspace?: () => void;
  readonly onWorkspaceClose?: (id: string) => void;
  readonly onWorkspaceAutoRestore?: (enabled: boolean) => void;
  readonly onOpenSettings?: () => void;
  readonly onWorkspacePrepared?: (group: string, control: WorkspaceControl) => void;
  readonly onWorkspaceReady?: (group: string) => void;
  readonly onWorkspaceFailure?: (error: string) => void;
  readonly onWorkspaceStreamPlaying?: (
    workspaceId: string,
    paneId: string,
    tabId: string,
    targetId: string,
    title: string,
    appBundleId?: string,
    ownerName?: string,
  ) => void;
  readonly onStreamPlaying?: (sessionId: string, target: RemoteWindowStreamTargetManifest) => void;
  readonly onStreamLaunchIntentConsumed?: (nonce: number) => void;
  readonly onSwitchSession: (sessionId: string) => void;
  readonly splitPane: (paneId: string, direction: 'right' | 'down') => void;
  readonly setActivePane: (paneId: string) => void;
  readonly handleRemoteWindowInputContextChange: (context: RemoteWindowInputContext | null) => void;
  readonly handleRemoteWindowOverlayOpenStateChange: (open: boolean) => void;
  readonly handleRemoteWindowBodySubscriptionSuppressedChange: (suppressed: boolean) => void;
  readonly reportStreamSurface: SharedRemoteWindowSlotProps['onPipSurfaceChange'];
}

export function useTerminalWorkspaceStageProjection({
  workspace,
  workspaceId,
  workspaceLayout,
  workspaceTabs,
  workspaceAutoRestore,
  workspaceCandidate,
  workspaceHosts,
  workspaceControls,
  visiblePaneEntries,
  splitVisible,
  viewportWidth,
  currentMaxSplitCount,
  sessions,
  activeSessionId,
  pendingStreamLaunchIntent,
  sharedRemoteWindowSlotProps,
  renderRemoteWindow,
  onRequestRemoteWindowStreamStart,
  onPrepareStreamHost,
  onWorkspaceLayoutChange,
  onWorkspaceSelect,
  onWorkspaceAdd,
  onAddWorkspaceContent,
  onEditWorkspace,
  onWorkspaceClose,
  onWorkspaceAutoRestore,
  onOpenSettings,
  onWorkspacePrepared,
  onWorkspaceReady,
  onWorkspaceFailure,
  onWorkspaceStreamPlaying,
  onStreamPlaying,
  onStreamLaunchIntentConsumed,
  onSwitchSession,
  splitPane,
  setActivePane,
  handleRemoteWindowInputContextChange,
  handleRemoteWindowOverlayOpenStateChange,
  handleRemoteWindowBodySubscriptionSuppressedChange,
  reportStreamSurface,
}: UseTerminalWorkspaceStageProjectionOptions) {
  const [singleHosts, setSingleHosts] = useState<ReadonlySet<string>>(() => new Set());
  const composition = workspaceComposition(workspace);
  const canvases = useMemo(
    () => new Map(composition.groups.map((group) => [group.id, new Map<string, HTMLCanvasElement>()])),
    [workspaceId, composition.signature],
  );
  const quad = workspace.quadLayout;
  const usePresets = Boolean(
    quad
      || composition.groups.length
      || viewportWidth < 1024
      || workspace.panes.every((pane) => !pane.tabs.length),
  );

  const closePane = (paneId: string) => {
    const plan = TERMINAL_PANE_CLOSE_CHIPS.run(undefined, {
      workspace,
      paneId,
      activeSessionId,
      sessions,
    });
    onWorkspaceLayoutChange?.(plan.nextWorkspace);
    if (plan.switchToTuiSessionId) {
      onSwitchSession(plan.switchToTuiSessionId);
    }
  };

  const tabs =
    workspaceTabs && onWorkspaceSelect && onWorkspaceAdd && workspaceId && onAddWorkspaceContent ? (
      <WorkspaceTabStrip
        tabs={workspaceTabs}
        onSelect={onWorkspaceSelect}
        onAdd={onWorkspaceAdd}
        actions={
          <>
            <button type="button" onClick={onEditWorkspace}>
              分区布局
            </button>
            {splitVisible && (
              <button type="button" onClick={() => closePane(workspace.activePaneId)}>
                关闭当前面板
              </button>
            )}
            {workspaceTabs.length > 1 && (
              <button type="button" onClick={() => onWorkspaceClose?.(workspaceId)}>
                关闭当前标签
              </button>
            )}
            <label>
              <input
                type="checkbox"
                checked={Boolean(workspaceAutoRestore)}
                onChange={(event) => onWorkspaceAutoRestore?.(event.currentTarget.checked)}
              />{' '}
              启动时恢复上次布局
            </label>
            <button type="button" onClick={onOpenSettings}>
              设置和升级
            </button>
          </>
        }
      />
    ) : null;

  const stageEntries: VisibleWorkspacePaneEntry[] = !workspaceLayout
    ? [...visiblePaneEntries]
    : visiblePaneEntries.map((entry) => {
        const { pane, session } = entry;
        const focused = pane.id === workspace.activePaneId;
        const tab = pane.tabs.find((item) => item.id === pane.activeTabId);
        const binding = tab?.content;
        const select = () => onAddWorkspaceContent?.(pane.id);
        const actions = (
          <div
            className="workspace-pane-actions"
            role="toolbar"
            aria-label={`面板 ${entry.paneIndex + 1} 布局`}
            onPointerDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onClick={(event) => event.stopPropagation()}
          >
            {!usePresets &&
              workspace.panes.length < currentMaxSplitCount &&
              (['right', 'down'] as const).map((direction) => (
                <button
                  key={direction}
                  type="button"
                  aria-label={direction === 'right' ? '左右分屏' : '上下分屏'}
                  onClick={() => splitPane(pane.id, direction)}
                >
                  <svg
                    aria-hidden="true"
                    width="15"
                    height="15"
                    viewBox="0 0 16 16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.4"
                  >
                    <rect x="1.5" y="2" width="13" height="12" rx="2" />
                    <path d={direction === 'right' ? 'M8 2v12' : 'M2 8h12'} />
                  </svg>
                </button>
              ))}
            {splitVisible && (
              <button
                type="button"
                aria-label={`关闭面板 ${entry.paneIndex + 1}`}
                onClick={() => closePane(pane.id)}
              >
                ×
              </button>
            )}
          </div>
        );
        if (session) return { ...entry, actions };
        const stream = binding && binding.kind !== 'tui' ? binding : null;
        const group = composition.groups.find((item) =>
          item.members.some((member) => member.paneId === pane.id),
        );
        const previews = group && canvases.get(group.id);
        const grouped = group && group.members.length > 1 && group.primary === pane.id;
        const preview = group && group.primary !== pane.id;
        const single = stream && singleHosts.has(stream.connectionRef);
        const slot = `${workspaceId}/${group?.id ?? pane.id}`;
        const mountKey = preview ? `preview-${pane.id}` : (group?.id ?? pane.id);
        return {
          ...entry,
          actions,
          mountKey,
          content: (
            <div
              className="workspace-pane"
              data-workspace-pane={pane.id}
              data-preview={(quad && !focused) || undefined}
              onPointerDown={(event) => {
                if (quad && !focused) event.stopPropagation();
              }}
              onPointerDownCapture={() => {
                if (!quad && !focused) setActivePane(pane.id);
              }}
            >
              {composition.error ? (
                <span role="alert">{composition.error}</span>
              ) : preview && stream ? (
                <button
                  type="button"
                  className="workspace-preview"
                  data-single-window={single || undefined}
                  onClick={() => setActivePane(pane.id)}
                  aria-label={`切换到${stream.title || stream.targetRef}`}
                >
                  {single ? (
                    <small>更新主机可实时预览</small>
                  ) : (
                    <canvas
                      key={JSON.stringify([stream.connectionRef, stream.targetRef])}
                      ref={(canvas) => {
                        if (!previews) return;
                        if (canvas) previews.set(stream.targetRef, canvas);
                        else previews.delete(stream.targetRef);
                      }}
                    />
                  )}
                  <span>{stream.title || stream.targetRef}</span>
                </button>
              ) : stream ? (
                <WorkspaceStreamPane
                  key={JSON.stringify([
                    slot,
                    grouped
                      ? group.members.map(
                          (item) => workspace.panes.find((p) => p.id === item.paneId)?.activeTabId,
                        )
                      : pane.activeTabId,
                  ])}
                  onSingleWindowMode={
                    grouped
                      ? (active) =>
                          setSingleHosts((previous) => {
                            if (previous.has(stream.connectionRef) === active) return previous;
                            const next = new Set(previous);
                            if (active) next.add(stream.connectionRef);
                            else next.delete(stream.connectionRef);
                            return next;
                          })
                      : undefined
                  }
                  atlasKinds={grouped ? group.members.map((item) => item.kind) : undefined}
                  workspaceCandidate={workspaceCandidate}
                  onWorkspacePrepared={
                    group && onWorkspacePrepared
                      ? (control) => onWorkspacePrepared(group.id, control)
                      : undefined
                  }
                  onWorkspaceReady={
                    group && onWorkspaceReady ? () => onWorkspaceReady(group.id) : undefined
                  }
                  onWorkspaceFailure={onWorkspaceFailure}
                  atlasTargets={grouped ? group.members.map((item) => item.targetRef) : undefined}
                  atlasBindings={
                    grouped
                      ? group.members.map((item) => {
                          const member = workspace.panes.find((p) => p.id === item.paneId);
                          const saved = member?.tabs.find((t) => t.id === member.activeTabId)?.content;
                          return saved && saved.kind !== 'tui' ? saved : {};
                        })
                      : undefined
                  }
                  atlasSlots={grouped ? group.members.map((item) => item.slot) : undefined}
                  atlasFocus={grouped ? stream.targetRef : undefined}
                  slot={slot}
                  content={stream}
                  workspaceControls={workspaceControls}
                  workspaceHosts={workspaceHosts}
                  onPrepareStreamHost={onPrepareStreamHost}
                  renderRemoteWindow={renderRemoteWindow}
                  onRequestRemoteWindowStreamStart={onRequestRemoteWindowStreamStart}
                  onStreamLaunchIntentConsumed={onStreamLaunchIntentConsumed}
                  select={select}
                  overlay={{
                    ...sharedRemoteWindowSlotProps,
                    workspaceFocused: focused,
                    workspaceSplit: splitVisible,
                    workspaceQuad: Boolean(quad && splitVisible),
                    workspaceAtlasPreviews: grouped ? previews : undefined,
                    workspaceAtlasSelect: grouped
                      ? (id: string) => {
                          const member = group.members.find((item) => item.targetRef === id);
                          if (member) setActivePane(member.paneId);
                        }
                      : undefined,
                    pendingStreamLaunchIntent: focused ? pendingStreamLaunchIntent : null,
                    onStreamPlaying: (sessionId, target) => {
                      const app = formatRemoteWindowAppName(target);
                      const title = target.videoTarget.title?.trim();
                      if (workspaceId && (!grouped || stream.targetRef === target.streamTargetId)) {
                        onWorkspaceStreamPlaying?.(
                          workspaceId,
                          pane.id,
                          tab!.id,
                          target.streamTargetId,
                          title && title !== app ? `${app} · ${title}` : app,
                          target.videoTarget.appBundleId,
                          target.videoTarget.ownerName,
                        );
                      }
                      onStreamPlaying?.(sessionId, target);
                    },
                    onExplicitClose: () => closePane(pane.id),
                    onInputContextChange: focused ? handleRemoteWindowInputContextChange : undefined,
                    onPipSurfaceChange: focused ? reportStreamSurface : undefined,
                    onOpenStateChange: focused ? handleRemoteWindowOverlayOpenStateChange : undefined,
                    onBodySubscriptionSuppressedChange: focused
                      ? handleRemoteWindowBodySubscriptionSuppressedChange
                      : undefined,
                  }}
                />
              ) : (
                <div className="workspace-empty">
                  {tab && <span role="status">上次的终端会话暂不可用</span>}
                  <button
                    type="button"
                    className="workspace-primary"
                    onClick={select}
                    aria-label="添加内容"
                  >
                    {quad && !focused ? '＋' : '＋ 添加内容'}
                  </button>
                </div>
              )}
              {quad && stream && !focused && !preview && !composition.error && (
                <button
                  type="button"
                  className="workspace-promote"
                  aria-label={`切换到${stream.title || stream.targetRef}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    setActivePane(pane.id);
                  }}
                />
              )}
            </div>
          ),
        };
      });

  return {
    quad,
    tabs,
    stageEntries,
  };
}

export function RemoteWindowDirectLaunchShield({
  nonce,
  onConsumed,
  onStreamExit,
}: {
  readonly nonce: number;
  readonly onConsumed?: (nonce: number) => void;
  readonly onStreamExit: () => void;
}) {
  return (
    <div
      data-testid="remote-window-direct-launch-shield"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 90,
        background: '#0b0f17',
        color: '#e5edf7',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 12,
        pointerEvents: 'auto',
      }}
    >
      <span style={{ fontSize: 14, fontWeight: 600 }}>正在连接远程串流…</span>
      <button
        type="button"
        data-testid="remote-window-direct-launch-cancel"
        onClick={() => {
          onConsumed?.(nonce);
          onStreamExit();
        }}
        style={{
          padding: '6px 14px',
          borderRadius: 8,
          border: '1px solid rgba(255,255,255,0.28)',
          background: 'rgba(24, 34, 48, 0.92)',
          color: '#f3f6fb',
          fontSize: 12,
          fontWeight: 700,
          cursor: 'pointer',
        }}
      >
        取消
      </button>
    </div>
  );
}
