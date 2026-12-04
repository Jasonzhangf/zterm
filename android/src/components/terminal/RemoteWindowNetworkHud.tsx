import { AmbientButton } from '../ambient';
import type { RemoteWindowVideoStatsSample } from '../../lib/remote-window-video-quality';

export interface RemoteWindowNetworkHudProps {
  transportLabel: string;
  streamStatusText: string;
  sample: RemoteWindowVideoStatsSample | null;
  targetBitrateBps: number | null;
  onClose: () => void;
}

export function RemoteWindowNetworkHud({
  transportLabel,
  streamStatusText,
  sample,
  targetBitrateBps,
  onClose,
}: RemoteWindowNetworkHudProps) {
  const downlinkMbps = typeof sample?.receivedBitrateBps === 'number' && Number.isFinite(sample.receivedBitrateBps)
    ? `${(sample.receivedBitrateBps / 1_000_000).toFixed(2)} Mbps`
    : '--';
  const targetMbps = typeof targetBitrateBps === 'number' && targetBitrateBps > 0
    ? `${(targetBitrateBps / 1_000_000).toFixed(1)} Mbps`
    : '自适应';
  const lossPct = typeof sample?.receivedPacketLossRatio === 'number' && Number.isFinite(sample.receivedPacketLossRatio)
    ? `${(sample.receivedPacketLossRatio * 100).toFixed(1)}%`
    : '--';
  const fps = typeof sample?.framesPerSecond === 'number' && Number.isFinite(sample.framesPerSecond)
    ? `${Math.round(sample.framesPerSecond)} FPS`
    : '--';
  const rtt = typeof sample?.rttMs === 'number' && Number.isFinite(sample.rttMs)
    ? `${Math.round(sample.rttMs)} ms`
    : '--';

  return (
    <div
      data-testid="remote-window-network-hud"
      data-no-drag="true"
      onPointerDown={(e) => e.stopPropagation()}
      style={{
        position: 'absolute',
        top: 62,
        right: 12,
        zIndex: 135,
        minWidth: 190,
        padding: '8px 10px',
        borderRadius: 10,
        border: '1px solid var(--zterm-panel-border)',
        background: 'rgba(15, 21, 30, 0.90)',
        backdropFilter: 'blur(10px)',
        color: '#e6edf6',
        fontSize: 11,
        lineHeight: 1.5,
        boxShadow: '0 6px 18px rgba(0, 0, 0, 0.4)',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
        <span style={{ fontWeight: 600, color: 'var(--zterm-settings-accent)' }}>{transportLabel || '连接监控'}</span>
        <AmbientButton
          type="button"
          data-testid="remote-window-network-hud-close"
          aria-label="关闭网络状态浮窗"
          onClick={onClose}
          style={{ minWidth: 20, height: 20, padding: '0 4px', fontSize: 12, lineHeight: '18px' }}
        >
          ×
        </AmbientButton>
      </div>
      <div>状态：{streamStatusText}</div>
      <div>码率：{downlinkMbps} / {targetMbps}</div>
      <div>丢包：{lossPct} · {fps} · RTT {rtt}</div>
    </div>
  );
}
