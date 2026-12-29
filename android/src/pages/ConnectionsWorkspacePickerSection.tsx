import { BATCH_BAR_POLICY, WORKSPACE_PICKER_ITEM_ACTION_RULES } from './ConnectionsWorkspacePickerSection.tables.generated';
// @policy-pep
import { decideWorkspaceExact } from '@zterm/shared/workspace/workspace-policy-wasm';
import { useState } from 'react';
import {
  formatRemoteWindowAppName,
  projectTopRemoteAppLaunchShortcuts,
  recordRemoteAppLaunchUse,
  readRemoteAppLaunchShortcuts,
  writeRemoteAppLaunchShortcuts,
  removeRemoteAppLaunchShortcut,
  resolveVisiblePickerKinds,
  sessionSemanticOwnersMatch,
  upsertRemoteAppLaunchShortcut,
  VIRTUAL_DISPLAY_RESOLUTION_PRESETS,
  type RemoteAppLaunchShortcut,
} from '@zterm/shared';
import { TRAVERSAL_ROUTE_DIAGNOSTIC_LABEL_TABLE } from '@zterm/shared/connection/traversal/route-diagnostics';
import { AmbientButton, MinimalIcon } from '../components/ambient';
import { mobileTheme } from '../lib/mobile-ui';
import type {
  Host,
  RemoteWindowStreamTargetManifest,
  TraversalRelayDeviceSnapshot,
  WorkspaceEditorMode,
} from '../lib/types';
import {
  getHostEndpoint,
  getServerPrefKey,
  getSessionEndpoint,
  getSessionLabel,
  pageStyle,
  resolvePreferredServerName,
  type ConnectionsHomeActiveSession,
} from './connections-page-helpers';
import type { HostHealthSnapshotMap } from './useConnectionsHostHealthProbe';
import {
  isWorkspaceVirtualDisplayTarget,
  VIRTUAL_DISPLAY_AREA_MAX,
  VIRTUAL_DISPLAY_DIMENSION_MAX,
  VIRTUAL_DISPLAY_DIMENSION_MIN,
  VIRTUAL_DISPLAY_TARGET_TITLE,
  WORKSPACE_PICKER_KIND_OPTIONS,
  type WorkspaceStreamTargetKind,
} from './workspace-stream-target';

export type WorkspacePickerBatchItem =
  | {
      readonly key: string;
      readonly category: 'tui';
      readonly label: string;
      readonly kind: 'tui-existing';
      readonly host: Host;
      readonly sessionId: string;
    }
  | {
      readonly key: string;
      readonly category: 'tui';
      readonly label: string;
      readonly kind: 'tui-remote';
      readonly host: Host;
      readonly sessionName: string;
    }
  | {
      readonly key: string;
      readonly category: 'tui';
      readonly label: string;
      readonly kind: 'tui-create';
      readonly host: Host;
    }
  | {
      readonly key: string;
      readonly category: 'stream' | 'host-browser';
      readonly label: string;
      readonly kind: 'stream' | 'host-browser';
      readonly host: Host;
      readonly sessionId: string;
      readonly target: RemoteWindowStreamTargetManifest;
      readonly catalog?: readonly RemoteWindowStreamTargetManifest[];
      readonly virtualDisplaySizeMode?: 'manual' | 'adaptive';
    };

const homeAction = {
  height: 'auto',
  minHeight: '44px',
  maxWidth: '100%',
  whiteSpace: 'normal',
  overflowWrap: 'anywhere',
} as const;

const homeTitle = {
  display: 'block',
  fontSize: '15px',
  fontWeight: 600,
  whiteSpace: 'normal',
  overflowWrap: 'anywhere',
} as const;

const homeEndpoint = {
  ...homeTitle,
  marginTop: '4px',
  fontSize: '12px',
  fontWeight: 500,
  color: mobileTheme.colors.lightMuted,
};

export interface WorkspacePickerItemActionRow {
  readonly itemKind: 'tui-tmux' | 'tui-window' | 'browser-window' | 'app-window' | 'virtual-display';
  readonly canClose: boolean;
}


const PICKER_CLOSE_BUTTON_STYLE = {
  position: 'absolute' as const,
  top: 6,
  right: 6,
  zIndex: 2,
  width: 24,
  height: 24,
  minWidth: 24,
  minHeight: 24,
  borderRadius: '50%',
  border: '1px solid var(--zterm-panel-border)',
  background: 'color-mix(in srgb, var(--zterm-panel-surface) 92%, black)',
  color: 'var(--zterm-panel-text)',
  display: 'grid' as const,
  placeItems: 'center' as const,
  fontSize: 14,
  lineHeight: 1,
  padding: 0,
};

