import { useEffect, useState } from 'react';
import { resolveHostStreamCapability } from '@zterm/shared';
import { MinimalIcon } from '../../components/MinimalIcon';
import {
  fetchMacHostHealthMediaLoad,
  readMacNetworkPolicy,
  readMacServerThumb,
  writeMacNetworkPolicy,
  type MacHostHealthMediaLoad,
  type MacNetworkPolicy,
  type MacServerDirectoryProjection,
  type MacServerDirectorySession,
} from './MacServerDirectory';
import { macHostThumbnailSignalChannel } from './MacServerDirectory';
import { filterOnlineStreamableServers, type MacLocalHostIdentity } from '../operators/mac-host-visibility-policy';

const MAC_NETWORK_POLICY_OPTIONS: ReadonlyArray<{ id: MacNetworkPolicy; label: string }> = [
  { id: 'auto', label: '自动择优' },
  { id: 'weak-net-stable', label: '弱网保稳' },
  { id: 'high-quality', label: '高画质' },
];

interface MacServerDirectoryRailProps {
  projection: MacServerDirectoryProjection;
  localSelfIdentity?: MacLocalHostIdentity | null;
  onOpenSession: (serverId: string, sessionName: string, append: boolean) => void;
  onRefreshServer: (serverId: string) => void;
  onOpenConnectionLauncher: () => void;
  onSelectServer?: (serverId: string) => void;
  onLaunchTui?: (serverId: string) => void;
  onLaunchStream?: (serverId: string) => void;
  onTogglePinServer?: (serverId: string, pinned: boolean) => void;
  onRenameServer?: (serverId: string, nextName: string) => void;
}

function sessionSourceLabel(session: MacServerDirectorySession) {
return (session.isOpen) ? ('已打开') : (session.source === 'live' ? '在线' : '已保存');
}

export const SERVER_DIRECTORY_RENAME_KEY_TABLE: Readonly<
  Record<string, (ctx: { commit: () => void; close: () => void }) => void>
> = Object.freeze({
  Enter: ({ commit, close }) => { commit(); close(); },
  Escape: ({ close }) => { close(); },
});

export const SERVER_DIRECTORY_LAUNCH_ACTION_TABLE = Object.freeze([
  { id: 'stream' as const, when: (c: { supportsStream: boolean; hasStream: boolean }) => c.supportsStream && c.hasStream },
  { id: 'tui' as const, when: (c: { hasTui: boolean }) => c.hasTui },
] as const);

