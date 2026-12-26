import type { CSSProperties } from 'react';
import {
  REMOTE_WINDOW_QUALITY_PRESETS,
  formatRemoteAudioStatsSummary,
  type RemoteWindowLossAttribution,
  type RemoteWindowQualityPreset,
} from '@zterm/shared';
import { useMacFloatingHeaderDrag } from './useMacFloatingHeaderDrag';
import type { MacConnectionHistoryEntry, MacRemoteWindowNetStats } from './MacRemoteWindowClient';
import type { MacHostHealthMediaLoad } from '../server-directory/MacServerDirectory';

export function formatAbrDiagnosisSummary(netStats: MacRemoteWindowNetStats | null | undefined): {
  ceilingText: string;
  attributionLabel: string;
  attributionColor: string;
  diagnosisText: string;
} {
const cleanBps = netStats?.measuredCleanBitrateBps ?? null;
const ceilingText = cleanBps
    ? `${(cleanBps / 1_000_000).toFixed(1)} Mbps`
    : '测速中';
const attr: RemoteWindowLossAttribution = netStats?.lossAttribution ?? 'healthy';
const stalled = Boolean(
    netStats?.decoderStalled
    || (netStats?.fps === 0 && (netStats.downlinkBps > 0 || netStats.packetLossPct > 0)),
  );
if ((stalled && attr === 'healthy')) return {
      ceilingText,
      attributionLabel: '画面停滞',
      attributionColor: '#fb923c',
      diagnosisText: '收到数据但解码帧率为 0 fps，等待关键帧/降码率恢复',
    };
const metaMap: Record<RemoteWindowLossAttribution, { label: string; color: string }> = {
    'bitrate-overshoot': { label: '策略码率超上限', color: '#fbbf24' },
    'route-degraded': { label: '线路抖动', color: '#fb923c' },
    'network-loss': { label: '底层网络丢包', color: '#f87171' },
    healthy: { label: '链路健康', color: '#86efac' },
  };
const meta = metaMap[attr] ?? metaMap.healthy;
return {
    ceilingText,
    attributionLabel: netStats?.statusLabel || meta.label,
    attributionColor: netStats?.statusLabel === '拥塞丢包' ? '#f87171' : netStats?.statusLabel === '画面停滞' || netStats?.statusLabel === '轻度波动' ? '#fb923c' : meta.color,
    diagnosisText: netStats?.diagnosis || '等待链路实测数据',
  };
}

export interface MacRemoteWindowLocalInterface {
  name: string;
  address: string;
  kind: string;
}

const NETWORK_PRIORITY_OPTIONS: readonly { readonly id: 'lan' | 'wan'; readonly label: string }[] = [
  { id: 'lan', label: '局域网优先' },
  { id: 'wan', label: '广域网优先' },
];

export interface MacRemoteWindowNetStatsCardProps {
  style: CSSProperties;
  netStats: MacRemoteWindowNetStats | null;
  hostLoad?: MacHostHealthMediaLoad | null;
  qualityPreset: RemoteWindowQualityPreset;
  maxBitrateBps: number | null;
  preferredLocalIp: string | null;
  history: readonly MacConnectionHistoryEntry[];
  localInterfaces?: readonly MacRemoteWindowLocalInterface[];
  onSelectLocalIp?: (ip: string | null) => void;
  activeNetworkPriority?: 'lan' | 'wan';
  onSelectNetworkPriority?: (next: 'lan' | 'wan') => void;
}

