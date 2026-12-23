// @policy-table
import type { RemoteStreamHistoryEntry } from '@zterm/shared';
import { AmbientButton, AmbientInput, MinimalIcon } from '../components/ambient';
import { hasRelayRtcCandidate } from '../lib/home-connection-projection';
import { mobileTheme } from '../lib/mobile-ui';
import type { Host, TraversalRelayDeviceSnapshot } from '../lib/types';
import {
  getHostBadge,
  getHostEndpoint,
  getServerPrefKey,
  getSessionEndpoint,
  getSessionLabel,
  getSessionStateColor,
  getSessionStateLabel,
  HomeBadge,
  PlusGlyph,
  resolvePreferredServerName,
  sectionHeaderStyle,
  sectionTitleStyle,
  ServerGlyph,
  type ConnectionsHomeActiveSession,
  type HostActiveStreamSummary,
  type LastStreamSessionRecord,
  type ServerUsageRecord,
} from './connections-page-helpers';
import type { HostHealthSnapshotMap } from './useConnectionsHostHealthProbe';

const homeCardGrid = {
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 19rem), 1fr))',
  gap: '10px',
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
  fontWeight: 900,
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

export interface StreamableMachineItem {
  readonly key: string;
  readonly label: string;
  readonly sessionId: string | null;
  readonly host: Host | null;
}

export interface ConnectionsSavedServersSectionProps {
  readonly savedConnections: readonly Host[];
  readonly orderedSavedConnections: readonly Host[];
  readonly orderedActiveSessions: readonly ConnectionsHomeActiveSession[];
  readonly activeSessionId: string | null;
  readonly relayDevices: readonly TraversalRelayDeviceSnapshot[];
  readonly hostHealthByKey: HostHealthSnapshotMap;
  readonly streamHistory: readonly RemoteStreamHistoryEntry[];
  readonly streamableMachines: readonly StreamableMachineItem[];
  readonly serverAliases: Readonly<Record<string, string>>;
  readonly serverUsage: Readonly<Record<string, ServerUsageRecord>>;
  readonly editingAliasKey: string | null;
  readonly aliasDraft: string;
  readonly canResumeRecordedStream: (record: LastStreamSessionRecord) => boolean;
  readonly onResumeLastStream: (record: LastStreamSessionRecord) => void;
  readonly onSelectStreamServer: (host: Host, activeStream?: HostActiveStreamSummary) => void;
  readonly onResumeSession?: (sessionId: string) => void;
  readonly onOpenServerWithUsage: (host: Host) => void;
  readonly onAddConnection?: () => void;
  readonly onToggleServerFavorite: (host: Host) => void;
  readonly onToggleEditAlias: (prefKey: string, currentAlias: string | undefined) => void;
  readonly onAliasDraftChange: (draft: string) => void;
  readonly onSaveAlias: (prefKey: string) => void;
}