export function MacServerDirectoryRail({
  projection,
  localSelfIdentity = null,
  onOpenSession,
  onRefreshServer,
  onOpenConnectionLauncher,
  onSelectServer,
  onLaunchTui,
  onLaunchStream,
  onTogglePinServer,
  onRenameServer,
}: MacServerDirectoryRailProps) {
  const [editingServerId, setEditingServerId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [, setThumbRevision] = useState(0);
  const [networkPolicy, setNetworkPolicy] = useState<MacNetworkPolicy>(() => readMacNetworkPolicy());
  const [healthByServerId, setHealthByServerId] = useState<Record<string, MacHostHealthMediaLoad>>({});

  useEffect(() => {
    const onThumb = () => setThumbRevision((v) => v + 1);
    return macHostThumbnailSignalChannel.subscribe(onThumb);
  }, []);

  useEffect(() => {
if ((typeof window === 'undefined' || typeof fetch !== 'function')) return undefined;
const probeable = projection.servers.filter((s) => Boolean(s.targetHost?.trim()));
if ((probeable.length === 0)) return undefined;
let cancelled = false;
const probeAll = async () => {
      const updates: Record<string, MacHostHealthMediaLoad> = {};
      await Promise.all(
        probeable.map(async (server) => {
          const load = (await fetchMacHostHealthMediaLoad(server.targetHost, server.targetPort, 1500))
            ?? (server.tailscaleHost?.trim() && server.tailscaleHost.trim() !== server.targetHost.trim()
              ? await fetchMacHostHealthMediaLoad(server.tailscaleHost, server.targetPort, 1500)
              : null);
                    if ((load)) updates[server.id] = load;
        }),
      );
            if ((!cancelled && Object.keys(updates).length > 0)) setHealthByServerId((prev) => ({ ...prev, ...updates }));
    };
void probeAll();
const timer = window.setInterval(() => {
if ((typeof document !== 'undefined' && document.visibilityState === 'hidden')) return undefined;
void probeAll();
return undefined;
}, 10_000);
return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
}, [projection.servers]);

  return (
    <aside className="mac-server-rail" data-testid="mac-server-directory">
      <div className="mac-server-rail-header">
        <span>主机列表</span>
        <button className="mac-chip-button" type="button" onClick={onOpenConnectionLauncher} aria-label="添加主机">
          +
        </button>
      </div>
      <div
        data-testid="mac-network-policy-bar"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          padding: '6px 8px',
          margin: '0 4px 6px',
          borderRadius: 8,
          background: 'color-mix(in srgb, var(--shell-panelBg) 72%, transparent)',
          border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 22%, transparent)',
        }}
      >
        <span style={{ fontSize: 11, color: 'var(--shell-panelMuted)', whiteSpace: 'nowrap', flexShrink: 0 }}>策略</span>
        <div style={{ display: 'flex', gap: 3, flexWrap: 'nowrap' }}>
          {MAC_NETWORK_POLICY_OPTIONS.map((opt) => {
            const active = networkPolicy === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                data-testid={`mac-network-policy-${opt.id}`}
                aria-pressed={active}
                onClick={() => {
                  setNetworkPolicy(opt.id);
                  writeMacNetworkPolicy(opt.id);
                }}
                style={{
                  fontSize: 11,
                  padding: '2px 6px',
                  borderRadius: 5,
                  cursor: 'pointer',
                  border: active ? '1px solid var(--shell-panelMuted)' : '1px solid transparent',
                  background: active ? 'var(--shell-panelActive)' : 'transparent',
                  color: active ? 'var(--shell-panelActiveText)' : 'var(--shell-panelMuted)',
                  fontWeight: active ? 600 : 500,
                  whiteSpace: 'nowrap',
                }}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>
      <div className="mac-server-list">
        {projection.servers
          .filter((server) => server.refreshState?.status === 'error' && server.refreshState.error)
          .map((server) => (
            <div key={`err:${server.id}`} className="mac-server-refresh-error" role="status">
              {server.name}: {server.refreshState!.error}
            </div>
          ))}
        {(() => {
const visibleServers = filterOnlineStreamableServers(projection.servers, healthByServerId, localSelfIdentity);
return (visibleServers.length === 0) ? (<div className="mac-server-empty">暂无在线且支持串流的主机</div>) : (visibleServers.map((server) => {
          const isSelected = projection.selectedServerId === server.id;
          const isEditing = editingServerId === server.id;
          const liveHealth = healthByServerId[server.id];
          const supportsStream = typeof liveHealth?.mediaAvailable === 'boolean'
            ? liveHealth.mediaAvailable
            : (server.supportsStream ?? resolveHostStreamCapability({
              platform: server.platform,
              daemonVersion: server.daemonVersion,
            }));
          return (
            <section
              key={server.id}
              className="mac-server-group"
              data-server-id={server.id}
              data-server-selected={isSelected ? 'true' : 'false'}
              onClick={() => onSelectServer?.(server.id)}
              style={{
                ...(server.isOnline ? undefined : { opacity: 0.54 }),
                ...(isSelected
                  ? {
                      borderColor: 'var(--shell-panelMuted)',
                      background: 'var(--shell-panelActive)',
                    }
                  : undefined),
              }}
            >
              <div className="mac-server-group-title">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                  {isEditing ? (
                    <input
                      value={editingName}
                      autoFocus
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => setEditingName(e.target.value)}
                      onKeyDown={(e) => {
                        SERVER_DIRECTORY_RENAME_KEY_TABLE[e.key]?.({
                          commit: () => {
                            const trimmed = editingName.trim();
                                                        if ((trimmed)) onRenameServer?.(server.id, trimmed);
                          },
                          close: () => setEditingServerId(null),
                        });
                      }}
                      onBlur={() => {
                        const trimmed = editingName.trim();
                                                if ((trimmed)) onRenameServer?.(server.id, trimmed);
                        setEditingServerId(null);
                      }}
                      style={{ width: '100%', padding: '2px 6px', borderRadius: 4, background: 'var(--shell-panelBg)', color: 'var(--shell-panelText)', border: '1px solid var(--shell-panelMuted)' }}
                    />
                  ) : (
                    <strong style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ width: 7, height: 7, borderRadius: 999, background: server.isOnline ? '#22c55e' : '#6b7280', flexShrink: 0 }} />
                      {server.name}
                    </strong>
                  )}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                    {onTogglePinServer ? (
                      <button
                        type="button"
                        title={server.pinned ? '取消收藏' : '收藏机器'}
                        data-testid={`mac-server-pin-${server.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onTogglePinServer(server.id, !server.pinned);
                        }}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: server.pinned ? '#fbbf24' : '#9ca3af',
                          cursor: 'pointer',
                          padding: '0 2px',
                        }}
                      >
                        <MinimalIcon name={server.pinned ? 'star-filled' : 'star'} size={13} />
                      </button>
                    ) : null}
                    {onRenameServer ? (
                      <button
                        type="button"
                        title="修改名称"
                        data-testid={`mac-server-rename-${server.id}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setEditingServerId(server.id);
                          setEditingName(server.name);
                        }}
                        style={{
                          background: 'transparent',
                          border: 'none',
                          color: '#9ca3af',
                          cursor: 'pointer',
                          padding: '0 2px',
                        }}
                      >
                        ✎
                      </button>
                    ) : null}
                  </div>
                </div>
                <span>{server.endpointLabel}</span>
                {server.daemonLabel ? <em>{server.daemonLabel}</em> : null}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                  <span style={{ fontSize: 11, padding: '1px 5px', borderRadius: 4, background: 'var(--shell-panelActive)', color: 'var(--shell-panelActiveText)' }}>
                    {server.isOnline ? '在线' : '离线'}
                  </span>
                  {healthByServerId[server.id] ? (
                    <span style={{ fontSize: 11, padding: '1px 5px', borderRadius: 4, background: 'rgba(34,197,94,0.16)', color: '#86efac' }}>
                      {`直连 ${healthByServerId[server.id].rttMs}ms`}
                    </span>
                  ) : null}
                  <span style={{ fontSize: 11, padding: '1px 5px', borderRadius: 4, background: 'rgba(255,255,255,0.08)', color: '#cbd5e1' }}>
                    TUI
                  </span>
                  {supportsStream ? (
                    <span style={{ fontSize: 11, padding: '1px 5px', borderRadius: 4, background: 'rgba(34,197,94,0.18)', color: '#86efac' }}>
                      串流
                    </span>
                  ) : null}
                  {healthByServerId[server.id] ? (
                    <span
                      data-testid={`mac-server-load-${server.id}`}
                      style={{ fontSize: 11, padding: '1px 5px', borderRadius: 4, background: 'rgba(255,255,255,0.08)', color: '#cbd5e1' }}
                    >
                      {`${healthByServerId[server.id].onlineClients}端 · ${healthByServerId[server.id].activeEncoders}路编码${healthByServerId[server.id].totalOutboundMbps > 0 ? ` · ${healthByServerId[server.id].totalOutboundMbps}/${healthByServerId[server.id].maxUplinkMbps}M` : ''}`}
                    </span>
                  ) : null}
                </div>
                {healthByServerId[server.id]?.activeStreams.length ? (
                  <div
                    data-testid={`mac-server-active-streams-${server.id}`}
                    style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 5 }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {healthByServerId[server.id].activeStreams.slice(0, 2).map((stream) => (
                      <button
                        key={stream.streamId}
                        type="button"
                        onClick={() => {
                          onSelectServer?.(server.id);
                          onLaunchStream?.(server.id);
                        }}
                        style={{
                          fontSize: 11,
                          padding: '1px 6px',
                          borderRadius: 4,
                          border: '1px solid var(--shell-panelMuted)',
                          background: 'var(--shell-panelActive)',
                          color: 'var(--shell-panelActiveText)',
                          cursor: 'pointer',
                        }}
                      >
                        {`▶ ${stream.targetTitle} ${(stream.bitrateBps / 1_000_000).toFixed(1)}M`}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
              {(() => {
                const thumb = readMacServerThumb(server.targetHost) || readMacServerThumb(server.id);
                return (
                  <div
                    data-testid={`mac-server-thumb-${server.id}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectServer?.(server.id);
                      const launchRow = SERVER_DIRECTORY_LAUNCH_ACTION_TABLE.find((r) =>
                        r.when({ supportsStream, hasStream: Boolean(onLaunchStream), hasTui: Boolean(onLaunchTui) }),
                      );
                                            if ((launchRow?.id === 'stream')) onLaunchStream?.(server.id);
                                            if ((launchRow?.id === 'tui')) onLaunchTui?.(server.id);
                    }}
                    title={supportsStream ? '点击直接打开远程桌面串流' : '点击打开 TUI 终端'}
                    style={{
                      width: '100%',
                      aspectRatio: '16 / 9',
                      borderRadius: 8,
                      overflow: 'hidden',
                      margin: '6px 0',
                      border: '1px solid rgba(255,255,255,0.1)',
                      background: thumb ? '#000' : 'rgba(20, 27, 40, 0.92)',
                      cursor: 'pointer',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      position: 'relative',
                    }}
                  >
                    {thumb ? (
                      <img src={thumb} alt={server.name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    ) : (
                      <div style={{ textAlign: 'center', fontSize: 11, color: '#94a3b8' }}>
                        <div style={{ marginBottom: 4, display: 'flex', justifyContent: 'center' }}>
                          <MinimalIcon name={supportsStream ? 'display' : 'terminal'} size={18} />
                        </div>
                        <div>{server.targetHost || server.endpointLabel}</div>
                      </div>
                    )}
                  </div>
                );
              })()}

              <div className="mac-server-group-actions" style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <button
                  className="mac-server-refresh-button"
                  type="button"
                  data-testid={`mac-server-tui-${server.id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectServer?.(server.id);
                                        if ((onLaunchTui)) onLaunchTui(server.id);
                    else {
                      const first = server.sessions[0]?.sessionName || 'main';
                      onOpenSession(server.id, first, false);
                    }
                  }}
                >
                  TUI
                </button>
                {supportsStream ? (
                  <button
                    className="mac-server-refresh-button"
                    type="button"
                    data-testid={`mac-server-stream-${server.id}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSelectServer?.(server.id);
                      onLaunchStream?.(server.id);
                    }}
                  >
                    串流
                  </button>
                ) : null}
                <button
                  className="mac-server-refresh-button"
                  type="button"
                  data-testid={`mac-server-refresh-${server.id}`}
                  disabled={server.refreshState?.status === 'loading'}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRefreshServer(server.id);
                  }}
                >
                  Refresh
                </button>
                {server.refreshState?.status === 'loading' ? <small>Refreshing</small> : null}
                {server.refreshState?.status === 'ready' ? <small>Live</small> : null}
              </div>

              {server.refreshState?.status === 'error' && server.refreshState.error ? (
                <div className="mac-server-refresh-error" role="status">
                  {server.refreshState.error}
                </div>
              ) : null}
              <div className="mac-server-session-list">
                {server.sessions.length === 0 ? (
                  <div className="mac-server-empty">No sessions</div>
                ) : null}
                {server.sessions.map((session) => (
                  <div className="mac-server-session-row" key={session.id} data-session-name={session.sessionName}>
                    <button
                      className="mac-server-session-button"
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectServer?.(server.id);
                        onOpenSession(server.id, session.sessionName, false);
                      }}
                    >
                      <span>{session.title}</span>
                      <small>{sessionSourceLabel(session)}</small>
                    </button>
                    <button
                      className="mac-server-session-new-tab"
                      type="button"
                      title={`Open ${session.sessionName} in a new tab`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectServer?.(server.id);
                        onOpenSession(server.id, session.sessionName, true);
                      }}
                    >
                      +
                    </button>
                  </div>
                ))}
              </div>
            </section>
          );
          }));
})()}
      </div>
    </aside>
  );
}