export interface ConnectionsWorkspacePickerSectionProps {
  readonly source: Host | undefined;
  readonly sourceSupportsStream?: boolean;
  readonly sourceHasBrowser?: boolean;
  readonly tuiHost: Host | undefined;
  readonly savedConnections: readonly Host[];
  readonly orderedSavedConnections: readonly Host[];
  readonly serverAliases: Readonly<Record<string, string>>;
  readonly relayDevices: readonly TraversalRelayDeviceSnapshot[];
  readonly allStreamLookupSessions: readonly ConnectionsHomeActiveSession[];
  readonly hostHealthByKey: HostHealthSnapshotMap;
  readonly sourceSessions: readonly ConnectionsHomeActiveSession[];
  readonly remoteNames: readonly string[] | null;
  readonly workspacePickerKind: 'tui' | WorkspaceStreamTargetKind | null;
  readonly workspacePickerError: string | null;
  readonly workspacePickerLoading: boolean;
  readonly pickerError: string | null;
  readonly workspacePickerTargets: readonly RemoteWindowStreamTargetManifest[] | undefined;
  readonly workspacePickerTuiWindowTargets?: readonly RemoteWindowStreamTargetManifest[] | undefined;
  readonly workspacePickerTuiWindowsLoading?: boolean;
  readonly selectedStreamHost: Host | null;
  readonly pendingStreamSessionState: ConnectionsHomeActiveSession['state'] | undefined;
  readonly workspaceVirtualCandidate: RemoteWindowStreamTargetManifest | null;
  readonly workspaceVirtualWidth: string;
  readonly workspaceVirtualHeight: string;
  readonly workspaceVirtualAdaptedAppId: string;
  readonly workspaceVirtualError: string | null;
  readonly multiSelectMode?: boolean;
  readonly commitMode?: WorkspaceEditorMode;
  readonly selectedBatchItems?: readonly WorkspacePickerBatchItem[];
  readonly batchCommitBusy?: boolean;
  readonly onToggleBatchItem?: (item: WorkspacePickerBatchItem) => void;
  readonly onRemoveBatchItem?: (key: string) => void;
  readonly onCommitBatch?: (options: { autoApply: boolean }) => void;
  readonly onSetSourceId: (hostId: string) => void;
  readonly onBackWorkspacePicker: () => void;
  readonly onCancelWorkspacePicker: () => void;
  readonly onClearWorkspaceContent: () => void;
  readonly onChooseWorkspacePickerKind: (host: Host, kind: 'tui' | WorkspaceStreamTargetKind) => void;
  readonly onConnectWorkspacePickerTarget: (
    target: RemoteWindowStreamTargetManifest,
    explicitKind?: WorkspaceStreamTargetKind,
    options?: { launchAsFloating?: boolean },
  ) => void;
  readonly onCloseWorkspacePickerTarget?: (target: RemoteWindowStreamTargetManifest) => void;
  readonly onLaunchWorkspacePickerTarget?: (
    request: { kind: 'browser' | 'app'; appName?: string; appBundleId?: string; newWindow?: boolean },
  ) => void;
  readonly onCloseWorkspaceTuiSession?: (host: Host, sessionName: string) => void;
  readonly closingTargetId?: string | null;
  readonly closingTuiSessionKey?: string | null;
  readonly launchingTargetBusy?: boolean;
  readonly onConfirmWorkspaceVirtualDisplay: (options?: { launchAsFloating?: boolean }) => void;
  readonly onSetWorkspaceVirtualPreset: (preset: string) => void;
  readonly onSetWorkspaceVirtualAdaptedAppId: (targetId: string) => void;
  readonly onSetWorkspaceVirtualWidth: (width: string) => void;
  readonly onSetWorkspaceVirtualHeight: (height: string) => void;
  readonly onResumeSession?: (sessionId: string) => void;
  readonly onOpenSavedConnection?: (host: Host, selection?: { name: string } | { create: true }) => void;
  readonly onListWorkspaceSessions?: (host: Host) => Promise<string[]>;
  readonly onAddConnection?: () => void;
  readonly onEditConnection?: (host: Host) => void;
}

