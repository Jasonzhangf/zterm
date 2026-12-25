// @policy-table
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  isTouchScreenHostOrTarget,
  resolveHostLauncherActions,
  resolveTouchStreamLaunchPolicy,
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
  onOpenHostInFloatingPortal?: (host: Host) => void;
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
  onOpenHostInFloatingPortal,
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
return (!el) ? (() => { return; })() : (() => {
const measure = () => {
      const rect = el.getBoundingClientRect();
      ((rect.width > 0 && rect.height > 0) ? (() => {
        setContainerSize((prev) =>
          Math.abs(prev.width - rect.width) < 4 && Math.abs(prev.height - rect.height) < 4
            ? prev
            : { width: Math.round(rect.width), height: Math.round(rect.height) },
        );
      })() : undefined);
    };
measure();
return (typeof ResizeObserver === 'undefined') ? (() => {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    })() : (() => {
const observer = new ResizeObserver(measure);
observer.observe(el);
return () => observer.disconnect();
})();
})();
}, []);

  const layout = resolveMacNewTabLayout(containerSize.width);
  const containerIsPortrait = containerSize.height > containerSize.width;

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

  const selectedKeys = useMemo(() => new Set(batchItems.map((i) => i.key)), [batchItems]);

  const toggleBatchItem = (item: MacNewTabBatchItem) => {
    setActionError('');
    setBatchItems((prev) => {
return (prev.some((existing) => existing.key === item.key)) ? (() => {
        return prev.filter((existing) => existing.key !== item.key);
      })() : (() => {
return [...prev, item];
})();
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
return (mode === 'multi') ? (() => {
      const labelBase = host.name || host.bridgeHost;
      ((actionKind === 'tui') ? (() => {
        const effSession = sessionName || host.sessionName || 'main';
        toggleBatchItem({
          key: `tui:${host.id}:${effSession}`,
          kind: 'tui',
          label: `${labelBase} · ${effSession}`,
          host,
          sessionName: effSession,
        });
      })() : (() => { ((actionKind === 'stream:fullscreen') ? (() => {
        toggleBatchItem({
          key: `stream-full:${host.id}`,
          kind: 'stream:fullscreen',
          label: `${labelBase} · 独立全屏`,
          host,
        });
      })() : (() => { ((actionKind === 'stream:standalone') ? (() => {
        toggleBatchItem({
          key: `stream-app:${host.id}`,
          kind: 'stream:standalone',
          label: `${labelBase} · 独立应用`,
          host,
        });
      })() : (() => { ((actionKind === 'browser') ? (() => {
        toggleBatchItem({
          key: `browser:${host.id}`,
          kind: 'remote-browser',
          label: `${labelBase} · 浏览器`,
          host,
        });
      })() : (() => {
        toggleBatchItem({
          key: `stream:${host.id}`,
          kind: 'remote-stream',
          label: `${labelBase} · 组合`,
          host,
        });
      })()); })()); })()); })());
      return;
    })() : (() => {
try {
      for (let __policyOnce3 = (actionKind === 'tui' && sessionName && onOpenHostSession) ? 1 : 0; __policyOnce3-- > 0;) {
        onOpenHostSession!(host, sessionName!);
        return;
      }
      onBindHost(host, actionKind);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
})();
};

  const handleCommitBatch = () => {
return (batchItems.length === 0 || !onCommitMultiPaneBatch) ? (() => { return; })() : (() => {
setActionError('');
try {
      onCommitMultiPaneBatch(batchItems, batchPreset, containerIsPortrait);
      setBatchItems([]);
      setMode('single');
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error));
    }
})();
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
              ((mode === 'multi') ? (() => {
                toggleBatchItem({ key: 'web:local', kind: 'web', label: 'Web 浏览器' });
              })() : (() => {
                onSelectWebQuick();
              })());
            }}
          >
            浏览器 Web
          </button>
          <button
            className="mac-secondary-button"
            type="button"
            data-testid={`mac-empty-pane-local-${paneId}`}
            onClick={() => {
              ((mode === 'multi') ? (() => {
                toggleBatchItem({
                  key: `local:${batchItems.filter((i) => i.kind === 'local-shell').length + 1}`,
                  kind: 'local-shell',
                  label: '本地终端',
                });
              })() : (() => {
                onSelectLocalQuick();
              })());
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
              const hasLiveGroup = sharedStatus === 'live';
              const launcherActions = resolveHostLauncherActions({
                supportsStream: streamCapable,
                hasLiveOrSavedGroup: hasLiveGroup,
                hasBrowserCapability: streamCapable,
              });
              const touchLaunchPolicy = resolveTouchStreamLaunchPolicy(
                isTouchScreenHostOrTarget({ hostCapabilities: host.hostCapabilities }),
              );
              const streamKey = `stream:${host.id}`;
              const streamSelected = selectedKeys.has(streamKey);
              const defaultTuiKey = `tui:${host.id}:${sessions[0] || host.sessionName || 'main'}`;
              const tuiSelected = selectedKeys.has(defaultTuiKey);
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
                        {touchLaunchPolicy.showFloatingOption && onOpenHostInFloatingPortal && mode === 'single' ? (
                          <button
                            type="button"
                            className="mac-primary-button mac-new-tab-mini-btn"
                            data-testid={`mac-new-tab-host-floating-${host.id}`}
                            title="直接以紧凑比例锁定悬浮窗打开触摸屏目标"
                            onClick={() => onOpenHostInFloatingPortal(host)}
                          >
                            悬浮窗打开
                          </button>
                        ) : null}
                        {launcherActions.showFullscreen ? (
                          <button
                            type="button"
                            className={`${touchLaunchPolicy.showFloatingOption ? 'mac-secondary-button' : 'mac-primary-button'} mac-new-tab-mini-btn${mode === 'multi' && selectedKeys.has(`stream-full:${host.id}`) ? ' is-selected' : ''}`}
                            data-testid={`mac-new-tab-host-fullscreen-${host.id}`}
                            onClick={() => handleHostAction(host, 'stream:fullscreen')}
                          >
                            {mode === 'multi' && selectedKeys.has(`stream-full:${host.id}`) ? '✓ 全屏' : '全屏桌面'}
                          </button>
                        ) : null}
                        {launcherActions.showStandalone ? (
                          <button
                            type="button"
                            className={`mac-secondary-button mac-new-tab-mini-btn${mode === 'multi' && selectedKeys.has(`stream-app:${host.id}`) ? ' is-selected' : ''}`}
                            data-testid={`mac-new-tab-host-standalone-${host.id}`}
                            onClick={() => handleHostAction(host, 'stream:standalone')}
                          >
                            {mode === 'multi' && selectedKeys.has(`stream-app:${host.id}`) ? '✓ 独立' : '独立串流'}
                          </button>
                        ) : null}
                        {hasLiveGroup && launcherActions.showSharedGroup ? (
                          <button
                            type="button"
                            className={`mac-secondary-button mac-new-tab-mini-btn${mode === 'multi' && streamSelected ? ' is-selected' : ''}`}
                            data-testid={`mac-new-tab-host-stream-${host.id}`}
                            onClick={() => handleHostAction(host, 'remote-stream')}
                          >
                            {mode === 'multi' && streamSelected ? '✓ 实时组合' : '加入实时组合'}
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
                    <button
                      type="button"
                      className={`mac-secondary-button mac-new-tab-mini-btn${mode === 'multi' && tuiSelected ? ' is-selected' : ''}`}
                      data-testid={`mac-new-tab-host-tui-${host.id}`}
                      onClick={() => handleHostAction(host, 'tui', sessions[0])}
                    >
                      {mode === 'multi' && tuiSelected ? '✓ TUI' : '终端 TUI'}
                    </button>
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
              {onOpenHostInFloatingPortal ? (
                <button
                  type="button"
                  role="menuitem"
                  data-testid="mac-new-tab-host-menu-open-floating"
                  onClick={() => {
                    const targetHost = hostContextMenu.host;
                    setHostContextMenu(null);
                    onOpenHostInFloatingPortal(targetHost);
                  }}
                >
                  以悬浮窗打开
                </button>
              ) : null}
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
