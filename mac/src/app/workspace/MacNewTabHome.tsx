import { useEffect, useMemo, useRef, useState } from 'react';
import {
  resolveHostLauncherActions,
  supportsRemoteWindowHost,
  type Host,
  type HostSharedGroupSummary,
} from '@zterm/shared';
import { summarizeMacLayoutProfile, type MacLayoutProfile } from './layout-profile-operator';
import type { MacBindPaneHostMode } from '../../operators/mac-source-policy';
import type { MacServerDirectoryServer } from '../server-directory/MacServerDirectory';
import { filterOnlineStreamableHosts, type MacLocalHostIdentity } from '../operators/mac-host-visibility-policy';
import {
  resolveMacNewTabLayout,
  type MacNewTabBatchItem,
  type MacNewTabBatchPreset,
} from '../../operators/mac-new-tab-home-policy';

export interface MacNewTabHomeProps {
  paneId: string;
  hosts: Host[];
  serverDirectoryServers?: readonly MacServerDirectoryServer[];
  localSelfIdentity?: MacLocalHostIdentity | null;
  cloudLayouts?: readonly unknown[];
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
  onOpenHostInNewWindow?: (host: Host, mode: MacBindPaneHostMode) => void;
  onOpenHostInFloatingWindow?: (host: Host, mode: MacBindPaneHostMode) => void;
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

export function MacNewTabHome({
  paneId,
  hosts,
  serverDirectoryServers = [],
  localSelfIdentity = null,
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
  onOpenHostInNewWindow,
  onOpenHostInFloatingWindow,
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
  const [launchSurface, setLaunchSurface] = useState<'docked' | 'floating'>('docked');
  const [actionError, setActionError] = useState('');
  const [hostContextMenu, setHostContextMenu] = useState<{ host: Host; left: number; top: number } | null>(null);

  useEffect(() => {
    const dismiss = () => setHostContextMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      e.key === 'Escape' && setHostContextMenu(null);
    };
    return hostContextMenu
      ? (window.addEventListener('pointerdown', dismiss),
        window.addEventListener('keydown', onKeyDown),
        () => {
          window.removeEventListener('pointerdown', dismiss);
          window.removeEventListener('keydown', onKeyDown);
        })
      : undefined;
  }, [hostContextMenu]);

  useEffect(() => {
const el = rootRef.current;
if ((!el)) return undefined;
const measure = () => {
      const rect = el.getBoundingClientRect();
            if ((rect.width > 0 && rect.height > 0)) setContainerSize((prev) =>
          Math.abs(prev.width - rect.width) < 4 && Math.abs(prev.height - rect.height) < 4
            ? prev
            : { width: Math.round(rect.width), height: Math.round(rect.height) },
        );
    };
measure();
if ((typeof ResizeObserver === 'undefined')) {
window.addEventListener('resize', measure);
return () => window.removeEventListener('resize', measure);
}
const observer = new ResizeObserver(measure);
observer.observe(el);
return () => observer.disconnect();
}, []);

  const layout = resolveMacNewTabLayout(containerSize.width);
  const containerIsPortrait = containerSize.height > containerSize.width;
  void containerIsPortrait;
  void onCommitMultiPaneBatch;
  void PRESET_OPTIONS;

  const mergedHosts = useMemo(() => {
    const eligibleHosts = filterOnlineStreamableHosts(hosts, serverDirectoryServers, localSelfIdentity);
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
  }, [hosts, localSelfIdentity, serverDirectoryServers]);

  const handleHostAction = (
    host: Host,
    actionKind: 'tui' | 'remote-stream' | 'stream:fullscreen' | 'stream:standalone' | 'browser',
    sessionName?: string,
  ) => {
    setActionError('');
    try {
      if (launchSurface === 'floating' && onOpenHostInFloatingWindow) {
        onOpenHostInFloatingWindow(host, actionKind);
        return;
      }
      if (actionKind === 'tui' && sessionName && onOpenHostSession) {
        onOpenHostSession(host, sessionName);
        return;
      }
      onBindHost(host, actionKind);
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
          <div className="mac-new-tab-home__title">恢复排版或新建单窗口</div>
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
            onClick={onSelectWebQuick}
          >
            浏览器 Web
          </button>
          <button
            className="mac-secondary-button"
            type="button"
            data-testid={`mac-empty-pane-local-${paneId}`}
            onClick={onSelectLocalQuick}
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
          <div className="mac-new-tab-section__head" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <h3>新建单窗口 ({mergedHosts.length})</h3>
            {onOpenHostInFloatingWindow ? (
              <div className="mac-new-tab-home__mode-switch" role="group" aria-label="启动方式">
                <button
                  type="button"
                  data-testid="mac-home-launch-mode-docked"
                  aria-pressed={launchSurface === 'docked'}
                  className={`mac-new-tab-mode-btn${launchSurface === 'docked' ? ' is-active' : ''}`}
                  onClick={() => setLaunchSurface('docked')}
                >
                  当前窗口
                </button>
                <button
                  type="button"
                  data-testid="mac-home-launch-mode-floating"
                  aria-pressed={launchSurface === 'floating'}
                  className={`mac-new-tab-mode-btn${launchSurface === 'floating' ? ' is-active' : ''}`}
                  onClick={() => setLaunchSurface('floating')}
                >
                  独立浮窗
                </button>
              </div>
            ) : null}
          </div>

          <div
            className="mac-new-tab-card-grid"
            style={{ gridTemplateColumns: `repeat(${layout.hostColumns}, minmax(0, 1fr))` }}
          >
            {mergedHosts.map(({ host, online, sessions, endpoint }) => {
              const streamCapable = supportsRemoteWindowHost(host);
              const sharedStatus = hostSharedGroups[host.id]?.status;
              const hasLiveGroup = sharedStatus === 'live';
              const launcherActions = resolveHostLauncherActions({
                supportsStream: streamCapable,
                hasLiveOrSavedGroup: hasLiveGroup,
                hasBrowserCapability: streamCapable,
              });
              return (
                <div
                  key={host.id}
                  className="mac-new-tab-card mac-new-tab-card--host"
                  data-testid={`mac-new-tab-host-${host.id}`}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    setHostContextMenu({ host, left: e.clientX, top: e.clientY });
                  }}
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
                    {launcherActions.showStream ? (
                      <>
                        {launcherActions.showFullscreen ? (
                          <button
                            type="button"
                            className="mac-primary-button mac-new-tab-mini-btn"
                            data-testid={`mac-new-tab-host-fullscreen-${host.id}`}
                            onClick={() => handleHostAction(host, 'stream:fullscreen')}
                          >
                            全屏桌面
                          </button>
                        ) : null}
                        {launcherActions.showStandalone ? (
                          <button
                            type="button"
                            className="mac-secondary-button mac-new-tab-mini-btn"
                            data-testid={`mac-new-tab-host-standalone-${host.id}`}
                            onClick={() => handleHostAction(host, 'stream:standalone')}
                          >
                            应用 / 虚拟屏
                          </button>
                        ) : null}
                        {hasLiveGroup && launcherActions.showSharedGroup ? (
                          <button
                            type="button"
                            className="mac-secondary-button mac-new-tab-mini-btn"
                            data-testid={`mac-new-tab-host-stream-${host.id}`}
                            onClick={() => handleHostAction(host, 'remote-stream')}
                          >
                            加入实时组合
                          </button>
                        ) : null}
                        {launcherActions.showBrowser ? (
                          <button
                            type="button"
                            className="mac-secondary-button mac-new-tab-mini-btn"
                            data-testid={`mac-new-tab-host-browser-${host.id}`}
                            onClick={() => handleHostAction(host, 'browser')}
                          >
                            浏览器
                          </button>
                        ) : null}
                      </>
                    ) : null}
                    <button
                      type="button"
                      className="mac-secondary-button mac-new-tab-mini-btn"
                      data-testid={`mac-new-tab-host-tui-${host.id}`}
                      onClick={() => handleHostAction(host, 'tui', sessions[0])}
                    >
                      终端 TUI
                    </button>
                  </div>
                  {sessions.length > 0 ? (
                    <div className="mac-new-tab-card__sessions">
                      {sessions.slice(0, 6).map((sess) => (
                        <button
                          key={sess}
                          type="button"
                          className="mac-new-tab-session-chip"
                          data-testid={`mac-new-tab-session-${host.id}-${sess}`}
                          onClick={() => handleHostAction(host, 'tui', sess)}
                        >
                          {sess}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}

            {mergedHosts.length === 0 ? (
              <div className="mac-new-tab-empty-hint" style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 10 }}>
                <span>暂无已保存机器。点击「+ 连接新机器」添加，或登录云端账号自动同步设备。</span>
                {!relayUsername && onOpenRelayLogin ? (
                  <button
                    type="button"
                    className="mac-primary-button"
                    data-testid="mac-new-tab-login-btn"
                    onClick={onOpenRelayLogin}
                    style={{ minHeight: 30, fontSize: 12 }}
                  >
                    登录账号
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        </section>
      </div>
      {hostContextMenu ? (
        <div
          className="mac-pane-context-menu"
          data-testid="mac-new-tab-host-context-menu"
          role="menu"
          style={{
            position: 'fixed',
            zIndex: 1600,
            left: `min(${hostContextMenu.left}px, 100vw - 208px)`,
            top: `min(${hostContextMenu.top}px, 100vh - 180px)`,
          }}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {supportsRemoteWindowHost(hostContextMenu.host) ? (
            <>
              <button
                type="button"
                role="menuitem"
                data-testid="mac-new-tab-host-menu-open-fullscreen"
                onClick={() => {
                  const targetHost = hostContextMenu.host;
                  setHostContextMenu(null);
                  onOpenHostInNewWindow?.(targetHost, 'stream:fullscreen');
                }}
              >
                在新窗口打开全屏桌面
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="mac-new-tab-host-menu-open-standalone"
                onClick={() => {
                  const targetHost = hostContextMenu.host;
                  setHostContextMenu(null);
                  onOpenHostInNewWindow?.(targetHost, 'stream:standalone');
                }}
              >
                在新窗口打开应用串流
              </button>
              {onOpenHostInFloatingWindow ? (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="mac-new-tab-host-menu-open-floating"
                  onClick={() => {
                    const targetHost = hostContextMenu.host;
                    setHostContextMenu(null);
                    onOpenHostInFloatingWindow(targetHost, 'stream:standalone');
                  }}
                >
                  在新浮窗选择应用 / 虚拟屏
                </button>
              ) : null}
            </>
          ) : null}
          <button
            type="button"
            role="menuitem"
            data-testid="mac-new-tab-host-menu-open-tui"
            onClick={() => {
              const targetHost = hostContextMenu.host;
              setHostContextMenu(null);
              onOpenHostInNewWindow?.(targetHost, 'tui');
            }}
          >
            在新窗口打开终端
          </button>
          {onOpenNewWindow ? (
            <button
              type="button"
              role="menuitem"
              data-testid="mac-new-tab-host-menu-new-blank-window"
              onClick={() => {
                setHostContextMenu(null);
                onOpenNewWindow();
              }}
            >
              新建空白独立窗口
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