export function ConnectionsSavedServersSection({
  savedConnections,
  orderedSavedConnections,
  orderedActiveSessions,
  activeSessionId,
  relayDevices,
  hostHealthByKey,
  streamHistory,
  streamableMachines,
  serverAliases,
  serverUsage,
  editingAliasKey,
  aliasDraft,
  canResumeRecordedStream,
  onResumeLastStream,
  onSelectStreamServer,
  onResumeSession,
  onOpenServerWithUsage,
  onAddConnection,
  onToggleServerFavorite,
  onToggleEditAlias,
  onAliasDraftChange,
  onSaveAlias,
}: ConnectionsSavedServersSectionProps) {
  const activeLiveStreams = savedConnections.flatMap((host) => {
const health = hostHealthByKey[host.id];
return (!health?.activeStreams?.length) ? (() => { return []; })() : (() => {
const label = resolvePreferredServerName(host, [...relayDevices]);
return health.activeStreams.map((s) => ({ host, hostLabel: label, stream: s }));
})();
});
  const hasStreamPanel = activeLiveStreams.length > 0 || streamHistory.length > 0;

  return (
    <>
      {hasStreamPanel ? (
        <section
          aria-label="活跃与历史串流"
          data-testid="home-stream-activity-section"
          style={{ display: 'grid', gap: '8px' }}
        >
          {activeLiveStreams.length > 0 ? (
            <>
              <div style={sectionHeaderStyle}>
                <h2 style={sectionTitleStyle}>活跃串流</h2>
                <span style={{ color: mobileTheme.colors.lightMuted, fontSize: '12px', fontWeight: 800 }}>
                  {activeLiveStreams.length}
                </span>
              </div>
              <div style={homeCardGrid}>
                {activeLiveStreams.map(({ host, hostLabel, stream }) => (
                  <AmbientButton
                    key={`${host.id}:${stream.streamId}`}
                    type="button"
                    data-testid="active-stream-row"
                    onClick={() => {
                      onSelectStreamServer(host, stream);
                    }}
                    style={{
                      ...homeAction,
                      flexWrap: 'wrap',
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: '12px',
                      border: '1px solid var(--zterm-panel-accent-border)',
                      background: 'var(--zterm-panel-active)',
                      color: 'var(--zterm-panel-text)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '8px',
                      textAlign: 'left',
                    }}
                  >
                    <span style={{ minWidth: 0, flex: '1 1 8rem' }}>
                      <span style={homeTitle}>
                        ▶ {hostLabel} · {stream.targetTitle}
                      </span>
                      <span
                        style={{
                          display: 'block',
                          marginTop: '2px',
                          fontSize: '11px',
                          color: mobileTheme.colors.lightMuted,
                        }}
                      >
                        {(stream.bitrateBps / 1_000_000).toFixed(1)} Mbps · {stream.fps} fps
                      </span>
                    </span>
                    <span
                      style={{
                        fontSize: '12px',
                        fontWeight: 800,
                        color: 'var(--zterm-panel-accent)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      打开目标 →
                    </span>
                  </AmbientButton>
                ))}
              </div>
            </>
          ) : null}
          {streamHistory.length > 0 ? (
            <>
              <div style={sectionHeaderStyle}>
                <h2 style={sectionTitleStyle}>历史串流</h2>
                <span style={{ color: mobileTheme.colors.lightMuted, fontSize: '12px', fontWeight: 800 }}>
                  {streamHistory.length}
                </span>
              </div>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {streamHistory.slice(0, 5).map((entry) => {
                  const record: LastStreamSessionRecord = {
                    machineKey: entry.hostKey,
                    machineLabel: entry.hostLabel,
                    hostId: entry.hostId,
                    streamTargetId: entry.targetId ?? '',
                    appBundleId: entry.appBundleId ?? '',
                    title: entry.windowTitle ?? entry.targetTitle,
                    savedAt: entry.updatedAt,
                  };
                  return (
                    <AmbientButton
                      key={entry.id}
                      type="button"
                      data-testid="history-stream-chip"
                      disabled={!canResumeRecordedStream(record)}
                      onClick={() => onResumeLastStream(record)}
                      style={{
                        ...homeAction,
                        padding: '0 10px',
                        borderRadius: '10px',
                        border: '1px solid var(--zterm-panel-border)',
                        background: 'var(--zterm-panel-surface)',
                        color: 'var(--zterm-panel-text)',
                        fontSize: '12px',
                        fontWeight: 700,
                      }}
                    >
                      {entry.hostLabel} · {entry.targetTitle}
                    </AmbientButton>
                  );
                })}
              </div>
            </>
          ) : null}
        </section>
      ) : null}

      {orderedActiveSessions.length > 0 ? (
        <section aria-labelledby="active-connections-title" style={{ display: 'grid', gap: '10px' }}>
          <div style={sectionHeaderStyle}>
            <h2 id="active-connections-title" style={sectionTitleStyle}>
              活跃会话
            </h2>
            <span style={{ color: mobileTheme.colors.lightMuted, fontSize: '12px', fontWeight: 800 }}>
              {orderedActiveSessions.length}
            </span>
          </div>
          <div data-testid="active-session-list" style={homeCardGrid}>
            {orderedActiveSessions.map((session) => {
              const label = getSessionLabel(session);
              const stateColor = getSessionStateColor(session.state);
              return (
                <div key={session.id} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <AmbientButton
                    variant="active-session"
                    selected={session.id === activeSessionId}
                    data-testid="active-session-row"
                    aria-label={`恢复 ${label}`}
                    onClick={() => onResumeSession?.(session.id)}
                    style={{ flex: 1, minWidth: 0 }}
                  >
                    <ServerGlyph label={label} active />
                    <span style={{ minWidth: 0 }}>
                      <span style={homeTitle}>{label}</span>
                      <span style={homeEndpoint}>
                        {session.connectionName} · {getSessionEndpoint(session)}
                      </span>
                    </span>
                    <span
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        color: stateColor,
                        fontSize: '11px',
                        fontWeight: 900,
                        textTransform: 'uppercase',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <span
                        aria-hidden="true"
                        style={{
                          width: '7px',
                          height: '7px',
                          borderRadius: '999px',
                          backgroundColor: stateColor,
                        }}
                      />
                      {session.id === activeSessionId ? '当前' : getSessionStateLabel(session.state)}
                    </span>
                  </AmbientButton>
                </div>
              );
            })}
          </div>
        </section>
      ) : null}

      <section aria-labelledby="saved-connections-title" style={{ display: 'grid', gap: '10px' }}>
        <div style={sectionHeaderStyle}>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', minWidth: 0 }}>
            <h2 id="saved-connections-title" style={sectionTitleStyle}>
              服务器
            </h2>
            <span style={{ color: mobileTheme.colors.lightMuted, fontSize: '12px', fontWeight: 800 }}>
              {orderedSavedConnections.length}
            </span>
          </div>
          {orderedSavedConnections.length > 0 ? (
            <AmbientButton
              variant="accent"
              aria-label="配置服务器"
              style={{ width: '44px', height: '44px' }}
              title="配置服务器"
              onClick={onAddConnection}
              disabled={!onAddConnection}
            >
              <PlusGlyph />
            </AmbientButton>
          ) : null}
        </div>
        {orderedSavedConnections.length === 0 ? (
          <div
            className="zterm-skeu-card"
            data-testid="connections-empty-state"
            role="region"
            aria-label="暂无已配置服务器"
            style={{
              minHeight: '160px',
              padding: '20px 18px',
              borderStyle: 'dashed',
              color: mobileTheme.colors.lightText,
              display: 'grid',
              gap: '10px',
              justifyItems: 'center',
              alignContent: 'center',
              textAlign: 'center',
            }}
          >
            <div style={{ fontSize: '15px', fontWeight: 850 }}>
              <span>暂无已配置服务器</span>
              <span aria-hidden="true"> · </span>
              配置第一台服务器以开始终端会话
            </div>
            <div style={{ fontSize: '13px', color: mobileTheme.colors.lightMuted, lineHeight: 1.5, maxWidth: '28em' }}>
              添加 Tailscale IP、桥接地址或 Relay 设备，即可从任意设备打开或重新加入 session。
            </div>
            <AmbientButton
              variant="accent-wide"
              style={homeAction}
              aria-label="添加第一台服务器"
              title="添加服务器"
              onClick={onAddConnection}
              disabled={!onAddConnection}
            >
              <PlusGlyph />
              添加服务器
            </AmbientButton>
          </div>
        ) : (
          <div data-testid="saved-connection-list" style={homeCardGrid}>
            {orderedSavedConnections.map((host) => {
              const prefKey = getServerPrefKey(host);
              const alias = serverAliases[prefKey];
              const usage = serverUsage[prefKey];
              const isPinned = Boolean(host.pinned || usage?.pinned);
              const isFrequent = isPinned || (usage?.count ?? 0) >= 3;
              const rawLabel = resolvePreferredServerName(host, [...relayDevices]);
              const displayName = alias || rawLabel;
              const healthLoad = hostHealthByKey[host.id];
              const matchedActiveSession =
                orderedActiveSessions.find(
                  (session) =>
                    (host.daemonHostId && session.daemonHostId === host.daemonHostId) ||
                    (host.relayHostId && session.daemonHostId === host.relayHostId) ||
                    (host.bridgeHost && session.bridgeHost === host.bridgeHost && session.bridgePort === host.bridgePort),
                ) || null;
              const endpoint = getHostEndpoint(host, healthLoad, matchedActiveSession);
              const hostBadge = getHostBadge(host);
              const relayAvailable = hasRelayRtcCandidate(host);
              const isEditingAlias = editingAliasKey === prefKey;
              const serverStreamable = streamableMachines.some(
                (machine) => machine.host?.id === host.id || (host.daemonHostId && machine.key === host.daemonHostId),
              );
              const routeProbeLabel = healthLoad
                ? `${healthLoad.routeKind === 'tailscale' ? 'Tailscale' : healthLoad.routeKind === 'lan' ? '局域网' : '公网'} ${healthLoad.rttMs}ms`
                : null;
              const loadBadgeText = healthLoad
                ? `${healthLoad.onlineClients}端在线 · ${healthLoad.activeEncoders}路编码${healthLoad.totalOutboundMbps > 0 ? ` · ${healthLoad.totalOutboundMbps}/${healthLoad.maxUplinkMbps}M` : ''}`
                : null;
              return (
                <div
                  key={host.id}
                  className="zterm-skeu-card"
                  data-testid="saved-connection-row"
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    minWidth: 0,
                    minHeight: '82px',
                    color: mobileTheme.colors.lightText,
                    display: 'grid',
                    gridTemplateColumns: 'minmax(0, 1fr)',
                    alignItems: 'center',
                    textAlign: 'left',
                    alignContent: 'start',
                  }}
                >
                  <AmbientButton
                    variant="saved-open"
                    data-testid="saved-connection-open"
                    aria-label={`打开 ${displayName}`}
                    onClick={() => onOpenServerWithUsage(host)}
                  >
                    <ServerGlyph label={displayName} />
                    <span style={{ minWidth: 0 }}>
                      <span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '4px 8px' }}>
                        <span style={{ ...homeTitle, flex: '1 1 7em' }}>{displayName}</span>
                        <span style={{ color: 'var(--zterm-panel-accent)', fontWeight: 800, fontSize: '13px' }}>
                          打开终端 →
                        </span>
                      </span>
                      <span style={homeEndpoint}>{alias ? `${rawLabel} · ${endpoint}` : endpoint}</span>
                      <span style={{ marginTop: '8px', display: 'flex', gap: '6px', minWidth: 0, flexWrap: 'wrap' }}>
                        <HomeBadge>{hostBadge}</HomeBadge>
                        {routeProbeLabel ? (
                          <HomeBadge>{routeProbeLabel}</HomeBadge>
                        ) : relayAvailable && hostBadge !== '自动线路' ? (
                          <HomeBadge>自动线路</HomeBadge>
                        ) : null}
                        {isFrequent ? <HomeBadge>{isPinned ? '常用' : `常用 · ${usage?.count ?? 0}次`}</HomeBadge> : null}
                      </span>
                      {loadBadgeText ? <span style={homeEndpoint}>{loadBadgeText}</span> : null}
                    </span>
                  </AmbientButton>
                  <div
                    data-testid="saved-connection-entry-actions"
                    style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', padding: '0 12px 12px' }}
                  >
                    <AmbientButton
                      type="button"
                      aria-label={isPinned ? `取消常用 ${displayName}` : `设为常用 ${displayName}`}
                      onClick={() => onToggleServerFavorite(host)}
                      style={{ ...homeAction, padding: 0, borderRadius: '10px', fontSize: '16px' }}
                      title={isPinned ? '取消常用' : '设为常用'}
                    >
                      <MinimalIcon name={isPinned ? 'star-filled' : 'star'} size={15} />
                    </AmbientButton>
                    <AmbientButton
                      type="button"
                      aria-label={`设置 ${rawLabel} 别名`}
                      aria-expanded={isEditingAlias}
                      onClick={() => onToggleEditAlias(prefKey, alias)}
                      style={{ ...homeAction, padding: '0 10px', borderRadius: '10px', fontSize: '13px' }}
                      title="设置别名"
                    >
                      别名
                    </AmbientButton>
                    {serverStreamable ? (
                      <AmbientButton
                        type="button"
                        data-testid="saved-connection-open-stream"
                        aria-label={`串流 ${displayName}`}
                        onClick={() => {
                          onSelectStreamServer(host);
                        }}
                        style={{
                          ...homeAction,
                          flex: '1 1 7em',
                          padding: '0 12px',
                          borderRadius: '10px',
                          fontSize: '13px',
                          fontWeight: 850,
                          border: '1px solid var(--zterm-panel-accent-border)',
                          background: 'var(--zterm-panel-active)',
                          color: 'var(--zterm-panel-accent)',
                        }}
                      >
                        远程串流
                      </AmbientButton>
                    ) : null}
                  </div>
                  {healthLoad && healthLoad.activeStreams.length > 0 ? (
                    <div
                      data-testid="server-active-streams-strip"
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                        flexWrap: 'wrap',
                        padding: '0 14px 10px',
                      }}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <span style={{ fontSize: '11px', fontWeight: 800, color: mobileTheme.colors.lightMuted }}>
                        在线串流
                      </span>
                      {healthLoad.activeStreams.slice(0, 3).map((stream) => (
                        <AmbientButton
                          key={stream.streamId}
                          type="button"
                          onClick={() => onSelectStreamServer(host, stream)}
                          style={{
                            ...homeAction,
                            padding: '0 8px',
                            borderRadius: '7px',
                            border: '1px solid var(--zterm-panel-accent-border)',
                            background: 'var(--zterm-panel-active)',
                            color: 'var(--zterm-panel-accent)',
                            fontSize: '11px',
                            fontWeight: 750,
                            cursor: 'pointer',
                          }}
                        >
                          {`${stream.targetTitle} · ${(stream.bitrateBps / 1_000_000).toFixed(1)}M`}
                        </AmbientButton>
                      ))}
                    </div>
                  ) : null}
                  {isEditingAlias ? (
                    <div
                      style={{ display: 'flex', gap: '8px', padding: '0 14px 12px', alignItems: 'center' }}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <AmbientInput
                        aria-label="服务器别名"
                        value={aliasDraft}
                        onChange={(event) => onAliasDraftChange(event.target.value)}
                        placeholder={`输入 ${rawLabel} 的别名（留空清除）`}
                        style={{ flex: 1, minWidth: 0 }}
                      />
                      <AmbientButton
                        type="button"
                        onClick={() => onSaveAlias(prefKey)}
                        style={{ ...homeAction, padding: '0 12px', fontSize: '12px', fontWeight: 700 }}
                      >
                        确定
                      </AmbientButton>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
}