export function ConnectionsWorkspacePickerSection({
  source,
  sourceSupportsStream = true,
  sourceHasBrowser,
  tuiHost,
  savedConnections,
  orderedSavedConnections,
  serverAliases,
  relayDevices,
  allStreamLookupSessions,
  hostHealthByKey,
  sourceSessions,
  remoteNames,
  workspacePickerKind,
  workspacePickerError,
  workspacePickerLoading,
  pickerError,
  workspacePickerTargets,
  workspacePickerTuiWindowTargets,
  workspacePickerTuiWindowsLoading,
  selectedStreamHost,
  pendingStreamSessionState,
  workspaceVirtualCandidate,
  workspaceVirtualWidth,
  workspaceVirtualHeight,
  workspaceVirtualAdaptedAppId,
  workspaceVirtualError,
  multiSelectMode = false,
  commitMode = 'manage',
  selectedBatchItems = [],
  batchCommitBusy = false,
  onToggleBatchItem,
  onRemoveBatchItem,
  onCommitBatch,
  onSetSourceId,
  onBackWorkspacePicker,
  onCancelWorkspacePicker,
  onClearWorkspaceContent,
  onChooseWorkspacePickerKind,
  onConnectWorkspacePickerTarget,
  onCloseWorkspacePickerTarget,
  onLaunchWorkspacePickerTarget,
  onCloseWorkspaceTuiSession,
  closingTargetId = null,
  closingTuiSessionKey = null,
  launchingTargetBusy = false,
  onConfirmWorkspaceVirtualDisplay,
  onSetWorkspaceVirtualPreset,
  onSetWorkspaceVirtualAdaptedAppId,
  onSetWorkspaceVirtualWidth,
  onSetWorkspaceVirtualHeight,
  onResumeSession,
  onOpenSavedConnection,
  onListWorkspaceSessions,
  onAddConnection,
  onEditConnection,
}: ConnectionsWorkspacePickerSectionProps) {
  const [launchAppName, setLaunchAppName] = useState('');
  const [launchShortcutKey, setLaunchShortcutKey] = useState('');
  const [launchAsFloating, setLaunchAsFloating] = useState(false);
  const [showAllLaunchShortcuts, setShowAllLaunchShortcuts] = useState(false);
  const [appLaunchShortcuts, setAppLaunchShortcuts] = useState<RemoteAppLaunchShortcut[]>(() =>
    readRemoteAppLaunchShortcuts());
  const persistAppLaunchShortcuts = (next: RemoteAppLaunchShortcut[]) => {
    setAppLaunchShortcuts(next);
    writeRemoteAppLaunchShortcuts(next);
  };
  const triggerLaunchApp = (appName: string) => {
    const trimmed = appName.trim();
        if (!(!trimmed || launchingTargetBusy || !onLaunchWorkspacePickerTarget)) {
    persistAppLaunchShortcuts(recordRemoteAppLaunchUse(appLaunchShortcuts, trimmed));
    onLaunchWorkspacePickerTarget({ kind: 'app', appName: trimmed });
    }
  };
  const { top: topAppLaunchShortcuts, rest: restAppLaunchShortcuts } = projectTopRemoteAppLaunchShortcuts(
    appLaunchShortcuts,
    3,
  );
  const visibleAppLaunchShortcuts = showAllLaunchShortcuts
    ? [...topAppLaunchShortcuts, ...restAppLaunchShortcuts]
    : topAppLaunchShortcuts;
  return (
    <main
      data-testid="connections-home"
      style={{
        ...pageStyle,
        width: '100%',
        height: '100%',
        padding: 8,
        boxSizing: 'border-box',
        minWidth: 0,
        minHeight: 0,
        overflow: 'auto',
        overflowWrap: 'anywhere',
      }}
    >
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'flex-start',
          margin: '0 auto',
          width: '100%',
          maxWidth: 540,
          minWidth: 0,
          minHeight: 0,
          height: '100%',
          overflow: 'auto',
          paddingBottom: 'max(24px, env(safe-area-inset-bottom, 0px))',
          boxSizing: 'border-box',
        }}
      >
        <section
          aria-label="添加工作区内容"
          data-testid="workspace-picker"
          style={{
            display: 'grid',
            gap: 16,
            padding: 12,
            paddingBottom: multiSelectMode ? 112 : 12,
            minWidth: 0,
            minHeight: 0,
            overflow: 'auto',
          }}
        >
          <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, minWidth: 0 }}>
            {source && (
              <AmbientButton type="button" onClick={onBackWorkspacePicker} style={{ ...homeAction, minHeight: 40 }}>
                {workspaceVirtualCandidate ? '返回目标' : '返回主机'}
              </AmbientButton>
            )}
            <h1 style={{ margin: 0, fontSize: 15, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {source
                ? (serverAliases[getServerPrefKey(source)] || resolvePreferredServerName(source, [...relayDevices]))
                : '选择主机'}
            </h1>
            <AmbientButton
              type="button"
              className="workspace-picker-header-cancel"
              aria-label="取消"
              onClick={onCancelWorkspacePicker}
              style={{ ...homeAction, minHeight: 40 }}
            >
              取消
            </AmbientButton>
          </header>
          {source ? (
            <div
              data-testid="workspace-picker-launch-mode"
              role="group"
              aria-label="窗口打开方式"
              style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}
            >
              <AmbientButton
                type="button"
                data-testid="workspace-picker-launch-mode-docked"
                aria-pressed={!launchAsFloating}
                onClick={() => setLaunchAsFloating(false)}
                style={{
                  ...homeAction,
                  minHeight: 36,
                  outline: !launchAsFloating ? '2px solid currentColor' : undefined,
                }}
              >
                嵌入排版
              </AmbientButton>
              <AmbientButton
                type="button"
                data-testid="workspace-picker-launch-mode-floating"
                aria-pressed={launchAsFloating}
                onClick={() => setLaunchAsFloating(true)}
                style={{
                  ...homeAction,
                  minHeight: 36,
                  outline: launchAsFloating ? '2px solid currentColor' : undefined,
                }}
              >
                独立浮窗
              </AmbientButton>
            </div>
          ) : null}
          {!source ? (
            <div data-testid="workspace-picker-host-list" style={{ display: 'grid', gap: 8, minWidth: 0 }}>
              {orderedSavedConnections.map((host) => {
                const label = serverAliases[getServerPrefKey(host)] || resolvePreferredServerName(host, [...relayDevices]);
                const active = allStreamLookupSessions.find(
                  (item) => item.state === 'connected' && sessionSemanticOwnersMatch(host, item),
                );
                const endpoint = active ? getSessionEndpoint(active) : getHostEndpoint(host, hostHealthByKey[host.id]);
                return (
                  <AmbientButton
                    key={host.id}
                    type="button"
                    onClick={() => onSetSourceId(host.id)}
                    style={{ ...homeAction, minWidth: 0, textAlign: 'left', display: 'grid', justifyContent: 'start' }}
                  >
                    <span style={homeTitle}>{label}</span>
                    <span style={homeEndpoint}>
                      {active ? '已连接' : '候选线路'} ·{' '}
                      {active?.resolvedPath && `${TRAVERSAL_ROUTE_DIAGNOSTIC_LABEL_TABLE[active.resolvedPath]} · `}
                      {endpoint}
                    </span>
                  </AmbientButton>
                );
              })}
              {savedConnections.length === 0 && <div role="status">暂无已配置主机</div>}
              {onAddConnection && (
                <AmbientButton type="button" onClick={onAddConnection} style={{ ...homeAction, minHeight: 44, marginTop: 4 }}>
                  添加主机
                </AmbientButton>
              )}
            </div>
          ) : (workspaceVirtualCandidate ? null : (() => {
            const visibleKinds = resolveVisiblePickerKinds({
              supportsStream: sourceSupportsStream,
              hasBrowserCapability: sourceHasBrowser ?? sourceSupportsStream,
            });
            const visibleOptions = WORKSPACE_PICKER_KIND_OPTIONS.filter((opt) =>
              visibleKinds.includes(opt.id),
            );
            return visibleOptions.length === 0
              || (visibleOptions.length === 1 && workspacePickerKind === visibleOptions[0]?.id)
              ? null
              : (
              <div
                data-testid="workspace-picker-types"
                style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 96px), 1fr))', gap: 8 }}
              >
                {visibleOptions.map((option) => {
                  const categoryCount = multiSelectMode
                    ? selectedBatchItems.filter((item) => item.category === option.id).length
                    : 0;
                  return (
                    <AmbientButton
                      key={option.id}
                      type="button"
                      aria-pressed={workspacePickerKind === option.id}
                      onClick={() => onChooseWorkspacePickerKind(source, option.id)}
                      style={{
                        ...homeAction,
                        minWidth: 0,
                        outline: workspacePickerKind === option.id ? '2px solid currentColor' : undefined,
                      }}
                    >
                      {option.label}
                      {categoryCount > 0 ? ` (${categoryCount})` : ''}
                    </AmbientButton>
                  );
                })}
              </div>
            );
            })())}
          {tuiHost ? (
            <div style={{ display: 'grid', gap: 8 }}>
              {sourceSessions.map((item) => {
                const key = `tui-existing:${tuiHost.id}:${item.id}`;
                const order = multiSelectMode ? selectedBatchItems.findIndex((b) => b.key === key) + 1 : 0;
                const label = getSessionLabel(item);
                const tmuxName = item.sessionName?.trim() || '';
                const canCloseTui = Boolean(
                  onCloseWorkspaceTuiSession
                  && tmuxName
                  && decideWorkspaceExact(WORKSPACE_PICKER_ITEM_ACTION_RULES, { itemKind: 'tui-tmux' }).canClose,
                );
                const closeKey = `${tuiHost.id}:${tmuxName}`;
                return (
                  <div key={item.id} style={{ position: 'relative', minWidth: 0 }}>
                    <AmbientButton
                      type="button"
                      aria-pressed={multiSelectMode ? order > 0 : undefined}
                      style={{
                        ...homeAction,
                        width: '100%',
                        paddingRight: canCloseTui ? 38 : undefined,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        outline: order > 0 ? '1px solid color-mix(in srgb, var(--zterm-panel-text, #e2e8f0) 45%, transparent)' : undefined,
                      }}
                      onClick={() => {
                        multiSelectMode && onToggleBatchItem
                          ? onToggleBatchItem({ key, category: 'tui', label, kind: 'tui-existing', host: tuiHost, sessionId: item.id })
                          : onResumeSession?.(item.id);
                      }}
                    >
                      <span>{label}</span>
                      {order > 0 ? <span style={{ fontSize: 12, fontWeight: 600 }}>{`✓ ${order}`}</span> : null}
                    </AmbientButton>
                    {canCloseTui ? (
                      <AmbientButton
                        type="button"
                        data-testid={`workspace-picker-close-tui-${tmuxName}`}
                        aria-label={`关闭终端会话 ${label}`}
                        title="关闭远端终端会话"
                        disabled={closingTuiSessionKey === closeKey}
                        onClick={(event) => {
                          event.stopPropagation();
                          onCloseWorkspaceTuiSession?.(tuiHost, tmuxName);
                        }}
                        style={PICKER_CLOSE_BUTTON_STYLE}
                      >
                        ×
                      </AmbientButton>
                    ) : null}
                  </div>
                );
              })}
              {remoteNames
                ?.filter((name) => !sourceSessions.some((item) => item.sessionName === name))
                .map((name) => {
                  const key = `tui-remote:${tuiHost.id}:${name}`;
                  const order = multiSelectMode ? selectedBatchItems.findIndex((b) => b.key === key) + 1 : 0;
                  const canCloseTui = Boolean(
                    onCloseWorkspaceTuiSession
                    && decideWorkspaceExact(WORKSPACE_PICKER_ITEM_ACTION_RULES, { itemKind: 'tui-tmux' }).canClose,
                  );
                  const closeKey = `${tuiHost.id}:${name}`;
                  return (
                    <div key={name} style={{ position: 'relative', minWidth: 0 }}>
                      <AmbientButton
                        type="button"
                        aria-pressed={multiSelectMode ? order > 0 : undefined}
                        style={{
                          ...homeAction,
                          width: '100%',
                          paddingRight: canCloseTui ? 38 : undefined,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          outline: order > 0 ? '1px solid color-mix(in srgb, var(--zterm-panel-text, #e2e8f0) 45%, transparent)' : undefined,
                        }}
                        onClick={() => {
                          multiSelectMode && onToggleBatchItem
                            ? onToggleBatchItem({ key, category: 'tui', label: name, kind: 'tui-remote', host: tuiHost, sessionName: name })
                            : onOpenSavedConnection?.(tuiHost, { name });
                        }}
                      >
                        <span>{name}</span>
                        {order > 0 ? <span style={{ fontSize: 12, fontWeight: 600 }}>{`✓ ${order}`}</span> : null}
                      </AmbientButton>
                      {canCloseTui ? (
                        <AmbientButton
                          type="button"
                          data-testid={`workspace-picker-close-tui-${name}`}
                          aria-label={`关闭终端会话 ${name}`}
                          title="关闭远端终端会话"
                          disabled={closingTuiSessionKey === closeKey}
                          onClick={(event) => {
                            event.stopPropagation();
                            onCloseWorkspaceTuiSession?.(tuiHost, name);
                          }}
                          style={PICKER_CLOSE_BUTTON_STYLE}
                        >
                          ×
                        </AmbientButton>
                      ) : null}
                    </div>
                  );
                })}
              {workspacePickerError ? (
                <div role="alert">{workspacePickerError}</div>
              ) : onListWorkspaceSessions && !remoteNames ? (
                <div role="status">正在读取终端会话…</div>
              ) : null}
              {remoteNames && tuiHost.terminalBackend !== 'rex' && (() => {
                const key = `tui-create:${tuiHost.id}`;
                const order = multiSelectMode ? selectedBatchItems.findIndex((b) => b.key === key) + 1 : 0;
                return (
                  <AmbientButton
                    type="button"
                    aria-pressed={multiSelectMode ? order > 0 : undefined}
                    style={{
                      ...homeAction,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                      outline: order > 0 ? '1px solid color-mix(in srgb, var(--zterm-panel-text, #e2e8f0) 45%, transparent)' : undefined,
                    }}
                    onClick={() => {
                      multiSelectMode && onToggleBatchItem
                        ? onToggleBatchItem({ key, category: 'tui', label: '新建终端会话', kind: 'tui-create', host: tuiHost })
                        : onOpenSavedConnection?.(tuiHost, { create: true });
                    }}
                  >
                    <span>新建终端会话</span>
                    {order > 0 ? <span style={{ fontSize: 12, fontWeight: 600 }}>{`✓ ${order}`}</span> : null}
                  </AmbientButton>
                );
              })()}
              {(workspacePickerTuiWindowsLoading || (workspacePickerTuiWindowTargets && workspacePickerTuiWindowTargets.length > 0)) && (
                <div data-testid="workspace-picker-tui-window-list" style={{ display: 'grid', gap: 8, marginTop: 4 }}>
                  <div style={{ fontSize: 12, fontWeight: 600, color: mobileTheme.colors.lightMuted }}>
                    终端窗口（iTerm2 等）
                  </div>
                  {workspacePickerTuiWindowsLoading && !workspacePickerTuiWindowTargets?.length ? (
                    <div role="status">正在读取终端窗口…</div>
                  ) : null}
                  {workspacePickerTuiWindowTargets?.map((target) => {
                    const key = `stream:${tuiHost.id}:${target.streamTargetId}`;
                    const order = multiSelectMode ? selectedBatchItems.findIndex((b) => b.key === key) + 1 : 0;
                    const cardTitle = target.videoTarget.title || target.videoTarget.windowId;
                    const canCloseTuiWindow = Boolean(
                      onCloseWorkspacePickerTarget
                      && target.videoTarget.kind === 'app-window'
                      && target.videoTarget.pid > 0
                      && decideWorkspaceExact(WORKSPACE_PICKER_ITEM_ACTION_RULES, { itemKind: 'tui-window' }).canClose,
                    );
                    return (
                      <div key={target.streamTargetId} style={{ position: 'relative', minWidth: 0 }}>
                        <AmbientButton
                          type="button"
                          data-testid="workspace-picker-tui-window-target"
                          aria-pressed={multiSelectMode ? order > 0 : undefined}
                          onClick={() => onConnectWorkspacePickerTarget(target, 'stream', { launchAsFloating })}
                          style={{
                            ...homeAction,
                            width: '100%',
                            paddingRight: canCloseTuiWindow ? 38 : undefined,
                            minWidth: 0,
                            textAlign: 'left',
                            display: 'grid',
                            justifyContent: 'start',
                            outline: order > 0 ? '1px solid color-mix(in srgb, var(--zterm-panel-text, #e2e8f0) 45%, transparent)' : undefined,
                          }}
                        >
                          <span style={homeTitle}>
                            {formatRemoteWindowAppName(target)}
                            {order > 0 ? ` · ✓ ${order}` : ''}
                          </span>
                          <span style={homeEndpoint}>
                            {cardTitle}
                          </span>
                        </AmbientButton>
                        {canCloseTuiWindow ? (
                          <AmbientButton
                            type="button"
                            data-testid={`workspace-picker-close-${target.streamTargetId}`}
                            aria-label={`关闭窗口 ${cardTitle}`}
                            title="关闭远端窗口"
                            disabled={closingTargetId === target.streamTargetId}
                            onClick={(event) => {
                              event.stopPropagation();
                              onCloseWorkspacePickerTarget?.(target);
                            }}
                            style={PICKER_CLOSE_BUTTON_STYLE}
                          >
                            ×
                          </AmbientButton>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : (
            source &&
            workspacePickerKind &&
            workspacePickerKind !== 'tui' && (
              <div
                data-testid="workspace-picker-target-list"
                style={{
                  minHeight: 0,
                  maxHeight: 'min(60vh, 32rem)',
                  overflowY: 'auto',
                  WebkitOverflowScrolling: 'touch',
                  display: 'grid',
                  alignContent: 'start',
                  gap: 8,
                }}
              >
                {!workspaceVirtualCandidate && (
                  <>
                    {workspacePickerLoading ? <div role="status">正在读取主机目录…</div> : null}
                    {pickerError ? (
                      <div role="alert" style={{ overflowWrap: 'anywhere' }}>
                        <div>{pickerError}</div>
                        {onEditConnection && selectedStreamHost && (
                          <AmbientButton
                            type="button"
                            onClick={() => {
                              onClearWorkspaceContent();
                              onEditConnection(selectedStreamHost);
                            }}
                            style={homeAction}
                          >
                            编辑主机
                          </AmbientButton>
                        )}
                        {pendingStreamSessionState !== 'error' && (
                          <AmbientButton
                            type="button"
                            onClick={() => onChooseWorkspacePickerKind(source, workspacePickerKind)}
                            style={homeAction}
                          >
                            重试
                          </AmbientButton>
                        )}
                      </div>
                    ) : null}
                    {onLaunchWorkspacePickerTarget && workspacePickerKind === 'host-browser' ? (
                      <AmbientButton
                        type="button"
                        data-testid="workspace-picker-launch-browser"
                        disabled={launchingTargetBusy}
                        onClick={() => onLaunchWorkspacePickerTarget({ kind: 'browser', newWindow: true })}
                        style={homeAction}
                      >
                        {launchingTargetBusy ? '正在打开浏览器…' : '＋ 打开新浏览器'}
                      </AmbientButton>
                    ) : null}
                    {onLaunchWorkspacePickerTarget && workspacePickerKind === 'stream' ? (
                      <div data-testid="workspace-picker-launch-section" style={{ display: 'grid', gap: 8 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--zterm-panel-muted)' }}>
                            新开应用（按频率 Top 3）
                          </span>
                          {restAppLaunchShortcuts.length > 0 ? (
                            <AmbientButton
                              type="button"
                              data-testid="workspace-picker-launch-shortcuts-toggle"
                              onClick={() => setShowAllLaunchShortcuts((prev) => !prev)}
                              style={{
                                border: '1px solid var(--zterm-panel-border)',
                                borderRadius: 8,
                                background: 'transparent',
                                color: 'var(--zterm-panel-text)',
                                fontSize: 11,
                                padding: '2px 8px',
                              }}
                            >
                              {showAllLaunchShortcuts ? '收起' : `更多 (${restAppLaunchShortcuts.length})`}
                            </AmbientButton>
                          ) : null}
                        </div>
                        <div
                          data-testid="workspace-picker-launch-shortcuts"
                          style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}
                        >
                          {visibleAppLaunchShortcuts.map((shortcut) => (
                            <div
                              key={shortcut.id}
                              style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}
                            >
                              <AmbientButton
                                type="button"
                                data-testid={`workspace-picker-launch-shortcut-${shortcut.id}`}
                                disabled={launchingTargetBusy}
                                onClick={() => triggerLaunchApp(shortcut.appName)}
                                style={{
                                  ...homeAction,
                                  minHeight: 32,
                                  padding: '4px 10px',
                                  fontSize: 12,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 5,
                                }}
                              >
                                <span>＋ {shortcut.label}</span>
                                {shortcut.shortcutKey ? (
                                  <span style={{ fontSize: 11, opacity: 0.75 }}>{shortcut.shortcutKey}</span>
                                ) : null}
                              </AmbientButton>
                              {!shortcut.builtIn ? (
                                <AmbientButton
                                  type="button"
                                  aria-label={`删除快捷应用 ${shortcut.label}`}
                                  onClick={() => persistAppLaunchShortcuts(
                                    removeRemoteAppLaunchShortcut(appLaunchShortcuts, shortcut.id),
                                  )}
                                  style={{
                                    border: 'none',
                                    background: 'transparent',
                                    color: 'var(--zterm-panel-muted)',
                                    fontSize: 12,
                                    padding: '2px 4px',
                                  }}
                                >
                                  ×
                                </AmbientButton>
                              ) : null}
                            </div>
                          ))}
                        </div>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                          <input
                            type="text"
                            value={launchAppName}
                            data-testid="workspace-picker-launch-app-input"
                            placeholder="输入应用名称（如 Safari、Antigravity）"
                            onChange={(event) => setLaunchAppName(event.currentTarget.value)}
                            onKeyDown={(event) => {
                                                            if (event.key === 'Enter' && launchAppName.trim() && !launchingTargetBusy) {
                              triggerLaunchApp(launchAppName);
                              setLaunchAppName('');
                              }
                            }}
                            style={{
                              flex: '1 1 160px',
                              minWidth: 0,
                              minHeight: 38,
                              padding: '0 10px',
                              borderRadius: 10,
                              border: '1px solid var(--zterm-panel-border)',
                              background: 'var(--zterm-panel-surface)',
                              color: 'var(--zterm-panel-text)',
                              fontSize: 13,
                            }}
                          />
                          <input
                            type="text"
                            value={launchShortcutKey}
                            data-testid="workspace-picker-launch-shortcut-key-input"
                            placeholder="快捷键(可选)"
                            onChange={(event) => setLaunchShortcutKey(event.currentTarget.value)}
                            style={{
                              width: 88,
                              minHeight: 38,
                              padding: '0 8px',
                              borderRadius: 10,
                              border: '1px solid var(--zterm-panel-border)',
                              background: 'var(--zterm-panel-surface)',
                              color: 'var(--zterm-panel-text)',
                              fontSize: 12,
                            }}
                          />
                          <AmbientButton
                            type="button"
                            data-testid="workspace-picker-launch-app"
                            disabled={launchingTargetBusy || !launchAppName.trim()}
                            onClick={() => {
                              const name = launchAppName.trim();
                                                            if (name) {
                              triggerLaunchApp(name);
                              setLaunchAppName('');
                              }
                            }}
                            style={{ ...homeAction, flexShrink: 0, minHeight: 38 }}
                          >
                            {launchingTargetBusy ? '启动中…' : '＋ 打开应用'}
                          </AmbientButton>
                          <AmbientButton
                            type="button"
                            data-testid="workspace-picker-save-launch-shortcut"
                            disabled={!launchAppName.trim()}
                            onClick={() => {
                              const name = launchAppName.trim();
                                                            if (name) {
                              persistAppLaunchShortcuts(
                                upsertRemoteAppLaunchShortcut(appLaunchShortcuts, {
                                  appName: name,
                                  label: name,
                                  shortcutKey: launchShortcutKey,
                                }),
                              );
                              setLaunchAppName('');
                              setLaunchShortcutKey('');
                              }
                            }}
                            style={{ ...homeAction, flexShrink: 0, minHeight: 38 }}
                          >
                            + 快捷键
                          </AmbientButton>
                        </div>
                      </div>
                    ) : null}
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 138px), 1fr))',
                        gap: 8,
                      }}
                    >
                      {workspacePickerTargets?.map((target) => {
                        const canCloseTarget = Boolean(
                          onCloseWorkspacePickerTarget
                          && target.videoTarget.kind === 'app-window'
                          && target.videoTarget.pid > 0
                          && !isWorkspaceVirtualDisplayTarget(target),
                        );
                        const cardTitle = isWorkspaceVirtualDisplayTarget(target)
                          ? VIRTUAL_DISPLAY_TARGET_TITLE
                          : (target.videoTarget.title || target.videoTarget.windowId);
                        const batchKey = `${workspacePickerKind}:${source.id}:${target.streamTargetId}`;
                        const order = multiSelectMode
                          ? selectedBatchItems.findIndex((item) => item.key === batchKey) + 1
                          : 0;
                        return (
                          <div
                            key={target.streamTargetId}
                            style={{ position: 'relative', minWidth: 0 }}
                          >
                            <AmbientButton
                              type="button"
                              data-testid="workspace-picker-target"
                              aria-pressed={multiSelectMode ? order > 0 : undefined}
                              onClick={() => onConnectWorkspacePickerTarget(target, undefined, { launchAsFloating })}
                              style={{
                                ...homeAction,
                                display: 'grid',
                                gridTemplateColumns: 'minmax(0, 1fr)',
                                width: '100%',
                                minWidth: 0,
                                padding: 8,
                                textAlign: 'left',
                                outline: order > 0 ? '1px solid color-mix(in srgb, var(--zterm-panel-text, #e2e8f0) 45%, transparent)' : undefined,
                              }}
                            >
                              {order > 0 ? (
                                <span
                                  data-testid={`workspace-picker-selected-badge-${target.streamTargetId}`}
                                  style={{
                                    position: 'absolute',
                                    top: 6,
                                    left: 6,
                                    zIndex: 2,
                                    padding: '1px 6px',
                                    borderRadius: 999,
                                    fontSize: 11,
                                    fontWeight: 600,
                                    background: 'var(--zterm-panel-active)',
                                    color: 'var(--zterm-panel-active-text)',
                                  }}
                                >
                                  {`✓ ${order}`}
                                </span>
                              ) : null}
                              <span
                                data-testid="workspace-picker-preview"
                                style={{
                                  display: 'grid',
                                  placeItems: 'center',
                                  width: '100%',
                                  aspectRatio: '16 / 9',
                                  background: 'var(--zterm-panel-surface)',
                                  color: 'var(--zterm-panel-text)',
                                  borderRadius: 8,
                                }}
                              >
                                <MinimalIcon name="window" size={28} />
                              </span>
                              <span style={{ display: 'grid', gridTemplateRows: '20px 18px', minWidth: 0 }}>
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {isWorkspaceVirtualDisplayTarget(target)
                                    ? VIRTUAL_DISPLAY_TARGET_TITLE
                                    : formatRemoteWindowAppName(target)}
                                </span>
                                <span
                                  style={{
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    whiteSpace: 'nowrap',
                                    fontSize: 12,
                                  }}
                                >
                                  {target.videoTarget.title || target.videoTarget.windowId}
                                </span>
                              </span>
                            </AmbientButton>
                            {canCloseTarget ? (
                              <AmbientButton
                                type="button"
                                data-testid={`workspace-picker-close-${target.streamTargetId}`}
                                aria-label={`关闭窗口 ${cardTitle}`}
                                title="关闭远端窗口"
                                disabled={closingTargetId === target.streamTargetId}
                                onClick={(event) => {
                                  event.stopPropagation();
                                  onCloseWorkspacePickerTarget?.(target);
                                }}
                                style={{
                                  position: 'absolute',
                                  top: 4,
                                  right: 4,
                                  zIndex: 2,
                                  width: 24,
                                  height: 24,
                                  minWidth: 24,
                                  minHeight: 24,
                                  borderRadius: '50%',
                                  border: '1px solid var(--zterm-panel-border)',
                                  background: 'color-mix(in srgb, var(--zterm-panel-surface) 92%, black)',
                                  color: 'var(--zterm-panel-text)',
                                  display: 'grid',
                                  placeItems: 'center',
                                  fontSize: 14,
                                  lineHeight: 1,
                                  padding: 0,
                                  cursor: 'pointer',
                                  opacity: closingTargetId === target.streamTargetId ? 0.5 : 0.9,
                                }}
                              >
                                ×
                              </AmbientButton>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                    {!workspacePickerLoading && workspacePickerTargets?.length === 0 ? (
                      <div role="status">
                        {workspacePickerKind === 'host-browser'
                          ? '主机上没有可选的远端浏览器。'
                          : '主机没有可选的串流目标。'}
                      </div>
                    ) : null}
                  </>
                )}
                {workspaceVirtualCandidate ? (
                  <div
                    data-testid="workspace-virtual-display-size"
                    style={{
                      display: 'grid',
                      gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                      gap: 8,
                      padding: 12,
                      border: '1px solid var(--zterm-panel-border)',
                      borderRadius: 8,
                    }}
                  >
                    <div style={{ gridColumn: '1 / -1' }}>触控扩展屏尺寸（宽 × 高）</div>
                    <div style={{ gridColumn: '1 / -1', display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      <AmbientButton
                        type="button"
                        onClick={() => onSetWorkspaceVirtualPreset('phone')}
                        style={homeAction}
                      >
                        手机适配（当前屏）
                      </AmbientButton>
                      {VIRTUAL_DISPLAY_RESOLUTION_PRESETS.map((preset) => (
                        <AmbientButton
                          key={preset.id}
                          type="button"
                          data-testid={`workspace-virtual-preset-${preset.id}`}
                          onClick={() => onSetWorkspaceVirtualPreset(preset.id)}
                          style={{
                            ...homeAction,
                            outline:
                              String(preset.width) === workspaceVirtualWidth
                              && String(preset.height) === workspaceVirtualHeight
                                ? '2px solid currentColor'
                                : undefined,
                          }}
                        >
                          {preset.label}
                        </AmbientButton>
                      ))}
                    </div>
                    {(() => {
                      const adaptApps = (workspacePickerTargets ?? []).filter(
                        (item) => item.videoTarget.kind === 'app-window' && item.videoTarget.pid > 0,
                      );
                      return adaptApps.length === 0 ? null : (
                        <label style={{ gridColumn: '1 / -1', display: 'grid', gap: 4 }}>
                          单 APP 适配（可选，放到此虚拟屏并撑满）
                          <select
                            aria-label="单 APP 适配"
                            value={workspaceVirtualAdaptedAppId}
                            onChange={(event) => onSetWorkspaceVirtualAdaptedAppId(event.currentTarget.value)}
                            style={{
                              minHeight: 36,
                              borderRadius: 8,
                              padding: '0 8px',
                              background: 'var(--zterm-panel-surface)',
                              color: 'var(--zterm-panel-text)',
                              border: '1px solid var(--zterm-panel-border)',
                            }}
                          >
                            <option value="">独立虚拟桌面（不迁移应用窗口）</option>
                            {adaptApps.map((item) => (
                              <option key={item.streamTargetId} value={item.streamTargetId}>
                                {formatRemoteWindowAppName(item)}
                                {item.videoTarget.title && item.videoTarget.title !== item.videoTarget.ownerName
                                  ? ` · ${item.videoTarget.title}`
                                  : ''}
                              </option>
                            ))}
                          </select>
                        </label>
                      );
                    })()}
                    <label style={{ display: 'grid', gap: 4 }}>
                      宽度
                      <input
                        aria-label="宽度"
                        inputMode="numeric"
                        type="number"
                        min={VIRTUAL_DISPLAY_DIMENSION_MIN}
                        max={VIRTUAL_DISPLAY_DIMENSION_MAX}
                        step={2}
                        value={workspaceVirtualWidth}
                        onChange={(event) => onSetWorkspaceVirtualWidth(event.currentTarget.value)}
                      />
                    </label>
                    <label style={{ display: 'grid', gap: 4 }}>
                      高度
                      <input
                        aria-label="高度"
                        inputMode="numeric"
                        type="number"
                        min={VIRTUAL_DISPLAY_DIMENSION_MIN}
                        max={VIRTUAL_DISPLAY_DIMENSION_MAX}
                        step={2}
                        value={workspaceVirtualHeight}
                        onChange={(event) => onSetWorkspaceVirtualHeight(event.currentTarget.value)}
                      />
                    </label>
                    <div style={{ gridColumn: '1 / -1', fontSize: 12, color: mobileTheme.colors.lightMuted }}>
                      宽高必须为 {VIRTUAL_DISPLAY_DIMENSION_MIN}–{VIRTUAL_DISPLAY_DIMENSION_MAX} 的偶数，面积不超过{' '}
                      {VIRTUAL_DISPLAY_AREA_MAX.toLocaleString()} 像素。无新版 Mac 支持时会提示失败，不会切到主屏。
                    </div>
                    {workspaceVirtualError ? (
                      <div role="alert" style={{ gridColumn: '1 / -1' }}>
                        {workspaceVirtualError}
                      </div>
                    ) : null}
                    <AmbientButton
                      type="button"
                      onClick={() => onConfirmWorkspaceVirtualDisplay({ launchAsFloating })}
                      style={{ ...homeAction, gridColumn: '1 / -1' }}
                    >
                      选择 {workspaceVirtualWidth}×{workspaceVirtualHeight}
                    </AmbientButton>
                  </div>
                ) : null}
              </div>
            )
          )}
        </section>
      </div>
      {multiSelectMode && source && onCommitBatch ? (
        <div
          data-testid="workspace-picker-batch-bar"
          style={{
            position: 'fixed',
            left: 0,
            right: 0,
            bottom: 0,
            zIndex: 20,
            padding: '10px 12px calc(max(var(--zterm-native-safe-bottom, 0px), env(safe-area-inset-bottom, 0px)) + 10px)',
            background: 'var(--zterm-panel-bg, #151c28)',
            borderTop: '1px solid var(--zterm-panel-border, rgba(148,163,184,0.28))',
            display: 'grid',
            gap: 8,
          }}
        >
          {selectedBatchItems.length > 0 ? (
            <div style={{ display: 'flex', gap: 6, overflowX: 'auto', scrollbarWidth: 'none' }}>
              {selectedBatchItems.map((item, idx) => (
                <AmbientButton
                  key={item.key}
                  type="button"
                  aria-label={`取消选择 ${item.label}`}
                  onClick={() => onRemoveBatchItem?.(item.key)}
                  style={{
                    flex: 'none',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    minHeight: 28,
                    padding: '0 8px',
                    borderRadius: 999,
                    border: '1px solid var(--zterm-panel-border)',
                    background: 'var(--zterm-panel-surface)',
                    color: 'var(--zterm-panel-text)',
                    fontSize: 12,
                  }}
                >
                  <span>{`${idx + 1}. ${item.label}`}</span>
                  <span aria-hidden="true">×</span>
                </AmbientButton>
              ))}
            </div>
          ) : (
            <div style={{ fontSize: 12, color: mobileTheme.colors.lightMuted }}>
              切换「TUI / 串流 / 浏览器」可一次勾选多项内容
            </div>
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            {(() => {
              const batchBar = decideWorkspaceExact(BATCH_BAR_POLICY, { commitMode });
              const primaryLabel = batchBar.primaryLabel.replace('{count}', String(selectedBatchItems.length));
              return (
                <>
                  {batchBar.showAddToDraft && (
                    <AmbientButton
                      type="button"
                      data-testid="workspace-picker-batch-add"
                      disabled={batchCommitBusy || selectedBatchItems.length === 0}
                      onClick={() => onCommitBatch({ autoApply: false })}
                      style={{ ...homeAction, flex: 1 }}
                    >
                      加入布局
                    </AmbientButton>
                  )}
                  <AmbientButton
                    type="button"
                    data-testid="workspace-picker-batch-apply"
                    disabled={batchCommitBusy || selectedBatchItems.length === 0}
                    onClick={() => onCommitBatch({ autoApply: true })}
                    style={{
                      ...homeAction,
                      flex: batchBar.showAddToDraft ? 1.4 : 1,
                      background: 'var(--zterm-panel-active-text)',
                      color: 'var(--zterm-panel-active)',
                      borderColor: 'transparent',
                    }}
                  >
                    {batchCommitBusy ? '应用中…' : primaryLabel}
                  </AmbientButton>
                </>
              );
            })()}
          </div>
        </div>
      ) : null}
    </main>
  );
}

export { BATCH_BAR_POLICY, WORKSPACE_PICKER_ITEM_ACTION_RULES };
