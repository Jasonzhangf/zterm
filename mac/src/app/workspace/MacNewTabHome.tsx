import { useEffect, useMemo, useRef, useState } from 'react';
import {
  resolveHostLauncherActions,
  resolveHostSharedGroupCardVisibility,
  supportsRemoteWindowHost,
  type Host,
  type HostSharedGroupSummary,
} from '@zterm/shared';
import type { SyncedWindowGroup } from '@zterm/shared/workspace/synced-layout';
import { summarizeMacLayoutProfile, type MacLayoutProfile } from './layout-profile-operator';
import type { MacBindPaneHostMode } from '../../operators/mac-source-policy';
import type { MacServerDirectoryServer } from '../server-directory/MacServerDirectory';
import { filterOnlineStreamableHosts } from '../operators/mac-host-visibility-policy';
import {
  dedupeCloudLayoutsPerHost,
  resolveCloudLayoutHostKey,
  resolveMacNewTabLayout,
  type MacNewTabBatchItem,
  type MacNewTabBatchPreset,
} from '../../operators/mac-new-tab-home-policy';

export interface MacNewTabHomeProps {
  paneId: string;
  hosts: Host[];
  serverDirectoryServers?: readonly MacServerDirectoryServer[];
  cloudLayouts?: readonly SyncedWindowGroup[];
  hostSharedGroups?: Readonly<Record<string, HostSharedGroupSummary>>;
  layoutProfiles?: readonly MacLayoutProfile[];
  relayUsername?: string | null;
  layoutSyncBusy?: boolean;
  onSelectTuiQuick: () => void;
  onSelectStreamQuick: () => void;
  onSelectWebQuick: () => void;
  onSelectLocalQuick: () => void;
  onBindHost: (host: Host, mode: MacBindPaneHostMode) => boolean | void;
  onOpenHostSession?: (host: Host, sessionName: string) => void;
  onOpenConnectionLauncher: () => void;
  onOpenNewTab?: () => void;
  onOpenNewWindow?: () => void;
  onOpenRelayLogin?: () => void;
  onRefreshCloudLayouts?: () => void;
  onRefreshHostSharedGroups?: () => void;
  onOpenCloudLayout?: (cloudId: string) => void;
  onOpenLocalProfile?: (profileId: string) => void;
  onCommitMultiPaneBatch?: (
    items: readonly MacNewTabBatchItem[],
    preset: MacNewTabBatchPreset,
    containerIsPortrait: boolean,
  ) => void;
}

const PRESET_OPTIONS: ReadonlyArray<{ readonly value: MacNewTabBatchPreset; readonly label: string }> = Object.freeze([
  { value: 'auto', label: '自动排版' },
  { value: 'horizontal', label: '左右并排' },
  { value: 'vertical', label: '上下堆叠' },
  { value: 'grid', label: '网格' },
]);

function countCloudGroupPanes(group: SyncedWindowGroup): number {
  const layout = group as unknown as {
    panes?: unknown[];
    windows?: Array<{ panes?: unknown[] }>;
    appTabs?: Array<{ workspace?: { panes?: unknown[] } }>;
  };
  if (Array.isArray(layout.panes)) return layout.panes.length;
  if (Array.isArray(layout.windows)) {
    return layout.windows.reduce((sum, w) => sum + (Array.isArray(w?.panes) ? w.panes.length : 1), 0);
  }
  if (Array.isArray(layout.appTabs)) {
    return layout.appTabs.reduce((sum, t) => sum + (Array.isArray(t?.workspace?.panes) ? t.workspace!.panes.length : 0), 0);
  }
  return 1;
}