export function MacRemoteWindowNetStatsCard({
  style,
  netStats,
  hostLoad = null,
  qualityPreset,
  maxBitrateBps,
  preferredLocalIp,
  history,
  localInterfaces = [],
  onSelectLocalIp,
  activeNetworkPriority = 'wan',
  onSelectNetworkPriority,
}: MacRemoteWindowNetStatsCardProps) {
  const presetMeta = REMOTE_WINDOW_QUALITY_PRESETS[qualityPreset];
  const headerDrag = useMacFloatingHeaderDrag();
  return (
    <div
      ref={headerDrag.panelRef}
      data-mac-stage-popover-root="true"
      data-testid="mac-remote-window-net-stats-card"
      onPointerDown={(e) => e.stopPropagation()}
      onMouseDown={(e) => e.stopPropagation()}
      style={{
        width: 280,
        background: 'var(--shell-panelSurface)',
        color: 'var(--shell-panelText)',
        border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
        borderRadius: 12,
        padding: 12,
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        fontSize: 12,
        boxShadow: '0 16px 40px color-mix(in srgb, var(--shell-panelText) 24%, transparent)',
        ...style,
        ...headerDrag.panelStyle,
      }}
    >
      <strong
        onPointerDown={headerDrag.headerDragProps.onPointerDown}
        onDoubleClick={headerDrag.headerDragProps.onDoubleClick}
        title="拖拽移动，双击复位"
        style={{ fontSize: 13, ...headerDrag.headerDragProps.style }}
      >
        实时网络状态
      </strong>
      {onSelectNetworkPriority ? (
        <div
          data-testid="mac-net-stats-priority-group"
          role="group"
          aria-label="当前单元网络策略"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
            paddingBottom: 6,
            borderBottom: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)',
          }}
        >
          <span style={{ fontSize: 11, fontWeight: 600, opacity: 0.78, textShadow: 'none' }}>当前单元网络策略</span>
          <div style={{ display: 'flex', gap: 4 }}>
            {NETWORK_PRIORITY_OPTIONS.map((opt) => {
              const active = activeNetworkPriority === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`mac-net-stats-priority-${opt.id}`}
                  aria-pressed={active}
                  onClick={() => onSelectNetworkPriority(opt.id)}
                  style={{
                    flex: '1 1 0',
                    minWidth: 0,
                    minHeight: 28,
                    height: 28,
                    padding: '0 8px',
                    borderRadius: 8,
                    fontSize: 11,
                    fontWeight: active ? 600 : 500,
                    whiteSpace: 'nowrap',
                    cursor: 'pointer',
                    textShadow: 'none',
                    boxShadow: 'none',
                    WebkitFontSmoothing: 'antialiased',
                    background: active ? 'var(--shell-panelActive)' : 'var(--shell-panelBg)',
                    color: active ? 'var(--shell-panelActiveText)' : 'var(--shell-panelMuted)',
                    border: active
                      ? '1px solid transparent'
                      : '1px solid color-mix(in srgb, var(--shell-panelMuted) 32%, transparent)',
                  }}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
        <span style={{ opacity: 0.75 }}>下行带宽</span>
        <span>{netStats ? `${(netStats.downlinkBps / 1_000_000).toFixed(2)} Mbps` : '--'}</span>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
        <span style={{ opacity: 0.75 }}>上行带宽</span>
        <span>{netStats ? `${(netStats.uplinkBps / 1_000).toFixed(1)} kbps` : '--'}</span>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
        <span style={{ opacity: 0.75 }}>丢包率 / RTT</span>
        <span>{netStats ? `${netStats.packetLossPct}% · ${netStats.rttMs ?? '--'} ms` : '--'}</span>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
        <span style={{ opacity: 0.75 }}>帧率 / 分辨率</span>
        <span>{netStats ? `${netStats.fps ?? '--'} fps · ${netStats.width ?? '--'}×${netStats.height ?? '--'}` : '--'}</span>
      </div>
      {(() => {
        const audioSummary = formatRemoteAudioStatsSummary(netStats?.audio);
        return audioSummary ? (
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }} data-testid="mac-remote-window-audio-stats">
            <span style={{ opacity: 0.75, flexShrink: 0 }}>音频</span>
            <span style={{ textAlign: 'right' }}>{audioSummary}</span>
          </div>
        ) : null;
      })()}
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ opacity: 0.75, flexShrink: 0 }}>当前通道</span>
        <span style={{ textAlign: 'right', wordBreak: 'break-all' }}>
          {netStats?.localIp
            ? `${netStats.pathLabel ?? netStats.candidateType ?? 'Direct'} · ${netStats.localIp}${netStats.remoteIp ? ` → ${netStats.remoteIp}` : ''}`
            : '自动'}
        </span>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
        <span style={{ opacity: 0.75 }}>画质 / 码率</span>
        <span>
          {presetMeta.label}
          {' · '}
          {netStats && netStats.downlinkBps > 0
            ? `实际 ${(netStats.downlinkBps / 1_000_000).toFixed(1)}M`
            : `${Math.round((maxBitrateBps ?? presetMeta.maxBitrateBps) / 1_000_000)}M`}
        </span>
      </div>
      {(() => {
        const diag = formatAbrDiagnosisSummary(netStats);
        return (
          <div
            data-testid="mac-remote-window-abr-diagnosis"
            style={{
              marginTop: 2,
              paddingTop: 6,
              borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)',
              display: 'flex',
              flexDirection: 'column',
              gap: 3,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ opacity: 0.75 }}>实测稳定带宽</span>
              <span data-testid="mac-remote-window-ceiling-value">{diag.ceilingText}</span>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ opacity: 0.75 }}>丢包归因</span>
              <span
                data-testid="mac-remote-window-loss-attribution"
                style={{ color: diag.attributionColor, fontWeight: 600 }}
              >
                {diag.attributionLabel}
              </span>
            </div>
            <div style={{ fontSize: 10, opacity: 0.82, lineHeight: 1.35 }}>
              {diag.diagnosisText}
            </div>
          </div>
        );
      })()}
      {hostLoad ? (
        <div
          data-testid="mac-remote-window-host-load"
          style={{
            marginTop: 4,
            paddingTop: 6,
            borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)',
            display: 'flex',
            flexDirection: 'column',
            gap: 4,
          }}
        >
          <span style={{ opacity: 0.75, fontSize: 11 }}>宿主机多端负载</span>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span style={{ opacity: 0.75 }}>在线 / 编码路数</span>
            <span>{`${hostLoad.onlineClients} 端 · ${hostLoad.activeEncoders} 路编码`}</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between' }}>
            <span style={{ opacity: 0.75 }}>出站带宽 / 上限</span>
            <span>{`${hostLoad.totalOutboundMbps} / ${hostLoad.maxUplinkMbps} Mbps`}</span>
          </div>
        </div>
      ) : null}
      {history.length > 0 ? (
        <div style={{ marginTop: 4, paddingTop: 6, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)', display: 'flex', flexDirection: 'column', gap: 3 }}>
          <span style={{ opacity: 0.75, fontSize: 11 }}>最近连接历史</span>
          {history.map((item, idx) => (
            <div key={`${item.atMs}-${idx}`} style={{ fontSize: 10, opacity: 0.85, display: 'flex', justifyContent: 'space-between', gap: 6 }}>
              <span style={{ color: item.kind === 'error' || item.kind === 'disconnected' ? '#f87171' : item.kind === 'congestion' ? '#fbbf24' : '#93c5fd', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {item.detail}
              </span>
              <span style={{ opacity: 0.6, flexShrink: 0 }}>
                {new Date(item.atMs).toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' })}
              </span>
            </div>
          ))}
        </div>
      ) : null}
      {localInterfaces.length > 0 && onSelectLocalIp ? (
        <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4, paddingTop: 6, borderTop: '1px solid color-mix(in srgb, var(--shell-panelMuted) 24%, transparent)' }}>
          <span style={{ opacity: 0.85 }}>上行通道</span>
          <select
            data-testid="mac-remote-window-interface-select"
            value={preferredLocalIp ?? ''}
            onChange={(e) => onSelectLocalIp(e.target.value || null)}
            style={{ background: 'var(--shell-panelBg)', color: 'var(--shell-panelText)', border: '1px solid color-mix(in srgb, var(--shell-panelMuted) 36%, transparent)', borderRadius: 6, padding: '3px 6px', maxWidth: 170 }}
          >
            <option value="">自动选择 (Auto)</option>
            {localInterfaces.map((iface) => (
              <option key={`${iface.name}-${iface.address}`} value={iface.address}>
                {iface.kind === 'wifi' ? 'Wi-Fi' : iface.kind === 'ethernet' ? '以太网' : iface.kind === 'tailscale' ? 'Tailscale' : iface.name} · {iface.address}
              </option>
            ))}
          </select>
        </label>
      ) : null}
    </div>
  );
}