export function MacNewTabHome({
  paneId,
  hosts,
  serverDirectoryServers = [],
  cloudLayouts = [],
  hostSharedGroups = {},
  layoutProfiles = [],
  relayUsername = null,
  layoutSyncBusy = false,
  onSelectTuiQuick,
  onSelectStreamQuick,
  onSelectWebQuick,
  onSelectLocalQuick,
  onBindHost,
  onOpenHostSession,
  onOpenConnectionLauncher,
  onOpenNewTab,
  onOpenNewWindow,
  onOpenRelayLogin,
  onRefreshCloudLayouts,
  onRefreshHostSharedGroups,
  onOpenCloudLayout,
  onOpenLocalProfile,
  onCommitMultiPaneBatch,
}: MacNewTabHomeProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [containerSize, setContainerSize] = useState<{ width: number; height: number }>(() => ({
    width: typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1024,
    height: typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 720,
  }));
  const [mode, setMode] = useState<'single' | 'multi'>('single');
  const [batchItems, setBatchItems] = useState<MacNewTabBatchItem[]>([]);
  const [batchPreset, setBatchPreset] = useState<MacNewTabBatchPreset>('auto');
  const [actionError, setActionError] = useState('');

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setContainerSize((prev) =>
          Math.abs(prev.width - rect.width) < 4 && Math.abs(prev.height - rect.height) < 4
            ? prev
            : { width: Math.round(rect.width), height: Math.round(rect.height) },
        );
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const layout = resolveMacNewTabLayout(containerSize.width);
  const containerIsPortrait = containerSize.height > containerSize.width;

  const mergedHosts = useMemo(() => {
    const eligibleHosts = filterOnlineStreamableHosts(hosts, serverDirectoryServers);
    const byId = new Map<string, { host: Host; online: boolean; sessions: string[]; endpoint: string }>();
    for (const host of eligibleHosts) {
      const dir = serverDirectoryServers.find(
        (s) => s.primaryHostId === host.id || s.id === host.id || (s.targetHost && s.targetHost === host.bridgeHost && s.targetPort === host.bridgePort),
      );
      const liveSessions = dir?.sessions?.map((s) => s.sessionName).filter(Boolean) ?? [];
      const fallbackSessions = host.sessionName ? [host.sessionName] : [];
      const sessions = Array.from(new Set([...liveSessions, ...fallbackSessions]));
      byId.set(host.id, {
        host,
        online: true,
        sessions,
        endpoint: `${host.bridgeHost}:${host.bridgePort}`,
      });
    }
    return Array.from(byId.values());
  }, [hosts, serverDirectoryServers]);

  const streamCapableHosts = useMemo(
    () => mergedHosts.filter(({ host }) => supportsRemoteWindowHost(host)),
    [mergedHosts],
  );

  const visibleSharedGroupHosts = useMemo(
    () =>
      streamCapableHosts.filter(({ host }) => {
        const status = hostSharedGroups[host.id]?.status ?? 'none';
        return resolveHostSharedGroupCardVisibility({
          supportsStream: true,
          groupStatus: status,
        }).showInSharedSection;
      }),
    [hostSharedGroups, streamCapableHosts],
  );

  const visibleLegacyCloudLayouts = useMemo(() => {
    const deduped = dedupeCloudLayoutsPerHost(cloudLayouts);
    const activeHostKeys = new Set<string>();
    for (const { host } of streamCapableHosts) {
      const summary = hostSharedGroups[host.id];
      if (!summary || (summary.status !== 'live' && summary.status !== 'saved')) continue;
      if (host.daemonHostId?.trim()) activeHostKeys.add(`host:${host.daemonHostId.trim()}`);
      if (host.relayDeviceId?.trim()) activeHostKeys.add(`host:${host.relayDeviceId.trim()}`);
      if (host.bridgeHost?.trim()) activeHostKeys.add(`host:${host.bridgeHost.trim().toLowerCase()}`);
    }
    return deduped.filter((group) => !activeHostKeys.has(resolveCloudLayoutHostKey(group)));
  }, [cloudLayouts, hostSharedGroups, streamCapableHosts]);

  const selectedKeys = useMemo(() => new Set(batchItems.map((i) => i.key)), [batchItems]);

  const toggleBatchItem = (item: MacNewTabBatchItem) => {
    setActionError('');
    setBatchItems((prev) => {
      if (prev.some((existing) => existing.key === item.key)) {
        return prev.filter((existing) => existing.key !== item.key);
      }
      return [...prev, item];
    });
  };

  const removeBatchItem = (key: string) => {
    setBatchItems((prev) => prev.filter((item) => item.key !== key));
  };

  const handleHostAction = (
    host: Host,
    actionKind: 'tui' | 'remote-stream' | 'stream:fullscreen' | 'stream:standalone' | 'browser',
    sessionName?: string,
  ) => {
    setActionError('');
    if (mode === 'multi') {
      const labelBase = host.name || host.bridgeHost;
      if (actionKind === 'tui') {
        const effSession = sessionName || host.sessionName || 'main';
        toggleBatchItem({
          key: `tui:${host.id}:${effSession}`,
          kind: 'tui',
          label: `${labelBase} · ${effSession}`,
          host,
          sessionName: effSession,
        });
      } else if (actionKind === 'stream:fullscreen') {
        toggleBatchItem({
          key: `stream-full:${host.id}`,
          kind: 'stream:fullscreen',
          label: `${labelBase} · 独立全屏`,
          host,
        });
      } else if (actionKind === 'stream:standalone') {
        toggleBatchItem({
          key: `stream-app:${host.id}`,
          kind: 'stream:standalone',
          label: `${labelBase} · 独立应用`,
          host,
        });
      } else if (actionKind === 'browser') {
        toggleBatchItem({
          key: `browser:${host.id}`,
          kind: 'remote-browser',
          label: `${labelBase} · 浏览器`,
          host,
        });
      } else {
        toggleBatchItem({
          key: `stream:${host.id}`,
          kind: 'remote-stream',
          label: `${labelBase} · 组合`,
          host,
        });
      }
      return;
    }
    try {
      if (actionKind === 'tui' && sessionName && onOpenHostSession) {
        onOpenHostSession(host, sessionName);
        return;
      }
      onBindHost(host, actionKind);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  };

  const handleCommitBatch = () => {
    if (batchItems.length === 0 || !onCommitMultiPaneBatch) return;
    setActionError('');
    try {
      onCommitMultiPaneBatch(batchItems, batchPreset, containerIsPortrait);
      setBatchItems([]);
      setMode('single');
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
  };

  return (
    <div
      ref={rootRef}
      className="mac-terminal-empty mac-new-tab-home"
      data-testid={`mac-empty-pane-chooser-${paneId}`}
      data-layout-mode={layout.mode}
    >
      <div className="mac-new-tab-home__header">
        <div className="mac-new-tab-home__title-row">
          <div className="mac-new-tab-home__title">新建标签页</div>
          <div className="mac-new-tab-home__mode-switch" role="tablist" aria-label="展开方式">
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'single'}
              data-testid="mac-new-tab-mode-single"
              className={`mac-new-tab-mode-btn${mode === 'single' ? ' is-active' : ''}`}
              onClick={() => setMode('single')}
            >
              单一窗格
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'multi'}
              data-testid="mac-new-tab-mode-multi"
              className={`mac-new-tab-mode-btn${mode === 'multi' ? ' is-active' : ''}`}
              onClick={() => setMode('multi')}
            >
              多窗格{batchItems.length > 0 ? ` (${batchItems.length})` : ''}
            </button>
          </div>
        </div>

        <div className="mac-new-tab-home__quick-actions">
          <button
            className="mac-secondary-button"
            type="button"
            data-testid={`mac-empty-pane-select-${paneId}`}
            onClick={onSelectTuiQuick}
          >
            终端 TUI
          </button>
          <button
            className="mac-secondary-button"
            type="button"
            data-testid={`mac-empty-pane-stream-${paneId}`}
            onClick={onSelectStreamQuick}
          >
            远程桌面串流
          </button>
          <button
            className="mac-secondary-button"
            type="button"
            data-testid={`mac-empty-pane-web-${paneId}`}
            onClick={() => {
              if (mode === 'multi') {
                toggleBatchItem({ key: 'web:local', kind: 'web', label: 'Web 浏览器' });
              } else {
                onSelectWebQuick();
              }
            }}
          >
            浏览器 Web
          </button>
          <button
            className="mac-secondary-button"
            type="button"
            data-testid={`mac-empty-pane-local-${paneId}`}
            onClick={() => {
              if (mode === 'multi') {
                toggleBatchItem({
                  key: `local:${batchItems.filter((i) => i.kind === 'local-shell').length + 1}`,
                  kind: 'local-shell',
                  label: '本地终端',
                });
              } else {
                onSelectLocalQuick();
              }
            }}
          >
            本地终端
          </button>
          <button
            className="mac-primary-button"
            type="button"
            data-testid="mac-new-tab-add-host"
            onClick={onOpenConnectionLauncher}
          >
            + 连接新机器
          </button>
          {onOpenNewTab ? (
            <button
              className="mac-secondary-button"
              type="button"
              data-testid="mac-new-tab-open-another"
              onClick={onOpenNewTab}
            >
              + 新标签页
            </button>
          ) : null}
          {onOpenNewWindow ? (
            <button
              className="mac-secondary-button"
              type="button"
              data-testid="mac-new-tab-open-window"
              onClick={onOpenNewWindow}
            >
              + 新窗口
            </button>
          ) : null}
        </div>
      </div>

      {actionError ? (
        <div className="mac-new-tab-home__error" role="status">
          {actionError}
        </div>
      ) : null}

      <div
        className="mac-new-tab-home__body"
        data-split-two-column={layout.splitTwoColumn ? 'true' : 'false'}
      >
        {visibleSharedGroupHosts.length > 0 || visibleLegacyCloudLayouts.length > 0 ? (
        <section
          className="mac-new-tab-section"
          data-testid="mac-new-tab-cloud-section"
          aria-label="主机共享组合"
        >
          <div className="mac-new-tab-section__head">
            <h3>
              主机共享组合
              <span className="mac-new-tab-section__hint"> · 每台主机唯一共享一组编码，任一端增删全局同步</span>
            </h3>
            <div className="mac-new-tab-section__actions">
              {relayUsername ? (
                <span className="mac-new-tab-badge is-online">{relayUsername}</span>
              ) : onOpenRelayLogin ? (
                <button
                  type="button"
                  className="mac-secondary-button mac-new-tab-mini-btn"
                  onClick={onOpenRelayLogin}
                >
                  登录云端账号
                </button>
              ) : null}
              {onRefreshHostSharedGroups || onRefreshCloudLayouts ? (
                <button
                  type="button"
                  className="mac-secondary-button mac-new-tab-mini-btn"
                  disabled={layoutSyncBusy}
                  onClick={() => {
                    onRefreshHostSharedGroups?.();
                    onRefreshCloudLayouts?.();
                  }}
                >
                  {layoutSyncBusy ? '刷新中…' : '刷新'}
                </button>
              ) : null}
            </div>
          </div>

          <div
            className="mac-new-tab-card-grid"
            style={{ gridTemplateColumns: `repeat(${layout.cloudColumns}, minmax(0, 1fr))` }}
          >
            {visibleSharedGroupHosts.map(({ host, online }) => {
              const summary = hostSharedGroups[host.id];
              const isLive = summary?.status === 'live';
              const isSaved = summary?.status === 'saved';
              const isLoading = summary?.status === 'loading';
              const memberNames = summary && summary.members.length > 0
                ? summary.members.map((m) => m.title).join(' · ')
                : '';
              const badgeText = isLive
                ? `正在共享编码 · ${summary.subscriberCount} 端`
                : isSaved
                  ? '已保存组合'
                  : '';
              const metaText = isLoading
                ? '正在查询主机共享组合…'
                : (isLive || isSaved) && memberNames
                  ? memberNames
                  : '该主机尚未建立共享组合，点击进入创建';
              const buttonLabel = isLive ? '加入共享组合' : isSaved ? '恢复共享组合' : '打开组合';
              return (
                <div
                  key={host.id}
                  className="mac-new-tab-card"
                  data-testid={`mac-new-tab-host-shared-group-${host.id}`}
                >
                  <div className="mac-new-tab-card__info">
                    <div className="mac-new-tab-card__title" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span
                        className={`mac-new-tab-dot${online || isLive ? ' is-online' : ''}`}
                        aria-hidden="true"
                      />
                      <span>{host.name || host.bridgeHost}</span>
                      {badgeText ? (
                        <span className={`mac-new-tab-badge${isLive ? ' is-online' : ''}`}>
                          {badgeText}
                        </span>
                      ) : null}
                    </div>
                    <div className="mac-new-tab-card__meta">{metaText}</div>
                  </div>
                  <button
                    type="button"
                    className={isLive || isSaved ? 'mac-primary-button mac-new-tab-mini-btn' : 'mac-secondary-button mac-new-tab-mini-btn'}
                    data-testid={`mac-new-tab-open-shared-group-${host.id}`}
                    onClick={() => handleHostAction(host, 'remote-stream')}
                  >
                    {buttonLabel}
                  </button>
                </div>
              );
            })}

            {visibleLegacyCloudLayouts.map((group) => (
              <div
                key={group.id}
                className="mac-new-tab-card"
                data-testid={`mac-new-tab-cloud-layout-${group.id}`}
              >
                <div className="mac-new-tab-card__info">
                  <div className="mac-new-tab-card__title">{group.name}</div>
                  <div className="mac-new-tab-card__meta">
                    云端同步 · v{group.version} · {countCloudGroupPanes(group)} 窗格
                  </div>
                </div>
                {onOpenCloudLayout ? (
                  <button
                    type="button"
                    className="mac-secondary-button mac-new-tab-mini-btn"
                    onClick={() => onOpenCloudLayout(group.id)}
                  >
                    展开
                  </button>
                ) : null}
              </div>
            ))}
          </div>
        </section>
        ) : null}

        {layoutProfiles.length > 0 && onOpenLocalProfile ? (
          <section
            className="mac-new-tab-section"
            data-testid="mac-new-tab-local-profiles-section"
            aria-label="已保存的多机工作区"
          >
            <div className="mac-new-tab-section__head">
              <h3>已保存的多机工作区 ({layoutProfiles.length})</h3>
            </div>
            <div
              className="mac-new-tab-card-grid"
              style={{ gridTemplateColumns: `repeat(${layout.cloudColumns}, minmax(0, 1fr))` }}
            >
              {layoutProfiles.map((profile) => {
                const summary = summarizeMacLayoutProfile(profile, hosts);
                return (
                  <div
                    key={profile.id}
                    className="mac-new-tab-card"
                    data-testid={`mac-new-tab-local-profile-${profile.id}`}
                  >
                    <div className="mac-new-tab-card__info">
                      <div className="mac-new-tab-card__title">{profile.name}</div>
                      <div className="mac-new-tab-card__meta">{summary.summaryText}</div>
                    </div>
                    <button
                      type="button"
                      className="mac-primary-button mac-new-tab-mini-btn"
                      data-testid={`mac-new-tab-open-local-profile-${profile.id}`}
                      onClick={() => onOpenLocalProfile(profile.id)}
                    >
                      全部打开
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        ) : null}

        <section
          className="mac-new-tab-section"
          data-testid="mac-new-tab-hosts-section"
          aria-label="机器与会话"
        >
          <div className="mac-new-tab-section__head">
            <h3>
              机器与会话 ({mergedHosts.length})
              {mode === 'multi' ? <span className="mac-new-tab-section__hint"> · 点选多个后一次性展开</span> : null}
            </h3>
          </div>

          <div
            className="mac-new-tab-card-grid"
            style={{ gridTemplateColumns: `repeat(${layout.hostColumns}, minmax(0, 1fr))` }}
          >
            {mergedHosts.map(({ host, online, sessions, endpoint }) => {
              const streamCapable = supportsRemoteWindowHost(host);
              const sharedStatus = hostSharedGroups[host.id]?.status;
              const launcherActions = resolveHostLauncherActions({
                supportsStream: streamCapable,
                hasLiveOrSavedGroup: sharedStatus === 'live' || sharedStatus === 'saved',
                hasBrowserCapability: streamCapable,
              });
              const streamKey = `stream:${host.id}`;
              const streamSelected = selectedKeys.has(streamKey);
              const defaultTuiKey = `tui:${host.id}:${sessions[0] || host.sessionName || 'main'}`;
              const tuiSelected = selectedKeys.has(defaultTuiKey);
              return (
                <div
                  key={host.id}
                  className="mac-new-tab-card mac-new-tab-card--host"
                  data-testid={`mac-new-tab-host-${host.id}`}
                >
                  <div className="mac-new-tab-card__head">
                    <span
                      className={`mac-new-tab-dot${online ? ' is-online' : ''}`}
                      aria-hidden="true"
                    />
                    <span className="mac-new-tab-card__title">{host.name || host.bridgeHost}</span>
                    <span className="mac-new-tab-card__meta">{endpoint}</span>
                  </div>
                  <div className="mac-new-tab-card__btns">
                    <button
                      type="button"
                      className={`mac-secondary-button mac-new-tab-mini-btn${mode === 'multi' && tuiSelected ? ' is-selected' : ''}`}
                      data-testid={`mac-new-tab-host-tui-${host.id}`}
                      onClick={() => handleHostAction(host, 'tui', sessions[0])}
                    >
                      {mode === 'multi' && tuiSelected ? '✓ TUI' : '终端 TUI'}
                    </button>
                    {launcherActions.showStream ? (
                      <>
                        {launcherActions.showSharedGroup ? (
                          <button
                            type="button"
                            className={`mac-secondary-button mac-new-tab-mini-btn${mode === 'multi' && streamSelected ? ' is-selected' : ''}`}
                            data-testid={`mac-new-tab-host-stream-${host.id}`}
                            onClick={() => handleHostAction(host, 'remote-stream')}
                          >
                            {mode === 'multi' && streamSelected ? '✓ 组合' : '共享组合'}
                          </button>
                        ) : null}
                        {launcherActions.showFullscreen ? (
                          <button
                            type="button"
                            className={`mac-secondary-button mac-new-tab-mini-btn${mode === 'multi' && selectedKeys.has(`stream-full:${host.id}`) ? ' is-selected' : ''}`}
                            data-testid={`mac-new-tab-host-fullscreen-${host.id}`}
                            onClick={() => handleHostAction(host, 'stream:fullscreen')}
                          >
                            {mode === 'multi' && selectedKeys.has(`stream-full:${host.id}`) ? '✓ 全屏' : '独立全屏'}
                          </button>
                        ) : null}
                        {launcherActions.showStandalone ? (
                          <button
                            type="button"
                            className={`mac-secondary-button mac-new-tab-mini-btn${mode === 'multi' && selectedKeys.has(`stream-app:${host.id}`) ? ' is-selected' : ''}`}
                            data-testid={`mac-new-tab-host-standalone-${host.id}`}
                            onClick={() => handleHostAction(host, 'stream:standalone')}
                          >
                            {mode === 'multi' && selectedKeys.has(`stream-app:${host.id}`) ? '✓ 应用' : '独立应用'}
                          </button>
                        ) : null}
                        {launcherActions.showBrowser ? (
                          <button
                            type="button"
                            className={`mac-secondary-button mac-new-tab-mini-btn${mode === 'multi' && selectedKeys.has(`browser:${host.id}`) ? ' is-selected' : ''}`}
                            data-testid={`mac-new-tab-host-browser-${host.id}`}
                            onClick={() => handleHostAction(host, 'browser')}
                          >
                            {mode === 'multi' && selectedKeys.has(`browser:${host.id}`) ? '✓ 浏览器' : '浏览器'}
                          </button>
                        ) : null}
                      </>
                    ) : null}
                  </div>
                  {sessions.length > 0 ? (
                    <div className="mac-new-tab-card__sessions">
                      {sessions.slice(0, 6).map((sess) => {
                        const sKey = `tui:${host.id}:${sess}`;
                        const sSelected = selectedKeys.has(sKey);
                        return (
                          <button
                            key={sess}
                            type="button"
                            className={`mac-new-tab-session-chip${mode === 'multi' && sSelected ? ' is-selected' : ''}`}
                            data-testid={`mac-new-tab-session-${host.id}-${sess}`}
                            onClick={() => handleHostAction(host, 'tui', sess)}
                          >
                            {mode === 'multi' && sSelected ? `✓ ${sess}` : sess}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>
              );
            })}

            {mergedHosts.length === 0 ? (
              <div className="mac-new-tab-empty-hint">
                暂无已保存机器。点击「+ 连接新机器」添加，或登录云端账号自动同步手机端设备。
              </div>
            ) : null}
          </div>
        </section>
      </div>

      {mode === 'multi' ? (
        <div
          className="mac-new-tab-batch-bar"
          data-testid="mac-new-tab-batch-bar"
          aria-label="多窗格批量展开栏"
        >
          <div className="mac-new-tab-batch-bar__items">
            {batchItems.length === 0 ? (
              <span className="mac-new-tab-batch-bar__placeholder">请在上方点选要一起展开的机器、会话、串流或工具</span>
            ) : (
              batchItems.map((item) => (
                <span key={item.key} className="mac-new-tab-batch-chip">
                  <span>{item.label}</span>
                  <button
                    type="button"
                    aria-label={`移除 ${item.label}`}
                    onClick={() => removeBatchItem(item.key)}
                  >
                    ×
                  </button>
                </span>
              ))
            )}
          </div>
          <div className="mac-new-tab-batch-bar__controls">
            <select
              aria-label="多窗格排版方式"
              data-testid="mac-new-tab-batch-preset"
              value={batchPreset}
              onChange={(e) => setBatchPreset(e.target.value as MacNewTabBatchPreset)}
              className="mac-new-tab-preset-select"
            >
              {PRESET_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="mac-primary-button"
              data-testid="mac-new-tab-batch-commit"
              disabled={batchItems.length === 0}
              onClick={handleCommitBatch}
            >
              一次性展开 ({batchItems.length})
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
